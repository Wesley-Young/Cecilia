import { definePlugin } from '#main/context.ts';
import { CustomCssService } from '#main/plugins/custom-css/service.ts';
import { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { UpdaterService } from '#main/plugins/updater/service.ts';
import { type MenuOptions, MenuService } from './service.ts';

export const MenuPlugin = definePlugin({
  name: 'menu',
  inject: {
    updater: UpdaterService,
    customCss: CustomCssService,
    prefs: ShellPrefsStore,
    extensions: ExtensionHostService,
  },
  provides: [MenuService],
  apply(ctx, options: MenuOptions) {
    ctx.provide(MenuService, new MenuService(options, ctx.updater, ctx.customCss, ctx.prefs, ctx.extensions));
  },
  start(ctx) {
    ctx.resolve(MenuService).start();
  },
});
