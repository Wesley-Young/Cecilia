import type { Segment } from '@acidify/cecilia-core/model/segment';
import { Dropdown, Separator, Spinner, toast } from '@heroui/react';
import { Forward, ListChecks, Pause, Play, Quote, Undo2 } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useRef, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useHasMessageMenuHeader } from '@/lib/extensions/message-context';
import { voiceDuration } from '@/lib/format';
import { errorMessage } from '@/lib/rpc';
import { seekVoicePlayback, toggleVoicePlayback, useVoicePlayback } from '@/lib/voice-player';

export type RecordSegment = Extract<Segment, { type: 'record' }>;

/** Width scales from half max at 1s to full max at 10s+, keeping short voices compact and long ones bounded. */
const maxBubbleWidth = 208;
const minBubbleWidth = maxBubbleWidth / 2;
const maxDurationScale = 10;
const keyboardSeekStepSeconds = 2;

function bubbleWidth(duration: number): number {
  const clamped = Math.min(maxDurationScale, Math.max(1, duration || 1));
  const ratio = (clamped - 1) / (maxDurationScale - 1);
  return Math.round(minBubbleWidth + (maxBubbleWidth - minBubbleWidth) * ratio);
}

function clampRatio(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Renders a voice (`record`) message with a play/pause button, a scrubbable progress bar, and a monospace-aligned
 * time readout. Standalone voice messages take the bubble surface directly; embedded ones (e.g. below a reply quote)
 * sit cleanly inside `ContentBubble`.
 */
export function VoiceMessage({
  segment,
  playbackId,
  outgoing = false,
  embedded = false,
  onReply,
  onForward,
  onSelect,
  onRecall,
  className = '',
}: {
  segment: RecordSegment;
  /** Stable id distinguishing this bubble from other messages sharing the same `fileId`. */
  playbackId: string;
  outgoing?: boolean;
  /** True when rendered inside an existing `ContentBubble` alongside a reply quote or other segments. */
  embedded?: boolean;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  className?: string;
}) {
  const playback = useVoicePlayback();
  const hasMenuHeader = useHasMessageMenuHeader();
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const isActive = playback.activeId === playbackId;
  const status = isActive ? playback.status : 'idle';
  const loading = status === 'loading';
  const playing = status === 'playing';
  const paused = status === 'paused';

  const totalDuration = isActive && playback.duration > 0 ? playback.duration : segment.duration;
  const liveRatio = isActive && totalDuration > 0 ? clampRatio(playback.currentTime / totalDuration) : 0;
  const activeDragRatio = playing ? dragRatio : null;
  const progressRatio = activeDragRatio ?? liveRatio;

  const displayedSeconds =
    activeDragRatio !== null
      ? totalDuration > 0
        ? activeDragRatio * totalDuration
        : 0
      : playing || paused
        ? playback.currentTime
        : totalDuration;
  const timeLabel = totalDuration > 0 || playing || paused ? voiceDuration(displayedSeconds) : '--:--';

  const handleToggle = () => {
    void toggleVoicePlayback(playbackId, segment.fileId, segment.duration).catch((error) => {
      toast.danger(errorMessage(error));
    });
  };

  const ratioFromPointer = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return clampRatio((clientX - rect.left) / rect.width);
  };

  const onTrackPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!playing || event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragRatio(ratioFromPointer(event.clientX));
  };

  const onTrackPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!playing || dragRatio === null) return;
    setDragRatio(ratioFromPointer(event.clientX));
  };

  const onTrackPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRatio === null) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const finalRatio = ratioFromPointer(event.clientX);
    setDragRatio(null);
    if (playing) seekVoicePlayback(playbackId, finalRatio);
  };

  const onTrackPointerCancel = () => {
    if (dragRatio !== null) setDragRatio(null);
  };

  const onSliderKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!playing) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      handleToggle();
      return;
    }
    if (totalDuration <= 0) return;
    const step = keyboardSeekStepSeconds / totalDuration;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      seekVoicePlayback(playbackId, clampRatio(liveRatio - step));
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      seekVoicePlayback(playbackId, clampRatio(liveRatio + step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      seekVoicePlayback(playbackId, 0);
    } else if (event.key === 'End') {
      event.preventDefault();
      seekVoicePlayback(playbackId, 1);
    }
  };

  const hasItems = Boolean(onReply || onForward || onSelect || onRecall);
  const hasMenu = !embedded && (hasItems || hasMenuHeader);
  const onContextMenu = hasMenu
    ? (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        setMenuAt({ x: event.clientX, y: event.clientY });
      }
    : undefined;

  const buttonActionLabel = loading
    ? '正在加载语音'
    : playing
      ? `暂停语音，当前 ${timeLabel}`
      : totalDuration > 0
        ? `播放语音，时长 ${voiceDuration(totalDuration)}`
        : '播放语音';

  const progressPercent = `${progressRatio * 100}%`;
  const buttonTone = outgoing
    ? playing
      ? 'bg-current/18 hover:bg-current/28'
      : 'bg-current/18 group-hover/voice:bg-current/28'
    : playing
      ? 'bg-current/10 hover:bg-current/18'
      : 'bg-current/10 group-hover/voice:bg-current/18';

  const body = (
    <div
      onClick={playing ? undefined : handleToggle}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={onContextMenu}
      style={{ width: bubbleWidth(segment.duration) }}
      className={`group/voice flex max-w-full items-center gap-1.5 select-none ${playing ? '' : 'cursor-pointer'} ${
        embedded
          ? 'my-0.5 py-0.5'
          : `py-2 pr-2.5 pl-2 ${hasMenu && menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : ''}`
      } ${className}`}
    >
      <button
        type="button"
        aria-label={buttonActionLabel}
        aria-busy={loading}
        onClick={(event) => {
          event.stopPropagation();
          handleToggle();
        }}
        className={`flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus ${buttonTone}`}
      >
        {loading ? (
          <Spinner size="sm" color="current" />
        ) : playing ? (
          <Pause className="size-3.5 fill-current" />
        ) : (
          <Play className="size-3.5 translate-x-[1px] fill-current" />
        )}
      </button>

      {playing ? (
        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="语音播放进度"
          aria-valuemin={0}
          aria-valuemax={Math.max(1, Math.round(totalDuration))}
          aria-valuenow={Math.round(displayedSeconds)}
          aria-valuetext={timeLabel}
          onPointerDown={onTrackPointerDown}
          onPointerMove={onTrackPointerMove}
          onPointerUp={onTrackPointerUp}
          onPointerCancel={onTrackPointerCancel}
          onKeyDown={onSliderKeyDown}
          className="relative flex h-6 min-w-0 flex-1 cursor-pointer touch-none items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <div className="relative h-1 w-full rounded-full bg-current/20">
            <div className="h-full rounded-full bg-current/85" style={{ width: progressPercent }} />
            <div
              aria-hidden="true"
              style={{ left: progressPercent }}
              className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current shadow-xs motion-safe:animate-pop"
            />
          </div>
        </div>
      ) : (
        <div aria-hidden="true" className="relative flex h-6 min-w-0 flex-1 items-center">
          <div className="h-1 w-full overflow-hidden rounded-full bg-current/20">
            <div className="h-full rounded-full bg-current/85" style={{ width: progressPercent }} />
          </div>
        </div>
      )}

      <span className="min-w-7 shrink-0 text-right text-xs tabular-nums opacity-80">{timeLabel}</span>
    </div>
  );

  if (!hasMenu) return body;

  return (
    <>
      {body}
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        {hasItems && (
          <Dropdown.Menu
            aria-label="语音操作"
            autoFocus="first"
            className="gap-0.5"
            onAction={(key) => {
              setMenuAt(undefined);
              if (key === 'reply') onReply?.();
              if (key === 'forward') onForward?.();
              if (key === 'select') onSelect?.();
              if (key === 'recall') onRecall?.();
            }}
          >
            {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
            {onForward && <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发" />}
            {onSelect && <ContextMenuItem id="select" icon={<ListChecks className="size-3.5" />} label="多选" />}
            {(onReply || onForward || onSelect) && onRecall && <Separator />}
            {onRecall && (
              <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
            )}
          </Dropdown.Menu>
        )}
      </ContextMenu>
    </>
  );
}
