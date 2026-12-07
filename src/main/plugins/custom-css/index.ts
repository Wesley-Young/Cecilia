import { definePlugin } from '#main/context.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { type CustomCssOptions, CustomCssService } from './service.ts';

export const CustomCssPlugin = definePlugin({
  name: 'custom-css',
  inject: { prefs: ShellPrefsStore },
  provides: [CustomCssService],
  async apply(ctx, options: CustomCssOptions) {
    ctx.provide(CustomCssService, await CustomCssService.create(options, ctx.prefs, ctx.logger));
  },
});
