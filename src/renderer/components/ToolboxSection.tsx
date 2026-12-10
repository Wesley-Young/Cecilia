import { Button, Checkbox, Description, FieldError, Input, Label, Switch, TextField, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Captions, CornerUpLeft, FolderGit2, SeparatorVertical } from 'lucide-react';
import { type FormEvent, useState } from 'react';

import { maxImageSummaryLength } from '#core/model/segment.ts';
import { errorMessage, queryClient, shell } from '@/lib/rpc';
import {
  defaultCustomImageSummary,
  setAutoPanguOptions,
  setCustomImageSummary,
  setGitHubPreviewOptions,
  setToolboxFeature,
  type ToolboxFeatureId,
  toolboxFeatureMeta,
  toolboxFeatures,
  useAutoPanguOptions,
  useCustomImageSummary,
  useGitHubPreviewOptions,
  useToolboxFeature,
} from '@/lib/toolbox';

const featureIcons = {
  'github-preview': FolderGit2,
  'auto-pangu': SeparatorVertical,
  'image-summary': Captions,
  'up-to-reedit': CornerUpLeft,
} satisfies Record<ToolboxFeatureId, typeof FolderGit2>;

function formatResetTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function GitHubPreviewConfig() {
  const status = useQuery(shell.github.status.queryOptions());
  const options = useGitHubPreviewOptions();
  const [draft, setDraft] = useState('');
  const setToken = useMutation(
    shell.github.setToken.mutationOptions({
      onSuccess: async (next, variables) => {
        setDraft('');
        const hasNextToken = Boolean(variables.token.trim());
        if (!hasNextToken) setGitHubPreviewOptions({ enhanced: false });
        queryClient.setQueryData(shell.github.status.queryKey(), next);
        await queryClient.invalidateQueries({ queryKey: shell.github.preview.queryKey() });
        toast(hasNextToken ? 'GitHub Token 已保存' : 'GitHub Token 已清除');
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const hasToken = status.data?.hasToken ?? false;
  const rateLimitedUntil = status.data?.rateLimitedUntil ?? null;
  const isRateLimited = rateLimitedUntil !== null && rateLimitedUntil > Date.now();
  const trimmed = draft.trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || setToken.isPending) return;
    setToken.mutate({ token: trimmed });
  };

  const clear = () => {
    if (!hasToken || setToken.isPending) return;
    setToken.mutate({ token: '' });
  };

  return (
    <div className="mt-4 flex flex-col gap-4 border-separator border-t pt-4">
      {isRateLimited && (
        <p className="text-warning-soft-foreground text-xs">
          当前已达 GitHub API 请求上限，将于 {formatResetTime(rateLimitedUntil)} 恢复。
        </p>
      )}
      <Checkbox
        variant="secondary"
        isSelected={hasToken && options.enhanced}
        isDisabled={!hasToken}
        onChange={(checked) => setGitHubPreviewOptions({ enhanced: checked })}
      >
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>增强模式</Label>
        </Checkbox.Content>
        <Description>
          {hasToken
            ? '扫描消息中的 owner/repo、owner/repo#1 等简写引用'
            : '扫描消息中的 owner/repo、owner/repo#1 等简写引用，需先设置 Token'}
        </Description>
      </Checkbox>
      <form onSubmit={submit} className="flex flex-col gap-3 border-separator border-t pt-4" noValidate>
        <TextField variant="secondary" type="password" value={draft} onChange={setDraft}>
          <Label className="font-medium text-xs">Personal Access Token（可选）</Label>
          <Input
            className="font-mono"
            placeholder={hasToken ? '已设置，留空则不修改' : 'ghp_… 或 github_pat_…'}
            spellCheck={false}
            autoComplete="off"
          />
          <Description>用于提高请求配额、预览私有仓库或启用增强模式</Description>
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

function AutoPanguConfig() {
  const options = useAutoPanguOptions();

  return (
    <div className="mt-4 flex flex-col gap-3 border-separator border-t pt-4">
      <Checkbox
        variant="secondary"
        isSelected={options.outgoing}
        onChange={(checked) => setAutoPanguOptions({ outgoing: checked })}
      >
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>在消息发送时自动 Pangu</Label>
        </Checkbox.Content>
        <Description>不影响群聊 +1 时的实际发送内容</Description>
      </Checkbox>
      <Checkbox
        variant="secondary"
        isSelected={options.incoming}
        onChange={(checked) => setAutoPanguOptions({ incoming: checked })}
      >
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>Pangu 所有消息</Label>
        </Checkbox.Content>
        <Description>仅在本地显示时排版，不修改原始消息</Description>
      </Checkbox>
    </div>
  );
}

function ImageSummaryConfig() {
  const saved = useCustomImageSummary();
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string>();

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
    setCustomImageSummary(trimmed);
    setDraft(trimmed);
    toast('自定义图片外显已保存');
  };

  const reset = () => {
    setError(undefined);
    setCustomImageSummary(defaultCustomImageSummary);
    setDraft(defaultCustomImageSummary);
    toast('已恢复默认图片外显');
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

function ToolboxFeatureCard({ id }: { id: ToolboxFeatureId }) {
  const enabled = useToolboxFeature(id);
  const meta = toolboxFeatureMeta[id];
  const Icon = featureIcons[id];

  return (
    <div className="rounded-2xl border border-separator bg-surface p-5">
      <Switch isSelected={enabled} onChange={(checked) => setToolboxFeature(id, checked)} className="w-full">
        <Switch.Content className="flex w-full items-center justify-between gap-4">
          <Label className="flex items-center gap-2 font-semibold text-sm">
            <Icon className="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span>{meta.label}</span>
          </Label>
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
        <Description className="ps-0">{meta.description}</Description>
      </Switch>
      {id === 'github-preview' && enabled && <GitHubPreviewConfig />}
      {id === 'auto-pangu' && enabled && <AutoPanguConfig />}
      {id === 'image-summary' && enabled && <ImageSummaryConfig />}
    </div>
  );
}

/** Settings section for toggling and configuring optional Toolbox extensions. */
export default function ToolboxSection() {
  return (
    <div className="flex flex-col gap-6">
      {toolboxFeatures.map((id) => (
        <ToolboxFeatureCard key={id} id={id} />
      ))}
    </div>
  );
}
