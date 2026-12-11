import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { WindowService } from '#main/plugins/window/service.ts';
import { CustomFaceAssetCache } from './custom-faces.ts';
import { type FaceAdvRequest, FaceAssetCache, type FaceBaseRequest } from './faces.ts';
import { type ImageDownloadEvent, ImageDownloader, type StagedImage } from './images.ts';
import { type CachedVideo, type SaveVideoResult, VideoCache, type VideoCacheEvent } from './video.ts';
import { type CachedVoice, VoiceCache } from './voice.ts';

export interface MediaCacheOptions {
  facesDir: string;
  profilesDir: string;
  downloadsDir: string;
}

/**
 * Local client-side media asset cache owned by the main process: global system face packages, per-profile custom
 * face images, decoded SILK V3 voice WAVs, cached chat videos, and staged remote image downloads. All fetches connect
 * directly to CDN without routing through the proxy session.
 */
export class MediaCacheService {
  static readonly token = serviceToken<MediaCacheService>('cecilia/MediaCacheService');
  private readonly faces: FaceAssetCache;
  private readonly customFaces: CustomFaceAssetCache;
  private readonly voice: VoiceCache;
  private readonly video: VideoCache;
  private readonly images: ImageDownloader;

  constructor(options: MediaCacheOptions, window: WindowService, logger: Logger) {
    this.faces = new FaceAssetCache(options.facesDir, logger);
    this.customFaces = new CustomFaceAssetCache(options.profilesDir, logger);
    this.voice = new VoiceCache(options.profilesDir, logger);
    this.video = new VideoCache(options.profilesDir, options.downloadsDir, window, logger);
    this.images = new ImageDownloader(logger);
  }

  getFaceBase(request: FaceBaseRequest) {
    return this.faces.getBase(request);
  }

  getFaceAdv(request: FaceAdvRequest) {
    return this.faces.getAdv(request);
  }

  getCustomFace(accountId: string, url: string) {
    return this.customFaces.getAsset(accountId, url);
  }

  reloadCustomFace(accountId: string, url: string) {
    return this.customFaces.reloadAsset(accountId, url);
  }

  getVoiceCached(accountId: string, fileId: string): Promise<CachedVoice | null> {
    return this.voice.getCached(accountId, fileId);
  }

  cacheVoice(accountId: string, fileId: string, url: string): Promise<CachedVoice> {
    return this.voice.cache(accountId, fileId, url);
  }

  getVideoCached(accountId: string, fileId: string): Promise<CachedVideo | null> {
    return this.video.getCached(accountId, fileId);
  }

  cacheVideo(accountId: string, fileId: string, url: string, signal?: AbortSignal): AsyncGenerator<VideoCacheEvent> {
    return this.video.cache(accountId, fileId, url, signal);
  }

  openVideoExternal(accountId: string, fileId: string): Promise<void> {
    return this.video.openExternal(accountId, fileId);
  }

  saveVideo(accountId: string, fileId: string, suggestedName?: string): Promise<SaveVideoResult> {
    return this.video.saveAs(accountId, fileId, suggestedName);
  }

  downloadImage(src: string, signal?: AbortSignal): AsyncGenerator<ImageDownloadEvent> {
    return this.images.download(src, signal);
  }

  takeStagedImage(token: string): StagedImage | undefined {
    return this.images.takeStaged(token);
  }

  dispose() {
    this.faces.dispose();
    this.customFaces.dispose();
    this.voice.dispose();
    this.video.dispose();
    this.images.dispose();
  }
}
