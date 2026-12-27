import { defineRendererPlugin, type RendererExtensionContext } from '@acidify/cecilia-plugin-sdk/renderer';
import { Button, Chip, type PluginChipColor, SettingRow, Spinner, Stack, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

type QuickLoginStateKind = 'waiting-login' | 'starting' | 'running' | 'mock-unsupported' | 'error';

interface QuickLoginStatus {
  state: QuickLoginStateKind;
  port: number | null;
  uin: number | null;
  error?: string | undefined;
}

const stateLabels = {
  'waiting-login': '等待登录',
  starting: '启动中',
  running: '监听中',
  'mock-unsupported': '模拟模式不可用',
  error: '启动失败',
} satisfies Record<QuickLoginStateKind, string>;

const stateColors = {
  'waiting-login': 'default',
  starting: 'default',
  running: 'success',
  'mock-unsupported': 'warning',
  error: 'danger',
} satisfies Record<QuickLoginStateKind, PluginChipColor>;

function QuickLoginSettings({ ctx }: { ctx: RendererExtensionContext }) {
  const queryClient = useQueryClient();
  const statusQueryKey = ctx.rpc.queryKey('status');
  const statusQuery = useQuery({
    queryKey: statusQueryKey,
    queryFn: () => ctx.rpc.query<QuickLoginStatus>('status'),
  });

  useEffect(() => {
    const off = ctx.rpc.onEvent<QuickLoginStatus>('status', (next) => {
      queryClient.setQueryData(statusQueryKey, next);
    });
    return () => off();
  }, [ctx, queryClient, statusQueryKey]);

  const refresh = useMutation({
    mutationFn: () => ctx.rpc.mutate<QuickLoginStatus>('refresh'),
    onSuccess: (next) => {
      queryClient.setQueryData(statusQueryKey, next);
      if (next.state === 'running') toast('快捷登录凭据已刷新');
      else if (next.state === 'error' && next.error) toast.danger(next.error);
    },
    onError: (error) => toast.danger(error instanceof Error && error.message ? error.message : '刷新失败'),
  });

  if (statusQuery.isPending) {
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    );
  }

  if (statusQuery.isError || !statusQuery.data) {
    return (
      <Stack gap="sm" align="start">
        <p className="text-danger text-xs">
          {statusQuery.error instanceof Error && statusQuery.error.message
            ? statusQuery.error.message
            : '无法读取快捷登录状态'}
        </p>
        <Button variant="secondary" size="sm" onPress={() => void statusQuery.refetch()}>
          重试
        </Button>
      </Stack>
    );
  }

  const status = statusQuery.data;
  const canRefresh = status.state === 'running' || status.state === 'error';

  return (
    <Stack gap="md">
      <SettingRow title="服务状态" description="在浏览器访问 QQ 网页登录页时自动响应快捷登录">
        <Chip size="sm" variant="soft" color={stateColors[status.state]}>
          {stateLabels[status.state]}
        </Chip>
      </SettingRow>

      {status.port !== null && (
        <SettingRow title="监听地址">
          <span className="selectable font-mono text-muted text-xs tabular-nums">127.0.0.1:{status.port}</span>
        </SettingRow>
      )}

      {status.uin !== null && (
        <SettingRow title="当前账号">
          <span className="selectable font-mono text-muted text-xs tabular-nums">{status.uin}</span>
        </SettingRow>
      )}

      {status.state === 'error' && status.error && (
        <p className="text-danger text-xs leading-relaxed">{status.error}</p>
      )}

      {canRefresh && (
        <Stack direction="horizontal" justify="end" gap="sm" className="border-separator border-t pt-3">
          <Button variant="secondary" size="sm" isPending={refresh.isPending} onPress={() => refresh.mutate()}>
            {status.state === 'error' ? '重试启动' : '刷新凭据'}
          </Button>
        </Stack>
      )}
    </Stack>
  );
}

export const quickLoginRendererPlugin = defineRendererPlugin({
  activate(ctx) {
    ctx.settings.registerPanel(() => <QuickLoginSettings ctx={ctx} />);
  },
});
