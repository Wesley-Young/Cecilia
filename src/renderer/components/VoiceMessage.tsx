import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { Segment } from '@acidify/cecilia-core/model/segment';
import { Button, Dropdown, Separator, Spinner, toast } from '@heroui/react';
import { skipToken, useQuery } from '@tanstack/react-query';
import {
  Captions,
  ChevronUp,
  Copy,
  Forward,
  ListChecks,
  Pause,
  Play,
  Quote,
  RotateCw,
  Trash2,
  Undo2,
} from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import {
  customMessageMenuDisabledKeys,
  customMessageMenuKey,
  runCustomMessageMenuItem,
  useCustomMessageMenuItems,
  useHasMessageMenuHeader,
  useMessageRowContext,
  useRowMessageMenuItems,
} from '@/lib/extensions/message-context';
import { voiceDuration } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';
import { seekVoicePlayback, toggleVoicePlayback, useVoicePlayback } from '@/lib/voice-player';
import { resampleWaveformBars } from '@/lib/voice-waveform';

export type RecordSegment = Extract<Segment, { type: 'record' }>;

export interface VoiceTranscribeTarget {
  peer: Peer;
  seq: number;
}

/** Width scales with a gentle decelerating curve from 1s to 30s+, giving short voices compact bars and long ones room. */
const minBubbleWidth = 128;
const maxBubbleWidth = 232;
const maxDurationScale = 30;
/** Horizontal chrome occupied by play button, gaps, padding, and time label inside the bubble. */
const bubbleChromeWidth = 82;
const barPitchPx = 4;
const minWaveformBars = 10;
const maxWaveformBars = 36;
const waveformBarKeys = Array.from({ length: maxWaveformBars }, (_, index) => `voice-wave-${index}`);
const keyboardSeekStepSeconds = 2;

function bubbleWidth(duration: number) {
  const clamped = Math.min(maxDurationScale, Math.max(1, duration || 1));
  const linear = (clamped - 1) / (maxDurationScale - 1);
  const eased = 1 - (1 - linear) ** 2;
  return Math.round(minBubbleWidth + (maxBubbleWidth - minBubbleWidth) * eased);
}

function waveformBarCount(width: number) {
  return Math.min(maxWaveformBars, Math.max(minWaveformBars, Math.floor((width - bubbleChromeWidth) / barPitchPx)));
}

function clampRatio(value: number) {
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
  transcribeTarget,
  onReply,
  onForward,
  onSelect,
  onRecall,
  onRetry,
  onDelete,
  className = '',
}: {
  segment: RecordSegment;
  /** Stable id distinguishing this bubble from other messages sharing the same `fileId`. */
  playbackId: string;
  outgoing?: boolean;
  /** True when rendered inside an existing `ContentBubble` alongside a reply quote or other segments. */
  embedded?: boolean;
  /** Target message for on-demand speech-to-text; absent for unsent, forwarded, or multi-record messages. */
  transcribeTarget?: VoiceTranscribeTarget;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
  className?: string;
}) {
  const playback = useVoicePlayback();
  const hasMenuHeader = useHasMessageMenuHeader();
  const onContentResize = useMessageRowContext()?.onContentResize;
  const onContentResizeRef = useRef(onContentResize);
  onContentResizeRef.current = onContentResize;
  const trackRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const transcript = useQuery(
    core.media.transcribeVoice.queryOptions(transcribeTarget ?? skipToken, {
      enabled: false,
      retry: false,
    }),
  );
  const [collapsed, setCollapsed] = useState(false);
  const hasTranscript = transcript.isSuccess || transcript.isError || transcript.isFetching;
  const expanded = !collapsed && hasTranscript;
  const transcriptLabel = expanded ? '收起文字' : transcript.isSuccess ? '显示文字' : '转文字';
  const toggleTranscript = () => {
    setCollapsed(expanded);
    if (!expanded && !transcript.isSuccess && !transcript.isFetching) void transcript.refetch();
  };

  useEffect(() => {
    if (!expanded) return;
    const element = transcriptRef.current;
    if (!element || !onContentResizeRef.current) return;
    let lastHeight = element.getBoundingClientRect().height;
    if (lastHeight > 1) onContentResizeRef.current(element);
    const observer = new ResizeObserver((observed) => {
      const nextHeight = observed[0]?.contentRect.height ?? element.getBoundingClientRect().height;
      if (nextHeight > lastHeight + 0.5) onContentResizeRef.current?.(element);
      lastHeight = nextHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded]);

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

  const playable = segment.fileId.length > 0;

  const handleToggle = () => {
    if (!playable) return;
    void toggleVoicePlayback(playbackId, segment.fileId, segment.duration).catch((error) => {
      toast.danger(errorMessage(error));
    });
  };

  const ratioFromPointer = (clientX: number) => {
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

  const extMenuItems = useRowMessageMenuItems(!embedded);
  const customMenuItems = useCustomMessageMenuItems();
  const customDisabledKeys = customMessageMenuDisabledKeys(customMenuItems);
  const hasPrimary = Boolean(transcribeTarget || onReply || onForward || onSelect || onRetry);
  const hasDanger = Boolean(onRecall || onDelete);
  const hasExt = extMenuItems.length > 0;
  const hasCustom = !embedded && customMenuItems.length > 0;
  const hasItems = Boolean(hasPrimary || hasExt || hasCustom || hasDanger);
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

  const width = bubbleWidth(segment.duration);
  const barCount = waveformBarCount(width);
  const waveformBars = useMemo(
    () => resampleWaveformBars(segment.waveform, barCount, segment.fileId || playbackId),
    [segment.waveform, barCount, segment.fileId, playbackId],
  );

  const buttonTone = outgoing
    ? playing
      ? 'bg-current/18 hover:bg-current/28'
      : 'bg-current/18 group-hover/voice:bg-current/28'
    : playing
      ? 'bg-current/10 hover:bg-current/18'
      : 'bg-current/10 group-hover/voice:bg-current/18';

  const baseBarClass = playing || paused ? 'bg-current/24' : 'bg-current/55';
  const playedClipPath = `inset(0 ${(1 - progressRatio) * 100}% 0 0)`;

  const waveformTrack = (
    <div className="relative h-5 w-full overflow-hidden">
      <div className="flex h-full w-full items-center justify-between gap-[2px]">
        {waveformBars.map((heightPercent, index) => (
          <span
            key={waveformBarKeys[index]}
            style={{ height: `${heightPercent}%` }}
            className={`w-[2px] shrink-0 rounded-full ${baseBarClass}`}
          />
        ))}
      </div>
      {(playing || paused) && progressRatio > 0 && (
        <div
          aria-hidden="true"
          style={{ clipPath: playedClipPath }}
          className="pointer-events-none absolute inset-0 flex h-full w-full items-center justify-between gap-[2px]"
        >
          {waveformBars.map((heightPercent, index) => (
            <span
              key={waveformBarKeys[index]}
              style={{ height: `${heightPercent}%` }}
              className="w-[2px] shrink-0 rounded-full bg-current/90"
            />
          ))}
        </div>
      )}
    </div>
  );

  const body = (
    <div
      onClick={playing || !playable ? undefined : handleToggle}
      onDoubleClick={(event) => event.stopPropagation()}
      style={{ width }}
      className={`group/voice flex max-w-full items-center gap-2 select-none ${playing || !playable ? '' : 'cursor-pointer'} ${
        embedded
          ? 'my-0.5 py-0.5'
          : `py-2 pr-2.5 pl-2 ring-transition ${hasMenu && menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : ''}`
      } ${className}`}
    >
      <button
        type="button"
        disabled={!playable}
        aria-label={buttonActionLabel}
        aria-busy={loading}
        onClick={(event) => {
          event.stopPropagation();
          handleToggle();
        }}
        className={`flex size-7 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus ${
          playable ? `cursor-pointer press-scale ${buttonTone}` : 'cursor-default opacity-60'
        }`}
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
          className="relative flex h-6 min-w-0 flex-1 cursor-pointer touch-none items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {waveformTrack}
        </div>
      ) : (
        <div aria-hidden="true" className="relative flex h-6 min-w-0 flex-1 items-center">
          {waveformTrack}
        </div>
      )}

      <span className="min-w-7 shrink-0 text-right text-xs tabular-nums opacity-80">{timeLabel}</span>
    </div>
  );

  if (!transcribeTarget && !hasMenu) return body;

  const transcriptText = transcript.data?.trim() ?? '';
  const transcriptStateKey = transcript.isFetching ? 'loading' : transcript.isError ? 'error' : 'ready';

  return (
    <div
      onContextMenu={onContextMenu}
      className={`flex min-w-0 max-w-full flex-col ${embedded ? '' : outgoing ? 'items-end' : 'items-start'}`}
    >
      <div className={`flex max-w-full items-center gap-1 ${!embedded && outgoing ? 'flex-row-reverse' : ''}`}>
        {body}
        {transcribeTarget && (
          <Button
            isIconOnly
            variant="ghost"
            size="sm"
            aria-label={transcriptLabel}
            aria-expanded={expanded}
            onPress={toggleTranscript}
            className={`size-7 shrink-0 rounded-full ${
              embedded ? 'text-current/80 hover:bg-current/12 hover:text-current' : 'text-muted hover:text-foreground'
            }`}
          >
            {expanded ? <ChevronUp className="size-4" /> : <Captions className="size-4" />}
          </Button>
        )}
      </div>
      {transcribeTarget && (
        <div
          ref={transcriptRef}
          inert={!expanded}
          data-open={expanded}
          className={`collapsible-row max-w-full ${embedded ? 'w-full' : ''}`}
        >
          <div className="collapsible-row__inner">
            {hasTranscript && (
              <div className={embedded ? 'pt-1.5' : 'pt-1 pb-0.5'}>
                <div
                  aria-live="polite"
                  onDoubleClick={(event) => event.stopPropagation()}
                  className={
                    embedded
                      ? 'w-full border-current/15 border-t pt-1.5 text-message leading-(--bubble-line)'
                      : 'max-w-full rounded-(--bubble-radius) bg-bubble-in px-(--bubble-pad-x) py-(--bubble-pad-y) text-bubble-in-foreground text-message leading-(--bubble-line) shadow-xs'
                  }
                >
                  <div key={transcriptStateKey} className="motion-safe:animate-fade-in">
                    {transcript.isFetching ? (
                      <span className={`flex items-center gap-2 text-sm ${embedded ? 'opacity-75' : 'text-muted'}`}>
                        <Spinner size="sm" color={embedded ? 'current' : undefined} />
                        正在转文字
                      </span>
                    ) : transcript.isError ? (
                      <div
                        className={`flex flex-wrap items-center gap-2 text-sm ${embedded && outgoing ? 'text-current' : 'text-danger'}`}
                      >
                        <span>{errorMessage(transcript.error)}</span>
                        <Button size="sm" variant="secondary" onPress={() => void transcript.refetch()}>
                          重试
                        </Button>
                      </div>
                    ) : transcriptText ? (
                      <span className="selectable whitespace-pre-wrap wrap-anywhere">{transcriptText}</span>
                    ) : (
                      <span className={`text-sm ${embedded ? 'opacity-75' : 'text-muted'}`}>未识别到文字</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {hasMenu && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
          {hasItems && (
            <Dropdown.Menu
              aria-label="语音操作"
              autoFocus="first"
              className="gap-0.5"
              disabledKeys={customDisabledKeys.length > 0 ? customDisabledKeys : undefined}
              onAction={(key) => {
                const actionKey = String(key);
                setMenuAt(undefined);
                if (actionKey === 'transcribe') toggleTranscript();
                if (actionKey === 'copy' && transcriptText) {
                  navigator.clipboard.writeText(transcriptText).catch(() => toast.danger('复制失败'));
                }
                if (actionKey === 'reply') onReply?.();
                if (actionKey === 'forward') onForward?.();
                if (actionKey === 'select') onSelect?.();
                if (actionKey === 'retry') onRetry?.();
                if (actionKey === 'recall') onRecall?.();
                if (actionKey === 'delete') onDelete?.();
                extMenuItems.find((item) => item.key === actionKey)?.run();
                runCustomMessageMenuItem(customMenuItems, actionKey);
              }}
            >
              {transcribeTarget && (
                <ContextMenuItem id="transcribe" icon={<Captions className="size-3.5" />} label={transcriptLabel} />
              )}
              {expanded && transcriptText && (
                <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制文字" />
              )}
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
              {(hasPrimary || hasExt || hasCustom) && hasDanger && <Separator />}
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
    </div>
  );
}
