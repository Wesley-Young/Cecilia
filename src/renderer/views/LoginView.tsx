import { Button, Chip, Spinner } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';

import type { LoginState, QrCodeState } from '#core/model/login.ts';
import AccountList from '@/components/AccountList';
import AddAccountForm from '@/components/AddAccountForm';
import AppLogo from '@/components/AppLogo';
import PeerAvatar from '@/components/PeerAvatar';
import SettingsForm from '@/components/SettingsForm';
import { core, errorMessage, shell } from '@/lib/rpc';

const qrCaptions = {
  waiting: '使用手机 QQ 扫码登录',
  scanned: '已扫码，请在手机上确认',
  expired: '二维码已过期',
  canceled: '已在手机上取消登录',
} satisfies Record<QrCodeState, string>;

type Mode = 'login' | 'settings' | 'accounts' | 'add';

export default function LoginView({ state }: { state: LoginState }) {
  const info = useQuery(shell.system.info.queryOptions());
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const settings = useQuery(core.settings.get.queryOptions());
  const start = useMutation(core.login.start.mutationOptions());
  const reset = useMutation(core.login.reset.mutationOptions());
  const [mode, setMode] = useState<Mode>('login');
  const login = () => start.mutate();
  const error = start.error ?? reset.error;
  // The mock logs in by itself and ignores the settings.
  const configurable = info.data !== undefined && !info.data.mock;
  const profiles = accounts.data?.profiles ?? [];
  const activeId = accounts.data?.activeId ?? null;
  const activeProfile = profiles.find((profile) => profile.id === activeId);

  const effectiveMode: Mode = !configurable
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
        settings={settings.data}
        sourceProfileId={profiles.length > 0 ? activeId : undefined}
        onAdded={() => setMode('login')}
        onCancel={profiles.length > 0 ? () => setMode('accounts') : undefined}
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
    body = settings.data ? (
      <div className="flex w-full flex-col items-center gap-4">
        <SettingsForm
          settings={settings.data}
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
          <Button variant="primary" onPress={() => setMode('add')}>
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
        body = (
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
            <div className="relative rounded-2xl bg-white p-3 shadow-sm">
              <img src={state.image} alt="登录二维码" className={`size-48 ${ended ? 'opacity-20' : ''}`} />
            </div>
            <p className="text-sm text-muted">{qrCaptions[state.state]}</p>
            {ended && (
              <Button variant="primary" onPress={login}>
                刷新二维码
              </Button>
            )}
          </div>
        );
        break;
      }
      case 'failed':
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

  return (
    <div className="flex h-full flex-col bg-sidebar">
      {/* Leaves room for the macOS traffic lights and drags the window without capturing the scrollable form. */}
      <div className="app-drag h-10 shrink-0" />
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-6">
        <div className="my-auto flex w-80 flex-col items-center gap-6 py-4">
          <div className="flex w-full flex-col items-center gap-3">{heading}</div>
          {body}
          {effectiveMode === 'login' && error && (
            <p className="text-center text-sm text-danger">{errorMessage(error)}</p>
          )}
          {configurable && effectiveMode === 'login' && (state.kind === 'idle' || state.kind === 'failed') && (
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onPress={() => setMode('settings')}>
                账号设置
              </Button>
              <Button variant="ghost" size="sm" onPress={() => setMode('accounts')}>
                切换账号
              </Button>
            </div>
          )}
        </div>
        {info.data && (
          <div className="flex shrink-0 items-center gap-2 pt-2 text-muted text-xs">
            {info.data.mock && (
              <Chip size="sm" variant="soft" color="warning" className="h-5 px-2 text-[11px]">
                模拟账号
              </Chip>
            )}
            <span className="font-mono">v{info.data.version}</span>
          </div>
        )}
      </div>
    </div>
  );
}
