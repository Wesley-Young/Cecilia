import type { ComposerToolbarContext, RendererExtensionContext } from '@acidify/cecilia-plugin-sdk/renderer';
import { Button, Chip, Popover, Separator, Stack, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { useState } from 'react';

import { readQuickReplyConfig } from './config.ts';
import { SlidersIcon, ZapIcon } from './icons.tsx';
import { QuickReplyManager } from './QuickReplyManager.tsx';

export interface QuickReplyPopoverProps {
  toolbar: ComposerToolbarContext;
  ctx: RendererExtensionContext;
}

export function QuickReplyPopover({ toolbar, ctx }: QuickReplyPopoverProps) {
  const rawConfig = ctx.config.useConfig();
  const config = readQuickReplyConfig(rawConfig);
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [sending, setSending] = useState(false);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setManaging(false);
  };

  const handlePick = async (text: string) => {
    if (toolbar.disabled || sending) return;
    if (!config.autoSend) {
      setOpen(false);
      setManaging(false);
      toolbar.insertText(text, { focus: true });
      return;
    }

    setSending(true);
    setOpen(false);
    setManaging(false);
    toolbar.setError(undefined);
    try {
      await toolbar.sendContent([{ type: 'text', text }], { source: 'extension' });
    } catch (error) {
      toast.danger(error instanceof Error && error.message ? error.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  return (
    <Popover
      isOpen={open}
      onOpenChange={handleOpenChange}
      placement={toolbar.placement}
      offset={10}
      aria-label="快捷回复"
      className="qr-popover"
      trigger={
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          isDisabled={toolbar.disabled}
          aria-label="快捷回复"
          className={`qr-trigger${open ? ' qr-trigger--open' : ''}`}
        >
          <ZapIcon className="qr-icon" />
        </Button>
      }
    >
      <div className="qr-popover-panel">
        <div className="qr-popover-header">
          <Stack direction="horizontal" gap="sm" align="center" className="qr-popover-heading">
            <span className="qr-popover-title">{managing ? '配置快捷回复' : '快捷回复'}</span>
            {!managing && config.autoSend ? (
              <Chip size="sm" variant="soft" color="accent">
                直接发送
              </Chip>
            ) : null}
          </Stack>
          {managing ? (
            <Button variant="ghost" size="sm" onPress={() => setManaging(false)}>
              完成
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="配置快捷回复"
              className="qr-icon-btn"
              onPress={() => setManaging(true)}
            >
              <SlidersIcon className="qr-icon--sm" />
            </Button>
          )}
        </div>

        <Separator />

        <div className="qr-popover-body">
          {managing ? (
            <QuickReplyManager config={config} updateConfig={ctx.config.update} compact />
          ) : config.replies.length === 0 ? (
            <div className="qr-empty qr-empty--popover">
              <p className="qr-empty-text">暂无快捷回复</p>
              <Button variant="secondary" size="sm" onPress={() => setManaging(true)}>
                添加快捷回复
              </Button>
            </div>
          ) : (
            <div className="qr-list" role="list" aria-label="快捷回复列表">
              {config.replies.map((reply) => (
                <button
                  key={reply}
                  type="button"
                  role="listitem"
                  disabled={toolbar.disabled || sending}
                  title={reply}
                  onClick={() => void handlePick(reply)}
                  className="qr-reply-item"
                >
                  <span className="qr-reply-text">{reply}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </Popover>
  );
}
