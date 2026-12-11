import { Button, Popover, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Ellipsis, SmilePlus } from 'lucide-react';
import {
  createContext,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Pressable } from 'react-aria-components';

import { faceLabel, isOnDemandFaceId } from '#core/model/face.ts';
import type { Peer } from '#core/model/peer.ts';
import {
  emojiFromReactionCode,
  isEmojiReactionCode,
  type MessageReaction,
  reactionKey,
  reactionTypeEmoji,
  reactionTypeFace,
} from '#core/model/reaction.ts';
import { toNormalFaceItems } from '@/components/FacePicker';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import {
  defaultQuickReactions,
  emojiReactionLabel,
  type RecentReaction,
  useRecentReactions,
} from '@/lib/emoji-reactions';
import { faceAdvInput, faceBaseInput, useFaceDetail } from '@/lib/faces';
import { useMediaQuery } from '@/lib/media';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';

const numericId = /^\d+$/;
/** Brief delay before fetching uncached APNG assets on pointer sweep. */
const hoverApngDelayMs = 80;
/** Delay before hover prefetches reactor users, so sweeping across pills makes no requests. */
const hoverPrefetchDelayMs = 60;
/** Intentional dwell delay before opening the reactor list on hover. */
const hoverUsersDelayMs = 280;
/** Max time opening waits for an in-flight reactor fetch before showing the spinner fallback. */
const openWaitLimitMs = 180;
/** Grace period when moving the pointer from a pill into its hover reactor list. */
const hoverCloseDelayMs = 160;
/** Keeps reaction user lists warm briefly while avoiding stale hits after push invalidation. */
const reactionUsersStaleMs = 30_000;
/** Number of quick-pick reactions shown in the capsule above a group message's context menu. */
const quickMenuCount = 6;
/** Max avatars shown directly in a pill without a count when all reactors are known. */
const maxPillAvatarsExact = 3;
/** Max avatars shown alongside the total count when more reactors exist or some are unknown. */
const maxPillAvatarsWithCount = 2;

function reactionUsersQueryOptions(peer: Peer, seq: number, reaction: Pick<MessageReaction, 'code' | 'type'>) {
  return core.messages.reactionUsers.queryOptions(
    {
      peer: { scene: peer.scene, uin: peer.uin },
      seq,
      code: reaction.code,
      type: reaction.type,
    },
    { staleTime: reactionUsersStaleMs },
  );
}

export interface ReactionMenuPosition {
  x: number;
  y: number;
}

/** Context supplied by `MessageBubble` so any message `ContextMenu` shows the quick-reaction capsule above it. */
export interface MessageReactionMenu {
  addedKeys: ReadonlySet<string>;
  onReact: (code: string, type: number) => void;
  onOpenMore: (at: ReactionMenuPosition) => void;
}

export const MessageReactionMenuContext = createContext<MessageReactionMenu | undefined>(undefined);

/** Quick-reaction menu actions for the enclosing group message, or undefined outside reactable group messages. */
export const useMessageReactionMenu = () => useContext(MessageReactionMenuContext);

function FaceReactionIcon({
  faceId,
  label,
  hovered,
  sizeClass = 'size-4',
}: {
  faceId: number;
  label: string;
  hovered: boolean;
  sizeClass?: string;
}) {
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [animate, setAnimate] = useState(false);
  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const { detail, isPending: detailPending } = useFaceDetail(faceId);
  const qSid = detail?.qSid ?? '';
  const advUrl = detail?.advUrl ?? '';

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    if (!hovered || reducedMotion) {
      setAnimate(false);
      return;
    }
    if (advUrl && queryClient.getQueryData(shell.media.faceAdv.queryKey({ qSid, url: advUrl })) !== undefined) {
      setAnimate(true);
      return;
    }
    timerRef.current = setTimeout(() => setAnimate(true), hoverApngDelayMs);
    return () => clearTimeout(timerRef.current);
  }, [hovered, reducedMotion, qSid, advUrl]);

  const baseQuery = useQuery(
    shell.media.faceBase.queryOptions(faceBaseInput(detail), { enabled: Boolean(detail?.baseUrl) }),
  );
  const advQuery = useQuery(
    shell.media.faceAdv.queryOptions(faceAdvInput(detail), { enabled: animate && Boolean(advUrl) }),
  );

  const isBroken = (src: string | null | undefined): src is string =>
    typeof src === 'string' && brokenSrcs.includes(src);
  const markBroken = (src: string) => {
    setBrokenSrcs((previous) => (previous.includes(src) ? previous : [...previous, src]));
  };

  const basePng = baseQuery.data?.png ?? null;
  const baseLargePng = baseQuery.data?.largePng ?? null;
  const advApng = animate ? (advQuery.data?.apng ?? null) : null;
  // Render APNG while hovered (unless reduced motion is set), otherwise keep the lightweight static PNG.
  const candidates = animate ? [advApng, basePng, baseLargePng] : [basePng, baseLargePng];
  const src = candidates.find((candidate): candidate is string => Boolean(candidate) && !isBroken(candidate)) ?? null;

  if (src) {
    return (
      <img
        src={src}
        alt=""
        draggable={false}
        decoding="async"
        onError={() => markBroken(src)}
        className={`${sizeClass} shrink-0 object-contain`}
      />
    );
  }
  if (detailPending || (Boolean(detail?.baseUrl) && baseQuery.isPending)) {
    return <span aria-hidden="true" className={`${sizeClass} shrink-0 rounded-full bg-current/10`} />;
  }
  return <span className="max-w-12 truncate text-[11px]">{label}</span>;
}

function ReactionIcon({
  code,
  type,
  label,
  hovered,
  size = 'sm',
}: {
  code: string;
  type: number;
  label: string;
  hovered: boolean;
  size?: 'sm' | 'md';
}) {
  if (type === reactionTypeFace && numericId.test(code)) {
    const faceId = Number(code);
    if (Number.isSafeInteger(faceId)) {
      return (
        <FaceReactionIcon
          faceId={faceId}
          label={label}
          hovered={hovered}
          sizeClass={size === 'md' ? 'size-5' : 'size-4'}
        />
      );
    }
  }
  if (type === reactionTypeEmoji) {
    const emoji = emojiFromReactionCode(code);
    if (emoji) {
      return (
        <span aria-hidden="true" className={size === 'md' ? 'text-[17px] leading-none' : 'text-[14px] leading-none'}>
          {emoji}
        </span>
      );
    }
  }
  return <span className="font-mono text-[11px]">#{code}</span>;
}

function QuickReactionButton({
  item,
  label,
  added,
  onPick,
}: {
  item: RecentReaction;
  label: string;
  added: boolean;
  onPick: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const rawFaceId = item.type === reactionTypeFace && numericId.test(item.code) ? Number(item.code) : null;
  const resolvedFaceId = rawFaceId !== null && Number.isSafeInteger(rawFaceId) ? rawFaceId : null;
  const { detail: faceDetail } = useFaceDetail(resolvedFaceId);
  const resolvedLabel = faceDetail ? faceLabel(faceDetail) : label;
  return (
    <button
      type="button"
      title={resolvedLabel}
      aria-label={resolvedLabel}
      aria-pressed={added}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={(event) => {
        event.stopPropagation();
        onPick();
      }}
      className={`inline-flex size-7 cursor-pointer items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
        added ? 'bg-accent-soft ring-1 ring-inset ring-accent/35 hover:bg-accent-soft-hover' : 'hover:bg-default-hover'
      }`}
    >
      <ReactionIcon code={item.code} type={item.type} label={resolvedLabel} hovered={hovered} size="md" />
    </button>
  );
}

/**
 * Floating long capsule rendered above a group message's right-click menu: shows the user's 6 most recent reactions
 * (backfilled in order from `defaultQuickReactions` when fewer than 6) plus a button to open the full picker.
 */
export function QuickReactionStrip({
  menu,
  at,
  onClose,
}: {
  menu: MessageReactionMenu;
  at: ReactionMenuPosition;
  onClose: () => void;
}) {
  const recent = useRecentReactions();
  const catalogQuery = useQuery(core.faces.catalog.queryOptions());
  const faceItems = useMemo(() => toNormalFaceItems(catalogQuery.data ?? []), [catalogQuery.data]);
  const faceById = useMemo(() => new Map(faceItems.map((item) => [item.faceId, item] as const)), [faceItems]);

  const items = useMemo(() => {
    const result: RecentReaction[] = [];
    const seen = new Set<string>();
    const push = (candidate: RecentReaction) => {
      if (result.length >= quickMenuCount) return;
      const key = reactionKey(candidate.code, candidate.type);
      if (seen.has(key)) return;
      if (candidate.type === reactionTypeFace) {
        const id = Number(candidate.code);
        if (!Number.isInteger(id) || (faceItems.length > 0 && !faceById.has(id) && !isOnDemandFaceId(id))) return;
      } else if (candidate.type === reactionTypeEmoji) {
        if (!isEmojiReactionCode(candidate.code)) return;
      } else {
        return;
      }
      seen.add(key);
      result.push(candidate);
    };
    for (const entry of recent) push(entry);
    for (const entry of defaultQuickReactions) push(entry);
    return result;
  }, [recent, faceItems.length, faceById]);

  const labelOf = (item: RecentReaction): string => {
    if (item.type === reactionTypeFace) {
      const id = Number(item.code);
      return faceById.get(id)?.label ?? `表情 ${item.code}`;
    }
    if (item.type === reactionTypeEmoji) {
      return emojiReactionLabel(item.code) ?? emojiFromReactionCode(item.code) ?? item.code;
    }
    return `表情 #${item.code}`;
  };

  return (
    <div
      role="toolbar"
      aria-label="快捷表情回应"
      className="flex items-center gap-0.5 rounded-full bg-overlay px-1.5 py-1 shadow-overlay"
    >
      {items.map((item) => {
        const key = reactionKey(item.code, item.type);
        return (
          <QuickReactionButton
            key={key}
            item={item}
            label={labelOf(item)}
            added={menu.addedKeys.has(key)}
            onPick={() => {
              onClose();
              menu.onReact(item.code, item.type);
            }}
          />
        );
      })}
      <button
        type="button"
        aria-label="更多表情回应"
        title="更多表情"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
          menu.onOpenMore(at);
        }}
        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Ellipsis className="size-4" />
      </button>
    </div>
  );
}

function ReactionUsersContent({
  peer,
  seq,
  reaction,
  resolveSenderName,
  onPin,
}: {
  peer: Peer;
  seq: number;
  reaction: MessageReaction;
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  onPin: () => void;
}) {
  const usersQuery = useQuery(reactionUsersQueryOptions(peer, seq, reaction));
  const exactFallback =
    usersQuery.isPending && reaction.sampleUins.length === reaction.count && reaction.sampleUins.length > 0
      ? reaction.sampleUins.map((uin) => ({ uin, nickname: resolveSenderName?.(uin) || String(uin) }))
      : undefined;
  const displayUsers = usersQuery.data ?? exactFallback;

  return (
    <div className="max-h-56 overflow-y-auto p-1.5">
      {displayUsers === undefined && usersQuery.isPending ? (
        <div className="flex h-12 items-center justify-center">
          <Spinner size="sm" aria-label="正在加载回应成员" />
        </div>
      ) : displayUsers === undefined && usersQuery.isError ? (
        <div className="flex flex-col items-center justify-center gap-2 px-2 py-2.5 text-center">
          <p className="text-danger text-xs">{errorMessage(usersQuery.error)}</p>
          <Button
            variant="secondary"
            size="sm"
            onPress={() => void usersQuery.refetch()}
            isPending={usersQuery.isFetching}
          >
            重试
          </Button>
        </div>
      ) : !displayUsers || displayUsers.length === 0 ? (
        <p className="py-3 text-center text-muted text-xs">暂无成员回应</p>
      ) : (
        <ul className="space-y-0.5">
          {displayUsers.map((user) => {
            const name = resolveSenderName?.(user.uin) || user.nickname || String(user.uin);
            return (
              <li
                key={user.uin}
                onPointerDownCapture={onPin}
                onContextMenuCapture={onPin}
                onKeyDownCapture={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') onPin();
                }}
              >
                <PersonButton
                  chat={peer}
                  uin={user.uin}
                  name={name}
                  placement="right top"
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors hover:bg-default-hover"
                >
                  <PeerAvatar peer={{ scene: 'friend', uin: user.uin }} name={name} size="xs" />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{name}</span>
                </PersonButton>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ReactionPill({
  peer,
  seq,
  reaction,
  label,
  canReact,
  resolveSenderName,
  onToggle,
  isNew,
}: {
  peer: Peer;
  seq: number | null;
  reaction: MessageReaction;
  label: string;
  canReact: boolean;
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  onToggle: (code: string, type: number, isAdd: boolean) => void;
  /** Whether the reaction arrived after the bar mounted, so the pill pops in rather than just being there. */
  isNew: boolean;
}) {
  const pillRef = useRef<HTMLButtonElement>(null);
  // Someone else joining in bumps the pill without remounting it, which would drop its hover and popover state.
  const previousCount = useRef(reaction.count);
  useLayoutEffect(() => {
    const grew = reaction.count > previousCount.current;
    previousCount.current = reaction.count;
    if (!grew || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    pillRef.current?.animate([{ scale: 0.85 }, { scale: 1 }], {
      duration: 260,
      easing: 'cubic-bezier(0.3, 1.5, 0.6, 1)',
    });
  }, [reaction.count]);
  const [hovered, setHovered] = useState(false);
  const [usersMode, setUsersMode] = useState<'hover' | 'pinned' | null>(null);
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const openTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pendingOpenRef = useRef<{ mode: 'hover' | 'pinned'; cancel: () => void } | undefined>(undefined);

  const exactKnown = reaction.count <= maxPillAvatarsExact && reaction.sampleUins.length === reaction.count;
  const previewUins = exactKnown ? reaction.sampleUins : reaction.sampleUins.slice(0, maxPillAvatarsWithCount);
  const showCount = !exactKnown;

  const scene = peer.scene;
  const peerUin = peer.uin;
  const reactionCode = reaction.code;
  const reactionType = reaction.type;
  const usersQueryOptions = useMemo(
    () =>
      seq === null
        ? undefined
        : reactionUsersQueryOptions({ scene, uin: peerUin }, seq, { code: reactionCode, type: reactionType }),
    [scene, peerUin, seq, reactionCode, reactionType],
  );

  const isUsersReady = useCallback(() => {
    if (!usersQueryOptions) return false;
    const state = queryClient.getQueryState(usersQueryOptions.queryKey);
    return state !== undefined && state.data !== undefined && !state.isInvalidated;
  }, [usersQueryOptions]);

  const isUsersFresh = useCallback(() => {
    if (!usersQueryOptions) return false;
    const state = queryClient.getQueryState(usersQueryOptions.queryKey);
    if (!state || state.data === undefined || state.isInvalidated) return false;
    return Date.now() - state.dataUpdatedAt < reactionUsersStaleMs;
  }, [usersQueryOptions]);

  const prefetchUsers = useCallback((): Promise<void> => {
    if (!usersQueryOptions) return Promise.resolve();
    return queryClient.prefetchQuery(usersQueryOptions).catch(() => undefined);
  }, [usersQueryOptions]);

  const cancelPrefetch = useCallback(() => {
    clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = undefined;
  }, []);

  const cancelPendingOpen = useCallback(() => {
    pendingOpenRef.current?.cancel();
    pendingOpenRef.current = undefined;
  }, []);

  const cancelTimers = useCallback(() => {
    cancelPrefetch();
    cancelPendingOpen();
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = undefined;
  }, [cancelPrefetch, cancelPendingOpen]);

  const targetRef = useRef({ usersQueryOptions, canReact });
  useEffect(() => {
    if (targetRef.current.usersQueryOptions !== usersQueryOptions || targetRef.current.canReact !== canReact) {
      targetRef.current = { usersQueryOptions, canReact };
      cancelTimers();
    }
  }, [usersQueryOptions, canReact, cancelTimers]);

  useEffect(() => cancelTimers, [cancelTimers]);

  const openUsers = useCallback(
    (mode: 'hover' | 'pinned') => {
      if (!canReact || !usersQueryOptions) return;
      cancelPrefetch();
      if (isUsersReady() || exactKnown) {
        cancelPendingOpen();
        // Refresh stale or uncached authoritative list in the background without delaying the popover.
        if (!isUsersFresh()) void prefetchUsers();
        setUsersMode((current) => (mode === 'pinned' ? 'pinned' : (current ?? 'hover')));
        return;
      }
      if (pendingOpenRef.current) {
        if (mode === 'pinned') pendingOpenRef.current.mode = 'pinned';
        return;
      }

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        clearTimeout(timer);
        timer = undefined;
        document.removeEventListener('pointerdown', onOutsidePointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
        if (pendingOpenRef.current === pending) pendingOpenRef.current = undefined;
      };

      const cancel = () => {
        if (settled) return;
        settled = true;
        cleanup();
      };

      const pending = { mode, cancel };

      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const finalMode = pending.mode;
        setUsersMode((current) => (finalMode === 'pinned' ? 'pinned' : (current ?? 'hover')));
      };

      const onOutsidePointerDown = (event: PointerEvent) => {
        if (event.target instanceof Node && pillRef.current?.contains(event.target)) return;
        cancel();
      };

      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') cancel();
      };

      pendingOpenRef.current = pending;
      document.addEventListener('pointerdown', onOutsidePointerDown, true);
      document.addEventListener('keydown', onKeyDown, true);
      timer = setTimeout(finish, openWaitLimitMs);
      void prefetchUsers().finally(finish);
    },
    [
      canReact,
      usersQueryOptions,
      exactKnown,
      cancelPrefetch,
      cancelPendingOpen,
      isUsersReady,
      isUsersFresh,
      prefetchUsers,
    ],
  );

  const scheduleHoverOpen = () => {
    if (!canReact || seq === null) return;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = undefined;
    if (usersMode !== null) return;
    if (!isUsersFresh() && prefetchTimerRef.current === undefined) {
      prefetchTimerRef.current = setTimeout(() => {
        prefetchTimerRef.current = undefined;
        void prefetchUsers();
      }, hoverPrefetchDelayMs);
    }
    if (openTimerRef.current === undefined && !pendingOpenRef.current) {
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = undefined;
        openUsers('hover');
      }, hoverUsersDelayMs);
    }
  };

  const scheduleHoverClose = () => {
    cancelPrefetch();
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    if (pendingOpenRef.current?.mode === 'hover') cancelPendingOpen();
    closeTimerRef.current = setTimeout(() => {
      setUsersMode((current) => (current === 'hover' ? null : current));
    }, hoverCloseDelayMs);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canReact || seq === null) return;
    // Right-click (or Ctrl+click on macOS) opens the pinned reactor list; start fetching on press.
    if (event.button === 2 || (event.button === 0 && event.ctrlKey)) {
      cancelPrefetch();
      void prefetchUsers();
    }
  };

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    cancelPrefetch();
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    cancelPendingOpen();
    if (!canReact) return;
    onToggle(reaction.code, reaction.type, !reaction.isAdded);
  };

  const handleContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    if (seq === null || !canReact) return;
    event.preventDefault();
    event.stopPropagation();
    cancelPrefetch();
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = undefined;
    if (usersMode !== null) {
      setUsersMode('pinned');
      return;
    }
    openUsers('pinned');
  };

  const rawFaceId = reaction.type === reactionTypeFace && numericId.test(reaction.code) ? Number(reaction.code) : null;
  const resolvedFaceId = rawFaceId !== null && Number.isSafeInteger(rawFaceId) ? rawFaceId : null;
  const { detail: faceDetail } = useFaceDetail(resolvedFaceId);
  const resolvedLabel = faceDetail ? faceLabel(faceDetail) : label;

  const knownNames = reaction.sampleUins.map((uin) => resolveSenderName?.(uin) || String(uin));
  const ariaLabel = exactKnown
    ? `${resolvedLabel}，${knownNames.join('、')} 回应`
    : knownNames.length > 0
      ? `${resolvedLabel}，${knownNames.join('、')} 等 ${reaction.count} 人回应`
      : `${resolvedLabel}，${reaction.count} 人回应`;
  const pillPadding = previewUins.length === 0 ? 'px-2' : showCount ? 'pl-1.5 pr-2' : 'pl-1.5 pr-1';

  return (
    <>
      <button
        ref={pillRef}
        type="button"
        disabled={!canReact}
        aria-pressed={reaction.isAdded}
        aria-label={ariaLabel}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        onMouseEnter={() => {
          setHovered(true);
          scheduleHoverOpen();
        }}
        onMouseLeave={() => {
          setHovered(false);
          scheduleHoverClose();
        }}
        className={`inline-flex h-6 items-center gap-1 rounded-full text-xs leading-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${pillPadding} ${
          isNew ? 'motion-safe:animate-pop' : ''
        } ${canReact ? 'cursor-pointer' : 'cursor-default opacity-80'} ${
          reaction.isAdded
            ? 'bg-accent-soft text-accent-soft-foreground ring-1 ring-inset ring-accent/35 hover:bg-accent-soft-hover'
            : 'bg-default/65 text-foreground ring-1 ring-inset ring-separator hover:bg-default-hover'
        }`}
      >
        <ReactionIcon code={reaction.code} type={reaction.type} label={resolvedLabel} hovered={hovered} />
        {previewUins.length > 0 && (
          <span aria-hidden="true" className="flex items-center -space-x-1">
            {previewUins.map((uin) => (
              <PeerAvatar
                key={uin}
                peer={{ scene: 'friend', uin }}
                name={resolveSenderName?.(uin) || String(uin)}
                size="2xs"
                className="ring-1 ring-background"
              />
            ))}
          </span>
        )}
        {showCount && <span className="font-medium tabular-nums">{reaction.count}</span>}
      </button>

      {seq !== null && usersMode !== null && (
        <Popover
          isOpen
          onOpenChange={(open) => {
            if (!open) {
              cancelTimers();
              setUsersMode(null);
            }
          }}
        >
          <Pressable>
            <span tabIndex={-1} aria-hidden="true" className="hidden" />
          </Pressable>
          <Popover.Content
            triggerRef={pillRef}
            isNonModal={usersMode === 'hover'}
            shouldCloseOnInteractOutside={(element) =>
              !element.closest(
                '[data-slot="popover-dialog"], [role="dialog"], [role="menu"], .popover, .dropdown__popover',
              )
            }
            placement="top"
            offset={6}
            className="app-no-drag w-56 rounded-xl"
          >
            {/* Keep one stable subtree across hover -> pinned promotion so nested PersonButton cards never unmount mid-click. */}
            <div
              role="dialog"
              aria-label={`${resolvedLabel} 回应成员`}
              onMouseEnter={() => {
                clearTimeout(closeTimerRef.current);
                closeTimerRef.current = undefined;
              }}
              onMouseLeave={scheduleHoverClose}
              className="text-sm outline-none"
            >
              <ReactionUsersContent
                peer={peer}
                seq={seq}
                reaction={reaction}
                resolveSenderName={resolveSenderName}
                onPin={() => {
                  cancelTimers();
                  setUsersMode('pinned');
                }}
              />
            </div>
          </Popover.Content>
        </Popover>
      )}
    </>
  );
}

interface Props {
  peer: Peer;
  seq: number | null;
  reactions: readonly MessageReaction[];
  outgoing: boolean;
  canReact: boolean;
  addButtonRef: RefObject<HTMLButtonElement | null>;
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  onToggle: (code: string, type: number, isAdd: boolean) => void;
  onOpenPicker: () => void;
  className?: string;
}

/** Row of reaction pills below a group message bubble, with a permanent trailing button to add another reaction. */
export default function ReactionBar({
  peer,
  seq,
  reactions,
  outgoing,
  canReact,
  addButtonRef,
  resolveSenderName,
  onToggle,
  onOpenPicker,
  className = '',
}: Props) {
  const labelOf = (reaction: MessageReaction): string => {
    if (reaction.type === reactionTypeFace) return `表情 ${reaction.code}`;
    if (reaction.type === reactionTypeEmoji) {
      return emojiReactionLabel(reaction.code) ?? emojiFromReactionCode(reaction.code) ?? reaction.code;
    }
    return `表情 #${reaction.code}`;
  };
  // Pills already there when the message comes into view stay put; only ones added afterwards pop in.
  const [initialKeys] = useState(() => new Set(reactions.map((reaction) => reactionKey(reaction.code, reaction.type))));

  return (
    <div
      className={`mt-1.5 flex flex-wrap items-center gap-1 ${outgoing ? 'justify-end' : 'justify-start'} ${className}`}
    >
      {reactions.map((reaction) => (
        <ReactionPill
          key={reactionKey(reaction.code, reaction.type)}
          peer={peer}
          seq={seq}
          reaction={reaction}
          label={labelOf(reaction)}
          canReact={canReact}
          resolveSenderName={resolveSenderName}
          onToggle={onToggle}
          isNew={!initialKeys.has(reactionKey(reaction.code, reaction.type))}
        />
      ))}
      {canReact && (
        <button
          ref={addButtonRef}
          type="button"
          aria-label="添加表情回应"
          title="添加表情回应"
          onClick={(event) => {
            event.stopPropagation();
            onOpenPicker();
          }}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full bg-default/55 text-muted ring-1 ring-inset ring-separator outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
        >
          <SmilePlus className="size-3.5" />
        </button>
      )}
    </div>
  );
}
