import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';
import { Binary } from 'lucide-react';

import { MessagePbDialog } from './MessagePbDialog';

export const messagePbRendererPlugin = defineRendererPlugin({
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
        ctx.overlays.open('message-pb', ({ close }) => (
          <MessagePbDialog ctx={ctx} peer={targetPeer} seq={seq} onClose={close} />
        ));
      },
    });
  },
});
