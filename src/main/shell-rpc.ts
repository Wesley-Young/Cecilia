import {
  type ApplyPluginUpdateResult,
  type ExtensionCacheCategory,
  type ExtensionEvent,
  type ExtensionStorageScope,
  type ExtensionsState,
  type ExternalPluginInstallPreview,
  extensionCacheCategories,
  extensionIdPattern,
  extensionMethodPattern,
  extensionStorageScopes,
  type GitHubPluginPreview,
  githubRepoPattern,
  maxPluginZipFileBytes,
  type PluginUpdatesState,
} from '@acidify/cecilia-core/model/extension';
import type { CustomFaceAsset, FaceAdvAsset, FaceBaseAsset } from '@acidify/cecilia-core/model/face';
import { keybindingActions, maxChordsPerAction } from '@acidify/cecilia-core/model/keybinding';
import type { NotificationScene, Peer } from '@acidify/cecilia-core/model/peer';
import {
  type FileDownloadState,
  type ImageFormat,
  type ImageSubType,
  maxImageSize,
  sniffImageFormat,
} from '@acidify/cecilia-core/model/segment';
import {
  appInfoPlatforms,
  customAppInfoId,
  isValidSubAppId,
  parseAppInfoBuild,
  validateSignUrl,
} from '@acidify/cecilia-core/model/settings';
import type { AccountsState, AddAccountInput } from '@acidify/cecilia-core/profiles';
import { type inferRouterInputs, type inferRouterOutputs, initTRPC, TRPCError } from '@trpc/server';
import { ClipboardItem, clipboard, nativeImage, net, shell, systemPreferences } from 'electron';
import { z } from 'zod';

import type {
  ApplyBackendInput,
  BackendState,
  TestRemoteInput,
  TestRemoteResult,
} from '#main/plugins/accounts/service.ts';
import { isThemeChoice, themeSummaries } from '#main/plugins/appearance/themes.ts';
import { type CustomCssState, maxCustomCssLength } from '#main/plugins/custom-css/service.ts';
import type {
  CollectionDownloadRequest,
  DownloadedFileEntry,
  DownloadResult,
  DownloadUpdate,
  LocalDownloadRequest,
} from '#main/plugins/downloads/service.ts';
import type { AvatarCacheUpdate, AvatarSize, CachedAvatar } from '#main/plugins/media/avatars.ts';
import type { CopiedImageMeta } from '#main/plugins/media/clipboard-cache.ts';
import type { FaceAdvRequest, FaceBaseRequest } from '#main/plugins/media/faces.ts';
import type {
  CachedImage,
  CachedImageFile,
  CachedImagePath,
  ImageCacheProgressUpdate,
} from '#main/plugins/media/image-cache.ts';
import type { ImageDownloadEvent } from '#main/plugins/media/images.ts';
import type {
  CachedVideo,
  PreparedVideoStream,
  SaveVideoResult,
  VideoCacheEvent,
  VideoRefererKind,
  VideoSaveDirectEvent,
} from '#main/plugins/media/video.ts';
import {
  type CachedVoice,
  type DecodedVoice,
  type EncodedVoice,
  type VoiceCodecSampleRate,
  type VoiceDecodeOptions,
  type VoiceEncodeOptions,
  voiceCodecSampleRates,
} from '#main/plugins/media/voice.ts';
import type { NoticesState } from '#main/plugins/notices/schema.ts';
import type {
  NtqqDetectResult,
  NtqqImportOptions,
  NtqqImportProgress,
  NtqqSourceInfo,
} from '#main/plugins/ntqq-import/schema.ts';
import {
  accentPresets,
  fontStyles,
  maxFaceCachePackages,
  maxImageCacheMb,
  maxMessageFontSize,
  maxPinnedNavModules,
  maxVideoCacheMb,
  maxVoiceCacheMb,
  maxZoom,
  minFaceCachePackages,
  minImageCacheMb,
  minMessageFontSize,
  minVideoCacheMb,
  minVoiceCacheMb,
  minZoom,
  normalizeProxyUrl,
  normalizeUiFont,
  type ShellPrefs,
  type ShellPrefsPatch,
  type TelemetryConsent,
  zoomStep,
} from '#main/plugins/prefs/service.ts';
import { parseAvatarPath } from '#main/plugins/protocol/avatars.ts';
import type { CachedCollectionMedia } from '#main/plugins/protocol/collection-media.ts';
import { parseImagePath } from '#main/plugins/protocol/images.ts';
import type { CachedQzoneMedia } from '#main/plugins/protocol/qzone-media.ts';
import {
  appOrigin,
  avatarsPrefix,
  collectionMediaPath,
  imagesPrefix,
  qzoneMediaPath,
} from '#main/plugins/protocol/scheme.ts';
import {
  type ClearableCacheCategoryId,
  type ClearCacheResult,
  clearableCacheCategoryIds,
  type LocalStorageStats,
  type StorageFolderTarget,
  storageFolderTargets,
} from '#main/plugins/storage/schema.ts';
import type { TelemetryReportErrorInput, TelemetryState } from '#main/plugins/telemetry/schema.ts';
import type { UpdateState } from '#main/plugins/updater/schema.ts';

import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const t = initTRPC.create({
  isServer: true,
  errorFormatter({ shape, error }) {
    const validation = error.cause instanceof z.ZodError ? error.cause : undefined;
    return {
      ...shape,
      message:
        error.code === 'INTERNAL_SERVER_ERROR'
          ? '操作失败，请稍后重试'
          : (validation?.issues[0]?.message ?? shape.message),
      data: {
        ...shape.data,
        stack: undefined,
        fieldErrors: validation ? (z.flattenError(validation).fieldErrors as Record<string, string[]>) : undefined,
      },
    };
  },
});

const customAppInfoInput = z.object({
  platform: z.enum(appInfoPlatforms, { error: '请选择平台' }),
  version: z
    .string({ error: '请填写版本号' })
    .trim()
    .min(1, '请填写版本号')
    .refine((value) => parseAppInfoBuild(value) !== null, '版本号格式不正确，如 3.2.35-54395'),
  subAppId: z.number({ error: '请填写 SubAppId' }).refine((value) => isValidSubAppId(value), 'SubAppId 不正确'),
});

const addAccountInput = z
  .object({
    uin: z
      .number({ error: '请填写 QQ 号' })
      .int('QQ 号不正确')
      .min(10000, 'QQ 号不正确')
      .max(99_999_999_999, 'QQ 号不正确'),
    signUrl: z
      .string()
      .trim()
      .superRefine((value, ctx) => {
        const error = validateSignUrl(value);
        if (error) ctx.addIssue({ code: 'custom', message: error });
      }),
    signToken: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined),
    copySignTokenFrom: z.string().min(1).optional(),
    appInfo: z.string().min(1, '请选择协议版本'),
    customAppInfo: customAppInfoInput.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.appInfo === customAppInfoId && !data.customAppInfo) {
      ctx.addIssue({ code: 'custom', path: ['customAppInfo'], message: '请填写自定义协议版本信息' });
    }
  });

const profileIdInput = z.object({ id: z.string().regex(/^uin-[1-9]\d{4,10}$/, '无效的账号标识') });

const accountIdSchema = z.string().regex(/^(mock|uin-[1-9]\d{4,10})$/, '无效的账号标识');

const peerInput = z.object({
  scene: z.enum(['friend', 'group', 'dataline']),
  uin: z.number().int().positive(),
});

export interface ShellInfo {
  name: string;
  version: string;
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  electron: string;
  /** Running against the mock client instead of a real account. */
  mock: boolean;
}

/** Opens an http(s) URL in the system browser. */
async function openExternalUrl(raw: string) {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的链接地址' });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '仅支持打开 http 或 https 链接' });
  }
  await shell.openExternal(parsed.href);
}

const imageMimeTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
} satisfies Record<ImageFormat, string>;

const mimeToImageFormat: Record<string, ImageFormat> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
};

/** Max remote non-PNG/JPEG byte size sent back to renderer for first-frame PNG bitmap fallback rasterization. */
const maxRendererRasterizeBytes = 16 * 1024 * 1024;

type CopyImageResult = { status: 'copied' } | { status: 'decode'; dataUrl?: string };

interface ReadCopiedImageResult extends CopiedImageMeta {
  fileName: string;
}

type ClipboardPartInput =
  | { type: 'text'; text: string }
  | { type: 'face'; faceId: number; summary: string }
  | { type: 'mention'; uin: number | null; name: string; peer?: string }
  | {
      type: 'image';
      fileId?: string;
      src?: string;
      dataUrl?: string;
      summary: string;
      subType?: ImageSubType;
    };

const clipboardSrcPattern = /^(\/avatars\/|\/images\/|\/qzone-media\?|\/collection-media\?|https:|data:image\/)/;

const clipboardPartInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('face'), faceId: z.number().int().nonnegative(), summary: z.string() }),
  z.object({
    type: z.literal('mention'),
    uin: z.number().int().positive().nullable(),
    name: z.string(),
    peer: z.string().optional(),
  }),
  z.object({
    type: z.literal('image'),
    fileId: z.string().min(1).optional(),
    src: z.string().optional(),
    dataUrl: z
      .string()
      .regex(/^data:image\//i)
      .optional(),
    summary: z.string(),
    subType: z.enum(['normal', 'sticker']).optional(),
  }),
]);

function escapeClipboardHtml(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function clipboardPartsPlainText(parts: readonly ClipboardPartInput[]) {
  return parts
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'mention') return part.name;
      return part.summary;
    })
    .join('');
}

function buildClipboardHtml(parts: readonly ClipboardPartInput[], resolvedImageUris: ReadonlyMap<number, string>) {
  const body = parts
    .map((part, index) => {
      if (part.type === 'face') {
        const summary = escapeClipboardHtml(part.summary);
        return `<span data-cecilia-face-id="${part.faceId}" data-cecilia-face-summary="${summary}">${summary}</span>`;
      }
      if (part.type === 'mention') {
        const uin = part.uin === null ? 'all' : String(part.uin);
        const name = escapeClipboardHtml(part.name);
        const peer = part.peer ? ` data-cecilia-peer="${escapeClipboardHtml(part.peer)}"` : '';
        return `<span data-cecilia-mention-uin="${uin}" data-cecilia-mention-name="${name}"${peer}>${name}</span>`;
      }
      if (part.type === 'image') {
        const summary = escapeClipboardHtml(part.summary);
        const fileId = part.fileId ? ` data-cecilia-image-file-id="${escapeClipboardHtml(part.fileId)}"` : '';
        const reusableSrc =
          part.src &&
          (part.src.startsWith('blob:') ||
            (!part.fileId && (part.src.startsWith('https:') || part.src.startsWith('data:image/'))))
            ? part.src
            : undefined;
        const internalSrc = reusableSrc ? ` data-cecilia-image-src="${escapeClipboardHtml(reusableSrc)}"` : '';
        const subType = part.subType ? ` data-cecilia-image-subtype="${part.subType}"` : '';
        const externalUri = resolvedImageUris.get(index);
        if (externalUri) {
          return `<img src="${escapeClipboardHtml(externalUri)}" alt="${summary}"${fileId}${internalSrc}${subType} data-cecilia-image-summary="${summary}">`;
        }
        return `<span${fileId}${internalSrc}${subType} data-cecilia-image-summary="${summary}">${summary}</span>`;
      }
      return part.text.split('\n').map(escapeClipboardHtml).join('<br>');
    })
    .join('');
  return `<span data-cecilia-clipboard="1">${body}</span>`;
}

function decodeImageDataUrl(dataUrl: string): { buffer: Buffer; format: ImageFormat; mimeType: string } {
  const match = /^data:([^;,]*)(?:;charset=[^;,]*)?;base64,([A-Za-z0-9+/=\s]*)$/i.exec(dataUrl);
  if (!match) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的图片地址' });
  const buffer = Buffer.from(match[2] ?? '', 'base64');
  if (buffer.byteLength === 0) throw new TRPCError({ code: 'BAD_REQUEST', message: '无法复制这种格式的图片' });
  if (buffer.byteLength > maxImageSize) throw new TRPCError({ code: 'BAD_REQUEST', message: '图片不能超过 30 MB' });
  const headerMime = match[1]?.trim().toLowerCase();
  const format = sniffImageFormat(buffer) ?? (headerMime ? mimeToImageFormat[headerMime] : undefined);
  if (!format) throw new TRPCError({ code: 'BAD_REQUEST', message: '无法复制这种格式的图片' });
  return { buffer, format, mimeType: imageMimeTypes[format] };
}

interface StagedClipboardImage {
  stagedPath: string;
  format: ImageFormat;
  mimeType: string;
  buffer?: Buffer;
}

async function stageImageSource(
  src: string,
  media: MediaCacheSession,
  readQzoneMedia: (url: URL) => Promise<CachedQzoneMedia | null>,
  readCollectionMedia: (url: URL) => Promise<CachedCollectionMedia | null>,
): Promise<StagedClipboardImage> {
  if (src.startsWith('data:')) {
    const { buffer, format, mimeType } = decodeImageDataUrl(src);
    const stagedPath = await media.stageClipboardImageFromBuffer(buffer, format);
    return { stagedPath, format, mimeType, buffer };
  }

  if (src.startsWith(imagesPrefix)) {
    const target = parseImagePath(src);
    const cached = target && (await media.resolveCachedImagePath(target.profileId, target.name));
    if (!cached) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片已不存在' });
    const stagedPath = await media.stageClipboardImageFromFile(
      cached.path,
      cached.format,
      `${target.profileId}:${target.name}`,
    );
    return { stagedPath, format: cached.format, mimeType: cached.mimeType };
  }

  let buffer: Buffer;
  let headerMime: string | undefined;
  if (src.startsWith(avatarsPrefix)) {
    let parsed: URL;
    try {
      parsed = new URL(src, appOrigin);
    } catch {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的图片地址' });
    }
    const target = parseAvatarPath(parsed.pathname);
    if (!target) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的图片地址' });
    const avatar = await media.getAvatar(target.peer, target.size);
    if (!avatar) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
    buffer = Buffer.from(avatar.data);
    headerMime = avatar.contentType;
  } else if (src.startsWith(`${qzoneMediaPath}?`)) {
    let parsed: URL;
    try {
      parsed = new URL(src, appOrigin);
    } catch {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的图片地址' });
    }
    const entry = await readQzoneMedia(parsed);
    if (!entry) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
    buffer = Buffer.from(entry.data);
    headerMime = entry.mimeType;
  } else if (src.startsWith(`${collectionMediaPath}?`)) {
    let parsed: URL;
    try {
      parsed = new URL(src, appOrigin);
    } catch {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的图片地址' });
    }
    const entry = await readCollectionMedia(parsed);
    if (!entry) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
    buffer = Buffer.from(entry.data);
    headerMime = entry.mimeType;
  } else {
    let response: Response;
    try {
      response = await net.fetch(src);
    } catch {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
    }
    if (!response.ok) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });

    const headerLength = response.headers.has('content-encoding')
      ? Number.NaN
      : Number(response.headers.get('content-length'));
    if (Number.isFinite(headerLength) && headerLength > maxImageSize) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '图片不能超过 30 MB' });
    }

    buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxImageSize) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '图片不能超过 30 MB' });
    }
    headerMime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  }

  const format = sniffImageFormat(buffer) ?? (headerMime ? mimeToImageFormat[headerMime] : undefined);
  if (!format) throw new TRPCError({ code: 'BAD_REQUEST', message: '无法复制这种格式的图片' });
  const stagedPath = await media.stageClipboardImageFromBuffer(buffer, format);
  return { stagedPath, format, mimeType: imageMimeTypes[format], buffer };
}

async function writeClipboardImageFile(filePath: string, pngImage?: Electron.NativeImage) {
  // Write OS-native file reference (`text/uri-list` -> CF_HDROP / NSFilenamesPboardType) so file managers, IMs, and
  // browsers get the original file (preserving up to 30 MB images and GIF/WebP animation), plus an `image/png` bitmap
  // fallback for image editors and bitmap-only paste targets. Omit `text/html` so rich-text targets never degrade.
  const item: Record<string, string | Blob> = {
    'text/uri-list': pathToFileURL(filePath).href,
  };
  if (pngImage && !pngImage.isEmpty()) {
    item['image/png'] = new Blob([new Uint8Array(pngImage.toPNG())], { type: 'image/png' });
  }
  await clipboard.write([new ClipboardItem(item)]);
}

/**
 * Stages a displayed image in the neutral clipboard cache and writes it to the OS clipboard as a copied file
 * (`text/uri-list`) with a PNG bitmap fallback.
 * Electron's `nativeImage` only decodes PNG and JPEG; for other formats (GIF, WebP, etc.) this asks the renderer
 * to rasterize a first-frame PNG fallback when feasible while keeping the original file intact on disk.
 */
async function copyImage(
  input: {
    src: string;
    fileId?: string;
    blobSrc?: string;
    summary?: string;
    subType?: ImageSubType;
    pngDataUrl?: string;
    skipPngFallback?: boolean;
  },
  media: MediaCacheSession,
  readQzoneMedia: (url: URL) => Promise<CachedQzoneMedia | null>,
  readCollectionMedia: (url: URL) => Promise<CachedCollectionMedia | null>,
): Promise<CopyImageResult> {
  const { src, fileId, blobSrc, summary, subType, pngDataUrl, skipPngFallback } = input;
  const staged = await stageImageSource(src, media, readQzoneMedia, readCollectionMedia);

  let pngImage: Electron.NativeImage | undefined;
  if (pngDataUrl) {
    const decoded = nativeImage.createFromDataURL(pngDataUrl);
    if (!decoded.isEmpty()) pngImage = decoded;
  } else if (!skipPngFallback) {
    if (staged.format === 'png' || staged.format === 'jpeg') {
      const decoded = staged.buffer
        ? nativeImage.createFromBuffer(staged.buffer)
        : nativeImage.createFromPath(staged.stagedPath);
      if (!decoded.isEmpty()) pngImage = decoded;
    } else if (src.startsWith('/') || src.startsWith('data:')) {
      return { status: 'decode' };
    } else if (staged.buffer && staged.buffer.byteLength <= maxRendererRasterizeBytes) {
      return {
        status: 'decode',
        dataUrl: `data:${staged.mimeType};base64,${staged.buffer.toString('base64')}`,
      };
    }
  }

  const rememberedSrc = blobSrc ?? (src.startsWith('https:') ? src : undefined);
  media.rememberCopiedImage(staged.stagedPath, {
    ...(fileId ? { fileId } : {}),
    ...(rememberedSrc ? { src: rememberedSrc } : {}),
    summary: summary || '[图片]',
    ...(subType ? { subType } : {}),
  });
  await writeClipboardImageFile(staged.stagedPath, pngImage);
  return { status: 'copied' };
}

async function resolvePartImageToStaged(
  part: Extract<ClipboardPartInput, { type: 'image' }>,
  activeAccountId: string | null,
  media: MediaCacheSession,
  readQzoneMedia: (url: URL) => Promise<CachedQzoneMedia | null>,
  readCollectionMedia: (url: URL) => Promise<CachedCollectionMedia | null>,
): Promise<StagedClipboardImage | undefined> {
  if (part.dataUrl) {
    return stageImageSource(part.dataUrl, media, readQzoneMedia, readCollectionMedia);
  }
  if (part.src?.startsWith(imagesPrefix)) {
    return stageImageSource(part.src, media, readQzoneMedia, readCollectionMedia);
  }
  if (part.fileId && activeAccountId) {
    const cached = await media.getCachedImagePath(activeAccountId, part.fileId);
    if (cached) {
      const stagedPath = await media.stageClipboardImageFromFile(
        cached.path,
        cached.format,
        `${activeAccountId}:${part.fileId}`,
      );
      return { stagedPath, format: cached.format, mimeType: cached.mimeType };
    }
  }
  if (part.src && clipboardSrcPattern.test(part.src)) {
    return stageImageSource(part.src, media, readQzoneMedia, readCollectionMedia);
  }
  return undefined;
}

async function copyParts(
  parts: readonly ClipboardPartInput[],
  accounts: AccountsSession,
  media: MediaCacheSession,
  readQzoneMedia: (url: URL) => Promise<CachedQzoneMedia | null>,
  readCollectionMedia: (url: URL) => Promise<CachedCollectionMedia | null>,
) {
  const plain = clipboardPartsPlainText(parts);
  if (!plain) return;
  const activeAccountId = accounts.getAccountsState().activeId;

  // A selection containing only one image is copied as a file, matching `copyImage`.
  if (parts.length === 1 && parts[0]?.type === 'image') {
    const only = parts[0];
    try {
      const staged = await resolvePartImageToStaged(only, activeAccountId, media, readQzoneMedia, readCollectionMedia);
      if (staged) {
        const pngImage =
          staged.format === 'png' || staged.format === 'jpeg'
            ? staged.buffer
              ? nativeImage.createFromBuffer(staged.buffer)
              : nativeImage.createFromPath(staged.stagedPath)
            : undefined;
        media.rememberCopiedImage(staged.stagedPath, {
          ...(only.fileId ? { fileId: only.fileId } : {}),
          ...(only.src && (only.src.startsWith('https:') || only.src.startsWith('blob:')) ? { src: only.src } : {}),
          summary: only.summary || '[图片]',
          ...(only.subType ? { subType: only.subType } : {}),
        });
        await writeClipboardImageFile(staged.stagedPath, pngImage);
        return;
      }
    } catch {
      // Fall back to structured HTML + plain text if the single image cannot be staged.
    }
  }

  const hasRich = parts.some((part) => part.type !== 'text');
  if (!hasRich) {
    await clipboard.writeText(plain);
    return;
  }

  const resolvedImageUris = new Map<number, string>();
  await Promise.all(
    parts.map(async (part, index) => {
      if (part.type !== 'image') return;
      try {
        const staged = await resolvePartImageToStaged(
          part,
          activeAccountId,
          media,
          readQzoneMedia,
          readCollectionMedia,
        );
        if (staged) {
          resolvedImageUris.set(index, pathToFileURL(staged.stagedPath).href);
          return;
        }
      } catch {
        // Fall back to external https URL or summary span below.
      }
      if (part.src?.startsWith('https:')) {
        resolvedImageUris.set(index, part.src);
      }
    }),
  );

  const html = buildClipboardHtml(parts, resolvedImageUris);
  await clipboard.write([
    new ClipboardItem({
      'text/plain': new Blob([plain], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    }),
  ]);
}

/** Max width/height (px) for the native OS drag preview icon. */
const maxDragIconSide = 96;

function buildDragIcon(staged: StagedClipboardImage, iconDataUrl?: string) {
  if (iconDataUrl) {
    const decoded = nativeImage.createFromDataURL(iconDataUrl);
    if (!decoded.isEmpty()) return decoded;
  }
  if (staged.format === 'png' || staged.format === 'jpeg') {
    const decoded = staged.buffer
      ? nativeImage.createFromBuffer(staged.buffer)
      : nativeImage.createFromPath(staged.stagedPath);
    if (!decoded.isEmpty()) {
      const { width, height } = decoded.getSize();
      if (width > maxDragIconSide || height > maxDragIconSide) {
        return width >= height
          ? decoded.resize({ width: maxDragIconSide })
          : decoded.resize({ height: maxDragIconSide });
      }
      return decoded;
    }
  }
  return undefined;
}

async function startImageDrag(
  input: { src: string; iconDataUrl?: string },
  window: WindowSession,
  media: MediaCacheSession,
  readQzoneMedia: (url: URL) => Promise<CachedQzoneMedia | null>,
  readCollectionMedia: (url: URL) => Promise<CachedCollectionMedia | null>,
) {
  const staged = await stageImageSource(input.src, media, readQzoneMedia, readCollectionMedia);
  const icon = buildDragIcon(staged, input.iconDataUrl);
  window.startDrag(staged.stagedPath, icon);
}

async function readCopiedImage(media: MediaCacheSession): Promise<ReadCopiedImageResult | null> {
  let items: Electron.ClipboardItem[];
  try {
    items = await clipboard.read();
  } catch {
    return null;
  }
  for (const item of items) {
    if (!item.types.includes('text/uri-list')) continue;
    try {
      const blob = await item.getType('text/uri-list');
      const text = await blob.text();
      const uris = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#'));
      if (uris.length !== 1) continue;
      const uri = uris[0];
      if (!uri?.startsWith('file:')) continue;
      const filePath = fileURLToPath(uri);
      const meta = media.lookupCopiedImage(filePath);
      if (meta) return { ...meta, fileName: basename(filePath) };
    } catch {
      // Ignore unavailable or malformed uri-list payloads.
    }
  }
  return null;
}

export interface WindowState {
  maximized: boolean;
}

export type WindowEditAction = 'cut' | 'copy' | 'paste';

/** The OS accent color as `#rrggbb`, or `null` where the platform does not report one. */
export interface SystemAccentState {
  color: string | null;
}

export interface WindowSession {
  getRestoredChat(): Peer | null;
  setActiveChat(peer: Peer | null, viewing?: boolean): void;
  setViewingNotifications(scene: NotificationScene | null): void;
  setViewingMail(viewing: boolean): void;
  /** Emits a peer when the user clicks an OS notification to open that conversation, or `null` on dispose. */
  onOpenChat(listener: (peer: Peer | null) => void): () => void;
  /** Emits a scene when the user clicks an OS request notification to open friend/group notifications, or `null` on dispose. */
  onOpenNotifications(listener: (scene: NotificationScene | null) => void): () => void;
  /** Emits `true` when the user clicks an OS mail notification to open QQ Mail, or `null` on dispose. */
  onOpenMail(listener: (open: boolean | null) => void): () => void;
  getState(): WindowState;
  /** Emits the latest state whenever it changes, or `null` when the service disposes. */
  onStateChange(listener: (state: WindowState | null) => void): () => void;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  edit(action: WindowEditAction): void;
  startDrag(filePath: string, icon?: Electron.NativeImage): void;
}

export interface AppearanceSession {
  getSystemAccent(): SystemAccentState;
  /** Emits the latest OS accent color whenever it changes, or `null` when the service disposes. */
  onSystemAccentChange(listener: (state: SystemAccentState | null) => void): () => void;
}

export interface ShellPrefsSession {
  get(): ShellPrefs;
  onChange(listener: (prefs: ShellPrefs) => void): () => void;
  update(patch: ShellPrefsPatch): Promise<ShellPrefs>;
}

export interface GlobalShortcutSession {
  /** The system-wide shortcuts that could not be registered, usually because another program holds them. */
  getFailed(): string[];
}

export interface ExtensionsSession {
  getState(): ExtensionsState;
  /** Emits the latest extensions snapshot whenever enablement, status or config change, or `null` on dispose. */
  onStateChange(listener: (state: ExtensionsState | null) => void): () => void;
  setEnabled(id: string, enabled: boolean): Promise<ExtensionsState>;
  updateConfig(id: string, patch: Record<string, unknown>): Promise<ExtensionsState>;
  invoke(id: string, method: string, payload: unknown, signal?: AbortSignal): Promise<unknown>;
  onPluginEvent(id: string, listener: (event: ExtensionEvent | null) => void): () => void;
  storageGet(id: string, scope: ExtensionStorageScope, key: string): Promise<unknown>;
  storageSet(id: string, scope: ExtensionStorageScope, key: string, value: unknown): Promise<void>;
  storageDelete(id: string, scope: ExtensionStorageScope, key: string): Promise<void>;
  storageKeys(id: string, scope: ExtensionStorageScope, prefix?: string): Promise<string[]>;
  storageClear(id: string, scope: ExtensionStorageScope): Promise<void>;
  cacheGet(id: string, key: string, category?: ExtensionCacheCategory): Promise<unknown>;
  cacheSet(
    id: string,
    key: string,
    value: unknown,
    options?: { category?: ExtensionCacheCategory; ttlMs?: number },
  ): Promise<void>;
  cacheDelete(id: string, key: string, category?: ExtensionCacheCategory): Promise<void>;
  cacheClear(id: string, category?: ExtensionCacheCategory): Promise<void>;
  getSchemaSecretStatus(id: string): Promise<Record<string, boolean>>;
  setSchemaSecret(id: string, key: string, value: string): Promise<Record<string, boolean>>;
  reloadExternal(): Promise<ExtensionsState>;
  reloadOne(id: string): Promise<ExtensionsState>;
  openPluginsFolder(): Promise<void>;
  openPluginDir(id: string): Promise<void>;
  prepareInstallFromZip(): Promise<{ cancelled: boolean; preview?: ExternalPluginInstallPreview }>;
  prepareInstallFromZipBytes(bytes: Uint8Array): Promise<ExternalPluginInstallPreview>;
  inspectGitHubPlugin(
    input: { repo: string; includePrerelease?: boolean },
    signal?: AbortSignal,
  ): Promise<GitHubPluginPreview>;
  prepareInstallFromGitHub(
    input: { repo: string; tag: string; assetName: string; includePrerelease?: boolean },
    signal?: AbortSignal,
  ): Promise<ExternalPluginInstallPreview>;
  prepareInstallFromFolder(): Promise<{ cancelled: boolean; preview?: ExternalPluginInstallPreview }>;
  prepareLinkDevFolder(): Promise<{ cancelled: boolean; preview?: ExternalPluginInstallPreview }>;
  confirmInstall(token: string): Promise<{ installedId: string; state: ExtensionsState }>;
  cancelInstall(token: string): Promise<void>;
  uninstall(id: string): Promise<ExtensionsState>;
  getUpdatesState(): PluginUpdatesState;
  onUpdatesStateChange(listener: (state: PluginUpdatesState | null) => void): () => void;
  checkPluginUpdates(id?: string): Promise<PluginUpdatesState>;
  applyPluginUpdate(id: string): Promise<ApplyPluginUpdateResult>;
  cancelPluginUpdate(id: string): PluginUpdatesState;
}

export interface UpdaterSession {
  getState(): UpdateState;
  /** Emits the latest state whenever it changes, or `null` when the service disposes. */
  onStateChange(listener: (state: UpdateState | null) => void): () => void;
  checkForUpdates(silent?: boolean): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  cancelDownload(): Promise<UpdateState>;
  installAndRestart(): Promise<UpdateState>;
}

export interface TelemetrySession {
  getState(): TelemetryState;
  /** Emits the latest telemetry state whenever it changes, or `null` when the service disposes. */
  onStateChange(listener: (state: TelemetryState | null) => void): () => void;
  setConsent(consent: Exclude<TelemetryConsent, 'unset'>): Promise<TelemetryState>;
  reportStartup(): void;
  reportRendererError(input: TelemetryReportErrorInput): void;
}

export interface NoticesSession {
  getState(): NoticesState;
  /** Emits the latest active notices whenever they change, or `null` when the service disposes. */
  onStateChange(listener: (state: NoticesState | null) => void): () => void;
  dismiss(id: string, revision: number): Promise<NoticesState>;
}

export interface AccountsSession {
  getAccountsState(): AccountsState;
  /** Emits the latest accounts list whenever profiles or the active profile change, or `null` on dispose. */
  onAccountsChange(listener: (state: AccountsState | null) => void): () => void;
  addAccount(input: AddAccountInput): Promise<AccountsState>;
  switchAccount(id: string): Promise<AccountsState>;
  removeAccount(id: string): Promise<AccountsState>;
}

export interface BackendSession {
  getBackendState(): BackendState;
  /** Emits the latest backend configuration and transport state, or `null` on dispose. */
  onBackendStateChange(listener: (state: BackendState | null) => void): () => void;
  testRemote(input: TestRemoteInput): Promise<TestRemoteResult>;
  applyBackend(input: ApplyBackendInput): Promise<BackendState>;
  reconnectRemote(): Promise<void>;
}

export interface CustomCssSession {
  getState(): CustomCssState;
  /** Emits the latest custom CSS state whenever it changes, or `null` on dispose. */
  onStateChange(listener: (state: CustomCssState | null) => void): () => void;
  apply(css: string): Promise<CustomCssState>;
  setEnabled(enabled: boolean): Promise<CustomCssState>;
  confirm(): Promise<CustomCssState>;
  revert(reason?: 'manual' | 'auto' | 'escape'): CustomCssState;
  revealFile(): Promise<void>;
}

export type { ImageCacheProgressUpdate };

type MicrophoneAccessStatus = 'granted' | 'denied' | 'restricted' | 'unknown';

interface MicrophoneAccessResult {
  status: MicrophoneAccessStatus;
  /** True when the OS provides a direct privacy settings screen Cecilia can open. */
  canOpenSettings: boolean;
}

const voiceCodecSampleRateSchema = z
  .number()
  .int()
  .refine(
    (value): value is VoiceCodecSampleRate => (voiceCodecSampleRates as readonly number[]).includes(value),
    '不支持的采样率',
  );

async function requestMicrophoneAccess(): Promise<MicrophoneAccessResult> {
  if (process.platform === 'darwin') {
    const current = systemPreferences.getMediaAccessStatus('microphone');
    if (current === 'granted') return { status: 'granted', canOpenSettings: true };
    if (current === 'not-determined') {
      const granted = await systemPreferences.askForMediaAccess('microphone');
      return { status: granted ? 'granted' : 'denied', canOpenSettings: true };
    }
    return {
      status: current === 'restricted' ? 'restricted' : current === 'denied' ? 'denied' : 'unknown',
      canOpenSettings: true,
    };
  }
  return { status: 'granted', canOpenSettings: process.platform === 'win32' };
}

async function openMicrophoneSettings() {
  if (process.platform === 'darwin') {
    await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
  } else if (process.platform === 'win32') {
    await shell.openExternal('ms-settings:privacy-microphone');
  }
}

export interface MediaCacheSession {
  getAvatar(peer: Peer, size: AvatarSize): Promise<CachedAvatar | undefined>;
  /** Emits when a cached peer avatar finishes refreshing with changed bytes, or `null` when the service disposes. */
  onAvatarUpdate(listener: (update: AvatarCacheUpdate | null) => void): () => void;
  getFaceBase(request: FaceBaseRequest): Promise<FaceBaseAsset>;
  getFaceAdv(request: FaceAdvRequest): Promise<FaceAdvAsset>;
  getCustomFace(accountId: string, url: string): Promise<CustomFaceAsset>;
  reloadCustomFace(accountId: string, url: string): Promise<CustomFaceAsset>;
  getImageCached(accountId: string, fileId: string): Promise<CachedImage | null>;
  cacheImage(accountId: string, fileId: string, url: string, signal?: AbortSignal): Promise<CachedImage>;
  /** Emits queue/download progress updates for chat images, or `null` when the service disposes. */
  onImageProgress(listener: (update: ImageCacheProgressUpdate | null) => void): () => void;
  readCachedImage(profileId: string, name: string): Promise<CachedImageFile | undefined>;
  resolveCachedImagePath(profileId: string, name: string): Promise<CachedImagePath | undefined>;
  getCachedImagePath(accountId: string, fileId: string): Promise<CachedImagePath | undefined>;
  stageClipboardImageFromFile(sourcePath: string, format: ImageFormat, keyHint?: string): Promise<string>;
  stageClipboardImageFromBuffer(buffer: Uint8Array, format: ImageFormat): Promise<string>;
  rememberCopiedImage(filePath: string, meta: CopiedImageMeta): void;
  lookupCopiedImage(filePath: string): CopiedImageMeta | undefined;
  getVoiceCached(accountId: string, fileId: string): Promise<CachedVoice | null>;
  cacheVoice(accountId: string, fileId: string, url: string): Promise<CachedVoice>;
  encodeVoice(dataBase64: string, options: VoiceEncodeOptions): Promise<EncodedVoice>;
  decodeVoice(silkBase64: string, options?: VoiceDecodeOptions): Promise<DecodedVoice>;
  getVideoCached(accountId: string, fileId: string): Promise<CachedVideo | null>;
  cacheVideo(
    accountId: string,
    fileId: string,
    url: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): AsyncGenerator<VideoCacheEvent>;
  prepareVideoStream(
    accountId: string,
    fileId: string,
    url: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): Promise<PreparedVideoStream>;
  releaseVideoStream(token: string): void;
  openVideoExternal(accountId: string, fileId: string): Promise<void>;
  saveVideo(accountId: string, fileId: string, suggestedName?: string): Promise<SaveVideoResult>;
  saveVideoDirect(
    accountId: string,
    fileId: string,
    url: string,
    suggestedName?: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): AsyncGenerator<VideoSaveDirectEvent>;
  downloadImage(src: string, signal?: AbortSignal): AsyncGenerator<ImageDownloadEvent>;
}

export interface DownloadsSession {
  list(accountId: string): Promise<Record<string, FileDownloadState>>;
  listEntries(accountId: string): Promise<DownloadedFileEntry[]>;
  start(request: LocalDownloadRequest): Promise<DownloadResult>;
  startCollection(request: CollectionDownloadRequest): Promise<DownloadResult>;
  cancel(accountId: string, key: string): Promise<void>;
  forget(accountId: string, peer: Peer, fileId: string): Promise<void>;
  trash(accountId: string, key: string): Promise<void>;
  reveal(targetPath: string): Promise<void>;
  /** Emits file download progress/completion events, or `null` when the service disposes. */
  onUpdate(listener: (update: DownloadUpdate | null) => void): () => void;
}

export interface PickedFile {
  /** Opaque authorization token scoped to one picked local file; raw host paths never leave the main process. */
  token: string;
  name: string;
  size: number;
}

export interface PickFilesOptions {
  title?: string;
  multiple?: boolean;
}

export interface StartUploadRequest {
  peer: Peer;
  token: string;
  fileName?: string;
  folderId?: string;
}

export type UploadPhase = 'staging' | 'uploading';

export type UploadEvent =
  | { type: 'progress'; phase: UploadPhase; uploaded: number; total: number }
  | { type: 'done'; fileId: string }
  | { type: 'error'; message: string };

export interface UploadsSession {
  pickFiles(options?: PickFilesOptions): Promise<PickedFile[]>;
  start(request: StartUploadRequest, signal?: AbortSignal): AsyncGenerator<UploadEvent>;
  release(tokens: readonly string[]): void;
}

export interface StorageSession {
  getStats(): Promise<LocalStorageStats>;
  clear(categories?: readonly ClearableCacheCategoryId[]): Promise<ClearCacheResult>;
  openFolder(target: StorageFolderTarget): Promise<void>;
}

export interface NtqqImportSession {
  detect(): Promise<NtqqDetectResult>;
  pickSource(): Promise<{ cancelled: boolean; source?: NtqqSourceInfo | undefined }>;
  inspectSource(sourcePath: string): Promise<NtqqSourceInfo>;
  start(options: NtqqImportOptions): Promise<NtqqImportProgress>;
  cancel(): NtqqImportProgress;
  getProgress(): NtqqImportProgress;
  onProgress(listener: (progress: NtqqImportProgress | null) => void): () => void;
}

/** Streams events from a main-process session until the subscription aborts or the service disposes. */
async function* listenEvents<T>(
  subscribe: (listener: (event: T | null) => void) => () => void,
  signal: AbortSignal | undefined,
): AsyncGenerator<T> {
  const queue: (T | null)[] = [];
  let wake: (() => void) | undefined;
  const off = subscribe((event) => {
    queue.push(event);
    wake?.();
  });
  const stopped = new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
  try {
    while (!signal?.aborted) {
      if (queue.length > 0) {
        const next = queue.shift();
        if (next === null) break;
        if (next !== undefined) yield next;
        continue;
      }
      await Promise.race([new Promise<void>((resolve) => (wake = resolve)), stopped]);
      wake = undefined;
    }
  } finally {
    off();
  }
}

/** Streams state changes from a main-process session until the subscription aborts or the service disposes. */
async function* listenState<T>(
  getState: () => T,
  onStateChange: (listener: (state: T | null) => void) => () => void,
  signal: AbortSignal | undefined,
): AsyncGenerator<T> {
  const queue: (T | null)[] = [];
  let wake: (() => void) | undefined;
  const off = onStateChange((state) => {
    queue.push(state);
    wake?.();
  });
  const stopped = new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
  try {
    yield getState();
    while (!signal?.aborted) {
      if (queue.length > 0) {
        const next = queue.shift();
        if (next === null) break;
        if (next) yield next;
        continue;
      }
      await Promise.race([new Promise<void>((resolve) => (wake = resolve)), stopped]);
      wake = undefined;
    }
  } finally {
    off();
  }
}

const extensionIdSchema = z.string().regex(extensionIdPattern, '无效的插件标识');
const extensionMethodSchema = z.string().regex(extensionMethodPattern, '无效的插件方法');

/** The main process's own RPC surface, served over app://. Account features live in the core router instead. */
export function createShellRouter(
  info: ShellInfo,
  window: WindowSession,
  prefs: ShellPrefsSession,
  extensions: ExtensionsSession,
  updater: UpdaterSession,
  telemetry: TelemetrySession,
  notices: NoticesSession,
  accounts: AccountsSession & BackendSession,
  customCss: CustomCssSession,
  media: MediaCacheSession,
  downloads: DownloadsSession,
  uploads: UploadsSession,
  appearance: AppearanceSession,
  storage: StorageSession,
  shortcuts: GlobalShortcutSession,
  ntqqImport: NtqqImportSession,
  readQzoneMedia: (url: URL) => Promise<CachedQzoneMedia | null>,
  readCollectionMedia: (url: URL) => Promise<CachedCollectionMedia | null>,
) {
  return t.router({
    system: {
      info: t.procedure.query(() => info),
      openExternal: t.procedure
        .input(z.object({ url: z.string().min(1) }))
        .mutation(({ input }) => openExternalUrl(input.url)),
      accentColor: t.procedure.query(() => appearance.getSystemAccent()),
      themes: t.procedure.query(() => themeSummaries),
      accentColorUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => appearance.getSystemAccent(),
          (listener) => appearance.onSystemAccentChange(listener),
          signal,
        ),
      ),
    },
    accounts: {
      state: t.procedure.query(() => accounts.getAccountsState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => accounts.getAccountsState(),
          (listener) => accounts.onAccountsChange(listener),
          signal,
        ),
      ),
      add: t.procedure.input(addAccountInput).mutation(({ input }) => accounts.addAccount(input)),
      switch: t.procedure.input(profileIdInput).mutation(({ input }) => accounts.switchAccount(input.id)),
      remove: t.procedure.input(profileIdInput).mutation(({ input }) => accounts.removeAccount(input.id)),
    },
    backend: {
      state: t.procedure.query(() => accounts.getBackendState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => accounts.getBackendState(),
          (listener) => accounts.onBackendStateChange(listener),
          signal,
        ),
      ),
      test: t.procedure
        .input(
          z.object({
            url: z.string().trim().min(1, '请填写远端服务地址').max(500),
            token: z.string().max(500).optional(),
            useSavedToken: z.boolean().optional(),
            insecure: z.boolean().optional(),
          }),
        )
        .mutation(({ input }) => accounts.testRemote(input)),
      apply: t.procedure
        .input(
          z.discriminatedUnion('mode', [
            z.object({ mode: z.literal('local') }),
            z.object({
              mode: z.literal('remote'),
              url: z.string().trim().min(1, '请填写远端服务地址').max(500),
              token: z.string().max(500).optional(),
              clearToken: z.boolean().optional(),
              insecure: z.boolean().optional(),
            }),
          ]),
        )
        .mutation(({ input }) => accounts.applyBackend(input)),
      reconnect: t.procedure.mutation(() => accounts.reconnectRemote()),
    },
    prefs: {
      get: t.procedure.query(() => prefs.get()),
      /** The zoom also changes from the View menu and its shortcuts; the settings follow it. */
      zoomUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => ({ zoom: prefs.get().zoom }),
          (listener) => {
            let last = prefs.get().zoom;
            return prefs.onChange(({ zoom }) => {
              if (zoom === last) return;
              last = zoom;
              listener({ zoom });
            });
          },
          signal,
        ),
      ),
      update: t.procedure
        .input(
          z.object({
            colorMode: z.enum(['system', 'light', 'dark']).optional(),
            motionMode: z.enum(['system', 'full', 'reduce']).optional(),
            zoom: z.number().int().min(minZoom).max(maxZoom).multipleOf(zoomStep).optional(),
            keybindings: z
              .partialRecord(z.enum(keybindingActions), z.array(z.string().max(48)).max(maxChordsPerAction))
              .optional(),
            showTrayIcon: z.boolean().optional(),
            closeToTray: z.boolean().optional(),
            autoCheckUpdates: z.boolean().optional(),
            allowPrerelease: z.boolean().optional(),
            proxyMode: z.enum(['system', 'direct', 'custom']).optional(),
            proxyUrl: z.string().max(500).optional(),
            developerMode: z.boolean().optional(),
            allowPluginProtocolPackets: z.boolean().optional(),
            appearance: z
              .object({
                accent: z.enum([...accentPresets, 'system', 'custom']),
                customAccent: z.string().regex(/^#[0-9a-f]{6}$/i),
                backgroundLight: z.string().regex(/^#[0-9a-f]{6}$/i),
                backgroundDark: z.string().regex(/^#[0-9a-f]{6}$/i),
                lightTheme: z.string().refine((value) => isThemeChoice(value, false)),
                darkTheme: z.string().refine((value) => isThemeChoice(value, true)),
                uiFont: z.string().max(300),
                fontStyle: z.enum(fontStyles),
                messageFontSize: z.number().int().min(minMessageFontSize).max(maxMessageFontSize),
                hdr: z.boolean(),
              })
              .partial()
              .optional(),
            notifications: z
              .object({
                enabled: z.boolean(),
                showPreview: z.boolean(),
                sound: z.boolean(),
              })
              .partial()
              .optional(),
            cacheLimits: z
              .object({
                imageMaxMb: z.number().int().min(minImageCacheMb).max(maxImageCacheMb),
                videoMaxMb: z.number().int().min(minVideoCacheMb).max(maxVideoCacheMb),
                voiceMaxMb: z.number().int().min(minVoiceCacheMb).max(maxVoiceCacheMb),
                faceMaxPackages: z.number().int().min(minFaceCachePackages).max(maxFaceCachePackages),
              })
              .partial()
              .optional(),
            ui: z
              .object({
                sidebarHeader: z.enum(['account', 'brand']),
                composerMessageFlow: z.enum(['passthrough', 'clip']),
                confirmExternalLinks: z.boolean(),
                focusComposerOnOpen: z.boolean(),
                typeToFocusComposer: z.boolean(),
                assistantPinned: z.boolean(),
                memberPanelOpen: z.boolean(),
                upToReedit: z.boolean(),
                mentionOnReply: z.boolean(),
                showFriendRemarkInGroup: z.boolean(),
                composerButtons: z.object({
                  left: z.array(z.string().min(1).max(128)).max(64),
                  right: z.array(z.string().min(1).max(128)).max(64),
                  hidden: z.array(z.string().min(1).max(128)).max(64),
                  showSend: z.boolean(),
                }),
                chatHeaderButtons: z.object({
                  visible: z.array(z.string().min(1).max(160)).max(64),
                  hidden: z.array(z.string().min(1).max(160)).max(64),
                }),
                pinnedNavModules: z.array(z.string().max(128)).max(maxPinnedNavModules),
                showMoreInNavBar: z.boolean(),
              })
              .partial()
              .optional(),
          }),
        )
        .mutation(({ input }) => {
          if (input.appearance?.uiFont !== undefined && normalizeUiFont(input.appearance.uiFont) === null) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: '字体名称包含不支持的字符' });
          }
          if (input.proxyUrl !== undefined && input.proxyUrl.trim() !== '') {
            if (!normalizeProxyUrl(input.proxyUrl)) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message: '代理地址须以 http://、https://、socks4:// 或 socks5:// 开头，不含认证信息和路径',
              });
            }
          }
          if (input.proxyMode === 'custom') {
            const candidate = input.proxyUrl ?? prefs.get().proxyUrl;
            if (!normalizeProxyUrl(candidate)) {
              throw new TRPCError({ code: 'BAD_REQUEST', message: '请填写有效的自定义代理地址' });
            }
          }
          return prefs.update(input);
        }),
    },
    shortcuts: {
      failed: t.procedure.query(() => shortcuts.getFailed()),
    },
    window: {
      restoredChat: t.procedure.query(() => window.getRestoredChat()),
      setActiveChat: t.procedure
        .input(z.object({ peer: peerInput.nullable(), viewing: z.boolean().optional() }))
        .mutation(({ input }) => window.setActiveChat(input.peer, input.viewing)),
      setViewingNotifications: t.procedure
        .input(z.object({ scene: z.enum(['friend', 'group']).nullable() }))
        .mutation(({ input }) => window.setViewingNotifications(input.scene)),
      setViewingMail: t.procedure
        .input(z.object({ viewing: z.boolean() }))
        .mutation(({ input }) => window.setViewingMail(input.viewing)),
      openChatEvents: t.procedure.subscription(({ signal }) =>
        listenEvents<Peer>((listener) => window.onOpenChat(listener), signal),
      ),
      openNotificationsEvents: t.procedure.subscription(({ signal }) =>
        listenEvents<NotificationScene>((listener) => window.onOpenNotifications(listener), signal),
      ),
      openMailEvents: t.procedure.subscription(({ signal }) =>
        listenEvents<boolean>((listener) => window.onOpenMail(listener), signal),
      ),
      state: t.procedure.query(() => window.getState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => window.getState(),
          (listener) => window.onStateChange(listener),
          signal,
        ),
      ),
      minimize: t.procedure.mutation(() => window.minimize()),
      toggleMaximize: t.procedure.mutation(() => window.toggleMaximize()),
      close: t.procedure.mutation(() => window.close()),
      edit: t.procedure
        .input(z.object({ action: z.enum(['cut', 'copy', 'paste']) }))
        .mutation(({ input }) => window.edit(input.action)),
    },
    updater: {
      state: t.procedure.query(() => updater.getState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => updater.getState(),
          (listener) => updater.onStateChange(listener),
          signal,
        ),
      ),
      check: t.procedure.mutation(() => updater.checkForUpdates(false)),
      download: t.procedure.mutation(() => updater.downloadUpdate()),
      cancelDownload: t.procedure.mutation(() => updater.cancelDownload()),
      installAndRestart: t.procedure.mutation(() => updater.installAndRestart()),
    },
    telemetry: {
      state: t.procedure.query(() => telemetry.getState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => telemetry.getState(),
          (listener) => telemetry.onStateChange(listener),
          signal,
        ),
      ),
      setConsent: t.procedure
        .input(z.object({ consent: z.enum(['granted', 'denied']) }))
        .mutation(({ input }) => telemetry.setConsent(input.consent)),
      reportStartup: t.procedure.mutation(() => {
        telemetry.reportStartup();
      }),
      reportError: t.procedure
        .input(
          z.object({
            name: z.string().min(1).max(160),
            message: z.string().min(1).max(1000),
            stack: z.string().max(8000).optional(),
            code: z.string().max(96).optional(),
          }),
        )
        .mutation(({ input }) => {
          telemetry.reportRendererError(input);
        }),
    },
    notices: {
      state: t.procedure.query(() => notices.getState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => notices.getState(),
          (listener) => notices.onStateChange(listener),
          signal,
        ),
      ),
      dismiss: t.procedure
        .input(z.object({ id: z.string().min(1).max(64), revision: z.number().int().min(1) }))
        .mutation(({ input }) => notices.dismiss(input.id, input.revision)),
    },
    clipboard: {
      // Only what the window can show: images from the server and ones it holds itself.
      copyImage: t.procedure
        .input(
          z.object({
            src: z.string().regex(clipboardSrcPattern),
            fileId: z.string().min(1).optional(),
            blobSrc: z.string().startsWith('blob:').optional(),
            summary: z.string().optional(),
            subType: z.enum(['normal', 'sticker']).optional(),
            pngDataUrl: z
              .string()
              .regex(/^data:image\/png[;,]/i)
              .optional(),
            skipPngFallback: z.boolean().optional(),
          }),
        )
        .mutation(({ input }) => copyImage(input, media, readQzoneMedia, readCollectionMedia)),
      copyParts: t.procedure
        .input(z.object({ parts: z.array(clipboardPartInputSchema) }))
        .mutation(({ input }) => copyParts(input.parts, accounts, media, readQzoneMedia, readCollectionMedia)),
      readCopiedImage: t.procedure.query(() => readCopiedImage(media)),
      startImageDrag: t.procedure
        .input(
          z.object({
            src: z.string().regex(clipboardSrcPattern),
            iconDataUrl: z
              .string()
              .regex(/^data:image\/png[;,]/i)
              .optional(),
          }),
        )
        .mutation(({ input }) => startImageDrag(input, window, media, readQzoneMedia, readCollectionMedia)),
    },
    media: {
      faceBase: t.procedure
        .input(
          z.object({
            qSid: z.string().min(1),
            url: z.string().min(1),
            width: z.number().int().nonnegative(),
            height: z.number().int().nonnegative(),
          }),
        )
        .query(({ input }) => media.getFaceBase(input)),
      faceAdv: t.procedure
        .input(z.object({ qSid: z.string().min(1), url: z.string().min(1) }))
        .query(({ input }) => media.getFaceAdv(input)),
      customFace: t.procedure
        .input(z.object({ accountId: accountIdSchema, url: z.string().min(1) }))
        .query(({ input }) => media.getCustomFace(input.accountId, input.url)),
      reloadCustomFace: t.procedure
        .input(z.object({ accountId: accountIdSchema, url: z.string().min(1) }))
        .mutation(({ input }) => media.reloadCustomFace(input.accountId, input.url)),
      imageCached: t.procedure
        .input(z.object({ accountId: accountIdSchema, fileId: z.string().min(1) }))
        .query(({ input }) => media.getImageCached(input.accountId, input.fileId)),
      cacheImage: t.procedure
        .input(
          z.object({
            accountId: accountIdSchema,
            fileId: z.string().min(1),
            url: z.string().regex(/^https?:\/\//),
          }),
        )
        .mutation(({ input, signal }) => media.cacheImage(input.accountId, input.fileId, input.url, signal)),
      avatarUpdates: t.procedure.subscription(({ signal }) =>
        listenEvents<AvatarCacheUpdate>((listener) => media.onAvatarUpdate(listener), signal),
      ),
      imageProgress: t.procedure.subscription(({ signal }) =>
        listenEvents<ImageCacheProgressUpdate>((listener) => media.onImageProgress(listener), signal),
      ),
      voiceCached: t.procedure
        .input(z.object({ accountId: accountIdSchema, fileId: z.string().min(1) }))
        .query(({ input }) => media.getVoiceCached(input.accountId, input.fileId)),
      cacheVoice: t.procedure
        .input(z.object({ accountId: accountIdSchema, fileId: z.string().min(1), url: z.string().min(1) }))
        .mutation(({ input }) => media.cacheVoice(input.accountId, input.fileId, input.url)),
      encodeVoice: t.procedure
        .input(
          z.discriminatedUnion('format', [
            z.object({
              format: z.literal('pcm'),
              dataBase64: z.string().min(1, '无效的录音数据'),
              sampleRate: voiceCodecSampleRateSchema,
            }),
            z.object({
              format: z.literal('wav'),
              dataBase64: z.string().min(1, '无效的音频数据'),
            }),
          ]),
        )
        .mutation(({ input }) =>
          input.format === 'wav'
            ? media.encodeVoice(input.dataBase64, { format: 'wav' })
            : media.encodeVoice(input.dataBase64, { format: 'pcm', sampleRate: input.sampleRate }),
        ),
      decodeVoice: t.procedure
        .input(
          z.object({
            silkBase64: z.string().min(1, '无效的语音数据'),
            sampleRate: voiceCodecSampleRateSchema.optional(),
            format: z.enum(['wav', 'pcm']).optional(),
          }),
        )
        .mutation(({ input }) =>
          media.decodeVoice(input.silkBase64, {
            ...(input.sampleRate !== undefined ? { sampleRate: input.sampleRate } : {}),
            ...(input.format !== undefined ? { format: input.format } : {}),
          }),
        ),
      requestMicrophoneAccess: t.procedure.input(z.object({})).mutation(() => requestMicrophoneAccess()),
      openMicrophoneSettings: t.procedure.input(z.object({})).mutation(() => openMicrophoneSettings()),
      videoCached: t.procedure
        .input(z.object({ accountId: accountIdSchema, fileId: z.string().min(1) }))
        .query(({ input }) => media.getVideoCached(input.accountId, input.fileId)),
      cacheVideo: t.procedure
        .input(
          z.object({
            accountId: accountIdSchema,
            fileId: z.string().min(1),
            url: z.string().min(1),
            referer: z.enum(['qzone']).optional(),
          }),
        )
        .subscription(({ input, signal }) =>
          media.cacheVideo(input.accountId, input.fileId, input.url, signal, input.referer),
        ),
      prepareVideoStream: t.procedure
        .input(
          z.object({
            accountId: accountIdSchema,
            fileId: z.string().min(1),
            url: z.string().min(1),
            referer: z.enum(['qzone']).optional(),
          }),
        )
        .mutation(({ input, signal }) =>
          media.prepareVideoStream(input.accountId, input.fileId, input.url, signal, input.referer),
        ),
      releaseVideoStream: t.procedure
        .input(z.object({ token: z.string().regex(/^[0-9a-f]{32}$/) }))
        .mutation(({ input }) => {
          media.releaseVideoStream(input.token);
        }),
      openVideoExternal: t.procedure
        .input(z.object({ accountId: accountIdSchema, fileId: z.string().min(1) }))
        .mutation(({ input }) => media.openVideoExternal(input.accountId, input.fileId)),
      saveVideo: t.procedure
        .input(
          z.object({
            accountId: accountIdSchema,
            fileId: z.string().min(1),
            suggestedName: z.string().trim().min(1).max(200).optional(),
          }),
        )
        .mutation(({ input }) => media.saveVideo(input.accountId, input.fileId, input.suggestedName)),
      saveVideoDirect: t.procedure
        .input(
          z.object({
            accountId: accountIdSchema,
            fileId: z.string().min(1),
            url: z.string().min(1),
            suggestedName: z.string().trim().min(1).max(200).optional(),
            referer: z.enum(['qzone']).optional(),
          }),
        )
        .subscription(({ input, signal }) =>
          media.saveVideoDirect(input.accountId, input.fileId, input.url, input.suggestedName, signal, input.referer),
        ),
      downloadImage: t.procedure
        .input(z.object({ src: z.string().regex(/^https?:\/\//) }))
        .subscription(({ input, signal }) => media.downloadImage(input.src, signal)),
    },
    downloads: {
      list: t.procedure
        .input(z.object({ accountId: accountIdSchema }))
        .query(({ input }) => downloads.list(input.accountId)),
      entries: t.procedure
        .input(z.object({ accountId: accountIdSchema }))
        .query(({ input }) => downloads.listEntries(input.accountId)),
      start: t.procedure
        .input(
          z.object({
            accountId: accountIdSchema,
            peer: peerInput,
            fileId: z.string().min(1),
            name: z.string().min(1),
            size: z.number().nonnegative(),
            url: z.string().min(1),
            cookie: z.string().max(4096).optional(),
          }),
        )
        .mutation(({ input }) => downloads.start(input)),
      startCollection: t.procedure
        .input(
          z.object({
            accountId: accountIdSchema,
            cid: z.string().min(1).max(256),
            fileId: z.string().min(1).max(512),
            name: z.string().min(1).max(512),
            size: z.number().nonnegative(),
            url: z.string().min(1),
            cookie: z.string().max(4096).optional(),
          }),
        )
        .mutation(({ input }) => downloads.startCollection(input)),
      cancel: t.procedure
        .input(z.object({ accountId: accountIdSchema, key: z.string().min(1).max(1024) }))
        .mutation(({ input }) => downloads.cancel(input.accountId, input.key)),
      forget: t.procedure
        .input(z.object({ accountId: accountIdSchema, peer: peerInput, fileId: z.string().min(1) }))
        .mutation(({ input }) => downloads.forget(input.accountId, input.peer, input.fileId)),
      trash: t.procedure
        .input(z.object({ accountId: accountIdSchema, key: z.string().min(1).max(300) }))
        .mutation(({ input }) => downloads.trash(input.accountId, input.key)),
      reveal: t.procedure
        .input(z.object({ path: z.string().min(1) }))
        .mutation(({ input }) => downloads.reveal(input.path)),
      updates: t.procedure.subscription(({ signal }) =>
        listenEvents<DownloadUpdate>((listener) => downloads.onUpdate(listener), signal),
      ),
    },
    uploads: {
      pickFiles: t.procedure
        .input(
          z.object({
            title: z.string().trim().min(1).max(100).optional(),
            multiple: z.boolean().optional(),
          }),
        )
        .mutation(({ input }) => uploads.pickFiles(input)),
      start: t.procedure
        .input(
          z.object({
            peer: peerInput,
            token: z.string().regex(/^[0-9a-f]{32}$/, '无效的文件授权'),
            fileName: z.string().trim().min(1, '文件名不能为空').max(255, '文件名过长').optional(),
            folderId: z.string().min(1).optional(),
          }),
        )
        .subscription(({ input, signal }) => uploads.start(input, signal)),
      release: t.procedure
        .input(z.object({ tokens: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(200) }))
        .mutation(({ input }) => uploads.release(input.tokens)),
    },
    extensions: {
      state: t.procedure.query(() => extensions.getState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => extensions.getState(),
          (listener) => extensions.onStateChange(listener),
          signal,
        ),
      ),
      setEnabled: t.procedure
        .input(z.object({ id: extensionIdSchema, enabled: z.boolean() }))
        .mutation(({ input }) => extensions.setEnabled(input.id, input.enabled)),
      updateConfig: t.procedure
        .input(z.object({ id: extensionIdSchema, patch: z.record(z.string(), z.unknown()) }))
        .mutation(({ input }) => extensions.updateConfig(input.id, input.patch)),
      query: t.procedure
        .input(z.object({ id: extensionIdSchema, method: extensionMethodSchema, payload: z.unknown().optional() }))
        .query(({ input, signal }) => extensions.invoke(input.id, input.method, input.payload, signal)),
      mutate: t.procedure
        .input(z.object({ id: extensionIdSchema, method: extensionMethodSchema, payload: z.unknown().optional() }))
        .mutation(({ input, signal }) => extensions.invoke(input.id, input.method, input.payload, signal)),
      events: t.procedure
        .input(z.object({ id: extensionIdSchema }))
        .subscription(({ input, signal }) =>
          listenEvents<ExtensionEvent>((listener) => extensions.onPluginEvent(input.id, listener), signal),
        ),
      storageGet: t.procedure
        .input(
          z.object({
            id: extensionIdSchema,
            scope: z.enum(extensionStorageScopes),
            key: z.string().min(1).max(128),
          }),
        )
        .query(({ input }) => extensions.storageGet(input.id, input.scope, input.key)),
      storageSet: t.procedure
        .input(
          z.object({
            id: extensionIdSchema,
            scope: z.enum(extensionStorageScopes),
            key: z.string().min(1).max(128),
            value: z.unknown(),
          }),
        )
        .mutation(({ input }) => extensions.storageSet(input.id, input.scope, input.key, input.value)),
      storageDelete: t.procedure
        .input(
          z.object({
            id: extensionIdSchema,
            scope: z.enum(extensionStorageScopes),
            key: z.string().min(1).max(128),
          }),
        )
        .mutation(({ input }) => extensions.storageDelete(input.id, input.scope, input.key)),
      storageKeys: t.procedure
        .input(
          z.object({
            id: extensionIdSchema,
            scope: z.enum(extensionStorageScopes),
            prefix: z.string().max(128).optional(),
          }),
        )
        .query(({ input }) => extensions.storageKeys(input.id, input.scope, input.prefix)),
      storageClear: t.procedure
        .input(z.object({ id: extensionIdSchema, scope: z.enum(extensionStorageScopes) }))
        .mutation(({ input }) => extensions.storageClear(input.id, input.scope)),
      cacheGet: t.procedure
        .input(
          z.object({
            id: extensionIdSchema,
            key: z.string().min(1).max(128),
            category: z.enum(extensionCacheCategories).optional(),
          }),
        )
        .query(({ input }) => extensions.cacheGet(input.id, input.key, input.category)),
      cacheSet: t.procedure
        .input(
          z.object({
            id: extensionIdSchema,
            key: z.string().min(1).max(128),
            value: z.unknown(),
            category: z.enum(extensionCacheCategories).optional(),
            ttlMs: z.number().positive().finite().optional(),
          }),
        )
        .mutation(({ input }) =>
          extensions.cacheSet(input.id, input.key, input.value, {
            ...(input.category ? { category: input.category } : {}),
            ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
          }),
        ),
      cacheDelete: t.procedure
        .input(
          z.object({
            id: extensionIdSchema,
            key: z.string().min(1).max(128),
            category: z.enum(extensionCacheCategories).optional(),
          }),
        )
        .mutation(({ input }) => extensions.cacheDelete(input.id, input.key, input.category)),
      cacheClear: t.procedure
        .input(z.object({ id: extensionIdSchema, category: z.enum(extensionCacheCategories).optional() }))
        .mutation(({ input }) => extensions.cacheClear(input.id, input.category)),
      schemaSecretStatus: t.procedure
        .input(z.object({ id: extensionIdSchema }))
        .query(({ input }) => extensions.getSchemaSecretStatus(input.id)),
      setSchemaSecret: t.procedure
        .input(z.object({ id: extensionIdSchema, key: z.string().min(1).max(64), value: z.string().max(4096) }))
        .mutation(({ input }) => extensions.setSchemaSecret(input.id, input.key, input.value)),
      reload: t.procedure.mutation(() => extensions.reloadExternal()),
      reloadOne: t.procedure
        .input(z.object({ id: extensionIdSchema }))
        .mutation(({ input }) => extensions.reloadOne(input.id)),
      openPluginsFolder: t.procedure.mutation(() => extensions.openPluginsFolder()),
      openPluginDir: t.procedure
        .input(z.object({ id: extensionIdSchema }))
        .mutation(({ input }) => extensions.openPluginDir(input.id)),
      prepareInstallFromZip: t.procedure.mutation(() => extensions.prepareInstallFromZip()),
      prepareInstallFromZipBytes: t.procedure
        .input(
          z.object({
            dataBase64: z
              .string()
              .min(1, '压缩包为空')
              .max(Math.ceil(maxPluginZipFileBytes / 3) * 4 + 4, '插件压缩包过大（上限 32 MB）'),
          }),
        )
        .mutation(({ input }) => extensions.prepareInstallFromZipBytes(Buffer.from(input.dataBase64, 'base64'))),
      inspectGitHubPlugin: t.procedure
        .input(
          z.object({
            repo: z.string().trim().min(1, '请输入 GitHub 仓库').max(256, '输入内容过长'),
            includePrerelease: z.boolean().optional(),
          }),
        )
        .mutation(({ input, signal }) => extensions.inspectGitHubPlugin(input, signal)),
      prepareInstallFromGitHub: t.procedure
        .input(
          z.object({
            repo: z.string().trim().min(1).max(128).regex(githubRepoPattern, '无效的 GitHub 仓库'),
            tag: z.string().trim().min(1).max(128),
            assetName: z.string().trim().min(1).max(200),
            includePrerelease: z.boolean().optional(),
          }),
        )
        .mutation(({ input, signal }) => extensions.prepareInstallFromGitHub(input, signal)),
      prepareInstallFromFolder: t.procedure.mutation(() => extensions.prepareInstallFromFolder()),
      prepareLinkDevFolder: t.procedure.mutation(() => extensions.prepareLinkDevFolder()),
      confirmInstall: t.procedure
        .input(z.object({ token: z.string().regex(/^[0-9a-f]{32}$/, '无效的安装会话') }))
        .mutation(({ input }) => extensions.confirmInstall(input.token)),
      cancelInstall: t.procedure
        .input(z.object({ token: z.string().regex(/^[0-9a-f]{32}$/, '无效的安装会话') }))
        .mutation(({ input }) => extensions.cancelInstall(input.token)),
      uninstall: t.procedure
        .input(z.object({ id: extensionIdSchema }))
        .mutation(({ input }) => extensions.uninstall(input.id)),
      updateState: t.procedure.query(() => extensions.getUpdatesState()),
      updateStateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => extensions.getUpdatesState(),
          (listener) => extensions.onUpdatesStateChange(listener),
          signal,
        ),
      ),
      checkUpdates: t.procedure
        .input(z.object({ id: extensionIdSchema.optional() }))
        .mutation(({ input }) => extensions.checkPluginUpdates(input.id)),
      applyUpdate: t.procedure
        .input(z.object({ id: extensionIdSchema }))
        .mutation(({ input }) => extensions.applyPluginUpdate(input.id)),
      cancelUpdate: t.procedure
        .input(z.object({ id: extensionIdSchema }))
        .mutation(({ input }) => extensions.cancelPluginUpdate(input.id)),
    },
    customCss: {
      state: t.procedure.query(() => customCss.getState()),
      stateUpdates: t.procedure.subscription(({ signal }) =>
        listenState(
          () => customCss.getState(),
          (listener) => customCss.onStateChange(listener),
          signal,
        ),
      ),
      apply: t.procedure
        .input(z.object({ css: z.string().max(maxCustomCssLength, '自定义 CSS 不能超过 256 KB') }))
        .mutation(({ input }) => customCss.apply(input.css)),
      setEnabled: t.procedure
        .input(z.object({ enabled: z.boolean() }))
        .mutation(({ input }) => customCss.setEnabled(input.enabled)),
      confirm: t.procedure.mutation(() => customCss.confirm()),
      revert: t.procedure.mutation(() => customCss.revert('manual')),
      revealFile: t.procedure.mutation(() => customCss.revealFile()),
    },
    storage: {
      stats: t.procedure.query(() => storage.getStats()),
      clear: t.procedure
        .input(
          z.object({
            categories: z
              .array(z.enum(clearableCacheCategoryIds))
              .min(1)
              .max(clearableCacheCategoryIds.length)
              .optional(),
          }),
        )
        .mutation(({ input }) => storage.clear(input.categories)),
      openFolder: t.procedure
        .input(z.object({ target: z.enum(storageFolderTargets) }))
        .mutation(({ input }) => storage.openFolder(input.target)),
    },
    ntqqImport: {
      detect: t.procedure.query(() => ntqqImport.detect()),
      pickSource: t.procedure.mutation(() => ntqqImport.pickSource()),
      inspectSource: t.procedure
        .input(z.object({ sourcePath: z.string().trim().min(1, '请选择目录或数据库文件') }))
        .mutation(({ input }) => ntqqImport.inspectSource(input.sourcePath)),
      start: t.procedure
        .input(
          z.object({
            sourcePath: z.string().trim().min(1, '请选择原版 QQ 数据目录'),
            includeFriends: z.boolean(),
            includeGroups: z.boolean(),
            includeDataline: z.boolean(),
            importMedia: z.boolean(),
          }),
        )
        .mutation(({ input }) => ntqqImport.start(input)),
      cancel: t.procedure.mutation(() => ntqqImport.cancel()),
      progress: t.procedure.subscription(({ signal }) =>
        listenState(
          () => ntqqImport.getProgress(),
          (listener) => ntqqImport.onProgress(listener),
          signal,
        ),
      ),
    },
  });
}

export type ShellRouter = ReturnType<typeof createShellRouter>;
export type ShellInputs = inferRouterInputs<ShellRouter>;
export type ShellOutputs = inferRouterOutputs<ShellRouter>;
