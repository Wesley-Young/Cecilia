import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';

import { activateWindowTitle } from './template';
import WindowTitleSettings from './WindowTitleSettings';

export const windowTitleRendererPlugin = defineRendererPlugin({
  activate(ctx) {
    ctx.subscriptions.add(activateWindowTitle(ctx));
    ctx.settings.registerPanel(({ config, updateConfig }) => (
      <WindowTitleSettings ctx={ctx} config={config} updateConfig={updateConfig} />
    ));
  },
});
