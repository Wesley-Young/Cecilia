import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';

import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import CustomFaceSuggestStrip from './CustomFaceSuggestStrip';

export const customFaceSuggestRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.customFaceSuggest,
  activate(ctx) {
    ctx.slots.register('composer.overlay', {
      id: 'custom-face-suggest',
      when: ({ peer, disabled }) => !disabled && peer.scene !== 'dataline',
      render: (props) => <CustomFaceSuggestStrip ctx={ctx} {...props} />,
    });
  },
};
