import { definePlugin } from '#main/context.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { GlobalShortcutService } from './service.ts';

export const GlobalShortcutPlugin = definePlugin({
  name: 'shortcuts',
  inject: { prefs: ShellPrefsStore, window: WindowService },
  provides: [GlobalShortcutService],
  apply(ctx) {
    ctx.provide(GlobalShortcutService, new GlobalShortcutService(ctx.prefs, ctx.window));
  },
  start(ctx) {
    ctx.resolve(GlobalShortcutService).start();
  },
});
