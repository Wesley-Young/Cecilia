import { z } from 'zod';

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
  };
}
