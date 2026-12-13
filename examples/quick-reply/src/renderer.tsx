import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';
import { toast } from '@acidify/cecilia-plugin-sdk/ui';

import { readQuickReplyConfig } from './config.ts';
import { ZapIcon } from './icons.tsx';
import { QuickReplyManager } from './QuickReplyManager.tsx';
import { QuickReplyPopover } from './QuickReplyPopover.tsx';
import './styles.css';

export default defineRendererPlugin({
  activate(ctx) {
    ctx.composer.registerToolbarButton({
      id: 'quick-reply',
      label: '快捷回复',
      defaultSide: 'left',
      priority: 50,
      renderIcon: (sizeClass) => <ZapIcon className={sizeClass} />,
      render: (toolbar) => <QuickReplyPopover toolbar={toolbar} ctx={ctx} />,
    });

    ctx.composer.registerTrigger({
      id: 'quick-reply-slash',
      trigger: '/qr',
      priority: 50,
      getSuggestions: (query, { peer }) => {
        const config = readQuickReplyConfig(ctx.config.get());
        const needle = query.trim().toLowerCase();
        const matched = needle
          ? config.replies.filter((reply) => reply.toLowerCase().includes(needle))
          : config.replies;
        return matched.map((reply, index) => ({
          id: `${index}:${reply}`,
          label: reply,
          description: config.autoSend ? '选中立即发送' : '插入到输入框',
          icon: <ZapIcon className="size-3.5" />,
          ...(config.autoSend
            ? {
                onSelect: async () => {
                  try {
                    await ctx.chat.send(peer, [{ type: 'text', text: reply }], { source: 'extension' });
                  } catch (error) {
                    toast.danger(error instanceof Error && error.message ? error.message : '发送失败');
                  }
                },
              }
            : { insert: reply }),
        }));
      },
    });

    ctx.commands.register({
      id: 'quick-reply.insert-first',
      title: '插入首条快捷回复',
      category: '快捷回复',
      description: '将配置中的第一条快捷回复插入当前聊天输入框',
      icon: <ZapIcon className="size-3.5" />,
      when: () => ctx.workspace.getActiveChat() !== null && readQuickReplyConfig(ctx.config.get()).replies.length > 0,
      run: () => {
        const first = readQuickReplyConfig(ctx.config.get()).replies[0];
        if (first) ctx.composer.insertText(first, { focus: true });
      },
    });

    ctx.settings.registerPanel(({ config, updateConfig }) => (
      <QuickReplyManager config={readQuickReplyConfig(config)} updateConfig={updateConfig} />
    ));
  },
});
