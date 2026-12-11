import { definePlugin } from '#main/context.ts';
import { CustomCssService } from '#main/plugins/custom-css/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { UpdaterService } from '#main/plugins/updater/service.ts';
import { type MenuOptions, MenuService } from './service.ts';

export const MenuPlugin = definePlugin({
  name: 'menu',
  inject: { updater: UpdaterService, customCss: CustomCssService, prefs: ShellPrefsStore },
  provides: [MenuService],
  apply(ctx, options: MenuOptions) {
    ctx.provide(MenuService, new MenuService(options, ctx.updater, ctx.customCss, ctx.prefs));
  },
  start(ctx) {
    ctx.resolve(MenuService).start();
  },
});
