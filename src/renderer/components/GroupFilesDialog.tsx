import type { GroupFile, GroupFolder } from '@acidify/cecilia-core/model/group-file';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { type FileDownloadState, fileDownloadKey } from '@acidify/cecilia-core/model/segment';
import { Button, Chip, Dropdown, Modal, SearchField, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { ChevronLeft, ChevronRight, Download, FolderOpen, RefreshCw, Upload, X } from 'lucide-react';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VList, type VListHandle } from 'virtua';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { FileIcon, FolderIcon } from '@/components/FileIcon';
import { UploadProgressBanner } from '@/components/UploadProgressBanner';
import { cancelDownload, startFileDownload, usePendingDownload } from '@/lib/download';
import { fileSize, listTime } from '@/lib/format';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, errorMessage, shell, shellClient } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';
import { hasPeerUpload, startUploadBatch, uploadPickedFile, usePeerUpload } from '@/lib/upload';

interface Crumb {
  folderId: string;
  name: string;
}

const rootCrumb: Crumb = { folderId: '/', name: '群文件' };

/** Directory contents stay fresh for a short while so stepping back does not flash a spinner. */
const listStaleTime = 30_000;
/** Number of folders and files requested per page. */
const pageSize = 30;
/** Start loading the next page when the bottom is within this many pixels. */
const loadThreshold = 320;

/** Tracks the currently visible `(group, folderId)` inside an open `GroupFilesDialog` so completion toasts fire only in the background. */
let activeGroupFilesView: { group: number; folderId: string } | null = null;

type EntryRow = { kind: 'folder'; key: string; folder: GroupFolder } | { kind: 'file'; key: string; file: GroupFile };

type ListRow = EntryRow | { kind: 'footer'; key: 'footer' };

interface ExpiryBadge {
  label: string;
  expired: boolean;
}

function expiryOf(expireTime: number): ExpiryBadge | undefined {
  if (expireTime <= 0) return undefined;
  const remaining = expireTime - Math.floor(Date.now() / 1000);
  if (remaining <= 0) return { label: '已过期', expired: true };
  const days = Math.ceil(remaining / 86_400);
  return { label: days <= 1 ? '即将过期' : `${days} 天后过期`, expired: false };
}

function FolderRow({
  folder,
  creator,
  uploadDisabled,
  onOpen,
  onUploadToFolder,
}: {
  folder: GroupFolder;
  creator: string;
  uploadDisabled: boolean;
  onOpen: (folder: GroupFolder) => void;
  onUploadToFolder: (folder: GroupFolder) => void;
}) {
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const time = folder.modifiedAt || folder.createdAt;

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  return (
    <>
      <button
        type="button"
        onClick={() => onOpen(folder)}
        onContextMenu={onContextMenu}
        className={`group flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left outline-none transition-colors hover:bg-default-hover focus-visible:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset ${
          menuAt ? 'bg-default-hover' : ''
        }`}
      >
        <FolderIcon size="md" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium text-sm leading-snug" title={folder.name}>
            {folder.name}
          </span>
          {creator && <span className="truncate text-muted text-xs leading-4">{creator}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
          <span className="text-muted text-xs leading-4">{folder.fileCount} 个文件</span>
          {time > 0 && <span className="text-[11px] text-muted/80 leading-4">{listTime(time)}</span>}
        </span>
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center text-muted transition-colors group-hover:text-foreground"
        >
          <ChevronRight className="size-4" />
        </span>
      </button>
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="文件夹操作"
          autoFocus="first"
          className="gap-0.5"
          disabledKeys={uploadDisabled ? ['upload'] : undefined}
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'open') onOpen(folder);
            if (key === 'upload') onUploadToFolder(folder);
          }}
        >
          <ContextMenuItem id="open" icon={<FolderOpen className="size-3.5" />} label="打开" />
          <ContextMenuItem id="upload" icon={<Upload className="size-3.5" />} label="上传到此文件夹" />
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}

function FileRow({
  file,
  uploader,
  accountId,
  downloadKey,
  state,
  revealLabel,
  onDownload,
  onCancel,
  onReveal,
}: {
  file: GroupFile;
  uploader: string;
  accountId: string | null;
  downloadKey: string;
  state: FileDownloadState | undefined;
  revealLabel: string;
  onDownload: (file: GroupFile) => void;
  onCancel: (file: GroupFile) => void;
  onReveal: (file: GroupFile, path: string) => void;
}) {
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const pending = usePendingDownload(accountId, downloadKey);
  const activeState = state?.status === 'downloading' ? state : undefined;
  const downloading = activeState !== undefined || pending;
  const saved = !downloading && state?.status === 'downloaded' ? state : undefined;
  const percent =
    activeState && activeState.total > 0
      ? Math.min(100, Math.round((activeState.received / activeState.total) * 100))
      : undefined;

  const size = file.size > 0 ? fileSize(file.size) : '';
  const time = file.uploadedTime > 0 ? listTime(file.uploadedTime) : '';
  const expiry = saved ? undefined : expiryOf(file.expireTime);

  let transferDetail: string | undefined;
  if (downloading) {
    if (percent !== undefined && activeState) {
      transferDetail = `${fileSize(activeState.received)} / ${fileSize(activeState.total)}`;
    } else if (activeState && activeState.received > 0) {
      transferDetail = `已接收 ${fileSize(activeState.received)}`;
    } else {
      transferDetail = '准备下载…';
    }
  }

  const onPress = () => {
    if (downloading) return;
    if (saved) onReveal(file, saved.path);
    else onDownload(file);
  };

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const actionLabel = saved ? `${revealLabel}：${file.name}` : `下载文件：${file.name}`;

  const rowClassName = `group relative flex w-full items-center gap-3 overflow-hidden px-4 py-2.5 text-left outline-none transition-colors hover:bg-default-hover ${
    menuAt ? 'bg-default-hover' : ''
  }`;

  const rowContent = (
    <>
      <FileIcon name={file.name} size="md" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-sm leading-snug" title={file.name}>
          {file.name}
        </span>
        {downloading ? (
          <span className="truncate text-muted text-xs leading-4 tabular-nums">{transferDetail}</span>
        ) : (
          (uploader || expiry) && (
            <span className="flex min-w-0 items-center gap-1.5 text-xs leading-4">
              {uploader && <span className="truncate text-muted">{uploader}</span>}
              {expiry && (
                <Chip
                  size="sm"
                  variant="soft"
                  color={expiry.expired ? 'danger' : 'warning'}
                  className="h-4 shrink-0 px-1.5 text-[10px] leading-none"
                >
                  {expiry.label}
                </Chip>
              )}
            </span>
          )
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
        {downloading ? (
          <span className="font-medium text-accent text-xs leading-4">
            {percent === undefined ? '下载中' : `${percent}%`}
          </span>
        ) : (
          <>
            {size && <span className="text-muted text-xs leading-4">{size}</span>}
            {time && <span className="text-[11px] text-muted/80 leading-4">{time}</span>}
          </>
        )}
      </span>
      {downloading ? (
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          aria-label={`取消下载：${file.name}`}
          onPress={() => onCancel(file)}
          className="size-7 min-w-7 shrink-0 text-muted hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      ) : (
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center text-muted transition-colors group-hover:text-foreground"
        >
          {saved ? <FolderOpen className="size-4" /> : <Download className="size-4" />}
        </span>
      )}
      {downloading && (
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px] bg-separator/60">
          <span
            className={`block h-full bg-accent transition-[width] duration-150 ease-out ${
              percent === undefined ? 'w-1/3 animate-pulse' : ''
            }`}
            style={percent === undefined ? undefined : { width: `${percent}%` }}
          />
        </span>
      )}
    </>
  );

  return (
    <>
      {downloading ? (
        <div aria-busy="true" onContextMenu={onContextMenu} className={rowClassName}>
          {rowContent}
        </div>
      ) : (
        <button
          type="button"
          aria-label={actionLabel}
          onClick={onPress}
          onContextMenu={onContextMenu}
          className={`${rowClassName} cursor-pointer focus-visible:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset`}
        >
          {rowContent}
        </button>
      )}
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="文件操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'download' || key === 'redownload') onDownload(file);
            if (key === 'cancel') onCancel(file);
            if (key === 'reveal' && saved) onReveal(file, saved.path);
          }}
        >
          {downloading && (
            <ContextMenuItem id="cancel" variant="danger" icon={<X className="size-3.5" />} label="取消下载" />
          )}
          {saved && <ContextMenuItem id="reveal" icon={<FolderOpen className="size-3.5" />} label={revealLabel} />}
          {!downloading && (
            <ContextMenuItem
              id={saved ? 'redownload' : 'download'}
              icon={<Download className="size-3.5" />}
              label={saved ? '重新下载' : '下载'}
            />
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}

function GroupFilesContent({ group, onClose }: { group: number; onClose: () => void }) {
  const peer = useMemo<Peer>(() => ({ scene: 'group', uin: group }), [group]);
  const [path, setPath] = useState([rootCrumb]);
  const [query, setQuery] = useState('');
  const uploading = usePeerUpload(peer, 'group-files');
  const listRef = useRef<VListHandle>(null);
  const current = path.at(-1) ?? rootCrumb;
  const canGoBack = path.length > 1;

  useEffect(() => {
    const view = { group, folderId: current.folderId };
    activeGroupFilesView = view;
    return () => {
      if (activeGroupFilesView === view) activeGroupFilesView = null;
    };
  }, [group, current.folderId]);

  const login = useQuery(core.login.state.queryOptions());
  const online = login.data?.kind === 'online';

  const listing = useInfiniteQuery(
    core.media.groupFiles.infiniteQueryOptions(
      { group, folderId: current.folderId, limit: pageSize },
      {
        staleTime: listStaleTime,
        getNextPageParam: (page) => page.nextCursor,
      },
    ),
  );
  const members = useQuery(core.contacts.members.queryOptions({ group }));
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const accountId = accounts.data?.activeId ?? null;
  const downloads = useQuery(
    shell.downloads.list.queryOptions({ accountId: accountId ?? '' }, { enabled: accountId !== null }),
  );
  const info = useQuery(shell.system.info.queryOptions());

  const download = useMutation({
    mutationFn: startFileDownload,
    onSuccess: (result) => {
      if (result.status === 'downloaded') toast(`已下载 ${result.fileName}`);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const cancel = useMutation({
    mutationFn: ({ accountId: id, key }: { accountId: string; key: string }) => cancelDownload(id, key),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const forget = useMutation(shell.downloads.forget.mutationOptions());
  const reveal = useMutation(shell.downloads.reveal.mutationOptions());

  const revealLabel = info.data?.platform === 'darwin' ? '在访达中显示' : '打开所在文件夹';

  const friendRemarks = useGroupFriendRemarks();
  const memberNames = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.uin, displayMemberName(member, friendRemarks)])),
    [members.data, friendRemarks],
  );
  const nameOf = (uin: number) => (uin > 0 ? (memberNames.get(uin) ?? String(uin)) : '');

  const rows = useMemo(() => {
    const pages = listing.data?.pages ?? [];
    const seenFolders = new Set<string>();
    const seenFiles = new Set<string>();
    const folders: GroupFolder[] = [];
    const files: GroupFile[] = [];
    for (const page of pages) {
      for (const folder of page.folders) {
        if (seenFolders.has(folder.folderId)) continue;
        seenFolders.add(folder.folderId);
        folders.push(folder);
      }
      for (const file of page.files) {
        if (seenFiles.has(file.fileId)) continue;
        seenFiles.add(file.fileId);
        files.push(file);
      }
    }
    return [
      ...folders.map((folder): EntryRow => ({ kind: 'folder', key: `folder:${folder.folderId}`, folder })),
      ...files.map((file): EntryRow => ({ kind: 'file', key: `file:${file.fileId}`, file })),
    ];
  }, [listing.data]);

  const searching = query.trim() !== '';
  const searchIndex = useMemo(() => {
    if (!searching) return undefined;
    return new SearchIndex(rows, (row) => {
      if (row.kind === 'folder') {
        const creator = row.folder.creatorUin > 0 ? (memberNames.get(row.folder.creatorUin) ?? '') : '';
        return { names: [row.folder.name, creator] };
      }
      const uploader = row.file.uploaderUin > 0 ? (memberNames.get(row.file.uploaderUin) ?? '') : '';
      return { names: [row.file.name, uploader] };
    });
  }, [searching, rows, memberNames]);

  const visible = useMemo(() => (searchIndex ? searchIndex.search(query) : rows), [searchIndex, query, rows]);

  const loadedPages = listing.data?.pages.length ?? 0;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = listing;
  const refreshing = listing.isFetching && !listing.isPending && !isFetchingNextPage;

  const maybeLoadMore = useCallback(
    (offset?: number) => {
      if (searching || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
      const handle = listRef.current;
      if (!handle || handle.viewportSize <= 0 || handle.scrollSize <= 0) return;
      const scrollOffset = offset ?? handle.scrollOffset;
      if (handle.scrollSize - scrollOffset - handle.viewportSize <= loadThreshold) {
        void fetchNextPage();
      }
    },
    [searching, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage],
  );

  // Also load the next page if the current items do not yet fill the viewport past the threshold.
  useEffect(() => {
    if (!listing.data || rows.length === 0) return;
    const raf = requestAnimationFrame(() => maybeLoadMore());
    return () => cancelAnimationFrame(raf);
  }, [listing.data, rows.length, maybeLoadMore]);

  const showFooter =
    isFetchingNextPage || isFetchNextPageError || (searching ? hasNextPage : !hasNextPage && loadedPages > 1);
  const listRows = useMemo<ListRow[]>(() => {
    if (!showFooter) return visible;
    return [...visible, { kind: 'footer', key: 'footer' }];
  }, [visible, showFooter]);

  const [navDirection, setNavDirection] = useState<-1 | 0 | 1>(0);

  const openFolder = (folder: GroupFolder) => {
    setNavDirection(1);
    setPath((previous) => [...previous, { folderId: folder.folderId, name: folder.name }]);
    setQuery('');
  };

  const goBack = () => {
    setNavDirection(-1);
    setPath((previous) => (previous.length > 1 ? previous.slice(0, -1) : previous));
    setQuery('');
  };

  const jumpTo = (index: number) => {
    setNavDirection(-1);
    setPath((previous) => previous.slice(0, index + 1));
    setQuery('');
  };

  const startDownload = (file: GroupFile) => {
    if (!accountId) return;
    download.mutate({
      accountId,
      peer,
      fileId: file.fileId,
      hash: null,
      outgoing: false,
      name: file.name,
      size: file.size,
    });
  };

  const cancelFileDownload = (file: GroupFile) => {
    if (!accountId) return;
    cancel.mutate({ accountId, key: fileDownloadKey(peer, file.fileId) });
  };

  const revealSaved = (file: GroupFile, savedPath: string) => {
    reveal.mutate(
      { path: savedPath },
      {
        onError: (error) => {
          if (accountId && error instanceof TRPCClientError && error.data?.code === 'NOT_FOUND') {
            forget.mutate({ accountId, peer, fileId: file.fileId });
          }
          toast.danger(errorMessage(error));
        },
      },
    );
  };

  const uploadToFolder = async (folderId: string, folderName: string) => {
    if (!online || hasPeerUpload(peer, 'group-files')) return;
    let picked: Awaited<ReturnType<typeof shellClient.uploads.pickFiles.mutate>>;
    try {
      picked = await shellClient.uploads.pickFiles.mutate({
        title: folderId === '/' ? '选择要上传的文件' : `上传文件到「${folderName}」`,
      });
    } catch (error) {
      toast.danger(errorMessage(error));
      return;
    }
    if (picked.length === 0) return;

    const skippedTokens: string[] = [];
    const valid = picked.filter((file) => {
      if (file.size <= 0) {
        skippedTokens.push(file.token);
        toast.danger(`${file.name} 是空文件`);
        return false;
      }
      return true;
    });
    if (skippedTokens.length > 0) {
      void shellClient.uploads.release.mutate({ tokens: skippedTokens }).catch(() => undefined);
    }
    if (valid.length === 0) return;

    const result = await startUploadBatch({
      peer,
      scope: 'group-files',
      initialPhase: 'uploading',
      folderId,
      folderName,
      items: valid.map((file) => ({
        name: file.name,
        size: file.size,
        upload: (onProgress, signal) =>
          uploadPickedFile({ peer, token: file.token, fileName: file.name, folderId }, onProgress, signal),
        onSkip: () => {
          void shellClient.uploads.release.mutate({ tokens: [file.token] }).catch(() => undefined);
        },
      })),
      onFileError: (fileName, error) => {
        toast.danger(`${fileName} 上传失败：${errorMessage(error)}`);
      },
    });
    if (!result.started || result.aborted || result.succeeded === 0) return;
    if (activeGroupFilesView?.group === group && activeGroupFilesView.folderId === folderId) return;
    const destination = folderId === '/' ? '' : ` 到 ${folderName}`;
    if (result.succeeded === 1) toast(`已上传 ${result.lastSuccessName}${destination}`);
    else toast(`已上传 ${result.succeeded} 个文件${destination}`);
  };

  let body: ReactNode;
  if (listing.isPending) {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (listing.isError && rows.length === 0) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(listing.error)}</p>
        <Button variant="secondary" size="sm" onPress={() => void listing.refetch()} isPending={listing.isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <FolderOpen className="size-8 opacity-40" />
        <p className="text-sm">{current.folderId === '/' ? '暂无群文件' : '此文件夹为空'}</p>
      </div>
    );
  } else if (visible.length === 0) {
    body = hasNextPage ? (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        {isFetchNextPageError ? (
          <>
            <p className="text-danger text-sm">{errorMessage(listing.error)}</p>
            <Button variant="secondary" size="sm" onPress={() => void fetchNextPage()} isPending={isFetchingNextPage}>
              重试
            </Button>
          </>
        ) : (
          <>
            <p className="text-muted text-sm">已加载文件中没有匹配项</p>
            <Button variant="secondary" size="sm" onPress={() => void fetchNextPage()} isPending={isFetchingNextPage}>
              加载更多
            </Button>
          </>
        )}
      </div>
    ) : (
      <p className="flex min-h-0 flex-1 items-center justify-center text-muted text-sm">没有找到匹配的文件</p>
    );
  } else {
    body = (
      <VList
        ref={listRef}
        key={current.folderId}
        data={listRows}
        onScroll={maybeLoadMore}
        className="min-h-0 flex-1 py-1"
      >
        {(row) => {
          if (row.kind === 'footer') {
            return (
              <div key={row.key} className="flex flex-col items-center gap-2 px-4 py-3 text-center">
                {isFetchingNextPage ? (
                  <Spinner size="sm" />
                ) : isFetchNextPageError ? (
                  <>
                    <p className="text-danger text-xs">{errorMessage(listing.error)}</p>
                    <Button variant="secondary" size="sm" onPress={() => void fetchNextPage()}>
                      重试
                    </Button>
                  </>
                ) : hasNextPage ? (
                  <Button variant="secondary" size="sm" onPress={() => void fetchNextPage()}>
                    加载更多
                  </Button>
                ) : (
                  <p className="text-muted text-xs">
                    {current.folderId === '/' ? '已显示全部群文件' : '已显示全部文件'}
                  </p>
                )}
              </div>
            );
          }
          return row.kind === 'folder' ? (
            <FolderRow
              key={row.key}
              folder={row.folder}
              creator={nameOf(row.folder.creatorUin)}
              uploadDisabled={!online || uploading !== undefined}
              onOpen={openFolder}
              onUploadToFolder={(folder) => void uploadToFolder(folder.folderId, folder.name)}
            />
          ) : (
            <FileRow
              key={row.key}
              file={row.file}
              uploader={nameOf(row.file.uploaderUin)}
              accountId={accountId}
              downloadKey={fileDownloadKey(peer, row.file.fileId)}
              state={downloads.data?.[fileDownloadKey(peer, row.file.fileId)]}
              revealLabel={revealLabel}
              onDownload={startDownload}
              onCancel={cancelFileDownload}
              onReveal={revealSaved}
            />
          );
        }}
      </VList>
    );
  }

  const folderMotion =
    navDirection > 0
      ? 'motion-safe:animate-slide-in-right'
      : navDirection < 0
        ? 'motion-safe:animate-slide-in-left'
        : '';

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div className="flex items-center">
          <div inert={!canGoBack} data-hidden={!canGoBack} className="pop-toggle">
            <Button variant="ghost" size="sm" isIconOnly aria-label="返回上一级" onPress={goBack}>
              <ChevronLeft className="size-4" />
            </Button>
          </div>
        </div>
        <Modal.Heading
          key={current.folderId}
          className={`truncate text-center font-medium text-foreground text-sm ${folderMotion}`}
        >
          {current.name}
        </Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新"
            isDisabled={listing.isFetching}
            onPress={() => void listing.refetch()}
          >
            <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      <div className="shrink-0 border-separator border-b bg-surface/50 px-3.5 py-2">
        {canGoBack && (
          <nav aria-label="文件夹路径" className="mb-2 flex items-center gap-1 overflow-x-auto text-muted text-xs">
            {path.map((crumb, index) => {
              const isCurrent = index === path.length - 1;
              return (
                <span key={crumb.folderId} className="flex min-w-0 shrink-0 items-center gap-1">
                  {index > 0 && <ChevronRight aria-hidden="true" className="size-3 shrink-0" />}
                  {isCurrent ? (
                    <span className="max-w-44 truncate font-medium text-foreground">{crumb.name}</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => jumpTo(index)}
                      className="max-w-36 cursor-pointer truncate rounded px-1 py-0.5 outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
                    >
                      {crumb.name}
                    </button>
                  )}
                </span>
              );
            })}
          </nav>
        )}
        <div className="flex items-center gap-2">
          <SearchField
            variant="secondary"
            aria-label="搜索文件"
            value={query}
            onChange={setQuery}
            className="min-w-0 flex-1"
          >
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder="搜索当前目录" autoFocus />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
          <Button
            variant="primary"
            size="sm"
            isDisabled={!online || uploading !== undefined}
            isPending={uploading !== undefined}
            onPress={() => void uploadToFolder(current.folderId, current.name)}
            className="shrink-0"
          >
            {uploading ? (
              <Spinner size="sm" color="current" className="size-3.5" />
            ) : (
              <Upload className="size-3.5" aria-hidden="true" />
            )}
            上传
          </Button>
        </div>
      </div>
      {uploading && (
        <UploadProgressBanner
          verb="正在上传"
          fileName={uploading.fileName}
          destination={uploading.folderId !== '/' ? uploading.folderName : undefined}
          index={uploading.index}
          totalFiles={uploading.total}
          progress={uploading.progress}
          className="motion-safe:animate-bar-enter"
        />
      )}
      <div key={current.folderId} className={`flex min-h-0 flex-1 flex-col ${folderMotion}`}>
        {body}
      </div>
    </>
  );
}

interface Props {
  group: number;
  isOpen: boolean;
  onClose: () => void;
}

/** Modal browser for a group's shared folders and files, supporting directory navigation and file downloads. */
export default function GroupFilesDialog({ group, isOpen, onClose }: Props) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <GroupFilesContent group={group} onClose={onClose} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
