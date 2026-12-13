import { Button, Checkbox, Description, Input, Label, TextField, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';

import { bundledExtensionIds } from '#core/model/extension.ts';
import type { Segment } from '#core/model/segment.ts';
import { useExtensionConfig } from '@/lib/extensions/host';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { errorMessage, type GitHubStatus, queryClient, shell } from '@/lib/rpc';
import { GitHubPreviewCard } from './GitHubPreviewCard';
import { extractGitHubLinks } from './links';

function formatResetTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function GitHubPreviewSlot({ segments }: { segments: readonly Segment[] }) {
  const config = useExtensionConfig<{ enhanced?: boolean }>(bundledExtensionIds.githubPreview);
  const enhancedOption = config.enhanced === true;
  const statusQuery = useQuery({
    ...shell.extensions.query.queryOptions({ id: bundledExtensionIds.githubPreview, method: 'status' }),
    enabled: enhancedOption,
  });
  const status = statusQuery.data as GitHubStatus | undefined;
  const enhanced = enhancedOption && (status?.hasToken ?? false);
  const links = useMemo(() => extractGitHubLinks(segments, { enhanced }), [enhanced, segments]);
  if (links.length === 0) return null;
  return (
    <>
      {links.map((link) => (
        <GitHubPreviewCard key={link.key} link={link} />
      ))}
    </>
  );
}

function GitHubPreviewSettings({
  config,
  updateConfig,
}: {
  config: Record<string, unknown>;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const statusQueryOptions = shell.extensions.query.queryOptions({
    id: bundledExtensionIds.githubPreview,
    method: 'status',
  });
  const statusQuery = useQuery(statusQueryOptions);
  const status = statusQuery.data as GitHubStatus | undefined;
  const enhanced = config.enhanced === true;
  const [draft, setDraft] = useState('');
  const setToken = useMutation(
    shell.extensions.mutate.mutationOptions({
      onSuccess: async (next, variables) => {
        setDraft('');
        const token = (variables.payload as { token?: string } | undefined)?.token ?? '';
        const hasNextToken = Boolean(token.trim());
        if (!hasNextToken) await updateConfig({ enhanced: false });
        queryClient.setQueryData(statusQueryOptions.queryKey, next);
        await queryClient.invalidateQueries({
          queryKey: shell.extensions.query.pathKey(),
          predicate: (query) => {
            const meta = query.queryKey[1] as { input?: { id?: string; method?: string } } | undefined;
            return meta?.input?.id === bundledExtensionIds.githubPreview && meta.input.method === 'preview';
          },
        });
        toast(hasNextToken ? 'GitHub Token 已保存' : 'GitHub Token 已清除');
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const hasToken = status?.hasToken ?? false;
  const rateLimitedUntil = status?.rateLimitedUntil ?? null;
  const isRateLimited = rateLimitedUntil !== null && rateLimitedUntil > Date.now();
  const trimmed = draft.trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || setToken.isPending) return;
    setToken.mutate({ id: bundledExtensionIds.githubPreview, method: 'setToken', payload: { token: trimmed } });
  };

  const clear = () => {
    if (!hasToken || setToken.isPending) return;
    setToken.mutate({ id: bundledExtensionIds.githubPreview, method: 'setToken', payload: { token: '' } });
  };

  return (
    <div className="flex flex-col gap-4">
      {isRateLimited && (
        <p className="text-warning-soft-foreground text-xs">
          已达 GitHub API 请求上限，{formatResetTime(rateLimitedUntil)} 恢复
        </p>
      )}
      <Checkbox
        variant="secondary"
        isSelected={hasToken && enhanced}
        isDisabled={!hasToken}
        onChange={(checked) => void updateConfig({ enhanced: checked })}
      >
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>增强模式</Label>
        </Checkbox.Content>
        <Description>
          {hasToken ? '识别 owner/repo、owner/repo#1 等简写' : '识别 owner/repo、owner/repo#1 等简写，需先设置 Token'}
        </Description>
      </Checkbox>
      <form onSubmit={submit} className="flex flex-col gap-3 border-separator border-t pt-4" noValidate>
        <TextField variant="secondary" type="password" value={draft} onChange={setDraft}>
          <Label className="font-medium text-xs">Personal Access Token（可选）</Label>
          <Input
            className="font-mono"
            placeholder={hasToken ? '已设置，留空不变' : 'ghp_… 或 github_pat_…'}
            spellCheck={false}
            autoComplete="off"
          />
          <Description>提高请求配额，支持私有仓库和增强模式</Description>
        </TextField>
        <div className="flex justify-end gap-2">
          {hasToken && (
            <Button variant="ghost" size="sm" onPress={clear} isDisabled={setToken.isPending}>
              清除
            </Button>
          )}
          <Button type="submit" variant="primary" size="sm" isDisabled={!trimmed} isPending={setToken.isPending}>
            保存
          </Button>
        </div>
      </form>
    </div>
  );
}

export const githubPreviewRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.githubPreview,
  activate(ctx) {
    ctx.slots.register('message.below', {
      id: 'github-links',
      when: ({ standalone }) => !standalone,
      render: ({ segments }) => <GitHubPreviewSlot segments={segments} />,
    });
    ctx.slots.register('settings.extension-config', {
      id: 'config',
      render: ({ id, config, updateConfig }) =>
        id === ctx.id ? <GitHubPreviewSettings config={config} updateConfig={updateConfig} /> : null,
    });
  },
};
