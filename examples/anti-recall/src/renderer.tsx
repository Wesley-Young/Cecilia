import type { ChatMessage } from '@acidify/cecilia-plugin-sdk/model';
import {
  defineRendererPlugin,
  type MessageRowBubbleOptions,
  type RendererExtensionContext,
} from '@acidify/cecilia-plugin-sdk/renderer';
import { Button, Chip, Dialog, MessageSegments, Stack } from '@acidify/cecilia-plugin-sdk/ui';

import { readAntiRecallConfig, shouldInterceptRecall } from './config.ts';
import './styles.css';

function RecalledRowWrapper({
  ctx,
  message,
  renderDefault,
  renderBubble,
  resolveSenderName,
}: {
  ctx: RendererExtensionContext;
  message: ChatMessage;
  renderDefault: () => React.ReactNode;
  renderBubble: (options?: MessageRowBubbleOptions) => React.ReactNode;
  resolveSenderName?: (uin: number) => string | undefined;
}) {
  const config = ctx.config.useConfig();
  const parsed = readAntiRecallConfig(config);
  if (!shouldInterceptRecall(message, parsed)) {
    return <>{renderDefault()}</>;
  }
  if (parsed.showInPlace) {
    return <>{renderBubble({ dimmed: true })}</>;
  }
  const openPreview = () => {
    const senderLabel = resolveSenderName?.(message.sender.uin) || message.sender.name || String(message.sender.uin);
    ctx.overlays.open(`preview:${message.id}`, ({ close }) => (
      <Dialog
        isOpen
        onClose={close}
        title={`${senderLabel} 已撤回的消息`}
        footer={
          <Stack direction="horizontal" justify="end" className="ar-dialog-footer">
            <Button variant="secondary" size="sm" onPress={close}>
              关闭
            </Button>
          </Stack>
        }
      >
        <Stack gap="sm">
          <div className="ar-record-body">
            <MessageSegments segments={message.segments} peer={message.peer} outgoing={message.outgoing} />
          </div>
          <Stack direction="horizontal" justify="start">
            <Chip size="sm" variant="soft" color="warning">
              已撤回
            </Chip>
          </Stack>
        </Stack>
      </Dialog>
    ));
  };

  return (
    <div className="ar-tip-row">
      {renderDefault()}
      <button type="button" onClick={openPreview} className="ar-tip-btn">
        查看原文
      </button>
    </div>
  );
}

function RecalledBadgeSlot({ ctx, message }: { ctx: RendererExtensionContext; message: ChatMessage }) {
  const config = readAntiRecallConfig(ctx.config.useConfig());
  if (!config.showInPlace || !shouldInterceptRecall(message, config)) return null;
  return (
    <Chip size="sm" variant="soft" color="warning" className="ar-recalled-chip">
      已撤回
    </Chip>
  );
}

export default defineRendererPlugin({
  activate(ctx) {
    ctx.messages.registerRowRenderer({
      id: 'anti-recall-row',
      priority: 100,
      match: (message) => message.status === 'recalled',
      rowKind: (message) => {
        const parsed = readAntiRecallConfig(ctx.config.get());
        return parsed.showInPlace && shouldInterceptRecall(message, parsed) ? 'bubble' : undefined;
      },
      render: ({ message, renderDefault, renderBubble, resolveSenderName }) => (
        <RecalledRowWrapper
          ctx={ctx}
          message={message}
          renderDefault={renderDefault}
          renderBubble={renderBubble}
          resolveSenderName={resolveSenderName}
        />
      ),
    });

    ctx.slots.register('message.beside', {
      id: 'recalled-badge',
      priority: 50,
      when: ({ message }) => message.status === 'recalled',
      render: ({ message }) => <RecalledBadgeSlot ctx={ctx} message={message} />,
    });
  },
});
