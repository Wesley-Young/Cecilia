import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { AppearanceService } from '#main/plugins/appearance/service.ts';
import { CustomCssService } from '#main/plugins/custom-css/service.ts';
import { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { appOrigin } from '#main/plugins/protocol/scheme.ts';
import { WindowService } from './service.ts';

export const WindowPlugin = definePlugin({
  name: 'window',
  inject: {
    accounts: AccountBackend,
    prefs: ShellPrefsStore,
    customCss: CustomCssService,
    appearance: AppearanceService,
    extensions: ExtensionHostService,
  },
  provides: [WindowService],
  apply(ctx) {
    ctx.provide(
      WindowService,
      new WindowService(appOrigin, ctx.accounts, ctx.prefs, ctx.customCss, ctx.appearance, ctx.extensions),
    );
  },
  start(ctx) {
    ctx.resolve(WindowService).start();
  },
});
