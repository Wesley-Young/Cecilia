import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { toast } from '@heroui/react';
import { Bookmark, Compass, Plus } from 'lucide-react';

import { runWithCollectToast } from '@/components/useCollect';
import { canCollectMessage, openCollectionsView } from '@/lib/collections';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { openQzoneView } from '@/lib/qzone';
import { coreClient } from '@/lib/rpc';

export const collectionsEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.collections,
  activate(ctx) {
    ctx.commands.register({
      id: 'collections.open',
      title: '打开 QQ 收藏',
      category: '导航',
      icon: <Bookmark className="size-3.5" aria-hidden="true" />,
      run: () => openCollectionsView(),
    });

    ctx.commands.register({
      id: 'collections.create',
      title: '新建收藏',
      category: '收藏',
      icon: <Plus className="size-3.5" aria-hidden="true" />,
      run: () => openCollectionsView({ create: true }),
    });

    ctx.commands.register({
      id: 'qzone.open',
      title: '打开 QQ 空间',
      category: '导航',
      icon: <Compass className="size-3.5" aria-hidden="true" />,
      run: () => openQzoneView(),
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
  },
};
