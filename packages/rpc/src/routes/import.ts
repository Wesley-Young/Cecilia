import type { ImportService } from '@acidify/cecilia-core/import/service';
import type { ImportedConversationMeta, ImportedMessage, ImportedReaction } from '@acidify/cecilia-core/model/import';
import type { Segment } from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import { peerInput, publicProcedure, router } from '../procedures.ts';

const reactionInput = z.object({
  code: z.string().min(1),
  type: z.number().int(),
  count: z.number().int().positive(),
  isAdded: z.boolean(),
});

const identityInput = z.object({
  uin: z.number().int().positive(),
  uid: z.string().min(1),
});

const conversationMetaInput = z.object({
  peer: peerInput,
  name: z.string(),
});

// Segment payloads are produced by Cecilia's own trusted host importer; validate top-level shape and allow all SDK segment variants.
const segmentInput = z.looseObject({ type: z.string().min(1) }) as unknown as z.ZodType<Segment>;

const messageInput = z.object({
  peer: peerInput,
  seq: z.number().int(),
  time: z.number().int(),
  senderUin: z.number().int().nonnegative(),
  senderName: z.string(),
  segments: z.array(segmentInput),
  status: z.enum(['sent', 'recalled']),
  outgoing: z.boolean(),
  clientSeq: z.number().int().nullable(),
  random: z.number().int().nullable(),
  recallOperatorUin: z.number().int().nullable(),
  recallOperatorName: z.string().nullable(),
  recallBySelf: z.boolean().nullable(),
  reactions: z.array(reactionInput).optional(),
}) as z.ZodType<ImportedMessage>;

export function importRoutes(imports: ImportService) {
  return router({
    accountContext: publicProcedure.mutation(() => imports.getAccountContext()),
    requestDbKey: publicProcedure
      .input(z.object({ meta: z.instanceof(Uint8Array) }))
      .mutation(({ input }) => imports.requestDbKey(input.meta)),
    ingestBatch: publicProcedure
      .input(
        z.object({
          identities: z.array(identityInput).max(50_000).optional(),
          conversations: z.array(conversationMetaInput).max(10_000).optional(),
          messages: z.array(messageInput).max(1000),
        }),
      )
      .mutation(({ input }) =>
        imports.ingestBatch({
          identities: input.identities,
          conversations: input.conversations as ImportedConversationMeta[] | undefined,
          messages: input.messages.map((message) => ({
            ...message,
            reactions: message.reactions as ImportedReaction[] | undefined,
          })),
        }),
      ),
    finalize: publicProcedure
      .input(
        z
          .object({
            conversations: z.array(conversationMetaInput).max(10_000).optional(),
          })
          .optional(),
      )
      .mutation(({ input }) => imports.finalize(input?.conversations as ImportedConversationMeta[] | undefined)),
  });
}
