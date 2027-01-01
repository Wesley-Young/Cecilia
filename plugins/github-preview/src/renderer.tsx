import type { Segment } from '@acidify/cecilia-plugin-sdk/model';
import {
  createRendererRpc,
  defineRendererPlugin,
  type RendererExtensionContext,
  type RendererRpcClient,
} from '@acidify/cecilia-plugin-sdk/renderer';
import { Button, Checkbox, Stack, TextField, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';

import type { GitHubPreviewRpcContract } from './contract';
import { GitHubPreviewCard } from './GitHubPreviewCard';
import { extractGitHubLinks } from './links';

function formatResetTime(timestampMs: number) {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function GitHubPreviewSlot({
  ctx,
  rpc,
  segments,
}: {
  ctx: RendererExtensionContext;
  rpc: RendererRpcClient<GitHubPreviewRpcContract>;
  segments: readonly Segment[];
}) {
  const config = ctx.config.useConfig<{ enhanced?: boolean }>();
  const enhancedOption = config.enhanced === true;
  const statusQuery = useQuery({
    ...rpc.queryOptions('status'),
    enabled: enhancedOption,
  });
  const status = statusQuery.data;
  const enhanced = enhancedOption && (status?.hasToken ?? false);
  const links = useMemo(() => extractGitHubLinks(segments, { enhanced }), [enhanced, segments]);
  if (links.length === 0) return null;
  return (
    <>
      {links.map((link) => (
        <GitHubPreviewCard key={link.key} ctx={ctx} rpc={rpc} link={link} />
      ))}
    </>
  );
}

function GitHubPreviewSettings({
  rpc,
  config,
  updateConfig,
}: {
  rpc: RendererRpcClient<GitHubPreviewRpcContract>;
  config: Record<string, unknown>;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const statusOptions = rpc.queryOptions('status');
  const statusQuery = useQuery(statusOptions);
  const status = statusQuery.data;
  const enhanced = config.enhanced === true;
  const [draft, setDraft] = useState('');
  const setToken = useMutation({
    mutationFn: (token: string) => rpc.mutate('setToken', { token }),
    onSuccess: async (next, token) => {
      setDraft('');
      const hasNextToken = Boolean(token.trim());
      if (!hasNextToken) await updateConfig({ enhanced: false });
      queryClient.setQueryData(statusOptions.queryKey, next);
      await rpc.invalidate('preview');
      toast(hasNextToken ? 'GitHub Token 已保存' : 'GitHub Token 已清除');
    },
    onError: (error) => toast.danger(error instanceof Error && error.message ? error.message : '保存失败'),
  });

  const hasToken = status?.hasToken ?? false;
  const rateLimitedUntil = status?.rateLimitedUntil ?? null;
  const isRateLimited = rateLimitedUntil !== null && rateLimitedUntil > Date.now();
  const trimmed = draft.trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || setToken.isPending) return;
    setToken.mutate(trimmed);
  };

  const clear = () => {
    if (!hasToken || setToken.isPending) return;
    setToken.mutate('');
  };

  return (
    <Stack gap="lg">
      {isRateLimited && (
        <p className="text-warning-soft-foreground text-xs">
          已达 GitHub API 请求上限，{formatResetTime(rateLimitedUntil)} 恢复
        </p>
      )}
      <Checkbox
        isSelected={hasToken && enhanced}
        isDisabled={!hasToken}
        onChange={(checked) => void updateConfig({ enhanced: checked })}
        label="增强模式"
        description={
          hasToken ? '识别 owner/repo、owner/repo#1 等简写' : '识别 owner/repo、owner/repo#1 等简写，需先设置 Token'
        }
      />
      <form onSubmit={submit} className="flex flex-col gap-3 border-separator border-t pt-4" noValidate>
        <TextField
          label="Personal Access Token（可选）"
          description="提高请求配额，支持私有仓库和增强模式"
          type="password"
          monospace
          value={draft}
          onChange={setDraft}
          placeholder={hasToken ? '已设置，留空不变' : 'ghp_… 或 github_pat_…'}
        />
        <Stack direction="horizontal" justify="end" gap="sm">
          {hasToken && (
            <Button variant="ghost" size="sm" onPress={clear} isDisabled={setToken.isPending}>
              清除
            </Button>
          )}
          <Button type="submit" variant="primary" size="sm" isDisabled={!trimmed} isPending={setToken.isPending}>
            保存
          </Button>
        </Stack>
      </form>
    </Stack>
  );
}

export const githubPreviewRendererPlugin = defineRendererPlugin({
  activate(ctx) {
    const rpc = createRendererRpc<GitHubPreviewRpcContract>(ctx);
    ctx.slots.register('message.below', {
      id: 'github-links',
      when: ({ standalone }) => !standalone,
      render: ({ segments }) => <GitHubPreviewSlot ctx={ctx} rpc={rpc} segments={segments} />,
    });
    ctx.settings.registerPanel(({ config, updateConfig }) => (
      <GitHubPreviewSettings rpc={rpc} config={config} updateConfig={updateConfig} />
    ));
  },
});
