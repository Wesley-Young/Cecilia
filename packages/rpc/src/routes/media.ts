import { maxUploadChunkSize } from '@acidify/cecilia-core/chat-store/files';
import type { ChatStore } from '@acidify/cecilia-core/chat-store/service';
import type { ChatClient } from '@acidify/cecilia-core/client';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { imageFormats, maxVideoSize, maxVideoThumbnailSize } from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import { peerInput, publicProcedure } from '../procedures.ts';

/** Minimum interval between streamed file upload progress frames, in ms. */
const uploadProgressIntervalMs = 80;

export type FileUploadFinishEvent =
  | { type: 'progress'; uploaded: number; total: number }
  | { type: 'done'; fileId: string };

export type VideoUploadFinishEvent =
  | { type: 'progress'; uploaded: number; total: number }
  | { type: 'done'; message: ChatMessage };

export function mediaRoutes(store: ChatStore, client: ChatClient) {
  return {
    imageUrl: publicProcedure
      .input(z.object({ fileId: z.string().min(1), refresh: z.boolean().optional() }))
      .query(({ input }) => store.images.imageUrl(input.fileId, input.refresh ? { refresh: true } : undefined)),
    videoThumbnailUrl: publicProcedure
      .input(
        z.object({
          fileId: z.string().min(1),
          thumbFileId: z.string().min(1).optional(),
          refresh: z.boolean().optional(),
        }),
      )
      .query(({ input }) =>
        store.videos.videoThumbnailUrl(input.fileId, input.thumbFileId, input.refresh ? { refresh: true } : undefined),
      ),
    videoUrl: publicProcedure
      .input(z.object({ fileId: z.string().min(1), refresh: z.boolean().optional() }))
      .query(({ input }) => store.videos.videoUrl(input.fileId, input.refresh ? { refresh: true } : undefined)),
    recordUrl: publicProcedure
      .input(z.object({ fileId: z.string().min(1), refresh: z.boolean().optional() }))
      .query(({ input }) => store.records.recordUrl(input.fileId, input.refresh ? { refresh: true } : undefined)),
    transcribeVoice: publicProcedure
      .input(z.object({ peer: peerInput, seq: z.number().int().positive() }))
      .query(({ input }) => client.transcribeVoice(input.peer, input.seq)),
    fileUrl: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          fileId: z.string().min(1),
          hash: z.string().nullable(),
          outgoing: z.boolean(),
        }),
      )
      .query(({ input }) => client.getFileUrl(input)),
    fileDownload: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          fileId: z.string().min(1),
          hash: z.string().nullable(),
          outgoing: z.boolean(),
        }),
      )
      .query(({ input }) => client.getFileDownload(input)),
    groupFiles: publicProcedure
      .input(
        z.object({
          group: z.number().int().positive(),
          folderId: z.string().min(1).default('/'),
          cursor: z.number().int().nonnegative().nullish(),
          limit: z.number().int().min(1).max(100).default(30),
        }),
      )
      .query(async ({ input }) => {
        const startIndex = input.cursor ?? 0;
        const page = await store.groupFiles(input.group, input.folderId, startIndex, input.limit);
        const received = page.folders.length + page.files.length;
        return { ...page, nextCursor: page.isEnd || received === 0 ? null : startIndex + received };
      }),
    groupAlbums: publicProcedure
      .input(
        z.object({
          group: z.number().int().positive(),
          cursor: z.string().min(1).nullish(),
        }),
      )
      .query(async ({ input }) => {
        const page = await store.groupAlbums(input.group, input.cursor ?? undefined);
        return { ...page, nextCursor: page.nextAttachInfo };
      }),
    groupAlbumMedia: publicProcedure
      .input(
        z.object({
          group: z.number().int().positive(),
          albumId: z.string().min(1),
          cursor: z.string().min(1).nullish(),
        }),
      )
      .query(async ({ input }) => {
        const page = await store.groupAlbumMedia(input.group, input.albumId, input.cursor ?? undefined);
        return { ...page, nextCursor: page.nextAttachInfo };
      }),
    beginFileUpload: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          fileName: z.string().trim().min(1, '文件名不能为空').max(255, '文件名过长'),
          size: z.number().int().positive('不能发送空文件'),
          folderId: z.string().min(1).optional(),
        }),
      )
      .mutation(({ input }) => store.files.begin(input)),
    appendFileChunk: publicProcedure
      .input(
        z.object({
          uploadId: z.string().regex(/^[0-9a-f]{32}$/, '无效的上传任务'),
          chunk: z.instanceof(Uint8Array).refine((data) => data.byteLength <= maxUploadChunkSize, '单个文件分片过大'),
        }),
      )
      .mutation(({ input }) => store.files.append(input.uploadId, input.chunk)),
    finishFileUpload: publicProcedure
      .input(z.object({ uploadId: z.string().regex(/^[0-9a-f]{32}$/, '无效的上传任务') }))
      .subscription(async function* ({ input, signal }) {
        const queue: FileUploadFinishEvent[] = [];
        let wake: (() => void) | undefined;
        let done = false;
        let failure: unknown;
        let hasFailure = false;
        let lastEmitted = 0;

        const notify = () => {
          wake?.();
          wake = undefined;
        };

        const pushProgress = (uploaded: number, total: number) => {
          const now = Date.now();
          const final = total > 0 && uploaded >= total;
          if (!final && lastEmitted > 0 && now - lastEmitted < uploadProgressIntervalMs) return;
          lastEmitted = now;
          const tail = queue.at(-1);
          if (tail?.type === 'progress') {
            tail.uploaded = uploaded;
            tail.total = total;
          } else {
            queue.push({ type: 'progress', uploaded, total });
          }
          notify();
        };

        const task = store.files
          .finish(input.uploadId, pushProgress)
          .then(({ fileId }) => {
            queue.push({ type: 'done', fileId });
            done = true;
            notify();
          })
          .catch((error: unknown) => {
            failure = error;
            hasFailure = true;
            done = true;
            notify();
          });

        const aborted = new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener('abort', () => resolve(), { once: true });
        });

        try {
          while (!signal?.aborted) {
            if (queue.length > 0) {
              const next = queue.shift();
              if (next) yield next;
              continue;
            }
            if (done) break;
            await Promise.race([new Promise<void>((resolve) => (wake = resolve)), aborted]);
            wake = undefined;
          }
          if (!signal?.aborted && hasFailure) throw failure;
        } finally {
          void task;
        }
      }),
    abortFileUpload: publicProcedure
      .input(z.object({ uploadId: z.string().regex(/^[0-9a-f]{32}$/, '无效的上传任务') }))
      .mutation(({ input }) => store.files.abort(input.uploadId)),
    beginVideoUpload: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          size: z.number().int().positive('不能发送空视频').max(maxVideoSize, '视频不能超过 100 MB'),
          width: z.number().int().positive('无效的视频分辨率'),
          height: z.number().int().positive('无效的视频分辨率'),
          duration: z.number().int().positive('无效的视频时长'),
          thumb: z
            .custom<Uint8Array>((value): value is Uint8Array => value instanceof Uint8Array, '无效的视频封面')
            .refine((data) => data.byteLength > 0, '无效的视频封面')
            .refine((data) => data.byteLength <= maxVideoThumbnailSize, '视频封面过大'),
          thumbFormat: z.enum(imageFormats),
        }),
      )
      .mutation(({ input }) => store.videos.begin(input)),
    appendVideoChunk: publicProcedure
      .input(
        z.object({
          uploadId: z.string().regex(/^[0-9a-f]{32}$/, '无效的上传任务'),
          chunk: z.instanceof(Uint8Array).refine((data) => data.byteLength <= maxUploadChunkSize, '单个视频分片过大'),
        }),
      )
      .mutation(({ input }) => store.videos.append(input.uploadId, input.chunk)),
    finishVideoUpload: publicProcedure
      .input(z.object({ uploadId: z.string().regex(/^[0-9a-f]{32}$/, '无效的上传任务') }))
      .subscription(async function* ({ input, signal }) {
        const queue: VideoUploadFinishEvent[] = [];
        let wake: (() => void) | undefined;
        let done = false;
        let failure: unknown;
        let hasFailure = false;
        let lastEmitted = 0;

        const notify = () => {
          wake?.();
          wake = undefined;
        };

        const pushProgress = (uploaded: number, total: number) => {
          const now = Date.now();
          const final = total > 0 && uploaded >= total;
          if (!final && lastEmitted > 0 && now - lastEmitted < uploadProgressIntervalMs) return;
          lastEmitted = now;
          const tail = queue.at(-1);
          if (tail?.type === 'progress') {
            tail.uploaded = uploaded;
            tail.total = total;
          } else {
            queue.push({ type: 'progress', uploaded, total });
          }
          notify();
        };

        const task = store
          .sendStagedVideo(input.uploadId, pushProgress)
          .then((message) => {
            queue.push({ type: 'done', message });
            done = true;
            notify();
          })
          .catch((error: unknown) => {
            failure = error;
            hasFailure = true;
            done = true;
            notify();
          });

        const aborted = new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener('abort', () => resolve(), { once: true });
        });

        try {
          while (!signal?.aborted) {
            if (queue.length > 0) {
              const next = queue.shift();
              if (next) yield next;
              continue;
            }
            if (done) break;
            await Promise.race([new Promise<void>((resolve) => (wake = resolve)), aborted]);
            wake = undefined;
          }
          if (!signal?.aborted && hasFailure) throw failure;
        } finally {
          void task;
        }
      }),
    abortVideoUpload: publicProcedure
      .input(z.object({ uploadId: z.string().regex(/^[0-9a-f]{32}$/, '无效的上传任务') }))
      .mutation(({ input }) => store.videos.abort(input.uploadId)),
  };
}
