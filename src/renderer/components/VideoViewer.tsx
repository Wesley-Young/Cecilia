import { chordOf, type KeybindingAction } from '@acidify/cecilia-core/model/keybinding';
import type { VideoSegment } from '@acidify/cecilia-core/model/segment';
import { Button, Dropdown, Label, Modal, Spinner, toast } from '@heroui/react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  Maximize,
  Minimize,
  Pause,
  Play,
  Repeat,
  RotateCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  createContext,
  type MouseEvent,
  type PointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Selection } from 'react-aria-components';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { registerVideoViewerOpener } from '@/lib/extensions/registry';
import { fileSize, videoDuration } from '@/lib/format';
import { useKeybindings, useKeybindingViewer } from '@/lib/keybindings';
import { errorMessage } from '@/lib/rpc';
import {
  forgetVideoCacheEntry,
  isAbortError,
  openVideoExternal,
  prepareVideoPlayback,
  releaseVideoStream,
  saveVideoFile,
  type VideoDownloadProgress,
  type VideoPlaybackSource,
  type VideoRefererKind,
  type VideoSource,
  videoSourceKey,
} from '@/lib/video-cache';
import { stopVoicePlayback } from '@/lib/voice-player';

/** Any video the viewer can play: a chat message `VideoSegment` or a direct remote/`data:` video URL. */
export type ViewerVideo =
  | VideoSegment
  | {
      type: 'url';
      url: string;
      /** Optional stable cache key; defaults to `url:<url>`. */
      fileId?: string | undefined;
      width?: number | undefined;
      height?: number | undefined;
      duration?: number | undefined;
      /** Optional web/source URL to open in the system browser when in-app playback fails. */
      externalUrl?: string | undefined;
      referer?: VideoRefererKind | undefined;
    };

export interface VideoViewerRequest {
  segment: ViewerVideo;
  /** Already-loaded cover thumbnail URL to keep visible until the first video frame renders. */
  posterSrc?: string | undefined;
}

function videoSourceOf(video: ViewerVideo): VideoSource {
  if (video.type === 'video') return video.fileId;
  return {
    url: video.url,
    ...(video.fileId ? { fileId: video.fileId } : {}),
    ...(video.referer ? { referer: video.referer } : {}),
  };
}

function videoStageKey(video: ViewerVideo): string {
  return videoSourceKey(videoSourceOf(video));
}

const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const controlsHideDelayMs = 2500;
const keyboardSeekStepSeconds = 5;
const volumeStep = 0.1;

/** Session-wide playback preferences remembered across video views. */
let rememberedVolume = 1;
let rememberedMuted = false;
let rememberedLoop = false;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const formatted = videoDuration(seconds);
  return formatted || '0:00';
}

function formatRate(rate: number): string {
  return `${rate}×`;
}

const VideoViewerContext = createContext<((request: VideoViewerRequest) => void) | undefined>(undefined);

/** Opens a video in the modal player; undefined outside `VideoViewerProvider`. */
export const useVideoViewer = () => useContext(VideoViewerContext);

/**
 * Hosts the modal video player above the entire app so scrolling a virtualized message list never interrupts
 * playback, and automatically closes when `resetKey` changes (e.g. account switch or logout).
 */
export function VideoViewerProvider({ resetKey, children }: { resetKey: string; children: ReactNode }) {
  const [shown, setShown] = useState<{ isOpen: boolean; key: string; request: VideoViewerRequest }>();

  const open = useCallback(
    (request: VideoViewerRequest) => {
      stopVoicePlayback();
      setShown({ isOpen: true, key: resetKey, request });
    },
    [resetKey],
  );
  useEffect(() => registerVideoViewerOpener(open), [open]);
  const close = useCallback(() => {
    // Keep the last frame mounted until the modal exit animation finishes so it fades out instead of flashing.
    setShown((previous) => (previous ? { ...previous, isOpen: false } : undefined));
  }, []);

  const current = shown?.key === resetKey ? shown.request : undefined;
  const isOpen = current !== undefined && shown?.isOpen === true;

  return (
    <VideoViewerContext value={open}>
      {children}
      <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && close()} className="app-no-drag bg-viewer">
        <Modal.Container size="full" className="viewer-zoom">
          <Modal.Dialog
            aria-label="视频播放"
            className="size-full max-w-none rounded-none bg-transparent p-0 shadow-none"
          >
            {current && (
              <VideoStage key={videoStageKey(current.segment)} request={current} exiting={!isOpen} onClose={close} />
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </VideoViewerContext>
  );
}

type LoadState =
  | { status: 'loading'; progress?: VideoDownloadProgress }
  | { status: 'ready'; video: VideoPlaybackSource }
  | { status: 'error'; message: string };

type DecodeErrorKind = 'unsupported' | 'failed';

function VideoStage({
  request,
  exiting,
  onClose,
}: {
  request: VideoViewerRequest;
  exiting: boolean;
  onClose: () => void;
}) {
  const { segment, posterSrc } = request;
  const openLink = useExternalLink();
  const source = useMemo(() => videoSourceOf(segment), [segment]);
  const externalUrl = segment.type === 'url' ? segment.externalUrl : undefined;
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [loadState, setLoadState] = useState<LoadState>({ status: 'loading' });
  const loadAbortRef = useRef<AbortController | undefined>(undefined);
  const actionAbortRef = useRef<AbortController | undefined>(undefined);
  const streamTokenRef = useRef<string | undefined>(undefined);
  const exitingRef = useRef(exiting);
  exitingRef.current = exiting;
  const [decodeError, setDecodeError] = useState<DecodeErrorKind>();
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Math.max(segment.duration ?? 0, 0));
  const [bufferedRatio, setBufferedRatio] = useState(0);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [volume, setVolume] = useState(rememberedVolume);
  const [muted, setMuted] = useState(rememberedMuted);
  const [loop, setLoop] = useState(rememberedLoop);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const [fullscreen, setFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [busyAction, setBusyAction] = useState<'save' | 'open'>();
  const [actionProgress, setActionProgress] = useState<VideoDownloadProgress>();
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const [rateMenuOpen, setRateMenuOpen] = useState(false);
  const [toggleFeedback, setToggleFeedback] = useState<{ kind: 'play' | 'pause'; seq: number }>();
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const readyVideo = loadState.status === 'ready' ? loadState.video : undefined;

  const scheduleHideControls = useCallback(() => {
    clearTimeout(hideTimerRef.current);
    setControlsVisible(true);
    hideTimerRef.current = setTimeout(() => {
      const element = videoRef.current;
      if (element && !element.paused && !element.ended) {
        setControlsVisible(false);
      }
    }, controlsHideDelayMs);
  }, []);

  useEffect(
    () => () => {
      clearTimeout(hideTimerRef.current);
      clearTimeout(feedbackTimerRef.current);
    },
    [],
  );

  const releaseActiveStream = useCallback(() => {
    const token = streamTokenRef.current;
    if (!token) return;
    streamTokenRef.current = undefined;
    releaseVideoStream(token);
  }, []);

  const startLoad = useCallback(() => {
    loadAbortRef.current?.abort();
    releaseActiveStream();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoadState({ status: 'loading' });
    setDecodeError(undefined);
    setPlaying(false);
    setBuffering(false);
    setCurrentTime(0);
    setBufferedRatio(0);

    void prepareVideoPlayback(source, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (!controller.signal.aborted) {
          setLoadState({ status: 'loading', progress });
        }
      },
    })
      .then((video) => {
        if (controller.signal.aborted) {
          if (video.kind === 'stream') releaseVideoStream(video.token);
          return;
        }
        if (video.kind === 'stream') streamTokenRef.current = video.token;
        setLoadState({ status: 'ready', video });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        setLoadState({ status: 'error', message: errorMessage(error) });
      });
  }, [releaseActiveStream, source]);

  // Open progressive playback (backed by the main-process cache) and clean up immediately on close.
  useEffect(() => {
    startLoad();
    return () => {
      loadAbortRef.current?.abort();
      actionAbortRef.current?.abort();
      releaseActiveStream();
    };
  }, [releaseActiveStream, startLoad]);

  // Apply remembered audio/rate state and keep timeline synced smoothly while playing.
  useEffect(() => {
    const element = videoRef.current;
    if (!element || !readyVideo) return;
    element.volume = rememberedVolume;
    element.muted = rememberedMuted;
    element.playbackRate = playbackRateRef.current;

    let rafId: number | undefined;
    const stopTick = () => {
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId);
        rafId = undefined;
      }
    };
    const tick = () => {
      if (!element.paused && !element.ended) {
        setCurrentTime(element.currentTime);
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = undefined;
      }
    };

    const syncBuffered = () => {
      const total = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : durationRef.current;
      if (total <= 0 || element.buffered.length === 0) return;
      const end = element.buffered.end(element.buffered.length - 1);
      setBufferedRatio(clamp(end / total, 0, 1));
    };

    const onLoadedMetadata = () => {
      if (Number.isFinite(element.duration) && element.duration > 0) {
        setDuration(element.duration);
      }
      syncBuffered();
    };
    const onTimeUpdate = () => setCurrentTime(element.currentTime);
    const onPlay = () => {
      setPlaying(true);
      setBuffering(false);
      scheduleHideControls();
      stopTick();
      rafId = requestAnimationFrame(tick);
    };
    const onPause = () => {
      setPlaying(false);
      setBuffering(false);
      setControlsVisible(true);
      clearTimeout(hideTimerRef.current);
      stopTick();
      setCurrentTime(element.currentTime);
    };
    const onEnded = () => {
      setPlaying(false);
      setBuffering(false);
      setControlsVisible(true);
      clearTimeout(hideTimerRef.current);
      stopTick();
    };
    const onWaiting = () => setBuffering(true);
    const onCanPlay = () => setBuffering(false);
    const onPlaying = () => setBuffering(false);
    const onVolumeChange = () => {
      rememberedVolume = element.volume;
      rememberedMuted = element.muted;
      setVolume(element.volume);
      setMuted(element.muted);
    };
    const onRateChange = () => setPlaybackRate(element.playbackRate);
    const onError = () => {
      if (exitingRef.current) return;
      stopTick();
      setPlaying(false);
      setBuffering(false);
      setControlsVisible(true);
      const code = element.error?.code;
      setDecodeError(
        code === MediaError.MEDIA_ERR_DECODE || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
          ? 'unsupported'
          : 'failed',
      );
    };

    element.addEventListener('loadedmetadata', onLoadedMetadata);
    element.addEventListener('timeupdate', onTimeUpdate);
    element.addEventListener('progress', syncBuffered);
    element.addEventListener('play', onPlay);
    element.addEventListener('pause', onPause);
    element.addEventListener('ended', onEnded);
    element.addEventListener('waiting', onWaiting);
    element.addEventListener('canplay', onCanPlay);
    element.addEventListener('playing', onPlaying);
    element.addEventListener('volumechange', onVolumeChange);
    element.addEventListener('ratechange', onRateChange);
    element.addEventListener('error', onError);

    if (element.error) {
      onError();
    } else {
      if (readyVideo.kind === 'stream' && element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
        setBuffering(true);
      }
      void element.play().catch(() => {
        // Autoplay might be blocked; controls remain visible so the user can press Play.
        setBuffering(false);
        setControlsVisible(true);
      });
    }

    return () => {
      stopTick();
      element.pause();
      element.removeEventListener('loadedmetadata', onLoadedMetadata);
      element.removeEventListener('timeupdate', onTimeUpdate);
      element.removeEventListener('progress', syncBuffered);
      element.removeEventListener('play', onPlay);
      element.removeEventListener('pause', onPause);
      element.removeEventListener('ended', onEnded);
      element.removeEventListener('waiting', onWaiting);
      element.removeEventListener('canplay', onCanPlay);
      element.removeEventListener('playing', onPlaying);
      element.removeEventListener('volumechange', onVolumeChange);
      element.removeEventListener('ratechange', onRateChange);
      element.removeEventListener('error', onError);
    };
  }, [readyVideo, scheduleHideControls]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const togglePlay = useCallback(() => {
    const element = videoRef.current;
    if (!element || decodeError) return;
    const willPlay = element.paused || element.ended;
    clearTimeout(feedbackTimerRef.current);
    setToggleFeedback((prev) => ({ kind: willPlay ? 'play' : 'pause', seq: (prev?.seq ?? 0) + 1 }));
    feedbackTimerRef.current = setTimeout(() => setToggleFeedback(undefined), 400);
    if (willPlay) {
      if (element.ended) element.currentTime = 0;
      void element.play().catch(() => undefined);
    } else {
      element.pause();
    }
  }, [decodeError]);

  const seekTo = useCallback(
    (seconds: number) => {
      const element = videoRef.current;
      if (!element || decodeError) return;
      const total = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : duration;
      if (total <= 0) return;
      const clamped = clamp(seconds, 0, total);
      element.currentTime = clamped;
      setCurrentTime(clamped);
      scheduleHideControls();
    },
    [decodeError, duration, scheduleHideControls],
  );

  const adjustVolume = useCallback(
    (nextVolume: number) => {
      const element = videoRef.current;
      const clamped = clamp(nextVolume, 0, 1);
      rememberedVolume = clamped;
      rememberedMuted = clamped === 0;
      setVolume(clamped);
      setMuted(clamped === 0);
      if (element) {
        element.volume = clamped;
        element.muted = clamped === 0;
      }
      scheduleHideControls();
    },
    [scheduleHideControls],
  );

  const toggleMute = useCallback(() => {
    const element = videoRef.current;
    const nextMuted = !muted;
    rememberedMuted = nextMuted;
    if (!nextMuted && volume === 0) {
      rememberedVolume = 0.5;
      setVolume(0.5);
      if (element) element.volume = 0.5;
    }
    setMuted(nextMuted);
    if (element) element.muted = nextMuted;
    scheduleHideControls();
  }, [muted, volume, scheduleHideControls]);

  const toggleLoop = useCallback(() => {
    const next = !loop;
    rememberedLoop = next;
    setLoop(next);
    if (videoRef.current) videoRef.current.loop = next;
    scheduleHideControls();
  }, [loop, scheduleHideControls]);

  const selectRate = useCallback(
    (keys: Selection) => {
      if (keys === 'all') return;
      const [selected] = keys;
      if (selected === undefined) return;
      const next = Number(selected);
      if (!Number.isFinite(next) || next <= 0) return;
      setPlaybackRate(next);
      if (videoRef.current) videoRef.current.playbackRate = next;
      setRateMenuOpen(false);
      scheduleHideControls();
    },
    [scheduleHideControls],
  );

  const toggleFullscreen = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (document.fullscreenElement === stage) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void stage.requestFullscreen().catch(() => undefined);
    }
  }, []);

  const handleOpenExternal = useCallback(async () => {
    if (busyAction) return;
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    setBusyAction('open');
    setActionProgress(undefined);
    try {
      videoRef.current?.pause();
      await openVideoExternal(source, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted) setActionProgress(progress);
        },
      });
    } catch (error) {
      if (!controller.signal.aborted && !isAbortError(error)) toast.danger(errorMessage(error));
    } finally {
      if (actionAbortRef.current === controller) actionAbortRef.current = undefined;
      setBusyAction(undefined);
      setActionProgress(undefined);
    }
  }, [busyAction, source]);

  const handleSave = useCallback(async () => {
    if (busyAction) return;
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    setBusyAction('save');
    setActionProgress(undefined);
    try {
      const result = await saveVideoFile(source, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted) setActionProgress(progress);
        },
      });
      if (result.saved) {
        toast(result.fileName ? `已保存 ${result.fileName}` : '已保存视频');
      }
    } catch (error) {
      if (!controller.signal.aborted && !isAbortError(error)) toast.danger(errorMessage(error));
    } finally {
      if (actionAbortRef.current === controller) actionAbortRef.current = undefined;
      setBusyAction(undefined);
      setActionProgress(undefined);
    }
  }, [busyAction, source]);

  const handleRetry = useCallback(() => {
    forgetVideoCacheEntry(source);
    startLoad();
  }, [source, startLoad]);

  const handleOpenInBrowser = useCallback(() => {
    if (!externalUrl) return;
    onClose();
    openLink?.(externalUrl);
  }, [externalUrl, onClose, openLink]);

  useEffect(() => {
    if (!exiting) return;
    actionAbortRef.current?.abort();
    setMenuAt(undefined);
    setRateMenuOpen(false);
    videoRef.current?.pause();
  }, [exiting]);

  // Keyboard shortcuts while the video modal is open.
  const bindings = useKeybindings();
  useKeybindingViewer('video-viewer');
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (exiting || menuAt || rateMenuOpen) return;
      const chord = chordOf(event);
      if (!chord) return;
      const target = event.target;
      // Space and Enter press the button that has focus; that comes first.
      if (target instanceof HTMLButtonElement && (event.code === 'Space' || event.code === 'Enter')) return;
      const isSlider = target instanceof HTMLElement && target.getAttribute('role') === 'slider';
      const bound = (action: KeybindingAction) => bindings[action].includes(chord);

      if (bound('video.play')) {
        event.preventDefault();
        togglePlay();
      } else if (bound('video.back') && !isSlider) {
        event.preventDefault();
        seekTo((videoRef.current?.currentTime ?? currentTime) - keyboardSeekStepSeconds);
      } else if (bound('video.forward') && !isSlider) {
        event.preventDefault();
        seekTo((videoRef.current?.currentTime ?? currentTime) + keyboardSeekStepSeconds);
      } else if (bound('video.volumeUp') && !isSlider) {
        event.preventDefault();
        adjustVolume((muted ? 0 : volume) + volumeStep);
      } else if (bound('video.volumeDown') && !isSlider) {
        event.preventDefault();
        adjustVolume((muted ? 0 : volume) - volumeStep);
      } else if (bound('video.mute')) {
        event.preventDefault();
        toggleMute();
      } else if (bound('video.loop')) {
        event.preventDefault();
        toggleLoop();
      } else if (bound('video.fullscreen')) {
        event.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    bindings,
    exiting,
    menuAt,
    rateMenuOpen,
    currentTime,
    muted,
    volume,
    togglePlay,
    seekTo,
    adjustVolume,
    toggleMute,
    toggleLoop,
    toggleFullscreen,
  ]);

  const ratioFromPointer = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return clamp((clientX - rect.left) / rect.width, 0, 1);
  };

  const onTrackPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || duration <= 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const ratio = ratioFromPointer(event.clientX);
    setDragRatio(ratio);
  };

  const onTrackPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRatio === null) return;
    setDragRatio(ratioFromPointer(event.clientX));
  };

  const onTrackPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRatio === null) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const finalRatio = ratioFromPointer(event.clientX);
    setDragRatio(null);
    seekTo(finalRatio * duration);
  };

  const onTrackKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      seekTo(currentTime - keyboardSeekStepSeconds);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      seekTo(currentTime + keyboardSeekStepSeconds);
    } else if (event.key === 'Home') {
      event.preventDefault();
      seekTo(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      seekTo(duration);
    }
  };

  const onVideoContextMenu = (event: MouseEvent) => {
    if (!readyVideo) return;
    event.preventDefault();
    event.stopPropagation();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const playedRatio = dragRatio ?? (duration > 0 ? clamp(currentTime / duration, 0, 1) : 0);
  const displayedTime = dragRatio !== null && duration > 0 ? dragRatio * duration : currentTime;
  const aspectWidth = segment.width && segment.width > 0 ? segment.width : 16;
  const aspectHeight = segment.height && segment.height > 0 ? segment.height : 9;
  const showChrome =
    controlsVisible ||
    rateMenuOpen ||
    busyAction !== undefined ||
    !playing ||
    buffering ||
    loadState.status !== 'ready' ||
    Boolean(decodeError);

  const downloadProgress = loadState.status === 'loading' ? loadState.progress : undefined;
  const downloadPercent =
    downloadProgress && downloadProgress.total > 0
      ? Math.min(100, Math.round((downloadProgress.received / downloadProgress.total) * 100))
      : undefined;
  const actionPercent =
    busyAction !== undefined &&
    actionProgress &&
    actionProgress.total > 0 &&
    actionProgress.received < actionProgress.total
      ? Math.min(99, Math.round((actionProgress.received / actionProgress.total) * 100))
      : undefined;

  return (
    <div
      ref={stageRef}
      onPointerMove={scheduleHideControls}
      onClick={(event) => {
        if (event.target === event.currentTarget && !menuAt && !rateMenuOpen) onClose();
      }}
      className="relative flex size-full items-center justify-center overflow-hidden bg-viewer outline-none select-none"
    >
      {/* Top action bar */}
      <div
        className={`absolute inset-x-0 top-0 z-20 flex items-center justify-end gap-1.5 bg-gradient-to-b from-viewer/80 to-transparent px-3 py-3 transition-opacity duration-200 ${
          showChrome ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {readyVideo && (
          <>
            {actionPercent !== undefined && (
              <span className="mr-1 text-viewer-foreground/80 text-xs tabular-nums">
                {busyAction === 'save' ? '正在保存' : '正在缓存'} {actionPercent}%
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="保存视频"
              isDisabled={busyAction !== undefined}
              onPress={() => void handleSave()}
              className="text-viewer-foreground/90 hover:bg-viewer-foreground/15 hover:text-viewer-foreground"
            >
              {busyAction === 'save' ? (
                <Spinner color="current" size="sm" className="size-4" />
              ) : (
                <Download className="size-4.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="用系统播放器打开"
              isDisabled={busyAction !== undefined}
              onPress={() => void handleOpenExternal()}
              className="text-viewer-foreground/90 hover:bg-viewer-foreground/15 hover:text-viewer-foreground"
            >
              {busyAction === 'open' ? (
                <Spinner color="current" size="sm" className="size-4" />
              ) : (
                <ExternalLink className="size-4.5" />
              )}
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          aria-label="关闭"
          onPress={onClose}
          className="text-viewer-foreground hover:bg-viewer-foreground/15"
        >
          <X className="size-5" />
        </Button>
      </div>

      {/* Loading / downloading state with poster backdrop to avoid layout jump */}
      {loadState.status === 'loading' && (
        <div
          onClick={(event) => event.stopPropagation()}
          className="relative flex max-h-[82vh] max-w-[88vw] items-center justify-center overflow-hidden rounded-xl bg-viewer-foreground/5 ring-1 ring-viewer-foreground/10"
          style={{
            aspectRatio: `${aspectWidth} / ${aspectHeight}`,
            width: aspectWidth >= aspectHeight ? 'min(760px, 88vw)' : undefined,
            height: aspectHeight > aspectWidth ? 'min(640px, 82vh)' : undefined,
          }}
        >
          {posterSrc && (
            <img
              src={posterSrc}
              alt="视频封面"
              draggable={false}
              className="size-full object-contain opacity-45 blur-[1px]"
            />
          )}
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-viewer/45 px-6 text-center text-viewer-foreground">
            <Spinner color="current" size="md" />
            <div className="flex flex-col items-center gap-1">
              <p className="font-medium text-sm">
                {downloadPercent !== undefined ? `正在加载视频 ${downloadPercent}%` : '正在加载视频'}
              </p>
              {downloadProgress && downloadProgress.received > 0 && (
                <p className="text-viewer-foreground/75 text-xs tabular-nums">
                  {downloadProgress.total > 0
                    ? `${fileSize(downloadProgress.received)} / ${fileSize(downloadProgress.total)}`
                    : fileSize(downloadProgress.received)}
                </p>
              )}
            </div>
            {downloadPercent !== undefined && (
              <div className="h-1.5 w-44 overflow-hidden rounded-full bg-viewer-foreground/20">
                <div
                  className="h-full rounded-full bg-viewer-foreground transition-[width] duration-150"
                  style={{ width: `${downloadPercent}%` }}
                />
              </div>
            )}
            <Button variant="secondary" size="sm" onPress={onClose} className="mt-1">
              取消
            </Button>
          </div>
        </div>
      )}

      {/* Download failure */}
      {loadState.status === 'error' && (
        <div
          onClick={(event) => event.stopPropagation()}
          className="flex max-w-sm flex-col items-center gap-3 px-6 text-center text-viewer-foreground"
        >
          <AlertCircle className="size-8 text-danger" aria-hidden="true" />
          <p className="text-danger text-sm">{loadState.message}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {externalUrl && (
              <Button variant="primary" size="sm" onPress={handleOpenInBrowser}>
                <ExternalLink className="size-3.5" aria-hidden="true" />
                在浏览器打开
              </Button>
            )}
            <Button variant="secondary" size="sm" onPress={handleRetry}>
              <RotateCw className="size-3.5" aria-hidden="true" />
              重试
            </Button>
          </div>
        </div>
      )}

      {/* Ready video stage */}
      {readyVideo && !decodeError && (
        <div
          className={`relative flex items-center justify-center ${
            fullscreen ? 'size-full' : 'max-h-[calc(100vh-5rem)] max-w-[calc(100vw-3rem)]'
          }`}
          onClick={(event) => event.stopPropagation()}
        >
          <video
            ref={videoRef}
            src={readyVideo.src}
            poster={posterSrc}
            loop={loop}
            playsInline
            preload="auto"
            onClick={togglePlay}
            onDoubleClick={toggleFullscreen}
            onContextMenu={onVideoContextMenu}
            className={`cursor-pointer bg-viewer object-contain outline-none ${
              fullscreen ? 'size-full' : 'max-h-[calc(100vh-5rem)] max-w-[calc(100vw-3rem)] rounded-lg'
            }`}
          />
          {toggleFeedback && !buffering && (
            <span
              key={toggleFeedback.seq}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <span className="flex size-14 items-center justify-center rounded-full bg-viewer/65 text-viewer-foreground shadow-sm backdrop-blur-xs motion-safe:animate-pulse-out motion-reduce:hidden">
                {toggleFeedback.kind === 'play' ? (
                  <Play className="size-6 translate-x-0.5 fill-current" />
                ) : (
                  <Pause className="size-6 fill-current" />
                )}
              </span>
            </span>
          )}
          {buffering && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="flex size-12 items-center justify-center rounded-full bg-viewer/65 text-viewer-foreground backdrop-blur-xs">
                <Spinner color="current" size="sm" />
              </span>
            </span>
          )}
        </div>
      )}

      {/* Codec / playback failure fallback */}
      {readyVideo && decodeError && (
        <div
          onClick={(event) => event.stopPropagation()}
          className="flex max-w-sm flex-col items-center gap-4 rounded-2xl bg-viewer/85 px-6 py-6 text-center text-viewer-foreground ring-1 ring-viewer-foreground/15 backdrop-blur-md"
        >
          <AlertCircle className="size-8 text-danger" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <p className="font-medium text-sm">无法在此窗口播放该视频</p>
            <p className="text-viewer-foreground/75 text-xs leading-relaxed">
              {decodeError === 'unsupported'
                ? '不支持该视频编码，可用系统播放器打开。'
                : '视频解码出错，可重试或用系统播放器打开。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              variant="primary"
              size="sm"
              isPending={busyAction === 'open'}
              onPress={() => void handleOpenExternal()}
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              用系统播放器打开
            </Button>
            <Button variant="secondary" size="sm" isPending={busyAction === 'save'} onPress={() => void handleSave()}>
              <Download className="size-3.5" aria-hidden="true" />
              保存视频
            </Button>
            <Button variant="ghost" size="sm" onPress={handleRetry} className="text-viewer-foreground/85">
              <RotateCw className="size-3.5" aria-hidden="true" />
              重试
            </Button>
          </div>
        </div>
      )}

      {/* Bottom control bar */}
      {readyVideo && !decodeError && (
        <div
          onClick={(event) => event.stopPropagation()}
          onPointerEnter={() => {
            clearTimeout(hideTimerRef.current);
            setControlsVisible(true);
          }}
          onPointerLeave={scheduleHideControls}
          className={`absolute inset-x-4 bottom-4 z-20 mx-auto flex max-w-2xl flex-col gap-2 rounded-2xl bg-viewer/80 px-4 py-2.5 text-viewer-foreground ring-1 ring-viewer-foreground/15 backdrop-blur-md transition-[opacity,translate] motion-reduce:transition-none ${
            showChrome
              ? 'translate-y-0 opacity-100 duration-220 ease-spring-gentle'
              : 'pointer-events-none translate-y-2 opacity-0 duration-160 ease-exit'
          }`}
        >
          {/* Scrubbable progress bar */}
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="播放进度"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(displayedTime)}
            aria-valuetext={`${formatClock(displayedTime)} / ${formatClock(duration)}`}
            onPointerDown={onTrackPointerDown}
            onPointerMove={onTrackPointerMove}
            onPointerUp={onTrackPointerUp}
            onPointerCancel={() => setDragRatio(null)}
            onKeyDown={onTrackKeyDown}
            className="group relative flex h-4 cursor-pointer items-center outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <div className="relative h-1 w-full overflow-hidden rounded-full bg-viewer-foreground/25 transition-[height] group-hover:h-1.5">
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-viewer-foreground/35"
                style={{ width: `${bufferedRatio * 100}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-viewer-foreground"
                style={{ width: `${playedRatio * 100}%` }}
              />
            </div>
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-viewer-foreground shadow-sm transition-[opacity,scale] motion-reduce:transition-none ${
                dragRatio !== null
                  ? 'scale-110 opacity-100 duration-180 ease-spring'
                  : 'scale-50 opacity-0 duration-140 ease-exit group-hover:scale-100 group-hover:opacity-100 group-hover:duration-180 group-hover:ease-spring group-focus-visible:scale-100 group-focus-visible:opacity-100 group-focus-visible:duration-180 group-focus-visible:ease-spring'
              }`}
              style={{ left: `${playedRatio * 100}%` }}
            />
          </div>

          {/* Transport, time, volume, rate, fullscreen */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label={playing ? '暂停' : '播放'}
                onPress={togglePlay}
                className="text-viewer-foreground hover:bg-viewer-foreground/15"
              >
                {playing ? (
                  <Pause className="size-4.5 fill-current" />
                ) : (
                  <Play className="size-4.5 translate-x-0.5 fill-current" />
                )}
              </Button>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  aria-label={muted || volume === 0 ? '取消静音' : '静音'}
                  onPress={toggleMute}
                  className="text-viewer-foreground/90 hover:bg-viewer-foreground/15 hover:text-viewer-foreground"
                >
                  {muted || volume === 0 ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                </Button>
                <input
                  type="range"
                  aria-label="音量"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(event) => adjustVolume(Number(event.currentTarget.value))}
                  className="h-1 w-16 cursor-pointer accent-current opacity-85 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                />
              </div>
              <span className="ml-1 text-viewer-foreground/85 text-xs tabular-nums">
                {formatClock(displayedTime)}
                <span className="mx-1 opacity-55">/</span>
                {formatClock(duration)}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label={loop ? '关闭循环播放' : '循环播放'}
                aria-pressed={loop}
                onPress={toggleLoop}
                className={
                  loop
                    ? 'bg-viewer-foreground/20 text-viewer-foreground hover:bg-viewer-foreground/25'
                    : 'text-viewer-foreground/70 hover:bg-viewer-foreground/15 hover:text-viewer-foreground'
                }
              >
                <Repeat className="size-4" />
              </Button>
              <Dropdown
                isOpen={rateMenuOpen}
                onOpenChange={(open) => {
                  setRateMenuOpen(open);
                  if (open) {
                    clearTimeout(hideTimerRef.current);
                    setControlsVisible(true);
                  } else {
                    scheduleHideControls();
                  }
                }}
              >
                <Dropdown.Trigger
                  aria-label={`播放倍速 ${formatRate(playbackRate)}`}
                  className="inline-flex h-8 min-w-11 cursor-pointer items-center justify-center rounded-lg px-2 text-viewer-foreground/90 text-xs tabular-nums outline-none transition-colors hover:bg-viewer-foreground/15 hover:text-viewer-foreground focus-visible:ring-2 focus-visible:ring-focus"
                >
                  {formatRate(playbackRate)}
                </Dropdown.Trigger>
                <Dropdown.Popover placement="top end" offset={8} className="app-no-drag min-w-24 rounded-xl">
                  <Dropdown.Menu
                    aria-label="选择播放倍速"
                    selectionMode="single"
                    disallowEmptySelection
                    selectedKeys={new Set([String(playbackRate)])}
                    onSelectionChange={selectRate}
                    className="gap-0.5"
                  >
                    {playbackRates.map((rate) => {
                      const label = formatRate(rate);
                      return (
                        <Dropdown.Item
                          key={rate}
                          id={String(rate)}
                          textValue={label}
                          className="min-h-8 rounded-lg py-1 text-sm"
                        >
                          <Dropdown.ItemIndicator />
                          <Label className="tabular-nums">{label}</Label>
                        </Dropdown.Item>
                      );
                    })}
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label={fullscreen ? '退出全屏' : '全屏'}
                onPress={toggleFullscreen}
                className="text-viewer-foreground/90 hover:bg-viewer-foreground/15 hover:text-viewer-foreground"
              >
                {fullscreen ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="视频操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'loop') toggleLoop();
            if (key === 'save') void handleSave();
            if (key === 'open-external') void handleOpenExternal();
            if (key === 'open-browser') handleOpenInBrowser();
          }}
        >
          <ContextMenuItem
            id="loop"
            icon={<Repeat className="size-3.5" />}
            label={loop ? '关闭循环播放' : '循环播放'}
          />
          <ContextMenuItem id="save" icon={<Download className="size-3.5" />} label="保存视频" />
          <ContextMenuItem id="open-external" icon={<ExternalLink className="size-3.5" />} label="用系统播放器打开" />
          {externalUrl && (
            <ContextMenuItem id="open-browser" icon={<ExternalLink className="size-3.5" />} label="在浏览器打开" />
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </div>
  );
}
