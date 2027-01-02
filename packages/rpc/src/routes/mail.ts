import type { MailService } from '@acidify/cecilia-core/mail/service';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const cursorInput = z.object({
  time: z.number().int().nonnegative(),
  id: z.number().int().positive(),
});

export function mailRoutes(mail: MailService) {
  return {
    summary: publicProcedure.query(() => mail.summary()),
    history: publicProcedure
      .input(z.object({ cursor: cursorInput.nullish() }))
      .query(({ input }) => mail.history(input.cursor ?? undefined)),
    sync: publicProcedure.mutation(() => mail.sync()),
    markRead: publicProcedure
      .input(z.object({ through: cursorInput.optional() }))
      .mutation(({ input }) => mail.markRead(input.through)),
    delete: publicProcedure
      .input(z.object({ mailId: z.string().trim().min(1) }))
      .mutation(({ input }) => mail.deleteMail(input.mailId)),
  };
}
