import { Button, FieldError, Input, Label, TextField, toast } from '@heroui/react';
import { type FormEvent, useEffect, useState } from 'react';

import { builtinExtensionIds, defaultCustomImageSummary } from '#core/model/extension.ts';
import { maxImageSummaryLength } from '#core/model/segment.ts';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

function readSummary(raw: Record<string, unknown>): string {
  const value = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  if (!value || value.length > maxImageSummaryLength) return defaultCustomImageSummary;
  return value;
}

function ImageSummarySettings({
  config,
  updateConfig,
}: {
  config: Record<string, unknown>;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const saved = readSummary(config);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setDraft(saved);
  }, [saved]);

  const trimmed = draft.trim();
  const dirty = trimmed !== saved;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    if (!trimmed) {
      setError('请输入外显文字');
      return;
    }
    if (trimmed.length > maxImageSummaryLength) {
      setError(`外显文字不能超过 ${maxImageSummaryLength} 个字符`);
      return;
    }
    setError(undefined);
    void updateConfig({ summary: trimmed }).then(
      () => toast('自定义图片外显已保存'),
      () => toast.danger('保存失败，请稍后重试'),
    );
  };

  const reset = () => {
    setError(undefined);
    void updateConfig({ summary: defaultCustomImageSummary }).then(
      () => toast('已恢复默认图片外显'),
      () => toast.danger('保存失败，请稍后重试'),
    );
  };

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-3 border-separator border-t pt-4" noValidate>
      <TextField
        variant="secondary"
        value={draft}
        onChange={(value) => {
          setDraft(value);
          if (error) setError(undefined);
        }}
        isInvalid={error !== undefined}
      >
        <Label className="font-medium text-xs">外显文字</Label>
        <Input placeholder={defaultCustomImageSummary} />
        <FieldError>{error}</FieldError>
      </TextField>
      <div className="flex justify-end gap-2">
        {saved !== defaultCustomImageSummary && (
          <Button variant="ghost" size="sm" onPress={reset}>
            恢复默认
          </Button>
        )}
        <Button type="submit" variant="primary" size="sm" isDisabled={!dirty || !trimmed}>
          保存
        </Button>
      </div>
    </form>
  );
}

export const imageSummaryRendererExtension: RendererExtensionDefinition = {
  id: builtinExtensionIds.imageSummary,
  activate(ctx) {
    ctx.messages.onBeforeSend((draft) => {
      if (draft.source !== 'composer' && draft.source !== 'custom-face') return { action: 'continue' };
      const summary = readSummary(ctx.config.get());
      let changed = false;
      const next = draft.content.map((segment) => {
        if (segment.type !== 'image') return segment;
        changed = true;
        return { ...segment, summary };
      });
      return changed ? { action: 'continue', content: next } : { action: 'continue' };
    });

    ctx.slots.register('settings.extension-config', {
      id: 'config',
      render: ({ id, config, updateConfig }) =>
        id === ctx.id ? <ImageSummarySettings config={config} updateConfig={updateConfig} /> : null,
    });
  },
};
