import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { type MarketFace, marketFaceSummary } from '@acidify/cecilia-core/model/face';
import { Sticker } from 'lucide-react';

import CustomFacePicker, { type PickedCustomFace } from '@/components/CustomFacePicker';
import type { ComposerToolbarContext, RendererExtensionDefinition } from '@/lib/extensions/types';
import { recordRecentCustomFace, recordRecentMarketFace, resolveCustomFaceSendPayload } from '@/lib/faces';
import { errorMessage } from '@/lib/rpc';

function CustomFaceButton({ disabled, placement, sendContent, setError, focus }: ComposerToolbarContext) {
  const sendMarketFace = (face: MarketFace) => {
    if (disabled) return;
    if (!face.key) {
      setError('该表情暂时无法发送');
      return;
    }
    recordRecentMarketFace(face);
    void sendContent(
      [
        {
          type: 'market-face',
          emojiId: face.emojiId,
          emojiPackageId: face.emojiPackageId,
          key: face.key,
          summary: marketFaceSummary(face),
        },
      ],
      { source: 'market-face' },
    );
  };

  const sendCustomFace = async ({ face, asset: preloaded }: PickedCustomFace) => {
    if (disabled) return;
    setError(undefined);
    focus();
    try {
      const { content, source } = await resolveCustomFaceSendPayload(face, preloaded);
      recordRecentCustomFace(face.resId);
      await sendContent(content, { source });
    } catch (error) {
      setError(errorMessage(error));
    }
  };

  return (
    <CustomFacePicker
      disabled={disabled}
      placement={placement}
      onSelectCustom={(picked) => void sendCustomFace(picked)}
      onSelectMarket={sendMarketFace}
    />
  );
}

export const composerCustomFaceEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.composerCustomFace,
  activate(ctx) {
    ctx.composer.registerToolbarButton({
      id: 'customFace',
      label: '表情包',
      defaultSide: 'right',
      priority: 70,
      renderIcon: (sizeClass) => <Sticker className={sizeClass} aria-hidden="true" />,
      render: (toolbarCtx) => (toolbarCtx.peer.scene === 'dataline' ? null : <CustomFaceButton {...toolbarCtx} />),
    });
  },
};
