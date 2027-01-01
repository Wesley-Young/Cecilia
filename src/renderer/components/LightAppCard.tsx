import type {
  LightAppCardData,
  LightAppGroupCard,
  LightAppGroupInvite,
  LightAppSourceKind,
} from '@acidify/cecilia-core/model/light-app';
import { Dropdown, Separator, toast } from '@heroui/react';
import {
  AppWindow,
  Copy,
  ExternalLink,
  Forward,
  Globe,
  Link2,
  ListChecks,
  type LucideIcon,
  Music,
  QrCode,
  Quote,
  Rss,
  Undo2,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import { type MouseEvent, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { copyParts } from '@/lib/clipboard';
import { useRowMessageMenuItems } from '@/lib/extensions/message-context';
import { useLinkResolution } from '@/lib/extensions/registry';

const sourceIcons = {
  link: Globe,
  miniapp: AppWindow,
  music: Music,
  feed: Rss,
  user: User,
  group: Users,
} satisfies Record<LightAppSourceKind, LucideIcon>;

function SourceIcon({ kind, src }: { kind: LightAppSourceKind; src?: string }) {
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const showImage = src !== undefined && brokenSrc !== src;
  if (showImage) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => setBrokenSrc(src)}
        className="size-4 shrink-0 rounded-sm object-cover"
      />
    );
  }
  const FallbackIcon = sourceIcons[kind];
  return <FallbackIcon aria-hidden="true" className="size-3.5 shrink-0" />;
}

/**
 * Share card for standard LightApp payloads (`kind: 'card'`). Always renders on the neutral card surface, matching
 * `ForwardCard` and `FileCard`; clicking opens external `http(s)` links through `ExternalLinkProvider`, opens the
 * group-card QR dialog for `群名片` payloads, or opens the group invitation dialog for `邀请加群` payloads.
 */
export function LightAppCard({
  card,
  onOpenGroupCard,
  onOpenGroupInvite,
  onReply,
  onForward,
  onSelect,
  onRecall,
  className = '',
}: {
  card: LightAppCardData;
  onOpenGroupCard?: (card: LightAppCardData, groupCard: LightAppGroupCard) => void;
  onOpenGroupInvite?: (card: LightAppCardData, groupInvite: LightAppGroupInvite) => void;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  className?: string;
}) {
  const openLink = useExternalLink();
  const [brokenImage, setBrokenImage] = useState<string>();
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const extMenuItems = useRowMessageMenuItems(menuAt !== undefined, { linkHref: card.url });
  const showImage = card.image !== undefined && brokenImage !== card.image;
  const groupCard = card.groupCard;
  const groupInvite = card.groupInvite;
  const hasGroupCardAction = groupCard !== undefined && onOpenGroupCard !== undefined;
  const hasGroupInviteAction = !hasGroupCardAction && groupInvite !== undefined && onOpenGroupInvite !== undefined;
  const targetUrl = card.url;
  const hasLinkAction =
    !hasGroupCardAction && !hasGroupInviteAction && targetUrl !== undefined && openLink !== undefined;
  const clickable = hasGroupCardAction || hasGroupInviteAction || hasLinkAction;
  const linkAction = useLinkResolution(hasLinkAction ? targetUrl : undefined);
  const copyableLink = groupCard?.shareUrl ?? targetUrl;
  const groupCodeToCopy = groupCard?.groupCode ?? groupInvite?.groupCode;

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const copyTitle = () => {
    copyParts([{ type: 'text', text: card.title }]).catch(() => toast.danger('复制失败'));
  };

  const copyGroupCode = () => {
    if (groupCodeToCopy === undefined) return;
    navigator.clipboard
      .writeText(String(groupCodeToCopy))
      .then(() => toast('已复制群号'))
      .catch(() => toast.danger('复制失败'));
  };

  const copyLink = () => {
    if (!copyableLink) return;
    navigator.clipboard.writeText(copyableLink).catch(() => toast.danger('复制失败'));
  };

  const thumbnail = showImage && (
    <img
      src={card.image}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => setBrokenImage(card.image)}
      className="size-full object-cover"
    />
  );

  const body =
    card.layout === 'compact' ? (
      <span className="flex items-center gap-3 px-3.5 pt-3 pb-2.5">
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="line-clamp-2 wrap-anywhere font-medium text-sm leading-snug">{card.title}</span>
          {card.description && (
            <span className="line-clamp-2 wrap-anywhere text-muted text-xs leading-snug">{card.description}</span>
          )}
        </span>
        {thumbnail && <span className="size-14 shrink-0 overflow-hidden rounded-lg bg-current/10">{thumbnail}</span>}
      </span>
    ) : (
      <span className="block px-3.5 pt-3 pb-2.5">
        <span className="line-clamp-2 wrap-anywhere font-medium text-sm leading-snug">{card.title}</span>
        {card.description && (
          <span className="mt-1 line-clamp-2 wrap-anywhere text-muted text-xs leading-snug">{card.description}</span>
        )}
        {thumbnail && (
          <span className="mt-2 block aspect-[16/10] w-full overflow-hidden rounded-lg bg-current/10">{thumbnail}</span>
        )}
      </span>
    );

  const content = (
    <>
      {body}
      <span className="mx-3.5 block border-separator border-t" />
      <span className="flex items-center gap-1.5 px-3.5 py-2 text-muted text-xs">
        <SourceIcon kind={card.sourceKind} src={card.sourceIcon} />
        <span className="min-w-0 flex-1 truncate">{card.sourceName}</span>
        {clickable &&
          (hasGroupCardAction ? (
            <QrCode
              aria-hidden="true"
              className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70"
            />
          ) : hasGroupInviteAction ? (
            <UserPlus
              aria-hidden="true"
              className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70"
            />
          ) : (
            <ExternalLink
              aria-hidden="true"
              className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70"
            />
          ))}
      </span>
    </>
  );

  const ring = menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : '';
  const base = `group block w-72 max-w-full overflow-hidden whitespace-normal bg-bubble-in text-left text-bubble-in-foreground ${ring} ${className}`;

  const element = hasGroupCardAction ? (
    <button
      type="button"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenGroupCard(card, groupCard);
      }}
      onContextMenu={onContextMenu}
      className={`${base} cursor-pointer outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus`}
    >
      {content}
    </button>
  ) : hasGroupInviteAction ? (
    <button
      type="button"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenGroupInvite(card, groupInvite);
      }}
      onContextMenu={onContextMenu}
      className={`${base} cursor-pointer outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus`}
    >
      {content}
    </button>
  ) : hasLinkAction ? (
    <a
      href={targetUrl}
      draggable={false}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        openLink(targetUrl);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        openLink(targetUrl);
      }}
      onContextMenu={onContextMenu}
      className={`${base} cursor-pointer outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus`}
    >
      {content}
    </a>
  ) : (
    <div onContextMenu={onContextMenu} className={`${base} ring-transition`}>
      {content}
    </div>
  );

  const hasTopMenuSection =
    hasGroupCardAction ||
    hasGroupInviteAction ||
    groupCodeToCopy !== undefined ||
    hasLinkAction ||
    copyableLink !== undefined;

  return (
    <>
      {element}
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="卡片操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'open-group-card' && groupCard) onOpenGroupCard?.(card, groupCard);
            if (key === 'open-group-invite' && groupInvite) onOpenGroupInvite?.(card, groupInvite);
            if (key === 'copy-group-code') copyGroupCode();
            if (key === 'open-link' && targetUrl) openLink?.(targetUrl);
            if (key === 'copy-link') copyLink();
            if (key === 'copy') copyTitle();
            if (key === 'reply') onReply?.();
            if (key === 'forward') onForward?.();
            if (key === 'select') onSelect?.();
            if (key === 'recall') onRecall?.();
            extMenuItems.find((item) => item.key === key)?.run();
          }}
        >
          {hasGroupCardAction && (
            <ContextMenuItem id="open-group-card" icon={<QrCode className="size-3.5" />} label="查看二维码" />
          )}
          {hasGroupInviteAction && (
            <ContextMenuItem id="open-group-invite" icon={<UserPlus className="size-3.5" />} label="查看群邀请" />
          )}
          {groupCodeToCopy !== undefined && (
            <ContextMenuItem id="copy-group-code" icon={<Copy className="size-3.5" />} label="复制群号" />
          )}
          {hasLinkAction &&
            (linkAction?.kind === 'handle' ? (
              <ContextMenuItem
                id="open-link"
                icon={linkAction.icon ?? <ExternalLink className="size-3.5" />}
                label={linkAction.label}
              />
            ) : (
              linkAction?.kind !== 'block' && (
                <ContextMenuItem id="open-link" icon={<ExternalLink className="size-3.5" />} label="打开链接" />
              )
            ))}
          {copyableLink && <ContextMenuItem id="copy-link" icon={<Link2 className="size-3.5" />} label="复制链接" />}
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
