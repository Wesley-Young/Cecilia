import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Binary } from 'lucide-react';

import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { MessagePbDialog } from './MessagePbDialog';

export const messagePbRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.messagePb,
  activate(ctx) {
    ctx.menus.register('menu.message', {
      id: 'inspect-pb',
      label: '获取 PB',
      icon: <Binary className="size-3.5" aria-hidden="true" />,
      priority: 20,
      when: ({ message, peer }) => {
        if (!message || message.seq === null || message.seq <= 0) return false;
        const targetPeer = peer ?? message.peer;
        return targetPeer.scene !== 'dataline';
      },
      onAction: ({ message, peer }) => {
        if (!message || message.seq === null || message.seq <= 0) return;
        const targetPeer = peer ?? message.peer;
        if (targetPeer.scene === 'dataline') return;
        const seq = message.seq;
        ctx.overlays.open('message-pb', ({ close }) => <MessagePbDialog peer={targetPeer} seq={seq} onClose={close} />);
      },
    });
  },
};
