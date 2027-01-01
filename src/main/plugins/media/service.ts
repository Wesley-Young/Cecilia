import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { ImageFormat } from '@acidify/cecilia-core/model/segment';
import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { CacheLimitPrefs, ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';
import {
  AvatarCache,
  type AvatarCacheUpdate,
  type AvatarResponse,
  type AvatarSize,
  type CachedAvatar,
} from './avatars.ts';
import { ClipboardImageCache, type CopiedImageMeta } from './clipboard-cache.ts';
import { CustomFaceAssetCache } from './custom-faces.ts';
import { type FaceAdvRequest, FaceAssetCache, type FaceBaseRequest } from './faces.ts';
import {
  type CachedImage,
  type CachedImageFile,
  type CachedImagePath,
  ImageCache,
  type ImageCacheProgressUpdate,
  type ImageCacheUsage,
} from './image-cache.ts';
import { type ImageDownloadEvent, ImageDownloader, type StagedImage } from './images.ts';
import {
  type CachedVideo,
  type PreparedVideoStream,
  type SaveVideoResult,
  VideoCache,
  type VideoCacheEvent,
  type VideoCacheUsage,
  type VideoRefererKind,
  type VideoSaveDirectEvent,
  type VideoStreamHandle,
} from './video.ts';
import {
  type CachedVoice,
  type DecodedVoice,
  type EncodedVoice,
  VoiceCache,
  type VoiceDecodeOptions,
  type VoiceDecodeResult,
  type VoiceEncodeOptions,
  type VoiceEncodeResult,
} from './voice.ts';

export interface MediaCacheOptions {
  facesDir: string;
  avatarsDir: string;
  clipboardDir: string;
  profilesDir: string;
  downloadsDir: string;
  mock: boolean;
}

const bytesPerMiB = 1024 * 1024;

/**
 * Local client-side media asset cache owned by the main process: global system face packages, global peer avatars,
 * per-profile custom face images, cached chat images, decoded SILK V3 voice WAVs, cached chat videos, and staged
 * remote image downloads.
 * All fetches connect directly to CDN without routing through the proxy session.
 */
export class MediaCacheService {
  static readonly token = serviceToken<MediaCacheService>('cecilia/MediaCacheService');
  private readonly prefs: ShellPrefsStore;
  private readonly accounts: AccountBackend;
  private readonly faces: FaceAssetCache;
  private readonly avatars: AvatarCache;
  private readonly clipboardCache: ClipboardImageCache;
  private readonly customFaces: CustomFaceAssetCache;
  private readonly imageCache: ImageCache;
  private readonly voice: VoiceCache;
  private readonly video: VideoCache;
  private readonly images: ImageDownloader;
  private offPrefs: (() => void) | undefined;

  constructor(
    options: MediaCacheOptions,
    window: WindowService,
    prefs: ShellPrefsStore,
    accounts: AccountBackend,
    logger: Logger,
  ) {
    this.prefs = prefs;
    this.accounts = accounts;
    const limits = prefs.get().cacheLimits;
    this.faces = new FaceAssetCache(options.facesDir, logger, limits.faceMaxPackages);
    this.avatars = new AvatarCache(options.avatarsDir, options.mock, logger);
    this.clipboardCache = new ClipboardImageCache(options.clipboardDir, logger);
    this.customFaces = new CustomFaceAssetCache(options.profilesDir, logger);
    this.imageCache = new ImageCache(options.profilesDir, logger, limits.imageMaxMb * bytesPerMiB);
    this.voice = new VoiceCache(options.profilesDir, logger, limits.voiceMaxMb * bytesPerMiB);
    this.video = new VideoCache(
      options.profilesDir,
      options.downloadsDir,
      window,
      logger,
      limits.videoMaxMb * bytesPerMiB,
    );
    this.images = new ImageDownloader(logger);
  }

  start() {
    this.clipboardCache.start();
    this.offPrefs = this.prefs.onChange((prefs) => {
      this.applyLimits(prefs.cacheLimits);
    });
  }

  private applyLimits(limits: CacheLimitPrefs) {
    const activeId = this.accounts.getAccountsState().activeId;
    this.faces.setMaxCachedPackages(limits.faceMaxPackages);
    this.imageCache.setMaxCacheBytes(limits.imageMaxMb * bytesPerMiB, activeId);
    this.voice.setMaxCacheBytes(limits.voiceMaxMb * bytesPerMiB, activeId);
    this.video.setMaxCacheBytes(limits.videoMaxMb * bytesPerMiB, activeId);
  }

  async waitForPruning(): Promise<void> {
    await Promise.all([
      this.faces.waitForPruning(),
      this.avatars.waitForPruning(),
      this.clipboardCache.waitForPruning(),
      this.imageCache.waitForPruning(),
      this.voice.waitForPruning(),
      this.video.waitForPruning(),
    ]);
  }

  resolveAvatar(peer: Peer, size: AvatarSize, ifNoneMatch?: string): Promise<AvatarResponse | undefined> {
    return this.avatars.resolve(peer, size, ifNoneMatch);
  }

  getAvatar(peer: Peer, size: AvatarSize, options?: { awaitRefresh?: boolean }): Promise<CachedAvatar | undefined> {
    return this.avatars.get(peer, size, options);
  }

  onAvatarUpdate(listener: (update: AvatarCacheUpdate | null) => void): () => void {
    return this.avatars.onUpdate(listener);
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

  getImageCached(accountId: string, fileId: string): Promise<CachedImage | null> {
    return this.imageCache.getCached(accountId, fileId);
  }

  cacheImage(accountId: string, fileId: string, url: string, signal?: AbortSignal): Promise<CachedImage> {
    return this.imageCache.cache(accountId, fileId, url, signal);
  }

  onImageProgress(listener: (update: ImageCacheProgressUpdate | null) => void): () => void {
    return this.imageCache.onProgress(listener);
  }

  readCachedImage(profileId: string, name: string): Promise<CachedImageFile | undefined> {
    return this.imageCache.read(profileId, name);
  }

  resolveCachedImagePath(profileId: string, name: string): Promise<CachedImagePath | undefined> {
    return this.imageCache.resolveFilePath(profileId, name);
  }

  getCachedImagePath(accountId: string, fileId: string): Promise<CachedImagePath | undefined> {
    return this.imageCache.getCachedFilePath(accountId, fileId);
  }

  stageClipboardImageFromFile(sourcePath: string, format: ImageFormat, keyHint?: string): Promise<string> {
    return this.clipboardCache.stageFromFile(sourcePath, format, keyHint);
  }

  stageClipboardImageFromBuffer(buffer: Uint8Array, format: ImageFormat): Promise<string> {
    return this.clipboardCache.stageFromBuffer(buffer, format);
  }

  rememberCopiedImage(filePath: string, meta: CopiedImageMeta) {
    this.clipboardCache.rememberCopiedImage(filePath, meta);
  }

  lookupCopiedImage(filePath: string): CopiedImageMeta | undefined {
    return this.clipboardCache.lookupCopiedImage(filePath);
  }

  getImageCacheUsage(profileId: string): Promise<ImageCacheUsage> {
    return this.imageCache.usage(profileId);
  }

  getVoiceCached(accountId: string, fileId: string): Promise<CachedVoice | null> {
    return this.voice.getCached(accountId, fileId);
  }

  getCachedVoicePath(accountId: string, fileId: string): Promise<string | null> {
    return this.voice.getCachedFilePath(accountId, fileId);
  }

  cacheVoice(accountId: string, fileId: string, url: string): Promise<CachedVoice> {
    return this.voice.cache(accountId, fileId, url);
  }

  encodeVoice(dataBase64: string, options: VoiceEncodeOptions): Promise<EncodedVoice> {
    return this.voice.encode(dataBase64, options);
  }

  encodeVoiceBytes(input: Uint8Array, options: VoiceEncodeOptions): Promise<VoiceEncodeResult> {
    return this.voice.encodeBytes(input, options);
  }

  decodeVoice(silkBase64: string, options?: VoiceDecodeOptions): Promise<DecodedVoice> {
    return this.voice.decode(silkBase64, options);
  }

  decodeVoiceBytes(silk: Uint8Array, options?: VoiceDecodeOptions): Promise<VoiceDecodeResult> {
    return this.voice.decodeBytes(silk, options);
  }

  getVideoCached(accountId: string, fileId: string): Promise<CachedVideo | null> {
    return this.video.getCached(accountId, fileId);
  }

  getVideoCacheUsage(profileId: string): Promise<VideoCacheUsage> {
    return this.video.usage(profileId);
  }

  getImportedVideoUsage(profileId: string): Promise<VideoCacheUsage> {
    return this.video.importedUsage(profileId);
  }

  cacheVideo(
    accountId: string,
    fileId: string,
    url: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): AsyncGenerator<VideoCacheEvent> {
    return this.video.cache(accountId, fileId, url, signal, referer);
  }

  prepareVideoStream(
    accountId: string,
    fileId: string,
    url: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): Promise<PreparedVideoStream> {
    return this.video.prepareStream(accountId, fileId, url, signal, referer);
  }

  releaseVideoStream(token: string): void {
    this.video.releaseStream(token);
  }

  getVideoStreamHandle(token: string): VideoStreamHandle | null {
    return this.video.getStreamHandle(token);
  }

  openVideoExternal(accountId: string, fileId: string): Promise<void> {
    return this.video.openExternal(accountId, fileId);
  }

  saveVideo(accountId: string, fileId: string, suggestedName?: string): Promise<SaveVideoResult> {
    return this.video.saveAs(accountId, fileId, suggestedName);
  }

  saveVideoDirect(
    accountId: string,
    fileId: string,
    url: string,
    suggestedName?: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): AsyncGenerator<VideoSaveDirectEvent> {
    return this.video.saveDirectAs(accountId, fileId, url, suggestedName, signal, referer);
  }

  downloadImage(src: string, signal?: AbortSignal): AsyncGenerator<ImageDownloadEvent> {
    return this.images.download(src, signal);
  }

  takeStagedImage(token: string): StagedImage | undefined {
    return this.images.takeStaged(token);
  }

  clearFaces(): Promise<void> {
    return this.faces.clear();
  }

  clearAvatars(): Promise<void> {
    return this.avatars.clear();
  }

  clearCustomFaces(accountId: string): Promise<void> {
    return this.customFaces.clear(accountId);
  }

  clearImages(accountId: string): Promise<void> {
    return this.imageCache.clear(accountId);
  }

  clearVoice(accountId: string): Promise<void> {
    return this.voice.clear(accountId);
  }

  clearVideo(accountId: string): Promise<void> {
    return this.video.clear(accountId);
  }

  importImage(accountId: string, fileId: string, data: Uint8Array): Promise<boolean> {
    return this.imageCache.importLocal(accountId, fileId, data);
  }

  importVoice(accountId: string, fileId: string, raw: Uint8Array): Promise<boolean> {
    return this.voice.importLocal(accountId, fileId, raw);
  }

  importVideo(accountId: string, fileId: string, srcPath: string): Promise<boolean> {
    return this.video.importLocal(accountId, fileId, srcPath);
  }

  async clearImportedMedia(accountId: string): Promise<void> {
    await Promise.all([
      this.imageCache.clearImported(accountId),
      this.voice.clearImported(accountId),
      this.video.clearImported(accountId),
    ]);
  }

  dispose() {
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.faces.dispose();
    this.avatars.dispose();
    this.customFaces.dispose();
    this.imageCache.dispose();
    this.voice.dispose();
    this.video.dispose();
    this.images.dispose();
  }
}
