import { z } from 'zod';

import type { ChatStore } from '#core/chat-store/service.ts';
import type { VoiceService } from '#core/voice/service.ts';
import { peerInput, publicProcedure } from '../procedures.ts';

export function mediaRoutes(store: ChatStore, voice: VoiceService) {
  return {
    imageUrl: publicProcedure
      .input(z.object({ fileId: z.string().min(1) }))
      .query(({ input }) => store.images.imageUrl(input.fileId)),
    recordAudio: publicProcedure
      .input(z.object({ fileId: z.string().min(1) }))
      .query(({ input }) => voice.load(input.fileId)),
    downloads: publicProcedure.query(() => store.downloads.list()),
    groupFiles: publicProcedure
      .input(z.object({ group: z.number().int().positive(), folderId: z.string().min(1).default('/') }))
      .query(({ input }) => store.groupFiles(input.group, input.folderId)),
    downloadFile: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          fileId: z.string().min(1),
          hash: z.string().nullable(),
          outgoing: z.boolean(),
          name: z.string().min(1),
          size: z.number().nonnegative(),
        }),
      )
      .mutation(({ input }) => store.downloads.download(input)),
    forgetDownload: publicProcedure
      .input(z.object({ peer: peerInput, fileId: z.string().min(1) }))
      .mutation(({ input }) => store.downloads.forget(input.peer, input.fileId)),
    /** Only addresses `imageUrl` gives or a market face has: the server's, and the images this account holds. */
    download: publicProcedure
      .input(z.object({ src: z.string().regex(/^(https:|data:image\/)/) }))
      .subscription(({ input, signal }) => store.images.download(input.src, signal)),
  };
}
