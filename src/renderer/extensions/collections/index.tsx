import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { toast } from '@heroui/react';
import { Bookmark, Compass, Plus } from 'lucide-react';

import { extractChatMessageText, invalidateCollectionsQueries, openCollectionsView } from '@/lib/collections';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { openQzoneView } from '@/lib/qzone';
import { coreClient, errorMessage } from '@/lib/rpc';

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
        return Boolean(extractChatMessageText(message));
      },
      onAction: async ({ message, selectedText }) => {
        const text = selectedText?.trim() || (message ? extractChatMessageText(message) : '');
        if (!text) {
          toast.danger('当前消息没有可收藏的文字内容');
          return;
        }
        const senderName = message?.sender.name?.trim();
        const title = senderName ? `来自 ${senderName}` : undefined;
        try {
          const result = await coreClient.collections.createText.mutate({ title, text });
          invalidateCollectionsQueries(result.cid);
          toast('已添加到收藏');
        } catch (error) {
          toast.danger(errorMessage(error));
        }
      },
    });
  },
};
