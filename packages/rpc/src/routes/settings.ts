import type { AccountService } from '@acidify/cecilia-core/account/service';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const settingsInput = z.object({
  signUrl: z
    .string()
    .trim()
    .min(1, '请填写签名服务地址')
    .refine((value) => /^https?:\/\//.test(value) && URL.canParse(value), '签名服务地址应以 http:// 或 https:// 开头'),
  /** Omitted or empty to keep the saved token. */
  signToken: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
  appInfo: z.string().min(1, '请选择协议版本'),
});

export function settingRoutes(account: AccountService) {
  return {
    get: publicProcedure.query(() => account.view()),
    update: publicProcedure.input(settingsInput).mutation(({ input }) => account.update(input)),
  };
}
