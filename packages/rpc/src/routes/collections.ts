import type { CollectionService } from '@acidify/cecilia-core/collections/service';
import {
  maxCollectionEmbeddedUploads,
  maxCollectionRpcMediaBytes,
  maxCollectMessages,
} from '@acidify/cecilia-core/model/collection';
import { isMarketFaceEmojiId, maxImageSize, maxRecordSize } from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import { peerInput, publicProcedure } from '../procedures.ts';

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

function bytesInput(maxBytes: number, label: string) {
  return z
    .custom<Uint8Array>((value): value is Uint8Array => value instanceof Uint8Array, `无效的${label}数据`)
    .refine((data) => data.byteLength > 0, `${label}数据不能为空`)
    .refine((data) => data.byteLength <= maxBytes, `${label}过大`);
}

const embeddedImageUploadInput = z.object({
  type: z.literal('image'),
  data: bytesInput(maxImageSize, '图片'),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  fileName: z.string().max(255).optional(),
  note: z.string().max(500).optional(),
});

const embeddedFileUploadInput = z.object({
  type: z.literal('file'),
  data: bytesInput(maxCollectionRpcMediaBytes, '文件'),
  fileName: z.string().trim().min(1, '文件名不能为空').max(255, '文件名过长'),
});

const embeddedMediaUploadInput = z.discriminatedUnion('type', [embeddedImageUploadInput, embeddedFileUploadInput]);

const embeddedMediaUploadsInput = z
  .array(embeddedMediaUploadInput)
  .max(maxCollectionEmbeddedUploads, `单条收藏最多附带 ${maxCollectionEmbeddedUploads} 个媒体文件`)
  .refine(
    (items) => items.reduce((total, item) => total + item.data.byteLength, 0) <= maxCollectionRpcMediaBytes,
    '附件总大小不能超过 50 MB',
  )
  .optional();

const standaloneMediaUploadInput = z.discriminatedUnion('type', [
  embeddedImageUploadInput,
  embeddedFileUploadInput,
  z.object({
    type: z.literal('video'),
    data: bytesInput(maxCollectionRpcMediaBytes, '视频'),
    fileName: z.string().trim().min(1, '视频文件名不能为空').max(255, '文件名过长'),
    duration: z.number().nonnegative(),
    cover: bytesInput(maxImageSize, '视频封面').optional(),
    coverWidth: z.number().int().nonnegative().optional(),
    coverHeight: z.number().int().nonnegative().optional(),
    format: z.number().int().nonnegative().optional(),
    title: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('audio'),
    data: bytesInput(maxRecordSize, '语音'),
    duration: z.number().nonnegative(),
    fileName: z.string().max(255).optional(),
    note: z.string().max(500).optional(),
    stt: z.string().max(10_000).optional(),
  }),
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
    mediaUploads: embeddedMediaUploadsInput,
  })
  .refine((data) => Boolean(data.text.trim() || data.title?.trim() || (data.mediaUploads?.length ?? 0) > 0), {
    message: '标题、内容和附件不能同时为空',
  });

const createMediaInput = z.object({
  media: standaloneMediaUploadInput,
  customGroupId: z.number().int().nonnegative().optional(),
});

const updateTextInput = z.object({
  cid: z.string().min(1).max(256),
  title: z.string().max(500).optional(),
  text: z.string().max(100_000),
  customGroupId: z.number().int().nonnegative().optional(),
  keepPicIds: z.array(z.string().min(1).max(512)).max(200).optional(),
  keepFileIds: z.array(z.string().min(1).max(512)).max(200).optional(),
  mediaUploads: embeddedMediaUploadsInput,
});

const collectMessagesInput = z.object({
  peer: peerInput,
  messageIds: z
    .array(z.number().int().positive())
    .min(1, '请选择要收藏的消息')
    .max(maxCollectMessages, `一次最多收藏 ${maxCollectMessages} 条消息`),
  selectedText: z.string().max(100_000).optional(),
  conversationName: z.string().max(200).optional(),
  customGroupId: z.number().int().nonnegative().optional(),
});

const collectImageInput = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('image'),
    fileId: z.string().min(1),
    width: z.number().int().nonnegative().optional(),
    height: z.number().int().nonnegative().optional(),
    fileName: z.string().max(255).optional(),
    note: z.string().max(500).optional(),
    customGroupId: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('market-face'),
    emojiId: z.string().trim().refine(isMarketFaceEmojiId, '无效的市场表情'),
    note: z.string().max(500).optional(),
    customGroupId: z.number().int().nonnegative().optional(),
  }),
]);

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
    createMedia: publicProcedure.input(createMediaInput).mutation(({ input }) => collections.createMedia(input)),
    updateText: publicProcedure.input(updateTextInput).mutation(({ input }) => collections.updateText(input)),
    collectMessages: publicProcedure
      .input(collectMessagesInput)
      .mutation(({ input }) => collections.collectMessages(input)),
    collectImage: publicProcedure.input(collectImageInput).mutation(({ input }) => collections.collectImage(input)),
    delete: publicProcedure.input(deleteInput).mutation(({ input }) => collections.deleteItems(input.cids)),
  };
}
