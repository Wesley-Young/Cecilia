import { definePlugin } from '#main/context.ts';
import { type ShellPrefsOptions, ShellPrefsStore } from './service.ts';

export const ShellPrefsPlugin = definePlugin({
  name: 'prefs',
  provides: [ShellPrefsStore],
  async apply(ctx, options: ShellPrefsOptions) {
    ctx.provide(ShellPrefsStore, await ShellPrefsStore.create(options, ctx.logger));
  },
});
