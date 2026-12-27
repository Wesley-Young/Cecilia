import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';

import CustomFaceSuggestStrip from './CustomFaceSuggestStrip';

export const customFaceSuggestRendererPlugin = defineRendererPlugin({
  activate(ctx) {
    ctx.slots.register('composer.overlay', {
      id: 'custom-face-suggest',
      when: ({ peer, disabled }) => !disabled && peer.scene !== 'dataline',
      render: (props) => <CustomFaceSuggestStrip ctx={ctx} {...props} />,
    });
  },
});
