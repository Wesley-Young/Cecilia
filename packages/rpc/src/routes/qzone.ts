import type { QzoneService } from '@acidify/cecilia-core/qzone/service';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const feedRefInput = z
  .object({
    feedId: z.string().max(256),
    ugcId: z.string().max(256),
    ufKey: z.string().max(512),
    rawUnionId: z.string().max(16384).nullable(),
    cellFeedTransfer: z.string().max(65536).nullable(),
  })
  .refine((ref) => Boolean(ref.rawUnionId || ref.feedId || ref.ugcId || ref.ufKey), {
    message: '动态标识不能为空',
  });

const commentRefInput = z.object({
  id: z.string().min(1).max(256),
  author: z
    .object({
      uin: z.int().nonnegative(),
      uid: z.string().max(256),
      name: z.string().max(256),
    })
    .optional(),
  time: z.int().nonnegative().optional(),
  clientKey: z.string().max(512).optional(),
});

const feedPageInput = z.object({
  target: z.union([z.enum(['friends', 'recommended']), z.int().positive()]),
  cursor: z
    .object({
      attachInfo: z.string().min(1).max(16384),
      refreshId: z.string().min(1).max(128).nullable(),
    })
    .optional(),
});

const feedDetailInput = z.object({
  feed: feedRefInput,
  attachInfo: z.string().min(1).max(16384).optional(),
});

const commentsInput = z.object({
  feed: feedRefInput,
  cursor: z.string().min(1).max(16384).nullish(),
});

const repliesInput = z.object({
  feed: feedRefInput,
  comment: commentRefInput,
  commentAttachInfo: z.string().min(1).max(16384).optional(),
  cursor: z.string().min(1).max(16384).nullish(),
});

export function qzoneRoutes(qzone: QzoneService) {
  return {
    status: publicProcedure.query(() => qzone.status()),
    feeds: publicProcedure.input(feedPageInput).query(({ input }) => qzone.getFeeds(input.target, input.cursor)),
    detail: publicProcedure
      .input(feedDetailInput)
      .query(({ input }) => qzone.getFeedDetail(input.feed, input.attachInfo)),
    comments: publicProcedure
      .input(commentsInput)
      .query(({ input }) => qzone.getComments(input.feed, input.cursor ?? undefined)),
    replies: publicProcedure
      .input(repliesInput)
      .query(({ input }) =>
        qzone.getReplies(input.feed, input.comment, input.cursor ?? undefined, input.commentAttachInfo),
      ),
  };
}
