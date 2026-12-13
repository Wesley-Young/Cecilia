import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { CustomCssService } from '#main/plugins/custom-css/service.ts';
import { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { UpdaterService } from '#main/plugins/updater/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { TrayService } from './service.ts';

export const TrayPlugin = definePlugin({
  name: 'tray',
  inject: {
    window: WindowService,
    accounts: AccountBackend,
    prefs: ShellPrefsStore,
    updater: UpdaterService,
    customCss: CustomCssService,
    extensions: ExtensionHostService,
  },
  provides: [TrayService],
  apply(ctx) {
    ctx.provide(
      TrayService,
      new TrayService(ctx.window, ctx.accounts, ctx.prefs, ctx.updater, ctx.customCss, ctx.extensions),
    );
  },
  start(ctx) {
    ctx.resolve(TrayService).start();
  },
});
