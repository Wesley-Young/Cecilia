import { z } from 'zod';

import type { FaceService } from '#core/faces/service.ts';
import { publicProcedure } from '../procedures.ts';

const faceIdInput = z.object({ faceId: z.number().int().nonnegative() });
const customUrlInput = z.object({ url: z.string().min(1) });
const marketPackageInput = z.object({ emojiPackageId: z.number().int().positive() });

export function faceRoutes(faces: FaceService) {
  return {
    catalog: publicProcedure.query(() => faces.catalog()),
    base: publicProcedure.input(faceIdInput).query(({ input }) => faces.getBase(input.faceId)),
    adv: publicProcedure.input(faceIdInput).query(({ input }) => faces.getAdv(input.faceId)),
    customList: publicProcedure.query(() => faces.customList()),
    customRefresh: publicProcedure.mutation(() => faces.refreshCustom(true)),
    customAsset: publicProcedure.input(customUrlInput).query(({ input }) => faces.getCustomAsset(input.url)),
    customReload: publicProcedure.input(customUrlInput).mutation(({ input }) => faces.reloadCustomAsset(input.url)),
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
