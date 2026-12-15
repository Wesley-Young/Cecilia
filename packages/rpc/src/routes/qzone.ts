import type { QzoneService } from '@acidify/cecilia-core/qzone/service';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const feedPageInput = z.object({
  target: z.union([z.enum(['friends', 'recommended']), z.int().positive()]),
  cursor: z
    .object({
      attachInfo: z.string().min(1).max(16384),
      refreshId: z.string().min(1).max(128).nullable(),
    })
    .optional(),
});

export function qzoneRoutes(qzone: QzoneService) {
  return {
    status: publicProcedure.query(() => qzone.status()),
    feeds: publicProcedure.input(feedPageInput).query(({ input }) => qzone.getFeeds(input.target, input.cursor)),
  };
}
