import type { AccountService } from '@acidify/cecilia-core/account/service';
import type { ChatClient } from '@acidify/cecilia-core/client';
import { z } from 'zod';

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
    /** Drops any hung attempt and retries the saved session right away, resetting the reconnect backoff. */
    reconnect: publicProcedure.mutation(() => {
      void client.reconnect();
    }),
    /** Drops the saved credentials and starts a QR code login, like `start`. */
    reset: publicProcedure.mutation(async () => {
      await account.resetSession();
      void client.login();
    }),
    /** Fetches fresh `0x773_0` channel cipher and `0x102a_1` clientKey for the local quick-login relay. */
    quickLoginCredentials: publicProcedure.mutation(() => client.getQuickLoginCredentials()),
  };
}
