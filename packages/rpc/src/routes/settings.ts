import type { AccountService } from '@acidify/cecilia-core/account/service';
import {
  appInfoPlatforms,
  customAppInfoId,
  isValidSubAppId,
  parseAppInfoBuild,
  validateSignUrl,
} from '@acidify/cecilia-core/model/settings';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const customAppInfoInput = z.object({
  platform: z.enum(appInfoPlatforms, { error: '请选择平台' }),
  version: z
    .string({ error: '请填写版本号' })
    .trim()
    .min(1, '请填写版本号')
    .refine((value) => parseAppInfoBuild(value) !== null, '版本号格式不正确，如 3.2.35-54395'),
  subAppId: z.number({ error: '请填写 SubAppId' }).refine((value) => isValidSubAppId(value), 'SubAppId 不正确'),
});

const settingsInput = z
  .object({
    signUrl: z
      .string()
      .trim()
      .superRefine((value, ctx) => {
        const error = validateSignUrl(value);
        if (error) ctx.addIssue({ code: 'custom', message: error });
      }),
    /** Omitted or empty to keep the saved token. */
    signToken: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined),
    appInfo: z.string().min(1, '请选择协议版本'),
    customAppInfo: customAppInfoInput.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.appInfo === customAppInfoId && !data.customAppInfo) {
      ctx.addIssue({ code: 'custom', path: ['customAppInfo'], message: '请填写自定义协议版本信息' });
    }
  });

export function settingRoutes(account: AccountService) {
  return {
    get: publicProcedure.query(() => account.view()),
    update: publicProcedure.input(settingsInput).mutation(({ input }) => account.update(input)),
  };
}
