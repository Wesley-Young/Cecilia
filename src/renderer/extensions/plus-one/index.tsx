import { isRepeatableMessage, samePeer } from '@acidify/cecilia-plugin-sdk/model';
import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';
import { toast } from '@acidify/cecilia-plugin-sdk/ui';
import { MessageCirclePlus } from 'lucide-react';

export const plusOneRendererPlugin = defineRendererPlugin({
  activate(ctx) {
    ctx.menus.register('menu.message', {
      id: 'plus-one',
      label: '+1',
      icon: <MessageCirclePlus className="size-3.5" aria-hidden="true" />,
      priority: 90,
      when: ({ message, peer, recalling }) => {
        if (!message || recalling) return false;
        const targetPeer = peer ?? message.peer;
        if (targetPeer.scene !== 'group') return false;
        if (!ctx.account.isOnline()) return false;
        const activeChat = ctx.workspace.getActiveChat();
        if (!activeChat?.canSend || !samePeer(activeChat.peer, targetPeer)) return false;
        return isRepeatableMessage(message);
      },
      onAction: async ({ message, peer }) => {
        const targetPeer = peer ?? message?.peer;
        if (!message || !targetPeer || targetPeer.scene !== 'group') return;
        try {
          await ctx.chat.repeat(targetPeer, message.id);
        } catch (error) {
          toast.danger(error instanceof Error && error.message ? error.message : '操作失败，请稍后重试');
        }
      },
    });
  },
});
