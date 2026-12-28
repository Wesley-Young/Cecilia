import type { Segment } from '@acidify/cecilia-core/model/segment';
import { Dropdown, Separator } from '@heroui/react';
import { Forward, ListChecks, Quote, RotateCw, Trash2, Undo2 } from 'lucide-react';
import { createContext, type MouseEvent, useContext, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useHasMessageMenuHeader, useRowMessageMenuItems } from '@/lib/extensions/message-context';

export type ForwardSegment = Extract<Segment, { type: 'forward' }>;

export interface ForwardTarget {
  resId: string;
  title: string;
}

export const ForwardViewerContext = createContext<((target: ForwardTarget) => void) | undefined>(undefined);

/** Opens a forwarded bundle in the viewer; undefined outside a provider, where cards are inert. */
export const useForwardViewer = () => useContext(ForwardViewerContext);

/** At most this many preview lines show on a card, matching the server's preview snapshot. */
const maxPreviewLines = 4;

/**
 * Preview card for a forwarded chat bundle. Always renders on the neutral card surface, even for outgoing messages;
 * clicking it opens the bundle in the viewer.
 */
export function ForwardCard({
  segment,
  pending = false,
  onReply,
  onForward,
  onSelect,
  onRetry,
  onRecall,
  onDelete,
  className = '',
}: {
  segment: ForwardSegment;
  /** Whether this card belongs to an unsent (`sending` / `failed`) local outgoing message not yet assigned a `resId`. */
  pending?: boolean;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRetry?: () => void;
  onRecall?: () => void;
  onDelete?: () => void;
  className?: string;
}) {
  const openForward = useForwardViewer();
  const hasMenuHeader = useHasMessageMenuHeader();
  const extMenuItems = useRowMessageMenuItems();
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const title = segment.title || '聊天记录';
  const preview = segment.preview.slice(0, maxPreviewLines);
  const unavailable = openForward !== undefined && !segment.resId && !pending;
  const footer = unavailable ? '无法查看转发内容' : segment.summary || '查看转发消息';
  const canOpen = Boolean(openForward && segment.resId);
  const hasPrimary = Boolean(onReply || onForward || onSelect || onRetry);
  const hasExt = extMenuItems.length > 0;
  const hasDanger = Boolean(onRecall || onDelete);
  const hasItems = hasPrimary || hasExt || hasDanger;
  const hasMenu = hasItems || hasMenuHeader;
  const onContextMenu = hasMenu
    ? (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        setMenuAt({ x: event.clientX, y: event.clientY });
      }
    : undefined;
  const content = (
    <>
      <span className="block px-3.5 pt-3 pb-2.5">
        <span className="block truncate font-medium text-sm leading-snug">{title}</span>
        {preview.length > 0 && (
          <span className="mt-1.5 flex flex-col gap-0.5 text-muted text-xs leading-snug">
            {preview.map((line, index) => (
              // Preview lines are a fixed snapshot from the server.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <span key={index} className="block truncate">
                {line}
              </span>
            ))}
          </span>
        )}
      </span>
      <span className="mx-3.5 block border-separator border-t" />
      <span className="block truncate px-3.5 py-2 text-muted text-xs">{footer}</span>
    </>
  );
  const ring = hasMenu && menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : '';
  const base = `block w-64 max-w-full overflow-hidden bg-bubble-in text-left text-bubble-in-foreground ${ring} ${className}`;
  const card = !canOpen ? (
    <div onContextMenu={onContextMenu} title={unavailable ? '缺少消息资源 ID，无法查看' : undefined} className={base}>
      {content}
    </div>
  ) : (
    <button
      type="button"
      onClick={() => openForward?.({ resId: segment.resId, title })}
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
          {hasItems && (
            <Dropdown.Menu
              aria-label="消息操作"
              autoFocus="first"
              className="gap-0.5"
              onAction={(key) => {
                setMenuAt(undefined);
                if (key === 'reply') onReply?.();
                if (key === 'forward') onForward?.();
                if (key === 'select') onSelect?.();
                if (key === 'retry') onRetry?.();
                if (key === 'recall') onRecall?.();
                if (key === 'delete') onDelete?.();
                extMenuItems.find((item) => item.key === key)?.run();
              }}
            >
              {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
              {onForward && <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发" />}
              {onSelect && <ContextMenuItem id="select" icon={<ListChecks className="size-3.5" />} label="多选" />}
              {onRetry && <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />}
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
              {(hasPrimary || hasExt) && hasDanger && <Separator />}
              {onRecall && (
                <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
              )}
              {onDelete && (
                <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除" />
              )}
            </Dropdown.Menu>
          )}
        </ContextMenu>
      )}
    </>
  );
}
