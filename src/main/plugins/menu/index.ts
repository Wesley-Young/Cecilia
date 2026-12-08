import { definePlugin } from '#main/context.ts';
import { CustomCssService } from '#main/plugins/custom-css/service.ts';
import { UpdaterService } from '#main/plugins/updater/service.ts';
import { type MenuOptions, MenuService } from './service.ts';

export const MenuPlugin = definePlugin({
  name: 'menu',
  inject: { updater: UpdaterService, customCss: CustomCssService },
  provides: [MenuService],
  apply(ctx, options: MenuOptions) {
    ctx.provide(MenuService, new MenuService(options, ctx.updater, ctx.customCss));
  },
  start(ctx) {
    ctx.resolve(MenuService).start();
  },
});
