import { Sticker } from 'lucide-react';

import { essentialExtensionIds } from '#core/model/extension.ts';
import { type MarketFace, marketFaceSummary } from '#core/model/face.ts';
import { maxImageSize } from '#core/model/segment.ts';
import CustomFacePicker, { type PickedCustomFace } from '@/components/CustomFacePicker';
import type { ComposerToolbarContext, RendererExtensionDefinition } from '@/lib/extensions/types';
import { errorMessage, queryClient, shell, shellClient } from '@/lib/rpc';

function CustomFaceButton({ disabled, placement, sendContent, setError, focus }: ComposerToolbarContext) {
  const sendMarketFace = (face: MarketFace) => {
    if (disabled) return;
    if (!face.key) {
      setError('该表情暂时无法发送');
      return;
    }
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

  const sendCustomFace = async ({ url, asset: preloaded }: PickedCustomFace) => {
    if (disabled) return;
    setError(undefined);
    focus();
    try {
      const accountId =
        queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId ??
        (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
      if (!accountId) throw new Error('尚未选择账号');
      let asset = preloaded ?? (await queryClient.fetchQuery(shell.media.customFace.queryOptions({ accountId, url })));
      let response = await fetch(asset.src);
      if (!response.ok) {
        asset = await shellClient.media.reloadCustomFace.mutate({ accountId, url });
        queryClient.setQueryData(shell.media.customFace.queryKey({ accountId, url }), asset);
        response = await fetch(`${asset.src}?r=${Date.now()}`);
      }
      if (!response.ok) throw new Error('无法读取表情包缓存');
      const blob = await response.blob();
      if (blob.size > maxImageSize) {
        setError('图片不能超过 30 MB');
        return;
      }
      const bitmap = await createImageBitmap(blob);
      const { width, height } = bitmap;
      bitmap.close();
      const data = new Uint8Array(await blob.arrayBuffer());
      await sendContent(
        [
          {
            type: 'image',
            data,
            format: asset.format,
            width,
            height,
            subType: 'sticker',
          },
        ],
        {
          source: 'custom-face',
          reeditImage: { blob, format: asset.format, width, height, subType: 'sticker' },
        },
      );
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
      render: (toolbarCtx) => <CustomFaceButton {...toolbarCtx} />,
    });
  },
};
