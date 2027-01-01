import type { Peer } from '@acidify/cecilia-core/model/peer';
import { fileDownloadKey, type Segment } from '@acidify/cecilia-core/model/segment';
import { Button, Dropdown, Separator, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { Download, FolderOpen, Quote, Undo2, X } from 'lucide-react';
import { type MouseEvent, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { FileIcon } from '@/components/FileIcon';
import { cancelDownload, startFileDownload, usePendingDownload } from '@/lib/download';
import {
  customMessageMenuDisabledKeys,
  customMessageMenuKey,
  runCustomMessageMenuItem,
  useCustomMessageMenuItems,
  useRowMessageMenuItems,
} from '@/lib/extensions/message-context';
import { fileSize } from '@/lib/format';
import { errorMessage, shell } from '@/lib/rpc';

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
  const pending = usePendingDownload(accountId, key);
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const download = useMutation({
    mutationFn: startFileDownload,
    onSuccess: (result) => {
      if (result.status === 'downloaded') toast(`已下载 ${result.fileName}`);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const cancel = useMutation({
    mutationFn: ({ accountId: id, key: downloadKey }: { accountId: string; key: string }) =>
      cancelDownload(id, downloadKey),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const downloading = state?.status === 'downloading' || pending;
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

  const cancelCurrent = () => {
    if (!accountId || !key || !downloading) return;
    cancel.mutate({ accountId, key });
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
  const customMenuItems = useCustomMessageMenuItems();
  const customDisabledKeys = customMessageMenuDisabledKeys(customMenuItems);
  const hasPrimary = activeContext !== undefined || onReply !== undefined;
  const hasExt = extMenuItems.length > 0;
  const hasCustom = customMenuItems.length > 0;
  const hasMenu = hasPrimary || hasExt || hasCustom || onRecall !== undefined;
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
        {activeContext &&
          (downloading ? (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label={`取消下载：${segment.name}`}
              isDisabled={cancel.isPending}
              onPress={cancelCurrent}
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
          ))}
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

  const actionLabel = saved ? `${revealLabel}：${segment.name}` : `下载文件：${segment.name}`;

  const card =
    !activeContext || downloading ? (
      <div aria-busy={downloading || undefined} onContextMenu={onContextMenu} className={`${base} ring-transition`}>
        {content}
      </div>
    ) : (
      <button
        type="button"
        aria-label={actionLabel}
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
            disabledKeys={customDisabledKeys.length > 0 ? customDisabledKeys : undefined}
            onAction={(key) => {
              const actionKey = String(key);
              setMenuAt(undefined);
              if (actionKey === 'download' || actionKey === 'redownload') startDownload();
              if (actionKey === 'cancel') cancelCurrent();
              if (actionKey === 'reveal') revealSaved();
              if (actionKey === 'reply') onReply?.();
              if (actionKey === 'recall') onRecall?.();
              extMenuItems.find((item) => item.key === actionKey)?.run();
              runCustomMessageMenuItem(customMenuItems, actionKey);
            }}
          >
            {activeContext && downloading && (
              <ContextMenuItem id="cancel" variant="danger" icon={<X className="size-3.5" />} label="取消下载" />
            )}
            {activeContext && saved && (
              <ContextMenuItem id="reveal" icon={<FolderOpen className="size-3.5" />} label={revealLabel} />
            )}
            {activeContext && !downloading && (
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
            {(hasPrimary || hasExt) && hasCustom && <Separator />}
            {customMenuItems.map((item, index) =>
              item.type === 'separator' ? (
                <Separator key={item.id ?? `custom-sep-${index}`} />
              ) : (
                <ContextMenuItem
                  key={item.id}
                  id={customMessageMenuKey(item.id)}
                  variant={item.variant === 'danger' ? 'danger' : 'default'}
                  icon={item.icon ?? <span className="size-3.5" />}
                  label={item.label}
                />
              ),
            )}
            {(hasPrimary || hasExt || hasCustom) && onRecall && <Separator />}
            {onRecall && (
              <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
            )}
          </Dropdown.Menu>
        </ContextMenu>
      )}
    </>
  );
}
