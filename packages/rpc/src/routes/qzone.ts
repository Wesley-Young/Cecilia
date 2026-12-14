import type { QzoneService } from '@acidify/cecilia-core/qzone/service';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const feedPageInput = z
  .object({
    cursor: z.string().max(1024).optional(),
    count: z.number().int().min(1).max(30).optional(),
  })
  .optional();

const userFeedPageInput = z.object({
  uin: z.number().int().positive(),
  cursor: z.string().max(1024).optional(),
  count: z.number().int().min(1).max(30).optional(),
});

export function qzoneRoutes(qzone: QzoneService) {
  return {
    status: publicProcedure.query(() => qzone.status()),
    friendFeeds: publicProcedure.input(feedPageInput).query(({ input }) => qzone.getFriendFeeds(input)),
    userFeeds: publicProcedure.input(userFeedPageInput).query(({ input }) => qzone.getUserFeeds(input)),
  };
}
