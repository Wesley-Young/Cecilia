import type { Peer } from '@acidify/cecilia-core/model/peer';
import { fileDownloadKey, type Segment } from '@acidify/cecilia-core/model/segment';
import { Dropdown, Separator, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { Download, FolderOpen, Quote, Undo2 } from 'lucide-react';
import { type MouseEvent, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { FileIcon } from '@/components/FileIcon';
import { useRowMessageMenuItems } from '@/lib/extensions/message-context';
import { fileSize } from '@/lib/format';
import { coreClient, errorMessage, shell, shellClient } from '@/lib/rpc';

export type FileSegment = Extract<Segment, { type: 'file' }>;

/** Message ownership context needed to resolve a private or group file download URL. */
export interface FileContext {
  peer: Peer;
  outgoing: boolean;
}

/**
 * File attachment card. Always renders on the neutral card surface, matching `ForwardCard`; clicking downloads the
 * file to the OS Downloads directory with live progress, or reveals it in the file manager once saved.
 */
export function FileCard({
  segment,
  context,
  onReply,
  onRecall,
  className = '',
}: {
  segment: FileSegment;
  /** Absent when no conversation context is available, where the file still displays as read-only. */
  context?: FileContext;
  onReply?: () => void;
  onRecall?: () => void;
  className?: string;
}) {
  const activeContext = context && segment.fileId ? context : undefined;
  const key = activeContext ? fileDownloadKey(activeContext.peer, segment.fileId) : undefined;
  const info = useQuery(shell.system.info.queryOptions());
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const accountId = accounts.data?.activeId ?? null;
  const stateQuery = useQuery({
    ...shell.downloads.list.queryOptions({ accountId: accountId ?? '' }),
    enabled: activeContext !== undefined && accountId !== null,
    select: (downloads) => (key ? downloads[key] : undefined),
  });
  const state = stateQuery.data;
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const download = useMutation({
    mutationFn: async (input: {
      accountId: string;
      peer: Peer;
      fileId: string;
      hash: string | null;
      outgoing: boolean;
      name: string;
      size: number;
    }) => {
      const link = await coreClient.media.fileDownload.query({
        peer: input.peer,
        fileId: input.fileId,
        hash: input.hash,
        outgoing: input.outgoing,
      });
      return shellClient.downloads.start.mutate({
        accountId: input.accountId,
        peer: input.peer,
        fileId: input.fileId,
        name: input.name,
        size: input.size,
        url: link.url,
        ...(link.cookie ? { cookie: link.cookie } : {}),
      });
    },
    onSuccess: (result) => toast(`已下载 ${result.fileName}`),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const downloading = state?.status === 'downloading' || download.isPending;
  const activeState = state?.status === 'downloading' ? state : undefined;
  const saved = !downloading && state?.status === 'downloaded' ? state : undefined;

  const forget = useMutation(shell.downloads.forget.mutationOptions());

  const reveal = useMutation(
    shell.downloads.reveal.mutationOptions({
      onError: (error) => {
        if (activeContext && accountId && error instanceof TRPCClientError && error.data?.code === 'NOT_FOUND') {
          forget.mutate({ accountId, peer: activeContext.peer, fileId: segment.fileId });
        }
        toast.danger(errorMessage(error));
      },
    }),
  );

  const sizeLabel = segment.size > 0 ? fileSize(segment.size) : '';
  const revealLabel = info.data?.platform === 'darwin' ? '在访达中显示' : '打开所在文件夹';
  const percent =
    activeState && activeState.total > 0
      ? Math.min(100, Math.round((activeState.received / activeState.total) * 100))
      : undefined;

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

  const startDownload = () => {
    if (!activeContext || !accountId || downloading) return;
    download.mutate({
      accountId,
      peer: activeContext.peer,
      fileId: segment.fileId,
      hash: segment.hash,
      outgoing: activeContext.outgoing,
      name: segment.name,
      size: segment.size,
    });
  };

  const revealSaved = () => {
    if (!saved) return;
    reveal.mutate({ path: saved.path });
  };

  const onPress = () => {
    if (downloading) return;
    if (saved) revealSaved();
    else startDownload();
  };

  const extMenuItems = useRowMessageMenuItems();
  const hasPrimary = activeContext !== undefined || onReply !== undefined;
  const hasExt = extMenuItems.length > 0;
  const hasMenu = hasPrimary || hasExt || onRecall !== undefined;
  const onContextMenu = hasMenu
    ? (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        setMenuAt({ x: event.clientX, y: event.clientY });
      }
    : undefined;

  const content = (
    <>
      <span className="flex items-center gap-3 px-3 py-2.5">
        <FileIcon name={segment.name} size="lg" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 wrap-anywhere font-medium text-sm leading-snug">{segment.name}</span>
          {downloading ? (
            <span className="flex min-w-0 items-center gap-2 text-xs leading-4 tabular-nums">
              {percent !== undefined && <span className="shrink-0 font-medium text-accent">{percent}%</span>}
              <span className="truncate text-muted">{transferDetail}</span>
            </span>
          ) : (
            sizeLabel && <span className="truncate text-muted text-xs leading-4 tabular-nums">{sizeLabel}</span>
          )}
        </span>
        {activeContext && (
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center text-muted transition-colors group-hover:text-foreground"
          >
            {downloading ? (
              <Spinner size="sm" />
            ) : saved ? (
              <FolderOpen className="size-4" />
            ) : (
              <Download className="size-4" />
            )}
          </span>
        )}
      </span>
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

  const ring = menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : '';
  const base = `group relative block w-72 max-w-full overflow-hidden whitespace-normal bg-bubble-in text-left text-bubble-in-foreground ${ring} ${className}`;

  const actionLabel = downloading
    ? `正在下载：${segment.name}${percent === undefined ? '' : `（${percent}%）`}`
    : saved
      ? `${revealLabel}：${segment.name}`
      : `下载文件：${segment.name}`;

  const card = !activeContext ? (
    <div onContextMenu={onContextMenu} className={base}>
      {content}
    </div>
  ) : (
    <button
      type="button"
      aria-label={actionLabel}
      aria-busy={downloading}
      onClick={onPress}
      onContextMenu={onContextMenu}
      className={`${base} cursor-pointer outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus`}
    >
      {content}
    </button>
  );

  return (
    <>
      {card}
      {hasMenu && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
          <Dropdown.Menu
            aria-label="文件操作"
            autoFocus="first"
            className="gap-0.5"
            disabledKeys={downloading ? ['download', 'redownload'] : undefined}
            onAction={(key) => {
              setMenuAt(undefined);
              if (key === 'download' || key === 'redownload') startDownload();
              if (key === 'reveal') revealSaved();
              if (key === 'reply') onReply?.();
              if (key === 'recall') onRecall?.();
              extMenuItems.find((item) => item.key === key)?.run();
            }}
          >
            {activeContext && saved && (
              <ContextMenuItem id="reveal" icon={<FolderOpen className="size-3.5" />} label={revealLabel} />
            )}
            {activeContext && (
              <ContextMenuItem
                id={saved ? 'redownload' : 'download'}
                icon={<Download className="size-3.5" />}
                label={saved ? '重新下载' : '下载'}
              />
            )}
            {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
            {hasPrimary && hasExt && <Separator />}
            {extMenuItems.map((item) => (
              <ContextMenuItem
                key={item.key}
                id={item.key}
                variant={item.variant === 'danger' ? 'danger' : 'default'}
                icon={item.icon ?? <span className="size-3.5" />}
                label={item.label}
              />
            ))}
            {(hasPrimary || hasExt) && onRecall && <Separator />}
            {onRecall && (
              <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
            )}
          </Dropdown.Menu>
        </ContextMenu>
      )}
    </>
  );
}
