import { Button, Spinner, ToggleButton, ToggleButtonGroup, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Archive,
  ArrowUpRight,
  AudioLines,
  Broom,
  ChevronRight,
  Database,
  Download,
  FileText,
  Film,
  FolderDown,
  FolderOpen,
  Globe,
  Image,
  Link2,
  RefreshCw,
  Smile,
  Sticker,
  UserRound,
  Users,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { ClearableCacheCategoryId, StorageFolderTarget } from '#main/plugins/storage/schema.ts';
import DownloadedFilesDialog from '@/components/DownloadedFilesDialog';
import NtqqImportDialog, {
  invalidateAfterNtqqImport,
  isNtqqImportBusy,
  type NtqqImportProgress,
  ntqqImportPhaseTitles,
} from '@/components/NtqqImportDialog';
import { invalidateAvatarCache } from '@/components/PeerAvatar';
import { fileSize } from '@/lib/format';
import { chatImageKey } from '@/lib/image-cache';
import { errorMessage, queryClient, type ShellOutputs, shell, shellClient } from '@/lib/rpc';
import { clearVideoCache } from '@/lib/video-cache';
import { clearVoiceCache } from '@/lib/voice-player';

type StorageStats = ShellOutputs['storage']['stats'];
type CategoryStats = StorageStats['categories'][number];
type CategoryId = CategoryStats['id'];
type ClearableCategoryId = ClearableCacheCategoryId;

const categoryLabels = {
  images: '图片缓存',
  video: '视频缓存',
  voice: '语音缓存',
  'custom-faces': '收藏表情缓存',
  'imported-media': '导入媒体',
  'other-accounts': '其他账号缓存',
  faces: '系统表情包',
  avatars: '头像缓存',
  web: '网页缓存',
  previews: '链接预览缓存',
} satisfies Record<CategoryId, string>;

const categoryIcons = {
  images: Image,
  video: Film,
  voice: AudioLines,
  'custom-faces': Sticker,
  'imported-media': Archive,
  'other-accounts': Users,
  faces: Smile,
  avatars: UserRound,
  web: Globe,
  previews: Link2,
} satisfies Record<CategoryId, typeof Film>;

const categoryTileClass = {
  images: 'bg-file-image text-file-image-foreground',
  video: 'bg-file-video text-file-video-foreground',
  voice: 'bg-file-audio text-file-audio-foreground',
  'custom-faces': 'bg-file-slide text-file-slide-foreground',
  'imported-media': 'bg-file-pdf text-file-pdf-foreground',
  'other-accounts': 'bg-file-archive text-file-archive-foreground',
  faces: 'bg-file-sheet text-file-sheet-foreground',
  avatars: 'bg-file-package text-file-package-foreground',
  web: 'bg-file-code text-file-code-foreground',
  previews: 'bg-file-doc text-file-doc-foreground',
} satisfies Record<CategoryId, string>;

const categoryBarClass = {
  images: 'bg-file-image-foreground',
  video: 'bg-file-video-foreground',
  voice: 'bg-file-audio-foreground',
  'custom-faces': 'bg-file-slide-foreground',
  'imported-media': 'bg-file-pdf-foreground',
  'other-accounts': 'bg-file-archive-foreground',
  faces: 'bg-file-sheet-foreground',
  avatars: 'bg-file-package-foreground',
  web: 'bg-file-code-foreground',
  previews: 'bg-file-doc-foreground',
} satisfies Record<CategoryId, string>;

const categoryUnitLabels = {
  images: '张图片',
  video: '个视频',
  voice: '条语音',
  'custom-faces': '张图片',
  'imported-media': '个文件',
  'other-accounts': '个文件',
  faces: '个资源包',
  avatars: '个文件',
  web: '',
  previews: '项',
} satisfies Record<CategoryId, string>;

const imageLimitOptions = [
  { value: 256, label: '256 MB' },
  { value: 512, label: '512 MB' },
  { value: 1024, label: '1 GB' },
  { value: 2048, label: '2 GB' },
] as const;

const videoLimitOptions = [
  { value: 256, label: '256 MB' },
  { value: 512, label: '512 MB' },
  { value: 1024, label: '1 GB' },
  { value: 2048, label: '2 GB' },
] as const;

const voiceLimitOptions = [
  { value: 50, label: '50 MB' },
  { value: 100, label: '100 MB' },
  { value: 200, label: '200 MB' },
  { value: 500, label: '500 MB' },
] as const;

const faceLimitOptions = [
  { value: 500, label: '500 项' },
  { value: 1000, label: '1000 项' },
  { value: 2000, label: '2000 项' },
] as const;

const folderRows = [
  { target: 'data', label: '数据目录', icon: FolderOpen },
  { target: 'logs', label: '日志目录', icon: FileText },
  { target: 'downloads', label: '下载目录', icon: FolderDown },
] as const satisfies readonly { target: StorageFolderTarget; label: string; icon: typeof FolderOpen }[];

function categoryDetail(item: CategoryStats): string | undefined {
  if (item.count === null || item.count <= 0) return undefined;
  return `${item.count} ${categoryUnitLabels[item.id]}`;
}

function invalidateRendererCaches(cleared: readonly ClearableCategoryId[] | undefined) {
  const all = !cleared || cleared.length === 0;
  const set = new Set<ClearableCategoryId>(cleared);
  if (all || set.has('images') || set.has('imported-media')) {
    void queryClient.invalidateQueries({ queryKey: chatImageKey });
  }
  if (all || set.has('video') || set.has('imported-media')) {
    clearVideoCache();
    void queryClient.invalidateQueries({ queryKey: shell.media.videoCached.pathKey() });
  }
  if (all || set.has('voice') || set.has('imported-media')) {
    clearVoiceCache();
    void queryClient.invalidateQueries({ queryKey: shell.media.voiceCached.pathKey() });
  }
  if (all || set.has('custom-faces')) {
    void queryClient.invalidateQueries({ queryKey: shell.media.customFace.pathKey() });
  }
  if (all || set.has('faces')) {
    void queryClient.invalidateQueries({ queryKey: shell.media.faceBase.pathKey() });
    void queryClient.invalidateQueries({ queryKey: shell.media.faceAdv.pathKey() });
  }
  if (all || set.has('avatars')) {
    invalidateAvatarCache();
  }
  if (all || set.has('previews')) {
    void queryClient.invalidateQueries({ queryKey: shell.extensions.query.pathKey() });
  }
}

interface CategoryRowProps {
  item: CategoryStats;
  meta?: string;
  isPending?: boolean;
  isBusy?: boolean;
  onClear?: () => void;
}

function CategoryRow({ item, meta, isPending = false, isBusy = false, onClear }: CategoryRowProps) {
  const Icon = categoryIcons[item.id];
  const detail = categoryDetail(item);
  const empty = item.bytes <= 0 && (item.count === null || item.count <= 0);

  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          aria-hidden="true"
          className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${categoryTileClass[item.id]}`}
        >
          <Icon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium text-sm">{categoryLabels[item.id]}</span>
          {(meta || detail) && (
            <span className="flex min-w-0 items-center gap-2 text-muted text-xs tabular-nums">
              {meta && <span className="shrink-0">{meta}</span>}
              {detail && <span className="truncate">{detail}</span>}
            </span>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <span className={`text-sm tabular-nums ${item.bytes > 0 ? 'font-medium' : 'text-muted'}`}>
          {fileSize(item.bytes)}
        </span>
        {onClear && (
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={`清理${categoryLabels[item.id]}`}
            isDisabled={empty || isBusy}
            isPending={isPending}
            onPress={onClear}
          >
            {isPending ? (
              <Spinner size="sm" color="current" className="size-3.5" />
            ) : (
              <Broom className="size-3.5 text-muted" aria-hidden="true" />
            )}
          </Button>
        )}
      </div>
    </div>
  );
}

interface LimitGroupProps {
  id: string;
  label: string;
  value: number;
  options: readonly { value: number; label: string }[];
  disabled: boolean;
  onChange: (value: number) => void;
}

function LimitGroup({ id, label, value, options, disabled, onChange }: LimitGroupProps) {
  const selectedKey = String(value);

  return (
    <div className="flex flex-col gap-2">
      <span id={id} className="font-medium text-sm">
        {label}
      </span>
      <ToggleButtonGroup
        aria-labelledby={id}
        selectionMode="single"
        disallowEmptySelection
        fullWidth
        size="sm"
        isDisabled={disabled}
        selectedKeys={[selectedKey]}
        onSelectionChange={(keys) => {
          const [next] = keys;
          const numeric = typeof next === 'string' ? Number(next) : Number.NaN;
          if (Number.isInteger(numeric) && numeric !== value) {
            onChange(numeric);
          }
        }}
      >
        {options.map((option, index) => {
          const key = String(option.value);
          const prevKey = index > 0 ? String(options[index - 1]?.value) : undefined;
          return (
            <ToggleButton key={key} id={key}>
              {index > 0 && (
                <ToggleButtonGroup.Separator
                  className={key === selectedKey || prevKey === selectedKey ? 'opacity-0' : undefined}
                />
              )}
              <span className="tabular-nums">{option.label}</span>
            </ToggleButton>
          );
        })}
      </ToggleButtonGroup>
    </div>
  );
}

function CacheLimitsCard() {
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.prefs.get.queryKey(), next);
      void queryClient.invalidateQueries({ queryKey: shell.storage.stats.queryKey() });
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const saved = prefs.data?.cacheLimits;
  const pending = updatePrefs.isPending ? updatePrefs.variables?.cacheLimits : undefined;
  const imageMaxMb = pending?.imageMaxMb ?? saved?.imageMaxMb ?? 1024;
  const videoMaxMb = pending?.videoMaxMb ?? saved?.videoMaxMb ?? 1024;
  const voiceMaxMb = pending?.voiceMaxMb ?? saved?.voiceMaxMb ?? 100;
  const faceMaxPackages = pending?.faceMaxPackages ?? saved?.faceMaxPackages ?? 1000;
  const disabled = prefs.data === undefined || updatePrefs.isPending;

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-separator bg-surface p-5">
      <h3 className="font-semibold text-sm">缓存上限</h3>
      <LimitGroup
        id="cache-limit-images"
        label="图片缓存"
        value={imageMaxMb}
        options={imageLimitOptions}
        disabled={disabled}
        onChange={(next) => updatePrefs.mutate({ cacheLimits: { imageMaxMb: next } })}
      />
      <LimitGroup
        id="cache-limit-video"
        label="视频缓存"
        value={videoMaxMb}
        options={videoLimitOptions}
        disabled={disabled}
        onChange={(next) => updatePrefs.mutate({ cacheLimits: { videoMaxMb: next } })}
      />
      <LimitGroup
        id="cache-limit-voice"
        label="语音缓存"
        value={voiceMaxMb}
        options={voiceLimitOptions}
        disabled={disabled}
        onChange={(next) => updatePrefs.mutate({ cacheLimits: { voiceMaxMb: next } })}
      />
      <LimitGroup
        id="cache-limit-faces"
        label="系统表情包"
        value={faceMaxPackages}
        options={faceLimitOptions}
        disabled={disabled}
        onChange={(next) => updatePrefs.mutate({ cacheLimits: { faceMaxPackages: next } })}
      />
    </div>
  );
}

interface NtqqImportCardProps {
  dialogOpen: boolean;
  onOpen: () => void;
}

function NtqqImportCard({ dialogOpen, onOpen }: NtqqImportCardProps) {
  const [progress, setProgress] = useState<NtqqImportProgress | null>(null);
  const dialogOpenRef = useRef(dialogOpen);
  const wasBusyRef = useRef(false);

  dialogOpenRef.current = dialogOpen;

  useEffect(() => {
    const sub = shellClient.ntqqImport.progress.subscribe(undefined, {
      onData: (next) => {
        setProgress(next);
        const busy = isNtqqImportBusy(next.phase);
        if (wasBusyRef.current && !busy && !dialogOpenRef.current) {
          if (next.phase === 'done') {
            invalidateAfterNtqqImport();
            toast('聊天记录导入完成');
          } else if (next.phase === 'error') {
            toast.danger(next.error || '聊天记录导入失败');
          } else if (next.phase === 'cancelled') {
            invalidateAfterNtqqImport();
          }
        }
        wasBusyRef.current = busy;
      },
    });
    return () => sub.unsubscribe();
  }, []);

  const isBusy = progress !== null && isNtqqImportBusy(progress.phase);
  const percent =
    isBusy && progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : null;

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-soft-foreground"
          >
            {isBusy ? <Spinner size="sm" color="current" /> : <Database className="size-4" />}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-semibold text-sm">导入原版 QQ 聊天记录</span>
            {isBusy && (
              <span className="flex items-center gap-2 truncate text-muted text-xs tabular-nums">
                <span>{ntqqImportPhaseTitles[progress.phase]}</span>
                {progress.detail && <span className="truncate">{progress.detail}</span>}
                {percent !== null && <span>{percent}%</span>}
              </span>
            )}
          </div>
        </div>
        <Button variant="secondary" size="sm" onPress={onOpen} className="shrink-0">
          {isBusy ? '查看进度' : '导入'}
        </Button>
      </div>
      {isBusy && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-default">
          <div
            className={`h-full rounded-full bg-accent transition-all duration-200 ${percent === null ? 'w-1/3 animate-pulse' : ''}`}
            style={percent !== null ? { width: `${percent}%` } : undefined}
          />
        </div>
      )}
    </div>
  );
}

/** Settings section showing local desktop cache breakdown, cleanup, limits, downloaded files, and folder shortcuts. */
export default function StorageSection() {
  const [clearingTarget, setClearingTarget] = useState<'all' | ClearableCategoryId | null>(null);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const systemInfo = useQuery(shell.system.info.queryOptions());

  const stats = useQuery(
    shell.storage.stats.queryOptions(undefined, {
      staleTime: 0,
      refetchOnMount: 'always',
    }),
  );

  const activeProfileId = stats.data?.activeProfileId ?? null;
  const downloadedEntries = useQuery(
    shell.downloads.entries.queryOptions(
      { accountId: activeProfileId ?? '' },
      {
        enabled: activeProfileId !== null,
        staleTime: 0,
        refetchOnMount: 'always',
      },
    ),
  );

  const openFolder = useMutation({
    ...shell.storage.openFolder.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const clearMutation = useMutation({
    ...shell.storage.clear.mutationOptions(),
    onMutate: (variables) => {
      const target = variables?.categories?.length === 1 ? (variables.categories[0] ?? 'all') : 'all';
      setClearingTarget(target);
    },
    onSuccess: (result, variables) => {
      queryClient.setQueryData(shell.storage.stats.queryKey(), result.stats);
      invalidateRendererCaches(variables?.categories);
      toast(result.freedBytes > 0 ? `已释放 ${fileSize(result.freedBytes)}` : '缓存已清理');
    },
    onError: (error) => toast.danger(errorMessage(error)),
    onSettled: () => setClearingTarget(null),
  });

  const downloadedCount = downloadedEntries.data?.length ?? 0;
  const downloadedTotalBytes = useMemo(
    () => (downloadedEntries.data ?? []).reduce((sum, item) => sum + item.size, 0),
    [downloadedEntries.data],
  );

  if (stats.isPending) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }

  if (stats.isError) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-danger text-sm">{errorMessage(stats.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void stats.refetch()} isPending={stats.isFetching}>
          重试
        </Button>
      </div>
    );
  }

  const data = stats.data;
  const isClearing = clearMutation.isPending;
  const isRefreshing = stats.isFetching && !isClearing;
  const accountCategories = data.categories.filter(
    (item): item is CategoryStats & { id: ClearableCategoryId } => item.scope === 'account',
  );
  const otherAccounts = data.categories.find((item) => item.id === 'other-accounts');
  const globalCategories = data.categories.filter(
    (item): item is CategoryStats & { id: ClearableCategoryId } => item.scope === 'global',
  );
  const barSegments = data.categories
    .filter((item) => item.bytes > 0 && data.totalBytes > 0 && item.bytes / data.totalBytes >= 0.005)
    .sort((a, b) => b.bytes - a.bytes);
  const hasClearableCache = [...accountCategories, ...globalCategories].some(
    (item) => item.bytes > 0 || (item.count !== null && item.count > 0),
  );

  const clearOne = (id: ClearableCategoryId) => clearMutation.mutate({ categories: [id] });
  const clearAll = () => clearMutation.mutate({});

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3.5 rounded-2xl border border-separator bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-muted text-xs">本机缓存占用</span>
            <span className="font-semibold text-2xl tabular-nums">{fileSize(data.totalBytes)}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="重新统计"
              isDisabled={isClearing || isRefreshing}
              onPress={() => void stats.refetch()}
            >
              <RefreshCw className={`size-4 text-muted ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </Button>
            <Button
              variant="primary"
              size="sm"
              isDisabled={!hasClearableCache || isClearing}
              isPending={clearingTarget === 'all'}
              onPress={clearAll}
            >
              清理全部缓存
            </Button>
          </div>
        </div>

        {barSegments.length > 0 && (
          <div className="flex flex-col gap-2">
            <div
              role="img"
              aria-label={`本机缓存分布，总计 ${fileSize(data.totalBytes)}`}
              className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-default"
            >
              {barSegments.map((item) => (
                <div
                  key={item.id}
                  style={{ flexBasis: 0, flexGrow: item.bytes }}
                  title={`${categoryLabels[item.id]}：${fileSize(item.bytes)}`}
                  className={categoryBarClass[item.id]}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-3.5 gap-y-1">
              {barSegments.map((item) => (
                <span key={item.id} className="flex items-center gap-1.5 text-muted text-xs">
                  <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${categoryBarClass[item.id]}`} />
                  <span>{categoryLabels[item.id]}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        <p className="text-muted text-xs">不影响聊天记录和已下载文件</p>
      </div>

      {data.activeProfileId !== null && (
        <div className="overflow-hidden rounded-2xl border border-separator bg-surface">
          <div className="border-separator border-b px-5 py-3">
            <h3 className="font-semibold text-sm">当前账号</h3>
          </div>
          <div className="divide-y divide-separator">
            {accountCategories.map((item) => (
              <CategoryRow
                key={item.id}
                item={item}
                isPending={clearingTarget === item.id}
                isBusy={isClearing}
                onClear={() => clearOne(item.id)}
              />
            ))}
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-separator bg-surface">
        <div className="border-separator border-b px-5 py-3">
          <h3 className="font-semibold text-sm">全局共享</h3>
        </div>
        <div className="divide-y divide-separator">
          {globalCategories.map((item) => (
            <CategoryRow
              key={item.id}
              item={item}
              isPending={clearingTarget === item.id}
              isBusy={isClearing}
              onClear={() => clearOne(item.id)}
            />
          ))}
        </div>
      </div>

      {otherAccounts && (otherAccounts.bytes > 0 || (otherAccounts.count !== null && otherAccounts.count > 0)) && (
        <div className="overflow-hidden rounded-2xl border border-separator bg-surface">
          <CategoryRow
            item={otherAccounts}
            meta={data.otherAccountCount > 0 ? `${data.otherAccountCount} 个账号` : undefined}
          />
        </div>
      )}

      <CacheLimitsCard />

      <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface text-sm">
        {data.activeProfileId !== null && (
          <button
            type="button"
            onClick={() => setDownloadsOpen(true)}
            className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-3.5 text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
          >
            <span className="flex min-w-0 items-center gap-3">
              <Download className="size-4 shrink-0 text-muted" aria-hidden="true" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate font-medium">已下载文件</span>
                <span className="truncate text-muted text-xs tabular-nums">
                  {downloadedEntries.isPending
                    ? '加载中…'
                    : downloadedCount > 0
                      ? `${downloadedCount} 个文件`
                      : '暂无已下载文件'}
                </span>
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-muted">
              {downloadedCount > 0 && <span className="text-xs tabular-nums">{fileSize(downloadedTotalBytes)}</span>}
              <ChevronRight className="size-4" aria-hidden="true" />
            </span>
          </button>
        )}
        {folderRows.map(({ target, label, icon: Icon }) => (
          <button
            key={target}
            type="button"
            disabled={openFolder.isPending}
            onClick={() => openFolder.mutate({ target })}
            className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-3 text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset disabled:opacity-60"
          >
            <span className="flex shrink-0 items-center gap-3">
              <Icon className="size-4 text-muted" aria-hidden="true" />
              <span>{label}</span>
            </span>
            <ArrowUpRight className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          </button>
        ))}
      </div>

      {data.activeProfileId !== null && !systemInfo.data?.mock && (
        <NtqqImportCard dialogOpen={importOpen} onOpen={() => setImportOpen(true)} />
      )}

      <DownloadedFilesDialog
        accountId={data.activeProfileId}
        isOpen={downloadsOpen}
        onClose={() => setDownloadsOpen(false)}
      />
      <NtqqImportDialog isOpen={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}
