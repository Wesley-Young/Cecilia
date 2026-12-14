import type { FaceService } from '@acidify/cecilia-core/faces/service';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const faceDetailInput = z.object({ faceId: z.number().int().min(0) });
const marketPackageInput = z.object({ emojiPackageId: z.number().int().positive() });

export function faceRoutes(faces: FaceService) {
  return {
    catalog: publicProcedure.query(() => faces.catalog()),
    detail: publicProcedure.input(faceDetailInput).query(({ input }) => faces.detail(input.faceId)),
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
