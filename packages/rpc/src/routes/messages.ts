import type { ChatStore } from '@acidify/cecilia-core/chat-store/service';
import {
  defaultLocalMessageScanLimit,
  maxLocalMessageScanLimit,
  maxSearchQueryLength,
  maxSearchSenderFilters,
  searchMessageTypes,
} from '@acidify/cecilia-core/model/search';
import {
  imageFormats,
  maxForwardMessages,
  maxForwardTargets,
  maxImageSize,
  maxImageSummaryLength,
  maxMessageTextLength,
  maxRecordSize,
  maxRecordWaveformSamples,
  type OutgoingContentSegment,
  type OutgoingSegment,
} from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import { peerInput, publicProcedure, sceneInput } from '../procedures.ts';

/** What the composer sends, in order: text, and the mentions, faces, and images among it. */
const contentInput = z
  .array(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('text'), text: z.string().min(1) }),
      // `uin` is null for @全体成员; `name` is without the '@', which the server adds.
      z.object({ type: z.literal('mention'), uin: z.number().int().positive().nullable(), name: z.string().min(1) }),
      z.object({ type: z.literal('face'), faceId: z.number().int().nonnegative(), isLarge: z.boolean().optional() }),
      z.object({
        type: z.literal('image'),
        data: z
          .custom<Uint8Array>((value): value is Uint8Array => value instanceof Uint8Array, '无效的图片数据')
          .refine((data) => data.byteLength <= maxImageSize, '图片不能超过 30 MB'),
        format: z.enum(imageFormats),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        subType: z.enum(['normal', 'sticker']).optional(),
        summary: z.string().trim().min(1).max(maxImageSummaryLength).optional(),
      }),
      z.object({
        type: z.literal('market-face'),
        emojiId: z
          .string()
          .min(1)
          .refine((value) => value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value), '无效的市场表情 ID'),
        emojiPackageId: z.number().int().positive(),
        key: z.string().min(1),
        summary: z.string().trim().min(1).max(maxImageSummaryLength).optional(),
      }),
      z.object({
        type: z.literal('record'),
        data: z
          .custom<Uint8Array>((value): value is Uint8Array => value instanceof Uint8Array, '无效的语音数据')
          .refine((data) => data.byteLength > 0, '无效的语音数据')
          .refine((data) => data.byteLength <= maxRecordSize, '语音不能超过 10 MB'),
        duration: z.number().int().positive(),
        waveform: z.array(z.number().int().min(0).max(255)).min(1).max(maxRecordWaveformSamples).optional(),
      }),
    ]),
  )
  .refine((segments) => segments.some((segment) => segment.type !== 'text' || segment.text.trim()), '消息不能为空')
  .refine(
    (segments) =>
      segments.reduce((length, segment) => length + (segment.type === 'text' ? segment.text.length : 0), 0) <=
      maxMessageTextLength,
    '消息太长了',
  ) satisfies z.ZodType<OutgoingContentSegment[]>;

export function messageRoutes(store: ChatStore) {
  return {
    /** Pages run from the newest backwards; `cursor` is the seq the next older page ends before. */
    history: publicProcedure
      .input(z.object({ peer: peerInput, cursor: z.number().int().positive().nullish() }))
      .query(async ({ input }) => {
        const page = await store.history(input.peer, input.cursor ?? undefined);
        const oldest = page.messages.find((message) => message.seq !== null)?.seq;
        return { ...page, nextCursor: page.hasMore && oldest != null ? oldest : null };
      }),
    /**
     * Bidirectional window anchored around `seq`. Initial load omits `cursor`; backward pages fetch strictly before
     * `cursor`, and forward pages fetch strictly after `cursor`.
     */
    historyAround: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          seq: z.number().int().positive(),
          cursor: z.number().int().positive().nullish(),
          direction: z.enum(['forward', 'backward']).optional(),
        }),
      )
      .query(async ({ input }) => {
        if (input.cursor != null && input.direction === 'backward') {
          const page = await store.history(input.peer, input.cursor);
          const oldest = page.messages.find((message) => message.seq !== null)?.seq;
          return {
            messages: page.messages,
            hasOlder: page.hasMore,
            hasNewer: true,
            prevCursor: page.hasMore && oldest != null ? oldest : null,
            nextCursor: null,
          };
        }
        if (input.cursor != null && input.direction === 'forward') {
          return store.historyAfter(input.peer, input.cursor);
        }
        return store.historyAround(input.peer, input.seq);
      }),
    /** Loads locally persisted messages by local row ID within one conversation, ordered chronologically. */
    byIds: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          ids: z.array(z.number().int().positive()).max(maxForwardMessages),
        }),
      )
      .query(({ input }) => store.getMessagesByIds(input.peer, input.ids)),
    search: publicProcedure
      .input(
        z
          .object({
            peer: peerInput.optional(),
            query: z.string().max(maxSearchQueryLength),
            type: z.enum(searchMessageTypes).default('all'),
            startTime: z.number().int().optional(),
            endTime: z.number().int().optional(),
            senderUins: z.array(z.number().int().positive()).max(maxSearchSenderFilters).optional(),
            cursor: z
              .object({
                time: z.number().int(),
                id: z.number().int().positive(),
              })
              .nullish(),
            limit: z.number().int().min(1).max(50).default(30),
          })
          .refine(
            (input) =>
              (input.startTime === undefined && input.endTime === undefined) ||
              (input.startTime !== undefined && input.endTime !== undefined && input.endTime > input.startTime),
            '无效的日期范围',
          ),
      )
      .query(({ input, signal }) =>
        store.searchMessages({
          peer: input.peer,
          query: input.query,
          type: input.type,
          ...(input.startTime !== undefined && input.endTime !== undefined
            ? { startTime: input.startTime, endTime: input.endTime }
            : {}),
          ...(input.senderUins && input.senderUins.length > 0 ? { senderUins: input.senderUins } : {}),
          cursor: input.cursor ?? undefined,
          limit: input.limit,
          signal,
        }),
      ),
    searchIndexState: publicProcedure.query(() => store.getSearchIndexState()),
    searchActiveDates: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          type: z.enum(searchMessageTypes).default('all'),
          senderUins: z.array(z.number().int().positive()).max(maxSearchSenderFilters).optional(),
          windows: z
            .array(
              z.object({
                date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
                startTime: z.number().int(),
                endTime: z.number().int(),
              }),
            )
            .max(62),
        }),
      )
      .query(({ input, signal }) =>
        store.getSearchActiveDates(input.peer, input.windows, input.type, input.senderUins, signal),
      ),
    searchSenders: publicProcedure
      .input(z.object({ peer: peerInput }))
      .query(({ input, signal }) => store.getSearchSenders(input.peer, signal)),
    /** Bulk read-only scan over locally persisted messages without triggering server history fetches. */
    scanLocal: publicProcedure
      .input(
        z
          .object({
            peer: peerInput.optional(),
            startTime: z.number().int().optional(),
            endTime: z.number().int().optional(),
            senderUins: z.array(z.number().int().positive()).max(maxSearchSenderFilters).optional(),
            includeRecalled: z.boolean().optional(),
            includeNotices: z.boolean().optional(),
            includeReactions: z.boolean().optional(),
            order: z.enum(['desc', 'asc']).optional(),
            cursor: z
              .object({
                time: z.number().int(),
                id: z.number().int().positive(),
              })
              .nullish(),
            limit: z.number().int().min(1).max(maxLocalMessageScanLimit).default(defaultLocalMessageScanLimit),
          })
          .refine(
            (input) => input.startTime === undefined || input.endTime === undefined || input.endTime > input.startTime,
            '无效的日期范围',
          )
          .default({ limit: defaultLocalMessageScanLimit }),
      )
      .query(({ input, signal }) =>
        store.scanLocalMessages({
          ...(input.peer ? { peer: input.peer } : {}),
          ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
          ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
          ...(input.senderUins && input.senderUins.length > 0 ? { senderUins: input.senderUins } : {}),
          ...(input.includeRecalled !== undefined ? { includeRecalled: input.includeRecalled } : {}),
          ...(input.includeNotices !== undefined ? { includeNotices: input.includeNotices } : {}),
          ...(input.includeReactions !== undefined ? { includeReactions: input.includeReactions } : {}),
          ...(input.order !== undefined ? { order: input.order } : {}),
          ...(input.cursor ? { cursor: input.cursor } : {}),
          limit: input.limit,
          signal,
        }),
      ),
    /** Counts locally persisted messages matching the given filters without triggering server history fetches. */
    countLocal: publicProcedure
      .input(
        z
          .object({
            peer: peerInput.optional(),
            scene: sceneInput.optional(),
            startTime: z.number().int().optional(),
            endTime: z.number().int().optional(),
            senderUins: z.array(z.number().int().positive()).max(maxSearchSenderFilters).optional(),
            includeRecalled: z.boolean().optional(),
            includeNotices: z.boolean().optional(),
          })
          .refine(
            (input) => input.startTime === undefined || input.endTime === undefined || input.endTime > input.startTime,
            '无效的日期范围',
          )
          .default({}),
      )
      .query(({ input, signal }) =>
        store.countLocalMessages({
          ...(input.peer ? { peer: input.peer } : {}),
          ...(input.scene !== undefined ? { scene: input.scene } : {}),
          ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
          ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
          ...(input.senderUins && input.senderUins.length > 0 ? { senderUins: input.senderUins } : {}),
          ...(input.includeRecalled !== undefined ? { includeRecalled: input.includeRecalled } : {}),
          ...(input.includeNotices !== undefined ? { includeNotices: input.includeNotices } : {}),
          signal,
        }),
      ),
    /** Counts locally persisted messages grouped by conversation peer, ordered by descending count. */
    countLocalByPeer: publicProcedure
      .input(
        z
          .object({
            scene: sceneInput.optional(),
            startTime: z.number().int().optional(),
            endTime: z.number().int().optional(),
            senderUins: z.array(z.number().int().positive()).max(maxSearchSenderFilters).optional(),
            includeRecalled: z.boolean().optional(),
            includeNotices: z.boolean().optional(),
          })
          .refine(
            (input) => input.startTime === undefined || input.endTime === undefined || input.endTime > input.startTime,
            '无效的日期范围',
          )
          .default({}),
      )
      .query(({ input, signal }) =>
        store.countLocalMessagesByPeer({
          ...(input.scene !== undefined ? { scene: input.scene } : {}),
          ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
          ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
          ...(input.senderUins && input.senderUins.length > 0 ? { senderUins: input.senderUins } : {}),
          ...(input.includeRecalled !== undefined ? { includeRecalled: input.includeRecalled } : {}),
          ...(input.includeNotices !== undefined ? { includeNotices: input.includeNotices } : {}),
          signal,
        }),
      ),
    send: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          content: contentInput,
          /** The seq of the message replied to. */
          reply: z.number().int().positive().nullish(),
        }),
      )
      .mutation(({ input }) => {
        const content: OutgoingSegment[] = input.content;
        // A reply always comes first.
        return store.send(
          input.peer,
          input.reply == null ? content : [{ type: 'reply', seq: input.reply }, ...content],
        );
      }),
    forwarded: publicProcedure
      .input(z.object({ resId: z.string().min(1) }))
      .query(({ input }) => store.forwarded(input.resId)),
    rawProtobuf: publicProcedure
      .input(z.object({ peer: peerInput, seq: z.number().int().positive() }))
      .query(({ input }) => store.getRawMessageProtobuf(input.peer, input.seq)),
    essence: publicProcedure
      .input(
        z.object({
          group: z.number().int().positive(),
          cursor: z.number().int().nonnegative().nullish(),
          pageSize: z.number().int().min(1).max(50).default(20),
        }),
      )
      .query(async ({ input }) => {
        const pageIndex = input.cursor ?? 0;
        const page = await store.groupEssenceMessages(input.group, pageIndex, input.pageSize);
        return { ...page, nextCursor: page.isEnd ? null : pageIndex + 1 };
      }),
    recall: publicProcedure
      .input(z.object({ peer: peerInput, seq: z.number().int().positive() }))
      .mutation(({ input }) => store.recallMessage(input.peer, input.seq)),
    nudge: publicProcedure
      .input(z.object({ peer: peerInput, targetUin: z.number().int().positive() }))
      .mutation(({ input }) => store.sendNudge(input.peer, input.targetUin)),
    repeat: publicProcedure
      .input(z.object({ peer: peerInput, messageId: z.number().int().positive() }))
      .mutation(({ input }) => store.repeat(input.peer, input.messageId)),
    forward: publicProcedure
      .input(
        z.object({
          sourcePeer: peerInput,
          messageIds: z
            .array(z.number().int().positive())
            .min(1, '请先选择要转发的消息')
            .max(maxForwardMessages, `一次最多合并转发 ${maxForwardMessages} 条消息`),
          targetPeers: z
            .array(peerInput)
            .min(1, '请选择转发目标')
            .max(maxForwardTargets, `一次最多同时转发给 ${maxForwardTargets} 个会话`),
        }),
      )
      .mutation(({ input }) => store.forwardMerged(input.sourcePeer, input.messageIds, input.targetPeers)),
    forwardSingle: publicProcedure
      .input(
        z.object({
          sourcePeer: peerInput,
          messageId: z.number().int().positive(),
          targetPeers: z
            .array(peerInput)
            .min(1, '请选择转发目标')
            .max(maxForwardTargets, `一次最多同时转发给 ${maxForwardTargets} 个会话`),
        }),
      )
      .mutation(({ input }) => store.forwardSingle(input.sourcePeer, input.messageId, input.targetPeers)),
    retry: publicProcedure
      .input(z.object({ peer: peerInput, messageId: z.number().int().positive() }))
      .mutation(({ input }) => store.retry(input.peer, input.messageId)),
    deleteFailed: publicProcedure
      .input(z.object({ peer: peerInput, messageId: z.number().int().positive() }))
      .mutation(({ input }) => store.deleteFailed(input.peer, input.messageId)),
    setReaction: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          seq: z.number().int().positive(),
          code: z.string().min(1).max(64),
          type: z.number().int().positive(),
          isAdd: z.boolean(),
        }),
      )
      .mutation(({ input }) => store.setReaction(input.peer, input.seq, input.code, input.type, input.isAdd)),
    reactionUsers: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          seq: z.number().int().positive(),
          code: z.string().min(1).max(64),
          type: z.number().int().positive(),
        }),
      )
      .query(({ input }) => store.reactionUsers(input.peer, input.seq, input.code, input.type)),
    clickInlineKeyboardButton: publicProcedure
      .input(
        z.object({
          peer: peerInput,
          seq: z.number().int().positive(),
          botAppId: z.string().regex(/^\d+$/, '无效的机器人应用 ID'),
          buttonId: z.string().min(1),
          callbackData: z.string().optional(),
        }),
      )
      .mutation(({ input }) =>
        store.clickInlineKeyboardButton(input.peer, input.seq, input.botAppId, input.buttonId, input.callbackData),
      ),
  };
}
