import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';
import { isRepeatableMessage } from '@acidify/cecilia-core/model/message';
import { samePeer } from '@acidify/cecilia-core/model/peer';
import { toast } from '@heroui/react';
import { MessageCirclePlus } from 'lucide-react';

import { getActiveChatSession } from '@/lib/extensions/chat-session';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { coreClient, errorMessage } from '@/lib/rpc';

export const plusOneRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.plusOne,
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
        const session = getActiveChatSession();
        if (!session?.canSend || !samePeer(session.peer, targetPeer)) return false;
        return isRepeatableMessage(message);
      },
      onAction: async ({ message, peer }) => {
        const targetPeer = peer ?? message?.peer;
        if (!message || !targetPeer || targetPeer.scene !== 'group') return;
        try {
          const sent = await coreClient.messages.repeat.mutate({
            peer: targetPeer,
            messageId: message.id,
          });
          const session = getActiveChatSession();
          if (session && samePeer(session.peer, targetPeer)) {
            session.notifyMessageSent(sent);
          }
        } catch (error) {
          toast.danger(errorMessage(error));
        }
      },
    });
  },
};
