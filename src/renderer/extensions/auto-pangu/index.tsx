import { Checkbox, Description, Label } from '@heroui/react';

import { builtinExtensionIds } from '#core/model/extension.ts';
import { maxMessageTextLength } from '#core/model/segment.ts';
import type { Disposable, RendererExtensionDefinition } from '@/lib/extensions/types';
import { formatPanguText } from './pangu';

interface AutoPanguConfig {
  outgoing: boolean;
  incoming: boolean;
}

function readConfig(raw: Record<string, unknown>): AutoPanguConfig {
  return {
    outgoing: raw.outgoing !== false,
    incoming: raw.incoming !== false,
  };
}

function AutoPanguSettings({
  config,
  updateConfig,
}: {
  config: Record<string, unknown>;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const options = readConfig(config);
  return (
    <div className="mt-4 flex flex-col gap-3 border-separator border-t pt-4">
      <Checkbox
        variant="secondary"
        isSelected={options.outgoing}
        onChange={(checked) => void updateConfig({ outgoing: checked })}
      >
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>在消息发送时自动 Pangu</Label>
        </Checkbox.Content>
        <Description>不影响 +1</Description>
      </Checkbox>
      <Checkbox
        variant="secondary"
        isSelected={options.incoming}
        onChange={(checked) => void updateConfig({ incoming: checked })}
      >
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>Pangu 所有消息</Label>
        </Checkbox.Content>
        <Description>只改变显示，不修改消息</Description>
      </Checkbox>
    </div>
  );
}

export const autoPanguRendererExtension: RendererExtensionDefinition = {
  id: builtinExtensionIds.autoPangu,
  activate(ctx) {
    let offTextTransform: Disposable | undefined;

    const syncTextTransform = (raw: Record<string, unknown>) => {
      const { incoming } = readConfig(raw);
      if (incoming && !offTextTransform) {
        offTextTransform = ctx.messages.registerTextTransform(formatPanguText);
      } else if (!incoming && offTextTransform) {
        offTextTransform();
        offTextTransform = undefined;
      }
    };

    syncTextTransform(ctx.config.get());
    ctx.config.onChange(syncTextTransform);

    ctx.messages.onBeforeSend((draft) => {
      if (draft.source !== 'composer') return { action: 'continue' };
      if (!readConfig(ctx.config.get()).outgoing) return { action: 'continue' };
      let totalLength = 0;
      const formatted = draft.content.map((segment) => {
        if (segment.type !== 'text') return segment;
        const text = formatPanguText(segment.text);
        totalLength += text.length;
        return { type: 'text' as const, text };
      });
      if (totalLength > maxMessageTextLength) return { action: 'continue' };
      return { action: 'continue', content: formatted };
    });

    ctx.slots.register('settings.extension-config', {
      id: 'config',
      render: ({ id, config, updateConfig }) =>
        id === ctx.id ? <AutoPanguSettings config={config} updateConfig={updateConfig} /> : null,
    });
  },
};
