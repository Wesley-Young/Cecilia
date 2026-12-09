import { definePlugin } from '#main/context.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { AppearanceService } from './service.ts';

export const AppearancePlugin = definePlugin({
  name: 'appearance',
  inject: { prefs: ShellPrefsStore },
  provides: [AppearanceService],
  apply(ctx) {
    ctx.provide(AppearanceService, new AppearanceService(ctx.prefs));
  },
  start(ctx) {
    ctx.resolve(AppearanceService).start();
  },
});
