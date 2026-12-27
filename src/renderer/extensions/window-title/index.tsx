import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';

import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { activateWindowTitle } from './template';
import WindowTitleSettings from './WindowTitleSettings';

export const windowTitleRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.windowTitle,
  activate(ctx) {
    ctx.subscriptions.add(activateWindowTitle(ctx));
    ctx.settings.registerPanel(({ config, updateConfig }) => (
      <WindowTitleSettings config={config} updateConfig={updateConfig} />
    ));
  },
};
