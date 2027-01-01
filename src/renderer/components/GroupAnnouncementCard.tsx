import type { LightAppGroupAnnouncementData } from '@acidify/cecilia-core/model/light-app';
import { Chip, Dropdown, Separator, toast } from '@heroui/react';
import { ChevronRight, Copy, Forward, ImageOff, ListChecks, Megaphone, Quote, Undo2 } from 'lucide-react';
import { type MouseEvent, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { copyParts } from '@/lib/clipboard';
import { useRowMessageMenuItems } from '@/lib/extensions/message-context';

/**
 * Message card for `com.tencent.mannounce` group announcement LightApp payloads. Always renders on the neutral card
 * surface matching `LightAppCard` and `ForwardCard`; clicking opens the full announcement snapshot dialog.
 */
export function GroupAnnouncementCard({
  announcement,
  onOpen,
  onOpenAll,
  onReply,
  onForward,
  onSelect,
  onRecall,
  className = '',
}: {
  announcement: LightAppGroupAnnouncementData;
  onOpen?: () => void;
  onOpenAll?: () => void;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  className?: string;
}) {
  const [brokenImage, setBrokenImage] = useState<string>();
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const extMenuItems = useRowMessageMenuItems(menuAt !== undefined);
  const imageUrl = announcement.image?.url;
  const imageBroken = imageUrl !== undefined && brokenImage === imageUrl;
  const showImage = imageUrl !== undefined && !imageBroken;
  const useCoverAspect =
    announcement.image?.width !== undefined &&
    announcement.image?.height !== undefined &&
    announcement.image.height / announcement.image.width > 0.75;
  const clickable = onOpen !== undefined;
  const copyableText = announcement.content || announcement.title;

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const copyContent = () => {
    copyParts([{ type: 'text', text: copyableText }]).catch(() => toast.danger('复制失败'));
  };

  const content = (
    <>
      <span className="flex items-center gap-2 px-3.5 pt-3 pb-2">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-soft-foreground">
          <Megaphone aria-hidden="true" className="size-3" />
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-sm leading-snug">{announcement.title}</span>
        {announcement.confirmRequired && (
          <Chip size="sm" variant="soft" color="accent" className="shrink-0 px-1.5 text-[11px]">
            需确认
          </Chip>
        )}
      </span>
      <span className="block px-3.5 pb-2.5">
        {announcement.content && (
          <span className="line-clamp-5 block whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
            {announcement.content}
          </span>
        )}
        {showImage && (
          <span
            className={`block w-full overflow-hidden rounded-lg bg-current/10 ${announcement.content ? 'mt-2' : ''} ${
              useCoverAspect ? 'aspect-[16/10]' : 'max-h-40'
            }`}
          >
            <img
              src={imageUrl}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => setBrokenImage(imageUrl)}
              className={`block w-full object-cover ${useCoverAspect ? 'size-full' : 'max-h-40'}`}
            />
          </span>
        )}
        {imageBroken && !announcement.content && (
          <span className="flex h-20 w-full items-center justify-center gap-1.5 rounded-lg bg-default text-muted text-xs">
            <ImageOff aria-hidden="true" className="size-4 shrink-0 opacity-70" />
            图片加载失败
          </span>
        )}
      </span>
      <span className="mx-3.5 block border-separator border-t" />
      <span className="flex items-center gap-1.5 px-3.5 py-2 text-muted text-xs">
        <span className="min-w-0 flex-1 truncate">{clickable ? '查看详情' : announcement.title}</span>
        {clickable && (
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70"
          />
        )}
      </span>
    </>
  );

  const ring = menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : '';
  const base = `group block w-80 max-w-full overflow-hidden whitespace-normal bg-bubble-in text-left text-bubble-in-foreground ${ring} ${className}`;

  const element = clickable ? (
    <button
      type="button"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen();
      }}
      onContextMenu={onContextMenu}
      className={`${base} cursor-pointer outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus`}
    >
      {content}
    </button>
  ) : (
    <div onContextMenu={onContextMenu} className={`${base} ring-transition`}>
      {content}
    </div>
  );

  const hasTopMenuSection = Boolean(onOpen || onOpenAll);

  return (
    <>
      {element}
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="群公告操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'open') onOpen?.();
            if (key === 'open-all') onOpenAll?.();
            if (key === 'copy') copyContent();
            if (key === 'reply') onReply?.();
            if (key === 'forward') onForward?.();
            if (key === 'select') onSelect?.();
            if (key === 'recall') onRecall?.();
            extMenuItems.find((item) => item.key === key)?.run();
          }}
        >
          {onOpen && <ContextMenuItem id="open" icon={<Megaphone className="size-3.5" />} label="查看详情" />}
          {onOpenAll && <ContextMenuItem id="open-all" icon={<Megaphone className="size-3.5" />} label="全部群公告" />}
          {hasTopMenuSection && <Separator />}
          <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />
          {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
          {onForward && <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发" />}
          {onSelect && <ContextMenuItem id="select" icon={<ListChecks className="size-3.5" />} label="多选" />}
          {extMenuItems.length > 0 && <Separator />}
          {extMenuItems.map((item) => (
            <ContextMenuItem
              key={item.key}
              id={item.key}
              variant={item.variant === 'danger' ? 'danger' : 'default'}
              icon={item.icon ?? <span className="size-3.5" />}
              label={item.label}
            />
          ))}
          {onRecall && <Separator />}
          {onRecall && (
            <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}
