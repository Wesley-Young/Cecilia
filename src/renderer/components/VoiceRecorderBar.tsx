import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import { maxRecordDuration } from '@acidify/cecilia-core/model/segment';
import { Button, Spinner } from '@heroui/react';
import { ArrowUp, Pause, Play, RotateCcw, Settings, Square, X } from 'lucide-react';
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';

import { voiceDuration } from '@/lib/format';
import { useReducedMotion } from '@/lib/media';
import { stopVoicePlayback } from '@/lib/voice-player';
import {
  cancelVoiceRecording,
  openMicrophonePrivacySettings,
  sendVoiceRecording,
  startVoiceRecording,
  stopVoiceRecording,
  useVoiceRecorder,
  voiceMeterBarCount,
} from '@/lib/voice-recorder';
import { resampleWaveformBars } from '@/lib/voice-waveform';

/** Threshold (seconds remaining) at which the countdown warning shifts to the warning tone. */
const warningRemainingSeconds = 10;
const previewWaveformBarCount = 36;

const meterBarKeys = Array.from({ length: voiceMeterBarCount }, (_, index) => `voice-meter-${index}`);
const previewBarKeys = Array.from({ length: previewWaveformBarCount }, (_, index) => `voice-preview-${index}`);

function formatBarHeight(level: number, reducedMotion: boolean) {
  if (reducedMotion) return '40%';
  const percent = Math.round(18 + Math.min(1, Math.max(0, level)) * 82);
  return `${percent}%`;
}

/**
 * Floating recording and preview bar rendered above the composer when recording a voice message. Keeps the current
 * text/image draft intact and provides live level feedback, local preview playback, and one-click send.
 */
export function VoiceRecorderBar({ peer, online }: { peer: Peer; online: boolean }) {
  const recorder = useVoiceRecorder();
  const reducedMotion = useReducedMotion();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewTime, setPreviewTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);

  const { scene, uin } = peer;
  const isForPeer = recorder.peer !== null && peerKey(recorder.peer) === peerKey(peer);
  const open = isForPeer && recorder.phase !== 'idle';

  // Release the microphone if the conversation goes offline or becomes read-only/dataline.
  useEffect(() => {
    if (isForPeer && (!online || scene === 'dataline')) {
      cancelVoiceRecording({ scene, uin });
    }
  }, [isForPeer, online, scene, uin]);

  // Cancel when unmounting or switching away from the conversation that owns the active recording.
  useEffect(
    () => () => {
      cancelVoiceRecording({ scene, uin });
    },
    [scene, uin],
  );

  // Sync local preview `<audio>` element lifecycle with `previewUrl`.
  useEffect(() => {
    setPreviewPlaying(false);
    setPreviewTime(0);
    setPreviewDuration(0);
    const url = open ? recorder.previewUrl : null;
    if (!url) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.removeAttribute('src');
        audioRef.current.load();
      }
      return;
    }

    const audio = audioRef.current ?? new Audio();
    audioRef.current = audio;
    audio.preload = 'auto';

    let rafId: number | undefined;
    const stopTick = () => {
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId);
        rafId = undefined;
      }
    };
    const tick = () => {
      if (audio.paused || audio.ended) {
        rafId = undefined;
        return;
      }
      setPreviewTime(audio.currentTime);
      rafId = requestAnimationFrame(tick);
    };

    const syncDuration = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setPreviewDuration(audio.duration);
      }
    };
    const onPlay = () => {
      syncDuration();
      setPreviewPlaying(true);
      setPreviewTime(audio.currentTime);
      stopTick();
      rafId = requestAnimationFrame(tick);
    };
    const onTimeUpdate = () => {
      syncDuration();
      if (!audio.ended) setPreviewTime(audio.currentTime);
    };
    const onPause = () => {
      stopTick();
      setPreviewPlaying(false);
      if (!audio.ended) setPreviewTime(audio.currentTime);
    };
    const onEnded = () => {
      stopTick();
      setPreviewPlaying(false);
      audio.currentTime = 0;
      setPreviewTime(0);
    };

    audio.addEventListener('loadedmetadata', syncDuration);
    audio.addEventListener('durationchange', syncDuration);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('playing', onPlay);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    audio.src = url;
    audio.load();
    return () => {
      stopTick();
      audio.pause();
      audio.removeEventListener('loadedmetadata', syncDuration);
      audio.removeEventListener('durationchange', syncDuration);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('playing', onPlay);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
    };
  }, [open, recorder.previewUrl]);

  // Keyboard shortcuts while the bar is active: Esc cancels, Enter sends.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape' && recorder.phase !== 'encoding') {
        event.preventDefault();
        cancelVoiceRecording({ scene, uin });
        return;
      }
      if (
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (recorder.phase === 'recording' || recorder.phase === 'ready')
      ) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target && (target.closest('button') || target.isContentEditable)) return;
        event.preventDefault();
        audioRef.current?.pause();
        void sendVoiceRecording();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, recorder.phase, scene, uin]);

  const togglePreview = () => {
    const audio = audioRef.current;
    if (!audio || !recorder.previewUrl) return;
    if (previewPlaying) {
      audio.pause();
      return;
    }
    if (audio.ended) audio.currentTime = 0;
    stopVoicePlayback();
    void audio.play().catch(() => {
      setPreviewPlaying(false);
    });
  };

  const handleSend = () => {
    audioRef.current?.pause();
    void sendVoiceRecording();
  };

  const handleCancel = () => {
    audioRef.current?.pause();
    cancelVoiceRecording(peer);
  };

  const handleRetryRecord = () => {
    audioRef.current?.pause();
    void startVoiceRecording(peer);
  };

  const remaining = Math.max(0, Math.ceil(maxRecordDuration - recorder.duration));
  const nearLimit = recorder.phase === 'recording' && remaining <= warningRemainingSeconds;
  const effectivePreviewDuration = previewDuration > 0 ? previewDuration : recorder.duration;
  const previewProgress =
    effectivePreviewDuration > 0 ? Math.min(1, Math.max(0, previewTime / effectivePreviewDuration)) : 0;
  const previewBars = useMemo(
    () => resampleWaveformBars(recorder.previewWaveform, previewWaveformBarCount, recorder.previewUrl ?? 'preview'),
    [recorder.previewWaveform, recorder.previewUrl],
  );
  const previewClipPath = `inset(0 ${(1 - previewProgress) * 100}% 0 0)`;

  const handlePreviewSeek = (event: PointerEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio || effectivePreviewDuration <= 0 || event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const target = ratio * effectivePreviewDuration;
    audio.currentTime = target;
    setPreviewTime(target);
  };

  return (
    <div inert={!open} data-open={open} className="collapsible-row">
      <div className="collapsible-row__inner">
        {open && (
          <div
            role="region"
            aria-label="录制语音"
            className="mb-2 flex items-center gap-2.5 rounded-2xl border border-separator bg-surface px-3 py-2 text-surface-foreground shadow-overlay"
          >
            {recorder.phase === 'requesting' && (
              <>
                <Spinner size="sm" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-muted text-sm">正在请求麦克风权限</span>
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  aria-label="取消录音"
                  onPress={handleCancel}
                  className="size-8 shrink-0 rounded-full text-muted hover:text-foreground"
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </>
            )}

            {recorder.phase === 'recording' && (
              <>
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-danger/12 text-danger">
                  <span
                    aria-hidden="true"
                    className={`size-2.5 rounded-full bg-danger ${reducedMotion ? '' : 'animate-pulse'}`}
                  />
                </span>
                <div aria-hidden="true" className="flex h-6 min-w-0 flex-1 items-center gap-0.5 overflow-hidden px-1">
                  {recorder.levels.map((level, index) => (
                    <span
                      key={meterBarKeys[index]}
                      style={{ height: formatBarHeight(level, reducedMotion) }}
                      className="min-w-[2px] flex-1 rounded-full bg-accent/70 transition-[height] duration-75"
                    />
                  ))}
                </div>
                <span
                  aria-live="off"
                  className={`shrink-0 text-xs tabular-nums ${
                    nearLimit ? 'font-medium text-warning-soft-foreground' : 'text-muted'
                  }`}
                >
                  {nearLimit ? `剩 ${remaining} 秒` : voiceDuration(recorder.duration)}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label="取消录音"
                    onPress={handleCancel}
                    className="size-8 rounded-full text-muted hover:text-foreground"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    isIconOnly
                    aria-label="停止并试听"
                    onPress={() => void stopVoiceRecording()}
                    className="size-8 rounded-full"
                  >
                    <Square className="size-3.5 fill-current" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isIconOnly
                    aria-label="发送语音"
                    onPress={handleSend}
                    className="size-8 rounded-full"
                  >
                    <ArrowUp className="size-4" strokeWidth={2.25} aria-hidden="true" />
                  </Button>
                </div>
              </>
            )}

            {recorder.phase === 'ready' && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  isIconOnly
                  aria-label={previewPlaying ? '暂停试听' : '试听语音'}
                  onPress={togglePreview}
                  className="size-8 shrink-0 rounded-full"
                >
                  {previewPlaying ? (
                    <Pause className="size-3.5 fill-current" aria-hidden="true" />
                  ) : (
                    <Play className="size-3.5 translate-x-[1px] fill-current" aria-hidden="true" />
                  )}
                </Button>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div
                    aria-hidden="true"
                    onPointerDown={handlePreviewSeek}
                    className="relative flex h-5 w-full cursor-pointer items-center"
                  >
                    <div className="flex h-full w-full items-center justify-between gap-[2px]">
                      {previewBars.map((heightPercent, index) => (
                        <span
                          key={previewBarKeys[index]}
                          style={{ height: `${heightPercent}%` }}
                          className="min-w-[2px] flex-1 rounded-full bg-foreground/20"
                        />
                      ))}
                    </div>
                    {previewProgress > 0 && (
                      <div
                        style={{ clipPath: previewClipPath }}
                        className="pointer-events-none absolute inset-0 flex h-full w-full items-center justify-between gap-[2px]"
                      >
                        {previewBars.map((heightPercent, index) => (
                          <span
                            key={previewBarKeys[index]}
                            style={{ height: `${heightPercent}%` }}
                            className="min-w-[2px] flex-1 rounded-full bg-accent"
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  {recorder.reachedLimit && (
                    <span className="truncate text-[11px] text-muted">已达最长时长 {maxRecordDuration} 秒</span>
                  )}
                </div>
                <span className="shrink-0 text-muted text-xs tabular-nums">
                  {voiceDuration(previewPlaying ? previewTime : Math.max(1, Math.round(effectivePreviewDuration)))}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label="重新录制"
                    onPress={handleRetryRecord}
                    className="size-8 rounded-full text-muted hover:text-foreground"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label="取消"
                    onPress={handleCancel}
                    className="size-8 rounded-full text-muted hover:text-foreground"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isIconOnly
                    aria-label="发送语音"
                    onPress={handleSend}
                    className="size-8 rounded-full"
                  >
                    <ArrowUp className="size-4" strokeWidth={2.25} aria-hidden="true" />
                  </Button>
                </div>
              </>
            )}

            {recorder.phase === 'encoding' && (
              <>
                <Spinner size="sm" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-muted text-sm">正在处理语音</span>
                <span className="shrink-0 text-muted text-xs tabular-nums">{voiceDuration(recorder.duration)}</span>
                <Button
                  variant="primary"
                  size="sm"
                  isIconOnly
                  isPending
                  isDisabled
                  aria-label="正在发送语音"
                  className="size-8 shrink-0 rounded-full"
                >
                  <Spinner size="sm" color="current" className="size-3.5" />
                </Button>
              </>
            )}

            {recorder.phase === 'error' && (
              <>
                <span role="alert" className="min-w-0 flex-1 truncate text-danger text-xs">
                  {recorder.error || '语音录制失败'}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {recorder.canOpenSettings && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onPress={() => void openMicrophonePrivacySettings()}
                      className="h-7 gap-1 rounded-full px-2.5 text-xs"
                    >
                      <Settings className="size-3.5" aria-hidden="true" />
                      系统设置
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={handleRetryRecord}
                    className="h-7 rounded-full px-2.5 text-xs"
                  >
                    重试
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label="关闭"
                    onPress={handleCancel}
                    className="size-7 rounded-full text-muted hover:text-foreground"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
