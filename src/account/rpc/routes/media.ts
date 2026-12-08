import { z } from 'zod';

import { maxUploadChunkSize } from '#core/chat-store/files.ts';
import type { ChatStore } from '#core/chat-store/service.ts';
import type { ChatClient } from '#core/client/service.ts';
import { peerInput, publicProcedure } from '../procedures.ts';

export function mediaRoutes(store: ChatStore, client: ChatClient) {
  return {
    imageUrl: publicProcedure
      .input(z.object({ fileId: z.string().min(1) }))
      .query(({ input }) => store.images.imageUrl(input.fileId)),
    recordUrl: publicProcedure
      .input(z.object({ fileId: z.string().min(1) }))
      .query(({ input }) => client.getRecordUrl(input.fileId)),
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
      .mutation(({ input }) => store.files.finish(input.uploadId)),
    abortFileUpload: publicProcedure
      .input(z.object({ uploadId: z.string().regex(/^[0-9a-f]{32}$/, '无效的上传任务') }))
      .mutation(({ input }) => store.files.abort(input.uploadId)),
  };
}
