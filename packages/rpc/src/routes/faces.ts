import type { ChatStore } from '@acidify/cecilia-core/chat-store/service';
import type { FaceService } from '@acidify/cecilia-core/faces/service';
import { isMarketFaceEmojiId } from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const faceDetailInput = z.object({ faceId: z.number().int().min(0) });
const marketPackageInput = z.object({ emojiPackageId: z.number().int().positive() });
const customAddInput = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('image'),
    fileId: z.string().min(1),
  }),
  z.object({
    type: z.literal('market-face'),
    emojiId: z.string().trim().refine(isMarketFaceEmojiId, '无效的市场表情'),
  }),
]);

export function faceRoutes(faces: FaceService, store: ChatStore) {
  return {
    catalog: publicProcedure.query(() => faces.catalog()),
    detail: publicProcedure.input(faceDetailInput).query(({ input }) => faces.detail(input.faceId)),
    customList: publicProcedure.query(() => faces.customList()),
    customRefresh: publicProcedure.mutation(() => faces.refreshCustom(true)),
    customAdd: publicProcedure.input(customAddInput).mutation(async ({ input }) => {
      if (input.type === 'image') {
        const { data } = await store.images.readBytes(input.fileId);
        return faces.addCustomFace(data);
      }
      return faces.addMarketFaceToCustom(input.emojiId);
    }),
    marketPackages: publicProcedure.query(() => faces.marketPackages()),
    marketPackagesRefresh: publicProcedure.mutation(() => faces.refreshMarketPackages(true)),
    marketFaces: publicProcedure
      .input(marketPackageInput)
      .query(({ input }) => faces.marketFaces(input.emojiPackageId)),
    marketFacesRefresh: publicProcedure
      .input(marketPackageInput)
      .mutation(({ input }) => faces.marketFaces(input.emojiPackageId, true)),
  };
}
