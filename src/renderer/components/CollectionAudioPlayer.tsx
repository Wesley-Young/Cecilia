import { Spinner, toast } from '@heroui/react';
import { Pause, Play } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';

import { voiceDuration } from '@/lib/format';
import { errorMessage } from '@/lib/rpc';
import { seekVoicePlayback, toggleCollectionVoicePlayback, useVoicePlayback } from '@/lib/voice-player';

const keyboardSeekStepSeconds = 2;

function clampRatio(value: number): number {
  return Math.min(1, Math.max(0, value));
}

interface Props {
  cid: string;
  /** Duration hint in whole seconds from collection summary. */
  durationSeconds: number;
  /** Pre-fetched base64 audio bytes from `collections.detail`, avoiding a redundant fetch when present. */
  dataBase64?: string | undefined;
  /** Disables starting a new remote fetch when offline without pre-fetched audio bytes. */
  disabled?: boolean;
  compact?: boolean;
}

/** Interactive voice player for QQ Collection audio entries, sharing Cecilia's single-instance voice player. */
export default function CollectionAudioPlayer({
  cid,
  durationSeconds,
  dataBase64,
  disabled = false,
  compact = false,
}: Props) {
  const playbackId = `collection:${cid}`;
  const playback = useVoicePlayback();
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);

  const isActive = playback.activeId === playbackId;
  const status = isActive ? playback.status : 'idle';
  const loading = status === 'loading';
  const playing = status === 'playing';
  const paused = status === 'paused';

  const totalDuration = isActive && playback.duration > 0 ? playback.duration : durationSeconds;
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
    if (disabled && !isActive) return;
    void toggleCollectionVoicePlayback(playbackId, cid, durationSeconds, dataBase64).catch((error) => {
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

  const progressPercent = `${progressRatio * 100}%`;
  const buttonActionLabel = loading
    ? '正在加载语音'
    : playing
      ? `暂停语音，当前 ${timeLabel}`
      : totalDuration > 0
        ? `播放语音，时长 ${voiceDuration(totalDuration)}`
        : '播放语音';

  return (
    <div
      onClick={(event) => event.stopPropagation()}
      className={`flex items-center gap-2.5 rounded-xl border border-separator bg-default/40 select-none ${
        compact ? 'max-w-xs px-2.5 py-2' : 'max-w-md px-3.5 py-2.5'
      }`}
    >
      <button
        type="button"
        disabled={disabled && !isActive}
        aria-label={buttonActionLabel}
        aria-busy={loading}
        onClick={handleToggle}
        className={`flex shrink-0 cursor-pointer items-center justify-center rounded-full bg-accent-soft text-accent-soft-foreground outline-none transition-opacity press-scale hover:opacity-90 focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-50 ${
          compact ? 'size-7' : 'size-8'
        }`}
      >
        {loading ? (
          <Spinner size="sm" color="current" />
        ) : playing ? (
          <Pause className="size-3.5 fill-current" aria-hidden="true" />
        ) : (
          <Play className="size-3.5 translate-x-[1px] fill-current" aria-hidden="true" />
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
          <div className="relative h-1.5 w-full rounded-full bg-foreground/15">
            <div className="h-full rounded-full bg-accent-soft-foreground/85" style={{ width: progressPercent }} />
            <div
              aria-hidden="true"
              style={{ left: progressPercent }}
              className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent-soft-foreground shadow-xs"
            />
          </div>
        </div>
      ) : (
        <div
          onClick={handleToggle}
          aria-hidden="true"
          className={`relative flex h-6 min-w-0 flex-1 items-center ${disabled && !isActive ? '' : 'cursor-pointer'}`}
        >
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/15">
            <div className="h-full rounded-full bg-accent-soft-foreground/85" style={{ width: progressPercent }} />
          </div>
        </div>
      )}

      <span className="min-w-9 shrink-0 text-right text-muted text-xs tabular-nums">{timeLabel}</span>
    </div>
  );
}
