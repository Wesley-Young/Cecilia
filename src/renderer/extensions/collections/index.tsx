import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { extractMarketFaceEmojiId } from '@acidify/cecilia-core/model/segment';
import { Button, toast } from '@heroui/react';
import { Bookmark, Plus } from 'lucide-react';

import type { MediaViewerImage, RendererExtensionDefinition, SlotPropsMap } from '@/lib/extensions/types';
import { coreClient } from '@/lib/rpc';
import CollectionsPane from './CollectionsPane';
import CollectionsSidebar from './CollectionsSidebar';
import { canCollectMessage, openCollectionsView, registerCollectionsOpener, setCollectionsAccount } from './state';
import { type CollectImageTarget, collectImageWithToast, runWithCollectToast, useCollectMessages } from './useCollect';

export const collectionsNavViewId = 'collections';

function resolveCollectImageTarget(image: MediaViewerImage): CollectImageTarget | undefined {
  if (image.type === 'image') {
    return {
      type: 'image',
      fileId: image.fileId,
      ...(image.width > 0 ? { width: image.width } : {}),
      ...(image.height > 0 ? { height: image.height } : {}),
    };
  }
  if (image.type === 'market-face') {
    const emojiId = extractMarketFaceEmojiId(image);
    if (emojiId) return { type: 'market-face', emojiId };
  }
  return undefined;
}

function SelectionCollectButton({
  conversation,
  selectedIds,
  online,
  exitSelection,
}: SlotPropsMap['chat.selection.actions']) {
  const collectSelected = useCollectMessages({ onSuccess: exitSelection });
  return (
    <Button
      variant="secondary"
      size="sm"
      isDisabled={!online || selectedIds.length === 0 || collectSelected.isPending}
      isPending={collectSelected.isPending}
      onPress={() => {
        if (!online || selectedIds.length === 0 || collectSelected.isPending) return;
        collectSelected.mutate({
          peer: { scene: conversation.peer.scene, uin: conversation.peer.uin },
          messageIds: [...selectedIds],
          conversationName: conversation.name,
        });
      }}
    >
      <Bookmark className="size-4" aria-hidden="true" />
      收藏
    </Button>
  );
}

export const collectionsEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.collections,
  activate(ctx) {
    setCollectionsAccount(ctx.account.getSelf()?.uin ?? null);
    ctx.events.on('account:changed', (snapshot) => {
      setCollectionsAccount(snapshot.self?.uin ?? null);
    });
    ctx.subscriptions.add(registerCollectionsOpener(() => ctx.workspace.openNavView(collectionsNavViewId)));

    ctx.panels.registerNavView({
      id: collectionsNavViewId,
      title: '收藏',
      icon: <Bookmark className="size-5" aria-hidden="true" />,
      priority: 190,
      layout: 'custom',
      renderSidebar: () => <CollectionsSidebar />,
      renderMain: () => <CollectionsPane />,
    });

    ctx.commands.register({
      id: 'collections.open',
      title: '打开 QQ 收藏',
      category: '导航',
      keywords: ['收藏', 'collections'],
      icon: <Bookmark className="size-4" aria-hidden="true" />,
      priority: 70,
      run: () => openCollectionsView(),
    });

    ctx.commands.register({
      id: 'collections.create',
      title: '新建收藏',
      category: '收藏',
      keywords: ['创建收藏', '笔记', 'collections'],
      icon: <Plus className="size-4" aria-hidden="true" />,
      priority: 50,
      run: () => openCollectionsView({ create: true }),
    });

    ctx.menus.register('menu.message', {
      id: 'collect-message',
      label: '收藏',
      icon: <Bookmark className="size-3.5" aria-hidden="true" />,
      priority: 80,
      when: ({ message, selectedText }) => {
        if (selectedText?.trim()) return true;
        if (!message) return false;
        return canCollectMessage(message);
      },
      onAction: async ({ message, peer, selectedText }) => {
        const trimmedSelection = selectedText?.trim();
        if (trimmedSelection) {
          const senderName = message?.sender.name?.trim();
          const title = senderName ? `来自 ${senderName}` : undefined;
          await runWithCollectToast(() => coreClient.collections.createText.mutate({ title, text: trimmedSelection }));
          return;
        }
        const targetPeer = peer ?? message?.peer;
        if (!message || !targetPeer) {
          toast.danger('当前消息无法添加到收藏');
          return;
        }
        await runWithCollectToast(() =>
          coreClient.collections.collectMessages.mutate({
            peer: targetPeer,
            messageIds: [message.id],
          }),
        );
      },
    });

    ctx.menus.register('menu.image-viewer', {
      id: 'collect-image',
      label: '收藏',
      icon: <Bookmark className="size-3.5" aria-hidden="true" />,
      priority: 80,
      when: ({ image, ready, online }) => online && ready && resolveCollectImageTarget(image) !== undefined,
      onAction: async ({ image }) => {
        const target = resolveCollectImageTarget(image);
        if (!target) return;
        await collectImageWithToast(target);
      },
    });

    ctx.slots.register('chat.selection.actions', {
      id: 'collect-messages',
      priority: 100,
      render: (props) => <SelectionCollectButton {...props} />,
    });
  },
};
