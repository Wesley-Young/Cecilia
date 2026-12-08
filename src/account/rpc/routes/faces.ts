import { z } from 'zod';

import type { FaceService } from '#core/faces/service.ts';
import { publicProcedure } from '../procedures.ts';

const marketPackageInput = z.object({ emojiPackageId: z.number().int().positive() });

export function faceRoutes(faces: FaceService) {
  return {
    catalog: publicProcedure.query(() => faces.catalog()),
    customList: publicProcedure.query(() => faces.customList()),
    customRefresh: publicProcedure.mutation(() => faces.refreshCustom(true)),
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
