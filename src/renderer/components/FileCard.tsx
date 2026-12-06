import { Dropdown, Separator, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { Download, FolderOpen, Reply, Undo2 } from 'lucide-react';
import { type MouseEvent, useState } from 'react';

import type { Peer } from '#core/model/peer.ts';
import { fileDownloadKey, type Segment } from '#core/model/segment.ts';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { FileIcon } from '@/components/FileIcon';
import { fileSize } from '@/lib/format';
import { core, errorMessage, shell } from '@/lib/rpc';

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
  /** Absent inside forwarded bundles, where the file still displays but cannot be downloaded. */
  context?: FileContext;
  onReply?: () => void;
  onRecall?: () => void;
  className?: string;
}) {
  const key = context ? fileDownloadKey(context.peer, segment.fileId) : undefined;
  const info = useQuery(shell.system.info.queryOptions());
  const stateQuery = useQuery({
    ...core.media.downloads.queryOptions(),
    enabled: context !== undefined,
    select: (downloads) => (key ? downloads[key] : undefined),
  });
  const state = stateQuery.data;
  const downloading = state?.status === 'downloading';
  const saved = state?.status === 'downloaded' ? state : undefined;
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const download = useMutation(
    core.media.downloadFile.mutationOptions({
      onSuccess: (result) => toast(`已下载 ${result.fileName}`),
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const forget = useMutation(core.media.forgetDownload.mutationOptions());

  const reveal = useMutation(
    shell.files.reveal.mutationOptions({
      onError: (error) => {
        if (context && error instanceof TRPCClientError && error.data?.code === 'NOT_FOUND') {
          forget.mutate({ peer: context.peer, fileId: segment.fileId });
        }
        toast.danger(errorMessage(error));
      },
    }),
  );

  const sizeLabel = segment.size > 0 ? fileSize(segment.size) : '';
  const revealLabel = info.data?.platform === 'darwin' ? '在访达中显示' : '打开所在文件夹';
  const percent =
    downloading && state.total > 0 ? Math.min(100, Math.round((state.received / state.total) * 100)) : undefined;

  let transferDetail: string | undefined;
  if (downloading) {
    if (percent !== undefined) {
      transferDetail = `${fileSize(state.received)} / ${fileSize(state.total)}`;
    } else if (state.received > 0) {
      transferDetail = `已接收 ${fileSize(state.received)}`;
    } else {
      transferDetail = '准备下载…';
    }
  }

  const startDownload = () => {
    if (!context || downloading) return;
    download.mutate({
      peer: context.peer,
      fileId: segment.fileId,
      hash: segment.hash,
      outgoing: context.outgoing,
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

  const hasPrimary = context !== undefined || onReply !== undefined;
  const hasMenu = hasPrimary || onRecall !== undefined;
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
          <span className="line-clamp-2 wrap-anywhere font-medium text-[14px] leading-snug">{segment.name}</span>
          {downloading ? (
            <span className="flex min-w-0 items-center gap-2 text-xs leading-4 tabular-nums">
              {percent !== undefined && <span className="shrink-0 font-medium text-accent">{percent}%</span>}
              <span className="truncate text-muted">{transferDetail}</span>
            </span>
          ) : (
            sizeLabel && <span className="truncate text-muted text-xs leading-4 tabular-nums">{sizeLabel}</span>
          )}
        </span>
        {context && (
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

  const card = !context ? (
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
            }}
          >
            {context && saved && (
              <ContextMenuItem id="reveal" icon={<FolderOpen className="size-3.5" />} label={revealLabel} />
            )}
            {context && (
              <ContextMenuItem
                id={saved ? 'redownload' : 'download'}
                icon={<Download className="size-3.5" />}
                label={saved ? '重新下载' : '下载'}
              />
            )}
            {onReply && <ContextMenuItem id="reply" icon={<Reply className="size-3.5" />} label="引用" />}
            {hasPrimary && onRecall && <Separator />}
            {onRecall && (
              <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
            )}
          </Dropdown.Menu>
        </ContextMenu>
      )}
    </>
  );
}
