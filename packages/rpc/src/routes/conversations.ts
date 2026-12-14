import type { ConversationService } from '@acidify/cecilia-core/conversations/service';
import { z } from 'zod';

import { peerInput, publicProcedure } from '../procedures.ts';

export function conversationRoutes(conversations: ConversationService) {
  return {
    list: publicProcedure.query(() => conversations.list()),
    markRead: publicProcedure
      .input(z.object({ peer: peerInput }))
      .mutation(({ input }) => conversations.markRead(input.peer)),
    markAssistantRead: publicProcedure.mutation(() => conversations.markAssistantRead()),
    setPinned: publicProcedure
      .input(z.object({ peer: peerInput, pinned: z.boolean() }))
      .mutation(({ input }) => conversations.updatePinned(input.peer, input.pinned)),
  };
}
