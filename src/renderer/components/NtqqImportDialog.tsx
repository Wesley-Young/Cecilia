import { Button, Modal, Spinner, Switch, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Database, FolderSearch, RefreshCw, X, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { fileSize } from '@/lib/format';
import { chatImageKey } from '@/lib/image-cache';
import { core, errorMessage, queryClient, type ShellOutputs, shell, shellClient } from '@/lib/rpc';
import { clearVideoCache } from '@/lib/video-cache';
import { clearVoiceCache } from '@/lib/voice-player';

type NtqqSourceInfo = NonNullable<ShellOutputs['ntqqImport']['detect']['detected']>;
export type NtqqImportProgress = ShellOutputs['ntqqImport']['start'];
export type NtqqImportPhase = NtqqImportProgress['phase'];

const busyPhases = new Set<NtqqImportPhase>([
  'requesting-key',
  'decrypting',
  'importing-messages',
  'importing-media',
  'finalizing',
]);

export function isNtqqImportBusy(phase: NtqqImportPhase): boolean {
  return busyPhases.has(phase);
}

export const ntqqImportPhaseTitles = {
  idle: '准备中',
  'requesting-key': '获取密钥',
  decrypting: '解密数据库',
  'importing-messages': '导入消息',
  'importing-media': '导入媒体',
  finalizing: '更新索引',
  done: '导入完成',
  cancelled: '已取消',
  error: '导入失败',
} satisfies Record<NtqqImportPhase, string>;

export function invalidateAfterNtqqImport() {
  void queryClient.invalidateQueries({ queryKey: core.conversations.list.queryKey() });
  void queryClient.invalidateQueries({ queryKey: core.messages.history.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.messages.historyAround.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.messages.reactionUsers.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.messages.search.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.messages.searchActiveDates.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.messages.searchSenders.pathKey() });
  void queryClient.invalidateQueries({ queryKey: shell.storage.stats.queryKey() });
  void queryClient.invalidateQueries({ queryKey: chatImageKey });
  clearVoiceCache();
  void queryClient.invalidateQueries({ queryKey: shell.media.voiceCached.pathKey() });
  clearVideoCache();
  void queryClient.invalidateQueries({ queryKey: shell.media.videoCached.pathKey() });
}

interface StatTileProps {
  label: string;
  value: number;
}

function StatTile({ label, value }: StatTileProps) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-separator bg-surface px-3.5 py-2.5">
      <span className="text-muted text-xs">{label}</span>
      <span className="font-semibold text-base tabular-nums">{value.toLocaleString('zh-CN')}</span>
    </div>
  );
}

interface OptionSwitchRowProps {
  title: string;
  description?: string;
  isSelected: boolean;
  isDisabled?: boolean;
  onChange: (value: boolean) => void;
}

function OptionSwitchRow({ title, description, isSelected, isDisabled = false, onChange }: OptionSwitchRowProps) {
  return (
    <div className="px-4 py-3">
      <Switch isSelected={isSelected} isDisabled={isDisabled} onChange={onChange} className="w-full">
        <Switch.Content className="flex w-full items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium text-sm">{title}</span>
            {description && <span className="text-muted text-xs">{description}</span>}
          </div>
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
      </Switch>
    </div>
  );
}

interface ContentProps {
  onClose: () => void;
}

function NtqqImportContent({ onClose }: ContentProps) {
  const [manualSource, setManualSource] = useState<NtqqSourceInfo | null>(null);
  const [includeFriends, setIncludeFriends] = useState(true);
  const [includeGroups, setIncludeGroups] = useState(true);
  const [includeDataline, setIncludeDataline] = useState(true);
  const [importMedia, setImportMedia] = useState(true);
  const [progress, setProgress] = useState<NtqqImportProgress | null>(null);
  const [viewMode, setViewMode] = useState<'setup' | 'progress'>('setup');
  const lastTerminalInvalidated = useRef<NtqqImportPhase | null>(null);

  const detectQuery = useQuery(
    shell.ntqqImport.detect.queryOptions(undefined, {
      staleTime: 0,
      refetchOnMount: 'always',
    }),
  );

  useEffect(() => {
    const sub = shellClient.ntqqImport.progress.subscribe(undefined, {
      onData: (next) => {
        setProgress(next);
        if (isNtqqImportBusy(next.phase)) {
          setViewMode('progress');
          lastTerminalInvalidated.current = null;
        }
        if ((next.phase === 'done' || next.phase === 'cancelled') && lastTerminalInvalidated.current !== next.phase) {
          lastTerminalInvalidated.current = next.phase;
          if (
            next.summary.inserted > 0 ||
            next.summary.reactionsInserted > 0 ||
            next.summary.mediaImported > 0 ||
            next.summary.conversationsCreated > 0
          ) {
            invalidateAfterNtqqImport();
          }
        }
      },
    });
    return () => sub.unsubscribe();
  }, []);

  const activePhase: NtqqImportPhase = progress?.phase ?? 'idle';
  const isBusy = isNtqqImportBusy(activePhase);

  const source = manualSource ?? detectQuery.data?.detected ?? null;
  const unavailableReason = detectQuery.data?.unavailableReason;

  const pickSource = useMutation({
    ...shell.ntqqImport.pickSource.mutationOptions(),
    onSuccess: (result) => {
      if (!result.cancelled && result.source) {
        setManualSource(result.source);
        setImportMedia(result.source.hasMediaDir);
      }
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const startImport = useMutation({
    ...shell.ntqqImport.start.mutationOptions(),
    onSuccess: (initial) => {
      setProgress(initial);
      setViewMode('progress');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const cancelImport = useMutation({
    ...shell.ntqqImport.cancel.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const canStart =
    !unavailableReason &&
    source !== null &&
    (includeFriends || includeGroups || includeDataline) &&
    !startImport.isPending;

  const showProgressView = viewMode === 'progress' && progress !== null && progress.phase !== 'idle';
  const percent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : null;

  const handleStart = () => {
    if (!source) return;
    startImport.mutate({
      sourcePath: source.rootDir,
      includeFriends,
      includeGroups,
      includeDataline,
      importMedia: importMedia && source.hasMediaDir,
    });
  };

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[2.5rem_1fr_2.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">导入聊天记录</Modal.Heading>
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>

      {!showProgressView ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
            {detectQuery.isPending ? (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-separator bg-surface px-4 py-6 text-muted text-sm">
                <Spinner size="sm" />
                <span>正在检测…</span>
              </div>
            ) : unavailableReason ? (
              <div className="flex items-center gap-2.5 rounded-2xl border border-separator bg-surface p-4 text-sm">
                <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
                <span>{unavailableReason}</span>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-soft-foreground"
                      >
                        <Database className="size-4" />
                      </span>
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-medium text-sm">{source ? '原版 QQ 数据' : '未找到原版 QQ 数据'}</span>
                        {detectQuery.data?.uin && (
                          <span className="font-mono text-muted text-xs">{detectQuery.data.uin}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label="重新检测"
                        isDisabled={detectQuery.isFetching || pickSource.isPending}
                        onPress={() => {
                          setManualSource(null);
                          void detectQuery.refetch();
                        }}
                      >
                        <RefreshCw
                          className={`size-3.5 text-muted ${detectQuery.isFetching ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        isPending={pickSource.isPending}
                        onPress={() => pickSource.mutate()}
                      >
                        <FolderSearch className="size-3.5" aria-hidden="true" />
                        选择目录
                      </Button>
                    </div>
                  </div>

                  {source ? (
                    <div className="flex flex-col gap-1.5 rounded-lg bg-default/50 px-3 py-2.5 text-xs">
                      <span className="break-all font-mono text-foreground" title={source.rootDir}>
                        {source.rootDir}
                      </span>
                      <span className="text-muted tabular-nums">{fileSize(source.msgDbBytes)}</span>
                      {!source.matchesActiveAccount && (
                        <div className="flex items-center gap-1.5 pt-0.5 text-warning">
                          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>目录与当前账号不匹配，可能无法解密</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-muted text-xs">
                      可手动选择 <span className="font-mono">nt_qq_*</span> 或 <span className="font-mono">nt_db</span>{' '}
                      目录
                    </p>
                  )}
                </div>

                <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
                  <OptionSwitchRow title="好友" isSelected={includeFriends} onChange={setIncludeFriends} />
                  <OptionSwitchRow title="群聊" isSelected={includeGroups} onChange={setIncludeGroups} />
                  <OptionSwitchRow
                    title="我的手机/我的 Pad"
                    isSelected={includeDataline}
                    onChange={setIncludeDataline}
                  />
                  <OptionSwitchRow
                    title="离线媒体"
                    description={source && !source.hasMediaDir ? '未找到媒体目录' : '图片、语音和视频，不随缓存清理'}
                    isSelected={importMedia && Boolean(source?.hasMediaDir)}
                    isDisabled={!source?.hasMediaDir}
                    onChange={setImportMedia}
                  />
                </div>
              </>
            )}
          </div>

          <footer className="flex shrink-0 items-center justify-end gap-2 border-separator border-t bg-surface/50 px-5 py-3">
            <Button variant="secondary" size="sm" onPress={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              isDisabled={!canStart}
              isPending={startImport.isPending}
              onPress={handleStart}
            >
              开始导入
            </Button>
          </footer>
        </>
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
            <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-4">
              <div className="flex items-center gap-3">
                {isBusy ? (
                  <Spinner size="sm" />
                ) : progress.phase === 'done' ? (
                  <CheckCircle2 className="size-5 shrink-0 text-success" aria-hidden="true" />
                ) : progress.phase === 'cancelled' ? (
                  <AlertTriangle className="size-5 shrink-0 text-warning" aria-hidden="true" />
                ) : (
                  <XCircle className="size-5 shrink-0 text-danger" aria-hidden="true" />
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium text-sm">{ntqqImportPhaseTitles[progress.phase]}</span>
                  {progress.phase !== 'error' && progress.detail && (
                    <span className="truncate text-muted text-xs tabular-nums">{progress.detail}</span>
                  )}
                </div>
                {percent !== null && isBusy && (
                  <span className="shrink-0 font-medium text-xs tabular-nums">{percent}%</span>
                )}
              </div>

              {isBusy && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-default">
                  <div
                    className={`h-full rounded-full bg-accent transition-all duration-200 ${percent === null ? 'w-1/3 animate-pulse' : ''}`}
                    style={percent !== null ? { width: `${percent}%` } : undefined}
                  />
                </div>
              )}

              {progress.phase === 'error' && progress.error && (
                <p className="rounded-lg bg-danger-soft px-3 py-2 text-danger-soft-foreground text-xs">
                  {progress.error}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <StatTile label="新增消息" value={progress.summary.inserted} />
              <StatTile label="已跳过" value={progress.summary.skipped} />
              <StatTile label="新建会话" value={progress.summary.conversationsCreated} />
              <StatTile label="离线媒体" value={progress.summary.mediaImported} />
              {progress.summary.reactionsInserted > 0 && (
                <StatTile label="表情回应" value={progress.summary.reactionsInserted} />
              )}
              {progress.summary.unresolvedSkipped > 0 && (
                <StatTile label="未识别" value={progress.summary.unresolvedSkipped} />
              )}
            </div>
          </div>

          <footer className="flex shrink-0 items-center justify-end gap-2 border-separator border-t bg-surface/50 px-5 py-3">
            {isBusy ? (
              <>
                <Button
                  variant="danger-soft"
                  size="sm"
                  isPending={cancelImport.isPending}
                  onPress={() => cancelImport.mutate()}
                >
                  取消导入
                </Button>
                <Button variant="secondary" size="sm" onPress={onClose}>
                  后台运行
                </Button>
              </>
            ) : (
              <>
                {progress.phase !== 'done' && (
                  <Button variant="secondary" size="sm" onPress={() => setViewMode('setup')}>
                    返回
                  </Button>
                )}
                <Button variant="primary" size="sm" onPress={onClose}>
                  完成
                </Button>
              </>
            )}
          </footer>
        </>
      )}
    </>
  );
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

/** Modal workflow for decrypting and importing local original NTQQ historical messages and offline media. */
export default function NtqqImportDialog({ isOpen, onClose }: Props) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog className="max-h-[min(82vh,580px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <NtqqImportContent onClose={onClose} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
