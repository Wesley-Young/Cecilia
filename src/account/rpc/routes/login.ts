import { z } from 'zod';

import type { AccountService } from '#core/account/service.ts';
import type { ChatClient } from '#core/client/service.ts';
import { publicProcedure } from '../procedures.ts';

const logoutInput = z
  .object({
    clearCredentials: z.boolean().optional(),
  })
  .optional();

export function loginRoutes(client: ChatClient, account: AccountService) {
  return {
    state: publicProcedure.query(() => client.loginState),
    /** Returns once login has started; progress, such as the QR code, follows as updates. */
    start: publicProcedure.mutation(() => {
      void client.login();
    }),
    logout: publicProcedure.input(logoutInput).mutation(({ input }) => client.logout(input)),
    /** Drops the saved credentials and starts a QR code login, like `start`. */
    reset: publicProcedure.mutation(async () => {
      await account.resetSession();
      void client.login();
    }),
  };
}
