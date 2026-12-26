import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { WandSparkles } from 'lucide-react';

import { SuperFacePicker } from '@/components/FacePicker';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const composerSuperFaceEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.composerSuperFace,
  activate(ctx) {
    ctx.composer.registerToolbarButton({
      id: 'superFace',
      label: '超级表情',
      defaultSide: 'right',
      priority: 80,
      renderIcon: (sizeClass) => <WandSparkles className={sizeClass} aria-hidden="true" />,
      render: ({ peer, disabled, placement, sendContent }) =>
        peer.scene === 'dataline' ? null : (
          <SuperFacePicker
            disabled={disabled}
            placement={placement}
            onSelect={(faceId) => void sendContent([{ type: 'face', faceId, isLarge: true }], { source: 'super-face' })}
          />
        ),
    });
  },
};
