const codeFileExt = /\.(?:[cm]?ts|tsx)$/i;
const videoFileExt = /\.(?:mp4|m4v|mov|webm|mkv|ogv|3gp|avi|flv|wmv)$/i;

/** Default long-edge cap (px) for extracted video cover thumbnails. */
const defaultMaxThumbSide = 960;
/** Default JPEG encoding quality for extracted video cover thumbnails. */
const defaultThumbQuality = 0.85;
/** Default overall timeout waiting for metadata and frame decode, in ms. */
const defaultProbeTimeoutMs = 12_000;
/** Fallback delay when a container's seek index stalls after `loadedmetadata`, in ms. */
const seekFallbackMs = 2_500;

export interface ProbedVideo {
  /** Display width in pixels (with container rotation already applied by Chromium). */
  width: number;
  /** Display height in pixels (with container rotation already applied by Chromium). */
  height: number;
  /** Duration rounded to whole seconds (`>= 1`). */
  duration: number;
  /** Extracted JPEG cover bytes. */
  thumb: Uint8Array;
  thumbFormat: 'jpeg';
  /** Width of the exported thumbnail in pixels. */
  thumbWidth: number;
  /** Height of the exported thumbnail in pixels. */
  thumbHeight: number;
}

export interface ProbeVideoOptions {
  maxThumbSide?: number;
  quality?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Whether a dropped or pasted `File` looks like a video by extension or MIME type.
 * Explicitly excludes TypeScript source files (`.ts` / `.tsx` / `video/mp2t`).
 */
export function isVideoFile(file: File): boolean {
  if (codeFileExt.test(file.name)) return false;
  if (videoFileExt.test(file.name)) return true;
  const mime = file.type.toLowerCase();
  return mime.startsWith('video/') && mime !== 'video/mp2t';
}

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

/**
 * Extracts display dimensions, duration, and a JPEG cover frame from a local video `File` using Chromium's built-in
 * `<video>` decoder and `<canvas>` without reading the full video into renderer memory.
 */
export async function probeVideo(file: File, options?: ProbeVideoOptions): Promise<ProbedVideo> {
  const maxThumbSide = options?.maxThumbSide ?? defaultMaxThumbSide;
  const quality = options?.quality ?? defaultThumbQuality;
  const timeoutMs = options?.timeoutMs ?? defaultProbeTimeoutMs;
  const signal = options?.signal;

  if (signal?.aborted) throw abortError();
  if (file.size <= 0) throw new Error('不能发送空视频');

  const url = URL.createObjectURL(file);
  try {
    return await new Promise<ProbedVideo>((resolve, reject) => {
      const video = document.createElement('video');
      let settled = false;
      let capturing = false;
      let sought = false;
      let seekTimer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        clearTimeout(timeout);
        clearTimeout(seekTimer);
        signal?.removeEventListener('abort', onAbort);
        video.onloadedmetadata = null;
        video.onloadeddata = null;
        video.onseeked = null;
        video.onerror = null;
        video.pause();
        video.removeAttribute('src');
        video.load();
      };

      const finish = (result: ProbedVideo) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };

      const onAbort = () => fail(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });

      const timeout = setTimeout(() => {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
          captureFrame();
          return;
        }
        fail(new Error('解析视频超时，可能是不支持的格式'));
      }, timeoutMs);

      const captureFrame = () => {
        if (settled || capturing) return;
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (width <= 0 || height <= 0) {
          fail(new Error('未检测到视频画面，可能是不支持的编码格式'));
          return;
        }
        capturing = true;
        clearTimeout(seekTimer);

        const rawDuration = video.duration;
        const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.max(1, Math.round(rawDuration)) : 1;
        const scale = Math.min(1, maxThumbSide / Math.max(width, height));
        const thumbWidth = Math.max(1, Math.round(width * scale));
        const thumbHeight = Math.max(1, Math.round(height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = thumbWidth;
        canvas.height = thumbHeight;
        try {
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            fail(new Error('无法生成视频封面'));
            return;
          }
          ctx.drawImage(video, 0, 0, thumbWidth, thumbHeight);
          canvas.toBlob(
            (blob) => {
              canvas.width = 0;
              canvas.height = 0;
              if (!blob) {
                fail(new Error('无法生成视频封面'));
                return;
              }
              void blob
                .arrayBuffer()
                .then((buffer) => {
                  const thumb = new Uint8Array(buffer);
                  if (thumb.byteLength === 0) {
                    fail(new Error('无法生成视频封面'));
                    return;
                  }
                  finish({
                    width,
                    height,
                    duration,
                    thumb,
                    thumbFormat: 'jpeg',
                    thumbWidth,
                    thumbHeight,
                  });
                })
                .catch(() => fail(new Error('无法读取视频封面数据')));
            },
            'image/jpeg',
            quality,
          );
        } catch {
          canvas.width = 0;
          canvas.height = 0;
          fail(new Error('无法生成视频封面'));
        }
      };

      const startSeekOrCapture = () => {
        if (settled || capturing || sought) return;
        const rawDuration = video.duration;
        if (Number.isFinite(rawDuration) && rawDuration > 0.25) {
          sought = true;
          const target = Math.min(0.1, rawDuration * 0.1);
          seekTimer = setTimeout(() => {
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) captureFrame();
          }, seekFallbackMs);
          try {
            video.currentTime = target;
          } catch {
            sought = false;
            clearTimeout(seekTimer);
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) captureFrame();
          }
          return;
        }
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          captureFrame();
        }
      };

      video.preload = 'auto';
      video.muted = true;
      video.playsInline = true;
      video.onloadedmetadata = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          startSeekOrCapture();
        }
      };
      video.onloadeddata = () => {
        if (!sought) startSeekOrCapture();
      };
      video.onseeked = () => {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) captureFrame();
      };
      video.onerror = () => fail(new Error('无法解码该视频，可能是不支持的编码格式'));
      video.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
