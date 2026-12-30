import type { DisconnectNotice, LoginState, QrCodeState } from '@acidify/cecilia-core/model/login';
import { AlertDialog, Button, Chip, Dropdown, Spinner, Tabs, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CircleAlert, Download, Ellipsis, KeyRound, Laptop, RotateCw, Server } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import AccountList from '@/components/AccountList';
import AddAccountForm from '@/components/AddAccountForm';
import AppLogo from '@/components/AppLogo';
import { backendConnectionLabels, RemoteBackendDialog } from '@/components/BackendCard';
import { ContextMenuItem } from '@/components/ContextMenu';
import NoticeBanner from '@/components/NoticeBanner';
import PeerAvatar from '@/components/PeerAvatar';
import QrCode from '@/components/QrCode';
import SettingsForm from '@/components/SettingsForm';
import { UpdateDialog, VersionButton } from '@/components/UpdateCard';
import { hasCustomWindowControls } from '@/lib/preferences';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';

const qrCaptions = {
  waiting: '使用手机 QQ 扫码登录',
  scanned: '已扫码，请在手机上确认',
  expired: '二维码已过期',
  canceled: '已在手机上取消登录',
} satisfies Record<QrCodeState, string>;

type BodyMode = 'login' | 'settings' | 'accounts' | 'add';

/** Tracks dismissed disconnect notices (`${profileKey}:${at}`) so remounts do not re-open the same dialog. */
const dismissedDisconnectKeys = new Set<string>();

function DisconnectReasonDialog({
  notice,
  isOpen,
  onClose,
}: {
  notice: DisconnectNotice | undefined;
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <AlertDialog.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      isDismissable
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-80">
          <AlertDialog.Header>
            <AlertDialog.Heading>{notice?.title ?? '下线通知'}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p className="whitespace-pre-line break-words">{notice?.message}</p>
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="primary" autoFocus onPress={onClose}>
              知道了
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function ClearCredentialsDialog({
  isOpen,
  onClose,
  onCleared,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCleared: () => void;
}) {
  const clear = useMutation(core.login.logout.mutationOptions());

  const close = () => {
    if (clear.isPending) return;
    clear.reset();
    onClose();
  };

  return (
    <AlertDialog.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && close()}
      isDismissable={!clear.isPending}
      isKeyboardDismissDisabled={clear.isPending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-80">
          <AlertDialog.Header>
            <AlertDialog.Heading>清除登录凭据？</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p>下次登录需重新扫码。</p>
            {clear.error && <p className="mt-2 text-danger">{errorMessage(clear.error)}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={close} isDisabled={clear.isPending}>
              取消
            </Button>
            <Button
              variant="danger"
              onPress={() =>
                clear.mutate(
                  { clearCredentials: true },
                  {
                    onSuccess: () => {
                      onCleared();
                      onClose();
                    },
                  },
                )
              }
              isPending={clear.isPending}
            >
              清除凭据
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

/**
 * Account-scoped login/setup body, keyed by `profileKey` so switching accounts or backends resets form drafts and
 * mutation errors cleanly without remounting the outer window header and corner backend switcher.
 */
function LoginBody({
  state,
  configurable,
  profileKey,
}: {
  state: LoginState;
  configurable: boolean;
  profileKey: string;
}) {
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const settings = useQuery(core.settings.get.queryOptions());
  const start = useMutation(core.login.start.mutationOptions());
  const reset = useMutation(core.login.reset.mutationOptions());
  const switchAccount = useMutation({
    ...shell.accounts.switch.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.accounts.state.queryKey(), next);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const [mode, setMode] = useState<BodyMode>('login');
  const [prefillUin, setPrefillUin] = useState<string>();
  const [clearCredentialsOpen, setClearCredentialsOpen] = useState(false);
  const [, setDismissedVersion] = useState(0);
  const disconnectNotice = state.kind === 'idle' ? state.disconnect : undefined;
  const disconnectKey = disconnectNotice ? `${profileKey}:${disconnectNotice.at}` : undefined;
  const disconnectDialogOpen = disconnectKey !== undefined && !dismissedDisconnectKeys.has(disconnectKey);
  const dismissDisconnectDialog = () => {
    if (!disconnectKey) return;
    dismissedDisconnectKeys.add(disconnectKey);
    setDismissedVersion((v) => v + 1);
  };
  const login = () => start.mutate();
  const error = start.error ?? reset.error;
  const actionBusy = start.isPending || reset.isPending;
  const hasCredentials = (state.kind === 'idle' || state.kind === 'failed') && state.withSession;
  const profiles = accounts.data?.profiles ?? [];
  const activeId = accounts.data?.activeId ?? null;
  const activeProfile = profiles.find((profile) => profile.id === activeId);

  const effectiveMode: BodyMode = !configurable
    ? 'login'
    : profiles.length === 0
      ? 'add'
      : state.kind === 'unconfigured' && mode === 'login'
        ? 'settings'
        : mode;

  let heading: ReactNode;
  let body: ReactNode;

  if (effectiveMode === 'add') {
    heading = (
      <>
        <AppLogo size="lg" className="shadow-sm" />
        <h1 className="font-semibold text-xl">添加账号</h1>
      </>
    );
    body = settings.data ? (
      <AddAccountForm
        key={prefillUin ?? 'new'}
        settings={settings.data}
        initialUin={prefillUin}
        sourceProfileId={profiles.length > 0 ? activeId : undefined}
        onAdded={() => {
          setPrefillUin(undefined);
          setMode('login');
        }}
        onCancel={
          profiles.length > 0
            ? () => {
                const fromMismatch = prefillUin !== undefined;
                setPrefillUin(undefined);
                setMode(fromMismatch ? 'login' : 'accounts');
              }
            : undefined
        }
      />
    ) : (
      <Spinner />
    );
  } else if (effectiveMode === 'settings') {
    heading = (
      <>
        <AppLogo size="lg" className="shadow-sm" />
        <h1 className="font-semibold text-xl">账号设置</h1>
      </>
    );
    body =
      settings.data && prefs.data ? (
        <div className="flex w-full flex-col items-center gap-4">
          <SettingsForm
            settings={settings.data}
            proxy={{ mode: prefs.data.proxyMode, url: prefs.data.proxyUrl }}
            onSaved={() => setMode('login')}
            onCancel={state.kind === 'unconfigured' ? undefined : () => setMode('login')}
          />
          {state.kind === 'unconfigured' && profiles.length > 0 && (
            <Button variant="ghost" size="sm" onPress={() => setMode('accounts')}>
              切换账号
            </Button>
          )}
        </div>
      ) : (
        <Spinner />
      );
  } else if (effectiveMode === 'accounts') {
    heading = (
      <>
        <AppLogo size="lg" className="shadow-sm" />
        <h1 className="font-semibold text-xl">切换账号</h1>
      </>
    );
    body = (
      <div className="flex w-full flex-col gap-4">
        <div className="max-h-56 overflow-y-auto rounded-2xl border border-separator bg-surface px-4 py-3">
          <AccountList profiles={profiles} activeId={activeId} onSwitched={() => setMode('login')} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onPress={() => setMode('login')}>
            返回
          </Button>
          <Button
            variant="primary"
            onPress={() => {
              setPrefillUin(undefined);
              setMode('add');
            }}
          >
            添加账号
          </Button>
        </div>
      </div>
    );
  } else {
    heading = activeProfile ? (
      <>
        <PeerAvatar
          peer={{ scene: 'friend', uin: activeProfile.uin }}
          name={activeProfile.nickname || String(activeProfile.uin)}
          size="xl"
          previewable
        />
        <div className="flex max-w-full flex-col items-center gap-0.5">
          <h1 className={`max-w-full truncate font-semibold text-xl ${activeProfile.nickname ? '' : 'font-mono'}`}>
            {activeProfile.nickname || activeProfile.uin}
          </h1>
          {activeProfile.nickname && <p className="font-mono text-muted text-xs">{activeProfile.uin}</p>}
        </div>
      </>
    ) : (
      <>
        <AppLogo size="lg" className="shadow-sm" />
        <h1 className="font-semibold text-xl">Cecilia</h1>
      </>
    );

    switch (state.kind) {
      case 'idle':
        body = state.withSession ? (
          <div className="flex w-full flex-col gap-2">
            <Button
              variant="primary"
              fullWidth
              onPress={login}
              isPending={start.isPending}
              isDisabled={reset.isPending}
            >
              登录
            </Button>
            <Button
              variant="secondary"
              fullWidth
              onPress={() => reset.mutate()}
              isPending={reset.isPending}
              isDisabled={start.isPending}
            >
              扫码登录
            </Button>
          </div>
        ) : (
          <Button variant="primary" fullWidth onPress={login} isPending={start.isPending}>
            扫码登录
          </Button>
        );
        break;
      case 'logging-in':
        body = (
          <div className="flex flex-col items-center gap-3 text-muted text-sm">
            <Spinner />
            {state.withSession ? '正在登录…' : '正在获取二维码…'}
          </div>
        );
        break;
      case 'qrcode': {
        const ended = state.state === 'expired' || state.state === 'canceled';
        body = (
          <div className="flex flex-col items-center gap-4">
            <div className="relative rounded-2xl bg-white p-3.5 shadow-sm">
              {state.url ? (
                <QrCode
                  value={state.url}
                  label="登录二维码"
                  className={`size-48 transition-[opacity,scale] duration-200 ease-snappy ${ended ? 'scale-95 opacity-20' : ''}`}
                />
              ) : (
                <img
                  src={state.image}
                  alt="登录二维码"
                  className={`size-48 transition-[opacity,scale] duration-200 ease-snappy ${ended ? 'scale-95 opacity-20' : ''}`}
                />
              )}
            </div>
            <p className="text-sm text-muted">{qrCaptions[state.state]}</p>
            {ended && (
              <Button variant="primary" onPress={login} className="motion-safe:animate-pop">
                刷新二维码
              </Button>
            )}
          </div>
        );
        break;
      }
      case 'failed':
        if (state.mismatch) {
          const { actualUin } = state.mismatch;
          const matchedProfile = profiles.find((profile) => profile.uin === actualUin);
          const scannedName = matchedProfile?.nickname || String(actualUin);
          const busy = start.isPending || switchAccount.isPending;
          body = (
            <div className="flex w-full flex-col gap-4">
              <div className="flex w-full flex-col gap-3 rounded-2xl border border-separator bg-surface p-4">
                <div className="flex items-center gap-2 text-danger">
                  <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <span className="font-medium text-sm">扫码账号不一致</span>
                </div>
                <div className="flex items-center gap-3 rounded-xl bg-default/60 px-3 py-2.5">
                  <PeerAvatar peer={{ scene: 'friend', uin: actualUin }} name={scannedName} size="sm" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className={`truncate font-medium text-sm ${matchedProfile?.nickname ? '' : 'font-mono'}`}>
                      {scannedName}
                    </span>
                    <span className={`truncate text-muted text-xs ${matchedProfile?.nickname ? 'font-mono' : ''}`}>
                      {matchedProfile?.nickname ? actualUin : '实际扫码账号'}
                    </span>
                  </div>
                  {matchedProfile && (
                    <Chip size="sm" variant="soft" color="accent" className="shrink-0">
                      已添加
                    </Chip>
                  )}
                </div>
              </div>
              <div className="flex w-full gap-2">
                <Button
                  variant="primary"
                  className="flex-1"
                  onPress={login}
                  isPending={start.isPending}
                  isDisabled={busy}
                >
                  重新扫码
                </Button>
                {configurable &&
                  (matchedProfile ? (
                    <Button
                      variant="secondary"
                      className="flex-1"
                      isPending={switchAccount.isPending}
                      isDisabled={busy}
                      onPress={() => switchAccount.mutate({ id: matchedProfile.id })}
                    >
                      切换到此账号
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      className="flex-1"
                      isDisabled={busy}
                      onPress={() => {
                        setPrefillUin(String(actualUin));
                        setMode('add');
                      }}
                    >
                      添加此账号
                    </Button>
                  ))}
              </div>
            </div>
          );
        } else {
          body = (
            <div className="flex flex-col items-center gap-4">
              <p className="text-center text-sm text-danger">{state.message}</p>
              <div className="flex gap-2">
                <Button variant="primary" onPress={login} isDisabled={reset.isPending}>
                  重新登录
                </Button>
                {state.withSession && (
                  <Button variant="ghost" onPress={() => reset.mutate()} isPending={reset.isPending}>
                    扫码登录
                  </Button>
                )}
              </div>
            </div>
          );
        }
        break;
      case 'unconfigured':
        body = <p className="text-center text-sm text-muted">{state.message}</p>;
        break;
      case 'online':
      case 'offline':
        body = null;
        break;
    }
  }

  const transitionKey = `${effectiveMode}:${effectiveMode === 'login' ? state.kind : ''}`;

  return (
    <>
      <div key={transitionKey} className="flex w-full flex-col items-center gap-6 motion-safe:animate-view-enter">
        <div className="flex w-full flex-col items-center gap-3">{heading}</div>
        {body}
        {effectiveMode === 'login' && error && <p className="text-center text-sm text-danger">{errorMessage(error)}</p>}
        {effectiveMode === 'login' &&
          (state.kind === 'idle' || state.kind === 'failed') &&
          (configurable || hasCredentials) && (
            <div className="flex items-center gap-2">
              {configurable ? (
                <>
                  <Button variant="ghost" size="sm" onPress={() => setMode('settings')} isDisabled={actionBusy}>
                    账号设置
                  </Button>
                  <Button variant="ghost" size="sm" onPress={() => setMode('accounts')} isDisabled={actionBusy}>
                    切换账号
                  </Button>
                  {hasCredentials && (
                    <Dropdown>
                      <Button size="sm" variant="ghost" isIconOnly aria-label="更多账号操作" isDisabled={actionBusy}>
                        <Ellipsis className="size-4 text-muted" aria-hidden="true" />
                      </Button>
                      <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag min-w-36 rounded-xl">
                        <Dropdown.Menu
                          aria-label="当前账号操作"
                          className="gap-0.5"
                          onAction={(key) => {
                            if (key === 'clear-credentials') setClearCredentialsOpen(true);
                          }}
                        >
                          <ContextMenuItem
                            id="clear-credentials"
                            variant="danger"
                            icon={<KeyRound className="size-3.5" aria-hidden="true" />}
                            label="清除登录凭据"
                          />
                        </Dropdown.Menu>
                      </Dropdown.Popover>
                    </Dropdown>
                  )}
                </>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-danger"
                  onPress={() => setClearCredentialsOpen(true)}
                  isDisabled={actionBusy}
                >
                  清除登录凭据
                </Button>
              )}
            </div>
          )}
      </div>
      <DisconnectReasonDialog
        notice={disconnectNotice}
        isOpen={disconnectDialogOpen}
        onClose={dismissDisconnectDialog}
      />
      <ClearCredentialsDialog
        isOpen={clearCredentialsOpen}
        onClose={() => setClearCredentialsOpen(false)}
        onCleared={() => {
          start.reset();
          reset.reset();
        }}
      />
    </>
  );
}

function formatRemoteHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname && parsed.pathname !== '/' ? `${parsed.host}${parsed.pathname}` : parsed.host;
  } catch {
    return rawUrl;
  }
}

export default function LoginView({ state, profileKey }: { state: LoginState | undefined; profileKey: string }) {
  const info = useQuery(shell.system.info.queryOptions());
  const backend = useQuery(shell.backend.state.queryOptions());
  const [remoteDialogOpen, setRemoteDialogOpen] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);

  const reconnect = useMutation({
    ...shell.backend.reconnect.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const applyBackend = useMutation({
    ...shell.backend.apply.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.backend.state.queryKey(), next);
    },
    onError: (error, variables) => {
      toast.danger(errorMessage(error));
      if (variables.mode === 'remote') setRemoteDialogOpen(true);
    },
  });

  // The mock logs in by itself and ignores settings.
  const configurable = info.data !== undefined && !info.data.mock;
  const backendState = backend.data;
  const remoteDisconnected =
    backendState?.mode === 'remote' && (backendState.connection !== 'connected' || Boolean(backendState.error));
  const optimisticMode = applyBackend.isPending ? applyBackend.variables?.mode : undefined;
  const backendTab: 'local' | 'remote' = optimisticMode ?? backendState?.mode ?? 'local';
  const backendSwitchLocked = Boolean(!backendState || backendState.overriddenByEnv || backendState.mock);

  const handleBackendTabChange = (next: 'local' | 'remote') => {
    if (!backendState || backendSwitchLocked || applyBackend.isPending) return;
    if (next === 'local') {
      if (backendState.mode !== 'local') {
        applyBackend.mutate({ mode: 'local' });
      }
      return;
    }
    if (backendState.mode === 'remote') return;
    if (backendState.url) {
      applyBackend.mutate({
        mode: 'remote',
        url: backendState.url,
        insecure: backendState.insecure,
      });
    } else {
      setRemoteDialogOpen(true);
    }
  };

  const remoteDotClass =
    backendState?.connection === 'connected'
      ? 'bg-success'
      : backendState?.connection === 'disconnected'
        ? 'bg-danger'
        : 'bg-warning';

  return (
    <div className="flex h-full flex-col bg-sidebar">
      {/* Persistent top drag bar: stays mounted across backend switches so the Tabs indicator slides smoothly. */}
      <div
        className={`app-drag flex h-14 shrink-0 items-center px-4 ${
          hasCustomWindowControls ? 'justify-start pr-[152px]' : 'justify-end pl-24'
        }`}
      >
        {configurable && backendState && (
          <Tabs
            selectedKey={backendTab}
            isDisabled={backendSwitchLocked}
            onSelectionChange={(key) => {
              if (key === 'local' || key === 'remote') handleBackendTabChange(key);
            }}
            className="app-no-drag gap-0"
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label="运行模式">
                <Tabs.Tab id="local" className="h-7 gap-1.5 px-2.5 text-xs">
                  <Laptop className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>本机</span>
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="remote" className="h-7 gap-1.5 px-2.5 text-xs">
                  <Server className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>远程</span>
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-6">
        <div className="my-auto flex w-80 flex-col items-center gap-6 py-4">
          <NoticeBanner className="w-full" onOpenUpdater={() => setUpdateDialogOpen(true)} />
          {remoteDisconnected && backendState && (
            <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning-soft px-3 py-2 motion-safe:animate-bar-enter">
              <span className="min-w-0 truncate text-warning-soft-foreground text-xs">
                {backendState.error ?? backendConnectionLabels[backendState.connection]}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                {!backendState.overriddenByEnv && (
                  <Button variant="ghost" size="sm" onPress={() => setRemoteDialogOpen(true)}>
                    配置
                  </Button>
                )}
                {backendState.protocolMismatch === 'client-outdated' ? (
                  <Button variant="ghost" size="sm" onPress={() => setUpdateDialogOpen(true)}>
                    <Download className="size-3.5" aria-hidden="true" />
                    更新
                  </Button>
                ) : (
                  <Button variant="ghost" size="sm" isPending={reconnect.isPending} onPress={() => reconnect.mutate()}>
                    <RotateCw className="size-3.5" aria-hidden="true" />
                    重试
                  </Button>
                )}
              </div>
            </div>
          )}
          {state === undefined || applyBackend.isPending ? (
            <div className="flex flex-col items-center gap-3 py-12">
              <Spinner />
            </div>
          ) : (
            <LoginBody key={profileKey} state={state} configurable={configurable} profileKey={profileKey} />
          )}
        </div>
        <div className="flex min-h-6 shrink-0 flex-wrap items-center justify-center gap-2 pt-2 text-muted text-xs">
          {info.data?.mock && (
            <Chip size="sm" variant="soft" color="warning" className="h-5 px-2 text-[11px]">
              模拟账号
            </Chip>
          )}
          {info.data && <VersionButton version={info.data.version} onPress={() => setUpdateDialogOpen(true)} />}
          {backendState?.mode === 'remote' &&
            backendState.url &&
            (backendState.overriddenByEnv ? (
              <div className="flex h-6 max-w-xs items-center gap-1.5 rounded-full border border-separator bg-surface px-2.5 text-muted text-xs">
                <span className={`size-1.5 shrink-0 rounded-full ${remoteDotClass}`} aria-hidden="true" />
                <span className="truncate font-mono">{formatRemoteHost(backendState.url)}</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setRemoteDialogOpen(true)}
                className="flex h-6 max-w-xs cursor-pointer items-center gap-1.5 rounded-full border border-separator bg-surface px-2.5 text-muted text-xs outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className={`size-1.5 shrink-0 rounded-full ${remoteDotClass}`} aria-hidden="true" />
                <span className="truncate font-mono">{formatRemoteHost(backendState.url)}</span>
              </button>
            ))}
        </div>
      </div>
      <RemoteBackendDialog isOpen={remoteDialogOpen} onClose={() => setRemoteDialogOpen(false)} />
      <UpdateDialog
        isOpen={updateDialogOpen}
        onClose={() => setUpdateDialogOpen(false)}
        autoCheck={backendState?.protocolMismatch === 'client-outdated'}
      />
    </div>
  );
}
