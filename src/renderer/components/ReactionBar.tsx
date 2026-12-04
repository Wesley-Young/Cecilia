import { Button, Popover, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { SmilePlus } from 'lucide-react';
import { type MouseEvent, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable } from 'react-aria-components';

import { faceLabel } from '#core/model/face.ts';
import type { Peer } from '#core/model/peer.ts';
import {
  emojiFromReactionCode,
  type MessageReaction,
  reactionKey,
  reactionTypeEmoji,
  reactionTypeFace,
} from '#core/model/reaction.ts';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { emojiReactionLabel } from '@/lib/emoji-reactions';
import { useMediaQuery } from '@/lib/media';
import { core, errorMessage, queryClient } from '@/lib/rpc';

const numericId = /^\d+$/;
/** Brief delay before fetching uncached APNG assets on pointer sweep. */
const hoverApngDelayMs = 80;
/** Intentional dwell delay before opening the reactor list on hover. */
const hoverUsersDelayMs = 700;
/** Grace period when moving the pointer from a pill into its hover reactor list. */
const hoverCloseDelayMs = 160;
/** Keeps reaction user lists warm briefly while avoiding stale hits after push invalidation. */
const reactionUsersStaleMs = 30_000;

function FaceReactionIcon({ faceId, label, hovered }: { faceId: number; label: string; hovered: boolean }) {
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [animate, setAnimate] = useState(false);
  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    if (!hovered || reducedMotion) {
      setAnimate(false);
      return;
    }
    if (queryClient.getQueryData(core.faces.adv.queryKey({ faceId })) !== undefined) {
      setAnimate(true);
      return;
    }
    timerRef.current = setTimeout(() => setAnimate(true), hoverApngDelayMs);
    return () => clearTimeout(timerRef.current);
  }, [hovered, reducedMotion, faceId]);

  const baseQuery = useQuery(core.faces.base.queryOptions({ faceId }));
  const advQuery = useQuery(core.faces.adv.queryOptions({ faceId }, { enabled: animate }));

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
        className="size-4 shrink-0 object-contain"
      />
    );
  }
  if (baseQuery.isPending) {
    return <span aria-hidden="true" className="size-4 shrink-0 rounded-full bg-current/10" />;
  }
  return <span className="max-w-12 truncate text-[11px]">{label}</span>;
}

function ReactionIcon({ code, type, label, hovered }: { code: string; type: number; label: string; hovered: boolean }) {
  if (type === reactionTypeFace && numericId.test(code)) {
    const faceId = Number(code);
    if (Number.isSafeInteger(faceId)) {
      return <FaceReactionIcon faceId={faceId} label={label} hovered={hovered} />;
    }
  }
  if (type === reactionTypeEmoji) {
    const emoji = emojiFromReactionCode(code);
    if (emoji) {
      return (
        <span aria-hidden="true" className="text-[14px] leading-none">
          {emoji}
        </span>
      );
    }
  }
  return <span className="font-mono text-[11px]">#{code}</span>;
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
  onPin?: () => void;
}) {
  const usersQuery = useQuery({
    ...core.messages.reactionUsers.queryOptions({
      peer: { scene: peer.scene, uin: peer.uin },
      seq,
      code: reaction.code,
      type: reaction.type,
    }),
    staleTime: reactionUsersStaleMs,
  });

  return (
    <div className="max-h-56 overflow-y-auto p-1.5">
      {usersQuery.isPending ? (
        <div className="flex h-12 items-center justify-center">
          <Spinner size="sm" aria-label="正在加载回应成员" />
        </div>
      ) : usersQuery.isError ? (
        <div className="flex flex-col items-center justify-center gap-1.5 px-2 py-2.5 text-center">
          <p className="text-muted text-xs">{errorMessage(usersQuery.error)}</p>
          <Button variant="ghost" size="sm" onPress={() => void usersQuery.refetch()}>
            重试
          </Button>
        </div>
      ) : usersQuery.data.length === 0 ? (
        <p className="py-3 text-center text-muted text-xs">暂无成员回应</p>
      ) : (
        <ul className="space-y-0.5">
          {usersQuery.data.map((user) => {
            const name = resolveSenderName?.(user.uin) || user.nickname || String(user.uin);
            return (
              <li key={user.uin} onPointerDown={onPin}>
                <PersonButton
                  chat={peer}
                  uin={user.uin}
                  name={name}
                  placement="right top"
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors hover:bg-default"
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
}: {
  peer: Peer;
  seq: number | null;
  reaction: MessageReaction;
  label: string;
  canReact: boolean;
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  onToggle: (code: string, type: number, isAdd: boolean) => void;
}) {
  const pillRef = useRef<HTMLButtonElement>(null);
  const [hovered, setHovered] = useState(false);
  const [usersMode, setUsersMode] = useState<'hover' | 'pinned' | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(openTimerRef.current);
      clearTimeout(closeTimerRef.current);
    },
    [],
  );

  const cancelTimers = () => {
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = undefined;
  };

  const scheduleHoverOpen = () => {
    if (!canReact || seq === null) return;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = undefined;
    if (usersMode !== null) return;
    openTimerRef.current = setTimeout(() => {
      setUsersMode((current) => current ?? 'hover');
    }, hoverUsersDelayMs);
  };

  const scheduleHoverClose = () => {
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    closeTimerRef.current = setTimeout(() => {
      setUsersMode((current) => (current === 'hover' ? null : current));
    }, hoverCloseDelayMs);
  };

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    if (!canReact) return;
    onToggle(reaction.code, reaction.type, !reaction.isAdded);
  };

  const handleContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    if (seq === null || !canReact) return;
    event.preventDefault();
    event.stopPropagation();
    cancelTimers();
    setUsersMode('pinned');
  };

  return (
    <>
      <button
        ref={pillRef}
        type="button"
        disabled={!canReact}
        aria-pressed={reaction.isAdded}
        aria-label={`${label}，${reaction.count} 人回应`}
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
        className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs leading-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
          canReact ? 'cursor-pointer' : 'cursor-default opacity-80'
        } ${
          reaction.isAdded
            ? 'bg-accent/15 text-accent ring-1 ring-inset ring-accent/35 hover:bg-accent/22'
            : 'bg-default/65 text-foreground ring-1 ring-inset ring-separator hover:bg-default'
        }`}
      >
        <ReactionIcon code={reaction.code} type={reaction.type} label={label} hovered={hovered} />
        <span className="font-medium tabular-nums">{reaction.count}</span>
      </button>

      {seq !== null && usersMode !== null && (
        <Popover
          isOpen
          onOpenChange={(open) => {
            if (!open) setUsersMode(null);
          }}
        >
          <Pressable>
            <span tabIndex={-1} aria-hidden="true" className="hidden" />
          </Pressable>
          <Popover.Content
            triggerRef={pillRef}
            isNonModal={usersMode === 'hover'}
            placement="top"
            offset={6}
            className="app-no-drag w-56 rounded-xl"
          >
            {usersMode === 'pinned' ? (
              <Popover.Dialog aria-label={`${label} 回应成员`} className="p-0 text-sm">
                <ReactionUsersContent peer={peer} seq={seq} reaction={reaction} resolveSenderName={resolveSenderName} />
              </Popover.Dialog>
            ) : (
              <div
                onMouseEnter={() => {
                  clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = undefined;
                }}
                onMouseLeave={scheduleHoverClose}
                className="text-sm"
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
            )}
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
  pickerOpen: boolean;
  addButtonRef: RefObject<HTMLButtonElement | null>;
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  onToggle: (code: string, type: number, isAdd: boolean) => void;
  onOpenPicker: () => void;
}

/**
 * Row of reaction pills below a group message bubble. The add-reaction button only fades in on row hover (or while
 * the picker is open), placed on the inward side so pills stay flush with the bubble edge without shifting.
 */
export default function ReactionBar({
  peer,
  seq,
  reactions,
  outgoing,
  canReact,
  pickerOpen,
  addButtonRef,
  resolveSenderName,
  onToggle,
  onOpenPicker,
}: Props) {
  const hasFaceReaction = reactions.some((item) => item.type === reactionTypeFace);
  const catalogQuery = useQuery(core.faces.catalog.queryOptions(undefined, { enabled: hasFaceReaction }));
  const faceNames = useMemo(
    () => new Map((catalogQuery.data ?? []).map((detail) => [detail.qSid, faceLabel(detail)] as const)),
    [catalogQuery.data],
  );

  const labelOf = (reaction: MessageReaction): string => {
    if (reaction.type === reactionTypeFace) return faceNames.get(reaction.code) ?? `表情 ${reaction.code}`;
    if (reaction.type === reactionTypeEmoji) {
      return emojiReactionLabel(reaction.code) ?? emojiFromReactionCode(reaction.code) ?? reaction.code;
    }
    return `表情 #${reaction.code}`;
  };

  const addButton = canReact && (
    <button
      ref={addButtonRef}
      type="button"
      aria-label="添加表情回应"
      title="添加表情回应"
      onClick={(event) => {
        event.stopPropagation();
        onOpenPicker();
      }}
      className={`inline-flex size-6 cursor-pointer items-center justify-center rounded-full bg-surface/90 text-muted ring-1 ring-inset ring-separator outline-none transition-opacity hover:bg-default hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus ${
        pickerOpen
          ? 'opacity-100'
          : 'pointer-events-none opacity-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100'
      }`}
    >
      <SmilePlus className="size-3.5" />
    </button>
  );

  return (
    <div className={`mt-0.5 mb-1 flex flex-wrap items-center gap-1 ${outgoing ? 'justify-end' : 'justify-start'}`}>
      {outgoing && addButton}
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
        />
      ))}
      {!outgoing && addButton}
    </div>
  );
}
