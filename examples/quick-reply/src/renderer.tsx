import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';

import { readQuickReplyConfig } from './config.ts';
import { ZapIcon } from './icons.tsx';
import { QuickReplyManager } from './QuickReplyManager.tsx';
import { QuickReplyPopover } from './QuickReplyPopover.tsx';
import './styles.css';

export default defineRendererPlugin({
  activate(ctx) {
    ctx.composer.registerToolbarButton({
      id: 'quick-reply',
      label: '快捷回复',
      defaultSide: 'left',
      priority: 50,
      renderIcon: (sizeClass) => <ZapIcon className={sizeClass} />,
      render: (toolbar) => <QuickReplyPopover toolbar={toolbar} ctx={ctx} />,
    });

    ctx.slots.register('settings.extension-config', {
      id: 'config',
      render: ({ id, config, updateConfig }) =>
        id === ctx.id ? <QuickReplyManager config={readQuickReplyConfig(config)} updateConfig={updateConfig} /> : null,
    });
  },
});
