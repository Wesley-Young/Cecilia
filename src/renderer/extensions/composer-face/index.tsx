import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { maxDatalineFaceId } from '@acidify/cecilia-core/model/segment';
import { Smile } from 'lucide-react';

import FacePicker from '@/components/FacePicker';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const composerFaceEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.composerFace,
  activate(ctx) {
    ctx.composer.registerToolbarButton({
      id: 'face',
      label: '表情',
      defaultSide: 'right',
      priority: 90,
      renderIcon: (sizeClass) => <Smile className={sizeClass} aria-hidden="true" />,
      render: ({ peer, disabled, placement, insert }) => (
        <FacePicker
          disabled={disabled}
          placement={placement}
          maxFaceId={peer.scene === 'dataline' ? maxDatalineFaceId : undefined}
          onSelect={({ faceId, summary }, { keepOpen }) =>
            insert([{ type: 'face', faceId, summary }], { focus: !keepOpen })
          }
        />
      ),
    });
  },
};
