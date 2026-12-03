import { z } from 'zod';

import type { FaceService } from '#core/faces/service.ts';
import { publicProcedure } from '../procedures.ts';

const faceIdInput = z.object({ faceId: z.number().int().nonnegative() });

export function faceRoutes(faces: FaceService) {
  return {
    catalog: publicProcedure.query(() => faces.catalog()),
    base: publicProcedure.input(faceIdInput).query(({ input }) => faces.getBase(input.faceId)),
    adv: publicProcedure.input(faceIdInput).query(({ input }) => faces.getAdv(input.faceId)),
  };
}
