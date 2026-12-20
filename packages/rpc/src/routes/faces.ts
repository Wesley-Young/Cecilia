import type { ChatStore } from '@acidify/cecilia-core/chat-store/service';
import type { FaceService } from '@acidify/cecilia-core/faces/service';
import { maxCustomFaceDescLength } from '@acidify/cecilia-core/model/face';
import { isMarketFaceEmojiId } from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const faceDetailInput = z.object({ faceId: z.number().int().min(0) });
const marketPackageInput = z.object({ emojiPackageId: z.number().int().positive() });
const marketFaceKeyInput = z.object({
  emojiPackageId: z.number().int().positive(),
  emojiId: z.string().trim().refine(isMarketFaceEmojiId, '无效的市场表情'),
});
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
const customUpdateDescInput = z.object({
  resId: z.string().trim().min(1, '无效的收藏表情'),
  desc: z.string().trim().max(maxCustomFaceDescLength, `备注不能超过 ${maxCustomFaceDescLength} 个字`),
  md5: z.string().optional(),
});
const customDeleteInput = z.object({
  resIds: z.array(z.string().trim().min(1, '无效的收藏表情')).min(1, '请选择要删除的收藏表情'),
});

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
    customUpdateDesc: publicProcedure
      .input(customUpdateDescInput)
      .mutation(({ input }) => faces.updateCustomFaceDesc(input.resId, input.desc, input.md5)),
    customDelete: publicProcedure
      .input(customDeleteInput)
      .mutation(({ input }) => faces.deleteCustomFaces(input.resIds)),
    marketPackages: publicProcedure.query(() => faces.marketPackages()),
    marketPackagesRefresh: publicProcedure.mutation(() => faces.refreshMarketPackages(true)),
    marketCatalog: publicProcedure.query(() => faces.marketCatalog()),
    marketFaces: publicProcedure
      .input(marketPackageInput)
      .query(({ input }) => faces.marketFaces(input.emojiPackageId)),
    marketFacesRefresh: publicProcedure
      .input(marketPackageInput)
      .mutation(({ input }) => faces.marketFaces(input.emojiPackageId, true)),
    marketFaceKey: publicProcedure
      .input(marketFaceKeyInput)
      .query(({ input }) => faces.marketFaceKey(input.emojiPackageId, input.emojiId)),
  };
}
