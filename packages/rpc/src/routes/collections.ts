import type { CollectionService } from '@acidify/cecilia-core/collections/service';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const collectionKindInput = z.enum([
  'unknown',
  'text',
  'link',
  'gallery',
  'audio',
  'video',
  'file',
  'location',
  'rich_media',
]);

const listInput = z
  .object({
    cursor: z.number().int().nonnegative().optional(),
    count: z.number().int().min(1).max(100).optional(),
    order: z.enum(['desc', 'asc']).optional(),
    type: collectionKindInput.optional(),
    category: z.number().int().nonnegative().optional(),
  })
  .optional();

const customGroupsInput = z
  .object({
    modifyGroupIdTime: z.number().int().nonnegative().optional(),
    modifyGroupTime: z.number().int().nonnegative().optional(),
  })
  .optional();

const groupMappingsInput = z
  .object({
    startTime: z.number().int().nonnegative().optional(),
    count: z.number().int().min(1).max(200).optional(),
  })
  .optional();

const detailInput = z.object({
  cid: z.string().min(1, '收藏标识不能为空').max(256),
});

const fileInfoInput = z.object({
  src: z.number().int(),
  uid: z.number().int().nonnegative(),
  bid: z.number().int(),
  fid: z.string().min(1).max(512),
  name: z.string().max(512),
  size: z.number().nonnegative(),
  md5: z.string().max(128),
  sha1: z.string().max(128),
  category: z.number().int(),
  ntUid: z.string().max(256),
});

const fileDownloadInput = z.object({
  cid: z.string().min(1).max(256),
  fileInfo: fileInfoInput,
  needThumb: z.boolean().optional(),
  thumbSize: z.number().int().nonnegative().max(4096).optional(),
});

const createTextInput = z
  .object({
    title: z.string().max(500).optional(),
    text: z.string().max(100_000),
    customGroupId: z.number().int().nonnegative().optional(),
    needShareUrl: z.boolean().optional(),
  })
  .refine((data) => Boolean(data.text.trim() || data.title?.trim()), {
    message: '标题和内容不能同时为空',
  });

const updateTextInput = z
  .object({
    cid: z.string().min(1).max(256),
    title: z.string().max(500).optional(),
    text: z.string().max(100_000),
    customGroupId: z.number().int().nonnegative().optional(),
  })
  .refine((data) => Boolean(data.text.trim() || data.title?.trim()), {
    message: '标题和内容不能同时为空',
  });

const deleteInput = z.object({
  cids: z.array(z.string().min(1).max(256)).min(1, '请选择要删除的收藏').max(100),
});

export function collectionRoutes(collections: CollectionService) {
  return {
    status: publicProcedure.query(() => collections.status()),
    userInfo: publicProcedure.query(() => collections.userInfo()),
    customGroups: publicProcedure
      .input(customGroupsInput)
      .query(({ input }) => collections.customGroups(input?.modifyGroupIdTime, input?.modifyGroupTime)),
    groupMappings: publicProcedure
      .input(groupMappingsInput)
      .query(({ input }) => collections.groupMappings(input?.startTime, input?.count)),
    list: publicProcedure.input(listInput).query(({ input }) =>
      collections.list({
        startTime: input?.cursor,
        count: input?.count,
        order: input?.order,
        type: input?.type,
        category: input?.category,
      }),
    ),
    detail: publicProcedure.input(detailInput).query(({ input }) => collections.detail(input.cid)),
    fileDownloadUrl: publicProcedure.input(fileDownloadInput).mutation(({ input }) =>
      collections.applyFileDownload(input.cid, input.fileInfo, {
        needThumb: input.needThumb,
        thumbSize: input.thumbSize,
      }),
    ),
    createText: publicProcedure.input(createTextInput).mutation(({ input }) => collections.createText(input)),
    updateText: publicProcedure.input(updateTextInput).mutation(({ input }) => collections.updateText(input)),
    delete: publicProcedure.input(deleteInput).mutation(({ input }) => collections.deleteItems(input.cids)),
  };
}
