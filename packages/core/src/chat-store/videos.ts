import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient, MediaUrlOptions } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { Peer } from '#core/model/peer.ts';
import {
  type ImageFormat,
  maxVideoSize,
  maxVideoThumbnailSize,
  type OutgoingVideoSegment,
  type Segment,
  type VideoSegment,
} from '#core/model/segment.ts';
import { maxUploadChunkSize } from './files.ts';
import type {} from './schema.ts';

import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { type FileHandle, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** Starts the `fileId` of a video sent from here, stored until the server echoes back its real id. */
const localVideo = 'local-video:';
/** Starts the `thumbFileId` of a video sent from here, stored until the server echoes back its real id. */
const localVideoThumb = 'local-video-thumb:';

const safeLocalVideoName = /^[0-9a-f]{32}\.(mp4|mov|webm|mkv)$/;
const safeLocalThumbName = /^[0-9a-f]{32}\.(png|jpeg|gif|webp|bmp|tiff)$/;

/** Abandon an unfinished staged video upload if no chunk arrives for this long. */
const sessionIdleTimeoutMs = 5 * 60 * 1000;
/** Cap concurrent staged video uploads to bound temporary disk usage inside the account profile. */
const maxConcurrentSessions = 8;
/** Upper bound on returning a local pending/failed video inline as a `data:` URL over Core RPC. */
const maxInlineLocalVideoBytes = 32 * 1024 * 1024;

type VideoExt = 'mp4' | 'mov' | 'webm' | 'mkv';

const videoMimeByExt: Record<VideoExt, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
};

const thumbMimeByFormat: Record<ImageFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
};

function sniffVideoExt(head: Uint8Array): VideoExt {
  if (head.byteLength >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    const ascii = Buffer.from(head.subarray(0, Math.min(head.byteLength, 64))).toString('latin1');
    return ascii.includes('webm') ? 'webm' : 'mkv';
  }
  if (head.byteLength >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {
    const brand = Buffer.from(head.subarray(8, 12)).toString('ascii');
    if (brand === 'qt  ') return 'mov';
    return 'mp4';
  }
  return 'mp4';
}

/** Whether a serialized `Segment[]` JSON column still references any locally stored outgoing video or cover. */
export function hasLocalVideo(segmentsJson: string): boolean {
  return segmentsJson.includes(`"${localVideo}`) || segmentsJson.includes(`"${localVideoThumb}`);
}

/** Whether a video segment still points to locally stored outgoing video and thumbnail files (retryable if failed). */
export function isLocalVideoSegment(segment: VideoSegment): boolean {
  return segment.fileId.startsWith(localVideo) && Boolean(segment.thumbFileId?.startsWith(localVideoThumb));
}

function collectLocalVideos(segments: readonly Segment[], kept: Set<string>) {
  for (const segment of segments) {
    if (segment.type === 'video') {
      if (segment.fileId.startsWith(localVideo)) kept.add(segment.fileId.slice(localVideo.length));
      if (segment.thumbFileId?.startsWith(localVideoThumb)) kept.add(segment.thumbFileId.slice(localVideoThumb.length));
    } else if (segment.type === 'reply') {
      collectLocalVideos(segment.segments, kept);
    }
  }
}

export interface BeginVideoUploadInput {
  peer: Peer;
  size: number;
  width: number;
  height: number;
  duration: number;
  thumb: Uint8Array;
  thumbFormat: ImageFormat;
}

export interface CommittedVideo {
  peer: Peer;
  localSegment: VideoSegment;
  pinnedFiles: string[];
  buildOutgoing: (onProgress?: (uploaded: number, total: number) => void) => OutgoingVideoSegment;
}

interface VideoUploadSession {
  id: string;
  peer: Peer;
  size: number;
  width: number;
  height: number;
  duration: number;
  thumb: Uint8Array;
  thumbFormat: ImageFormat;
  head: Uint8Array;
  headLength: number;
  tempPath: string;
  handle: FileHandle | undefined;
  memoryChunks: Uint8Array[] | undefined;
  received: number;
  finishing: boolean;
  idleTimer: ReturnType<typeof setTimeout>;
}

/**
 * Stages chunked outgoing videos into the account's `outgoing-videos/` directory (or memory for `:memory:` mock
 * profiles), persists them under `local-video:` / `local-video-thumb:` ids while sending or failed so retries and
 * thumbnails work seamlessly, and prunes unreferenced local files once the server echoes back real ids.
 */
export class VideoTransfer {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly videosDir: string;
  private readonly sessions = new Map<string, VideoUploadSession>();
  private readonly pendingLocalFiles = new Map<string, number>();
  private readonly memoryFiles = new Map<string, Uint8Array>();

  constructor(
    ctx: ChatContext,
    kysely: KyselyService,
    client: ChatClient,
    contacts: ContactService,
    videosDir: string,
  ) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
    this.videosDir = videosDir;
  }

  private get db() {
    return this.kysely.db;
  }

  async begin(input: BeginVideoUploadInput): Promise<{ uploadId: string }> {
    if (!this.client.self) throw new AppError('precondition_failed', '尚未登录');
    if (input.peer.scene === 'dataline') {
      throw new AppError('bad_request', '此设备会话请以文件方式发送视频');
    }
    if (this.contacts.isDeletedFriend(input.peer)) {
      throw new AppError('precondition_failed', '已不是好友，无法发送视频');
    }
    if (!Number.isSafeInteger(input.size) || input.size <= 0) {
      throw new AppError('bad_request', '不能发送空视频');
    }
    if (input.size > maxVideoSize) {
      throw new AppError('bad_request', '视频不能超过 100 MB');
    }
    if (!Number.isInteger(input.width) || input.width <= 0 || !Number.isInteger(input.height) || input.height <= 0) {
      throw new AppError('bad_request', '无效的视频分辨率');
    }
    if (!Number.isInteger(input.duration) || input.duration <= 0) {
      throw new AppError('bad_request', '无效的视频时长');
    }
    if (input.thumb.byteLength <= 0 || input.thumb.byteLength > maxVideoThumbnailSize) {
      throw new AppError('bad_request', '无效的视频封面');
    }
    if (this.sessions.size >= maxConcurrentSessions) {
      throw new AppError('precondition_failed', '同时发送的视频过多，请稍后重试');
    }

    const id = randomBytes(16).toString('hex');
    const thumbCopy = new Uint8Array(input.thumb.byteLength);
    thumbCopy.set(input.thumb);

    let tempPath = '';
    let handle: FileHandle | undefined;
    let memoryChunks: Uint8Array[] | undefined;
    if (this.videosDir) {
      tempPath = join(this.videosDir, `${id}.tmp`);
      await mkdir(this.videosDir, { recursive: true });
      handle = await open(tempPath, 'wx');
    } else {
      memoryChunks = [];
    }

    const session: VideoUploadSession = {
      id,
      peer: { scene: input.peer.scene, uin: input.peer.uin },
      size: input.size,
      width: input.width,
      height: input.height,
      duration: input.duration,
      thumb: thumbCopy,
      thumbFormat: input.thumbFormat,
      head: new Uint8Array(64),
      headLength: 0,
      tempPath,
      handle,
      memoryChunks,
      received: 0,
      finishing: false,
      idleTimer: this.armIdleTimer(id),
    };
    this.sessions.set(id, session);
    return { uploadId: id };
  }

  async append(uploadId: string, chunk: Uint8Array): Promise<{ received: number }> {
    const session = this.sessions.get(uploadId);
    if (!session || session.finishing || (!session.handle && !session.memoryChunks)) {
      throw new AppError('not_found', '视频上传任务不存在或已结束');
    }
    if (chunk.byteLength === 0) return { received: session.received };
    if (chunk.byteLength > maxUploadChunkSize) {
      throw new AppError('bad_request', '单个视频分片过大');
    }
    if (session.received + chunk.byteLength > session.size) {
      await this.abort(uploadId);
      throw new AppError('bad_request', '视频数据超出声明的大小');
    }
    clearTimeout(session.idleTimer);
    session.idleTimer = this.armIdleTimer(uploadId);
    try {
      if (session.headLength < session.head.byteLength) {
        const take = Math.min(session.head.byteLength - session.headLength, chunk.byteLength);
        session.head.set(chunk.subarray(0, take), session.headLength);
        session.headLength += take;
      }
      if (session.handle) {
        let offset = 0;
        while (offset < chunk.byteLength) {
          const { bytesWritten } = await session.handle.write(chunk, offset, chunk.byteLength - offset);
          if (bytesWritten <= 0) throw new Error('Short write while staging video chunk');
          offset += bytesWritten;
        }
      } else if (session.memoryChunks) {
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        session.memoryChunks.push(copy);
      }
      session.received += chunk.byteLength;
    } catch (error) {
      await this.abort(uploadId);
      throw error;
    }
    return { received: session.received };
  }

  /**
   * Finalizes a staged upload into pinned local video and thumbnail files and returns both the optimistic local
   * segment and a builder for the stream-backed `OutgoingVideoSegment`.
   */
  async commitSession(uploadId: string): Promise<CommittedVideo> {
    const session = this.sessions.get(uploadId);
    if (!session || session.finishing) {
      throw new AppError('not_found', '视频上传任务不存在或已结束');
    }
    session.finishing = true;
    clearTimeout(session.idleTimer);
    this.sessions.delete(uploadId);

    const ext = sniffVideoExt(session.head.subarray(0, session.headLength));
    const videoFileName = `${session.id}.${ext}`;
    const thumbFileName = `${session.id}.${session.thumbFormat}`;

    try {
      if (session.handle) {
        const handle = session.handle;
        session.handle = undefined;
        await handle.close();
      }
      if (session.received !== session.size) {
        if (session.tempPath) await rm(session.tempPath, { force: true }).catch(() => undefined);
        throw new AppError('bad_request', '视频数据不完整');
      }

      this.pin(videoFileName);
      this.pin(thumbFileName);
      const pinnedFiles = [videoFileName, thumbFileName];

      let videoPath = '';
      let memoryVideo: Uint8Array | undefined;
      if (this.videosDir) {
        videoPath = join(this.videosDir, videoFileName);
        const thumbPath = join(this.videosDir, thumbFileName);
        try {
          await rename(session.tempPath, videoPath);
          await writeFile(thumbPath, session.thumb);
        } catch (error) {
          this.release(videoFileName);
          this.release(thumbFileName);
          await rm(session.tempPath, { force: true }).catch(() => undefined);
          await rm(videoPath, { force: true }).catch(() => undefined);
          await rm(thumbPath, { force: true }).catch(() => undefined);
          throw error;
        }
      } else {
        const combined = new Uint8Array(session.size);
        let offset = 0;
        for (const chunk of session.memoryChunks ?? []) {
          combined.set(chunk, offset);
          offset += chunk.byteLength;
        }
        memoryVideo = combined;
        this.memoryFiles.set(videoFileName, combined);
        this.memoryFiles.set(thumbFileName, session.thumb);
      }

      const localSegment: VideoSegment = {
        type: 'video',
        fileId: `${localVideo}${videoFileName}`,
        thumbFileId: `${localVideoThumb}${thumbFileName}`,
        width: session.width,
        height: session.height,
        duration: session.duration,
      };

      const buildOutgoing = (onProgress?: (uploaded: number, total: number) => void): OutgoingVideoSegment => {
        if (videoPath) {
          return {
            type: 'video',
            stream: {
              size: session.size,
              openStream: () => createReadStream(videoPath),
            },
            width: session.width,
            height: session.height,
            duration: session.duration,
            thumb: session.thumb,
            thumbFormat: session.thumbFormat,
            ...(onProgress ? { onProgress } : {}),
          };
        }
        return {
          type: 'video',
          data: memoryVideo ?? new Uint8Array(0),
          width: session.width,
          height: session.height,
          duration: session.duration,
          thumb: session.thumb,
          thumbFormat: session.thumbFormat,
          ...(onProgress ? { onProgress } : {}),
        };
      };

      return {
        peer: session.peer,
        localSegment,
        pinnedFiles,
        buildOutgoing,
      };
    } catch (error) {
      if (session.handle) {
        const handle = session.handle;
        session.handle = undefined;
        await handle.close().catch(() => undefined);
      }
      if (session.tempPath) await rm(session.tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async abort(uploadId: string): Promise<void> {
    const session = this.sessions.get(uploadId);
    if (!session) return;
    this.sessions.delete(uploadId);
    clearTimeout(session.idleTimer);
    if (session.handle) {
      const handle = session.handle;
      session.handle = undefined;
      await handle.close().catch(() => undefined);
    }
    if (session.tempPath) {
      await rm(session.tempPath, { force: true }).catch(() => undefined);
    }
  }

  /** Releases an in-flight pin acquired by `commitSession()` once the message row is persisted or sending aborts. */
  release(fileName: string) {
    const remaining = (this.pendingLocalFiles.get(fileName) ?? 1) - 1;
    if (remaining <= 0) this.pendingLocalFiles.delete(fileName);
    else this.pendingLocalFiles.set(fileName, remaining);
  }

  /** Resolves a video cover URL: local data URL while pending/failed locally, server URL otherwise. */
  async videoThumbnailUrl(fileId: string, thumbFileId?: string, options?: MediaUrlOptions): Promise<string> {
    if (thumbFileId?.startsWith(localVideoThumb)) {
      const name = thumbFileId.slice(localVideoThumb.length);
      if (!safeLocalThumbName.test(name)) throw new AppError('bad_request', '无效的视频封面');
      const format = extname(name).slice(1) as ImageFormat;
      const bytes = await this.readLocalFile(name, '视频封面已不存在');
      return `data:${thumbMimeByFormat[format]};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`;
    }
    return this.client.getVideoThumbnailUrl(fileId, thumbFileId, options);
  }

  /** Resolves a video playback URL: local data URL for small pending/failed local videos, server URL otherwise. */
  async videoUrl(fileId: string, options?: MediaUrlOptions): Promise<string> {
    if (!fileId.startsWith(localVideo)) return this.client.getVideoUrl(fileId, options);
    const name = fileId.slice(localVideo.length);
    if (!safeLocalVideoName.test(name)) throw new AppError('bad_request', '无效的视频');
    const ext = extname(name).slice(1) as VideoExt;
    if (this.videosDir) {
      const filePath = join(this.videosDir, name);
      let info: Awaited<ReturnType<typeof stat>>;
      try {
        info = await stat(filePath);
      } catch {
        throw new AppError('not_found', '视频已不存在');
      }
      if (info.size > maxInlineLocalVideoBytes) {
        throw new AppError('precondition_failed', '视频发送完成后即可播放');
      }
      const bytes = await readFile(filePath);
      return `data:${videoMimeByExt[ext]};base64,${bytes.toString('base64')}`;
    }
    const bytes = this.memoryFiles.get(name);
    if (!bytes) throw new AppError('not_found', '视频已不存在');
    if (bytes.byteLength > maxInlineLocalVideoBytes) {
      throw new AppError('precondition_failed', '视频发送完成后即可播放');
    }
    return `data:${videoMimeByExt[ext]};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`;
  }

  /** Rebuilds an `OutgoingVideoSegment` from locally persisted outgoing video & cover files for failed-message retry. */
  async readForOutgoing(
    segment: VideoSegment,
    onProgress?: (uploaded: number, total: number) => void,
  ): Promise<OutgoingVideoSegment> {
    if (!segment.fileId.startsWith(localVideo) || !segment.thumbFileId?.startsWith(localVideoThumb)) {
      throw new AppError('bad_request', '该视频不支持重新发送');
    }
    const videoName = segment.fileId.slice(localVideo.length);
    const thumbName = segment.thumbFileId.slice(localVideoThumb.length);
    if (!safeLocalVideoName.test(videoName) || !safeLocalThumbName.test(thumbName)) {
      throw new AppError('bad_request', '无效的视频文件');
    }
    const thumbFormat = extname(thumbName).slice(1) as ImageFormat;
    const thumb = await this.readLocalFile(thumbName, '视频封面已不存在');
    const width = Math.max(1, Math.round(segment.width || 640));
    const height = Math.max(1, Math.round(segment.height || 360));
    const duration = Math.max(1, Math.round(segment.duration || 1));

    if (this.videosDir) {
      const videoPath = join(this.videosDir, videoName);
      let info: Awaited<ReturnType<typeof stat>>;
      try {
        info = await stat(videoPath);
      } catch {
        throw new AppError('not_found', '视频本地缓存已不存在');
      }
      if (!info.isFile() || info.size <= 0) {
        throw new AppError('not_found', '视频本地缓存已不存在');
      }
      return {
        type: 'video',
        stream: {
          size: info.size,
          openStream: () => createReadStream(videoPath),
        },
        width,
        height,
        duration,
        thumb,
        thumbFormat,
        ...(onProgress ? { onProgress } : {}),
      };
    }

    const data = this.memoryFiles.get(videoName);
    if (!data || data.byteLength === 0) {
      throw new AppError('not_found', '视频本地缓存已不存在');
    }
    return {
      type: 'video',
      data,
      width,
      height,
      duration,
      thumb,
      thumbFormat,
      ...(onProgress ? { onProgress } : {}),
    };
  }

  /** Deletes saved outgoing videos, covers, and leftover `.tmp` files that no message or active upload references. */
  async prune(): Promise<void> {
    let names: string[] | undefined;
    if (!this.videosDir) {
      if (this.memoryFiles.size === 0) return;
    } else {
      try {
        names = await readdir(this.videosDir);
      } catch {
        return;
      }
      if (names.length === 0) return;
    }

    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select('segments')
      .where((eb) =>
        eb.or([eb('segments', 'like', `%"${localVideo}%`), eb('segments', 'like', `%"${localVideoThumb}%`)]),
      )
      .execute();

    const kept = new Set<string>(this.pendingLocalFiles.keys());
    for (const id of this.sessions.keys()) kept.add(`${id}.tmp`);
    for (const row of rows) {
      try {
        collectLocalVideos(JSON.parse(row.segments) as Segment[], kept);
      } catch {
        // Ignore corrupt JSON rows.
      }
    }

    if (!this.videosDir) {
      for (const name of [...this.memoryFiles.keys()]) {
        if (!kept.has(name)) this.memoryFiles.delete(name);
      }
      return;
    }

    await Promise.all(
      (names ?? []).filter((name) => !kept.has(name)).map((name) => rm(join(this.videosDir, name), { force: true })),
    );
  }

  async dispose(): Promise<void> {
    const ids = [...this.sessions.keys()];
    await Promise.all(ids.map((id) => this.abort(id)));
  }

  private pin(fileName: string) {
    this.pendingLocalFiles.set(fileName, (this.pendingLocalFiles.get(fileName) ?? 0) + 1);
  }

  private async readLocalFile(name: string, notFoundMessage: string): Promise<Uint8Array> {
    if (!this.videosDir) {
      const data = this.memoryFiles.get(name);
      if (!data) throw new AppError('not_found', notFoundMessage);
      return data;
    }
    try {
      const buffer = await readFile(join(this.videosDir, name));
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } catch {
      throw new AppError('not_found', notFoundMessage);
    }
  }

  private armIdleTimer(uploadId: string) {
    return setTimeout(() => {
      this.ctx.logger.warn(`Aborting idle staged video upload ${uploadId}`);
      void this.abort(uploadId);
    }, sessionIdleTimeoutMs);
  }
}
