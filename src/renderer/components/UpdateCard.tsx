import { Button, Description, Label, Modal, Switch, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Download, RotateCw } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { fileSize } from '@/lib/format';
import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

const releasesUrl = 'https://github.com/Wesley-Young/Cecilia/releases';

type UpdateState = ShellOutputs['updater']['state'];

const updateStatusLabels = {
  unsupported: '不支持自动更新',
  idle: '检查新版本',
  checking: '正在检查更新…',
  'up-to-date': '已是最新版本',
  available: '发现新版本',
  downloading: '正在下载更新',
  ready: '新版本已就绪',
  error: '更新失败',
} satisfies Record<UpdateState['kind'], string>;

interface UpdateCardProps {
  /** Renders without the outer card chrome and title when embedded inside `UpdateDialog`. */
  bare?: boolean;
  /** Automatically starts an update check once when mounted in the `idle` state. */
  autoCheck?: boolean;
}

/** Displays app update status, download progress, and auto-update preferences. */
export default function UpdateCard({ bare = false, autoCheck = false }: UpdateCardProps) {
  const info = useQuery(shell.system.info.queryOptions());
  const update = useQuery(shell.updater.state.queryOptions());
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.prefs.get.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const check = useMutation({
    ...shell.updater.check.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const { mutate: triggerCheck } = check;
  const autoChecked = useRef(false);
  useEffect(() => {
    if (!autoCheck || autoChecked.current || update.data?.kind !== 'idle') return;
    autoChecked.current = true;
    triggerCheck();
  }, [autoCheck, update.data?.kind, triggerCheck]);
  const download = useMutation({
    ...shell.updater.download.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const cancelDownload = useMutation({
    ...shell.updater.cancelDownload.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const installAndRestart = useMutation({
    ...shell.updater.installAndRestart.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const state = update.data;
  const busy = check.isPending || download.isPending || cancelDownload.isPending || installAndRestart.isPending;

  const retryError = (stage: 'check' | 'download' | 'apply') => {
    if (stage === 'download') download.mutate();
    else if (stage === 'apply') installAndRestart.mutate();
    else check.mutate();
  };

  const statusText = (() => {
    if (!state) return '正在获取状态…';
    switch (state.kind) {
      case 'unsupported':
        return state.reason === 'dev' ? '开发模式不支持自动更新' : '非安装版不支持自动更新';
      case 'idle':
        return prefs.data?.autoCheckUpdates ? '已开启自动检查更新' : updateStatusLabels.idle;
      case 'checking':
      case 'up-to-date':
        return updateStatusLabels[state.kind];
      case 'available':
        return (
          <>
            {updateStatusLabels.available} <span className="font-mono text-foreground">v{state.version}</span>
          </>
        );
      case 'downloading':
        return (
          <>
            {state.stage === 'patching' ? '正在合并更新' : updateStatusLabels.downloading}{' '}
            <span className="font-mono text-foreground">v{state.version}</span>
          </>
        );
      case 'ready':
        return (
          <>
            <span className="font-mono text-foreground">v{state.version}</span> 已下载，重启即可更新
          </>
        );
      case 'error':
        return state.message;
    }
  })();

  const channelLocked = state?.kind === 'downloading' || state?.kind === 'ready';

  return (
    <div
      className={
        bare ? 'flex flex-col gap-4' : 'flex flex-col gap-4 rounded-2xl border border-separator bg-surface p-5'
      }
    >
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {bare ? (
            info.data && <span className="font-mono font-medium text-sm">v{info.data.version}</span>
          ) : (
            <h4 className="font-semibold text-sm">软件更新</h4>
          )}
          <p className={`text-xs ${state?.kind === 'error' ? 'text-danger' : 'text-muted'}`}>{statusText}</p>
        </div>

        {state?.kind === 'idle' || state?.kind === 'up-to-date' ? (
          <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => check.mutate()} className="shrink-0">
            检查更新
          </Button>
        ) : state?.kind === 'checking' ? (
          <Button size="sm" variant="secondary" isDisabled isPending className="shrink-0">
            正在检查
          </Button>
        ) : state?.kind === 'available' ? (
          <Button size="sm" variant="primary" isDisabled={busy} onPress={() => download.mutate()} className="shrink-0">
            <Download className="size-3.5" aria-hidden="true" />
            下载更新
          </Button>
        ) : state?.kind === 'downloading' ? (
          <div className="flex shrink-0 items-center gap-2">
            <span className="font-mono text-muted text-xs tabular-nums">{state.progress}%</span>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={cancelDownload.isPending}
              isPending={cancelDownload.isPending}
              onPress={() => cancelDownload.mutate()}
              className="shrink-0"
            >
              取消
            </Button>
          </div>
        ) : state?.kind === 'ready' ? (
          <Button
            size="sm"
            variant="primary"
            isDisabled={busy}
            isPending={installAndRestart.isPending}
            onPress={() => installAndRestart.mutate()}
            className="shrink-0"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            重启并更新
          </Button>
        ) : state?.kind === 'error' ? (
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busy}
            onPress={() => retryError(state.stage)}
            className="shrink-0"
          >
            重试
          </Button>
        ) : null}
      </div>

      {state?.kind === 'unsupported' && bare && (
        <div className="flex justify-end text-xs">
          <a
            href={releasesUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 rounded-sm text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            前往 Releases 下载
            <ArrowUpRight className="size-3" aria-hidden="true" />
          </a>
        </div>
      )}

      {state?.kind === 'available' && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-muted text-xs">
          <span>
            {state.isDelta ? '增量更新' : '更新体积'} {fileSize(state.size)}
          </span>
          <a
            href={state.releaseUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 rounded-sm text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            查看更新说明
            <ArrowUpRight className="size-3" aria-hidden="true" />
          </a>
        </div>
      )}

      {state?.kind === 'downloading' && (
        <div
          role="progressbar"
          aria-label="更新下载进度"
          aria-valuenow={state.progress}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 w-full overflow-hidden rounded-full bg-default"
        >
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-150"
            style={{ width: `${state.progress}%` }}
          />
        </div>
      )}

      {state?.kind === 'ready' && (
        <div className="flex justify-end text-xs">
          <a
            href={state.releaseUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 rounded-sm text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            查看更新说明
            <ArrowUpRight className="size-3" aria-hidden="true" />
          </a>
        </div>
      )}

      {state !== undefined && state.kind !== 'unsupported' && (
        <div className="flex flex-col gap-4 border-separator border-t pt-4">
          <Switch
            isSelected={prefs.data?.autoCheckUpdates ?? true}
            isDisabled={prefs.data === undefined || updatePrefs.isPending}
            onChange={(checked) => updatePrefs.mutate({ autoCheckUpdates: checked })}
            className="w-full"
          >
            <Switch.Content className="flex w-full items-center justify-between gap-4">
              <Label className="font-medium text-sm">自动检查更新</Label>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>

          <Switch
            isSelected={prefs.data?.allowPrerelease ?? false}
            isDisabled={prefs.data === undefined || updatePrefs.isPending || channelLocked}
            onChange={(checked) => updatePrefs.mutate({ allowPrerelease: checked })}
            className="w-full"
          >
            <Switch.Content className="flex w-full items-center justify-between gap-4">
              <Label className="font-medium text-sm">接收测试版更新</Label>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
            <Description className="ps-0">包括预发布版本</Description>
          </Switch>
        </div>
      )}
    </div>
  );
}

/** Modal dialog wrapping `UpdateCard` so users can check and install updates without signing in first. */
export function UpdateDialog({
  isOpen,
  onClose,
  autoCheck = false,
}: {
  isOpen: boolean;
  onClose: () => void;
  autoCheck?: boolean;
}) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-96">
          <Modal.Header>
            <Modal.Heading>软件更新</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="max-h-[calc(100vh-10rem)] overflow-y-auto pt-1 pb-5">
            {isOpen && <UpdateCard bare autoCheck={autoCheck} />}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/** Clickable version label for pre-login screens; shows an accent dot when an update is available or ready. */
export function VersionButton({ version, onPress }: { version: string; onPress: () => void }) {
  const update = useQuery(shell.updater.state.queryOptions());
  const hasUpdate = update.data?.kind === 'available' || update.data?.kind === 'ready';
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={hasUpdate ? `版本 v${version}，有可用更新` : `版本 v${version}，检查更新`}
      className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-1.5 font-mono leading-6 outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span>v{version}</span>
      {hasUpdate && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
    </button>
  );
}
