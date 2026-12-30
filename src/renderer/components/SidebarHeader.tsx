import type { LoginState } from '@acidify/cecilia-core/model/login';
import { Button, Chip, Dropdown, Spinner, Tooltip, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, Download, RotateCw, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';

import AppLogo from '@/components/AppLogo';
import { backendConnectionLabels } from '@/components/BackendCard';
import PeerAvatar from '@/components/PeerAvatar';
import { hasCustomWindowControls, useSidebarHeaderMode } from '@/lib/preferences';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';

const sidebarHeaderClass = hasCustomWindowControls
  ? 'app-drag flex h-14 shrink-0 items-center gap-3 px-5'
  : 'flex h-12 shrink-0 items-center gap-3 px-5 pb-3';

/**
 * Top-left header of the sidebar: shows either the signed-in account or the Cecilia logo while online. Before login
 * finishes, while offline, or while post-online info sync is running, the live status occupies the second line so the
 * list below never shifts. Clicking the header opens a quick account switcher dropdown: when showing the active
 * account's avatar it lists only the remaining accounts; otherwise it lists every account with the current one marked.
 */
export default function SidebarHeader({ state, onOpenUpdater }: { state: LoginState; onOpenUpdater?: () => void }) {
  const mode = useSidebarHeaderMode();
  const backend = useQuery(shell.backend.state.queryOptions());
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const sync = useQuery({ ...core.sync.state.queryOptions(), enabled: state.kind === 'online' });
  const reconnect = useMutation({
    ...shell.backend.reconnect.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const retryLogin = useMutation({
    ...core.login.reconnect.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const switchAccount = useMutation({
    ...shell.accounts.switch.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.accounts.state.queryKey(), next);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const remoteDisconnected =
    backend.data?.mode === 'remote' && (backend.data.connection !== 'connected' || Boolean(backend.data.error));
  if (remoteDisconnected && backend.data) {
    const busy = backend.data.connection === 'connecting' || backend.data.connection === 'reconnecting';
    return (
      <div className={sidebarHeaderClass}>
        <AppLogo size="sm" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-sm leading-5">Cecilia</span>
          <span className="flex items-center gap-1.5 text-[11px] text-warning-soft-foreground leading-4">
            {busy ? <Spinner size="sm" color="current" className="size-3" /> : <WifiOff className="size-3 shrink-0" />}
            <span className="truncate">{backend.data.error ?? backendConnectionLabels[backend.data.connection]}</span>
          </span>
        </div>
        {backend.data.protocolMismatch === 'client-outdated' && onOpenUpdater ? (
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="更新 Cecilia"
            onPress={onOpenUpdater}
            className="app-no-drag size-7 shrink-0"
          >
            <Download className="size-3.5" aria-hidden="true" />
          </Button>
        ) : (
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="重新连接远端服务"
            isPending={reconnect.isPending}
            onPress={() => reconnect.mutate()}
            className="app-no-drag size-7 shrink-0"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
    );
  }

  const profiles = accounts.data?.profiles ?? [];
  const activeId = accounts.data?.activeId ?? null;
  const showingAvatar = state.kind === 'online' && mode === 'account';
  const menuProfiles = showingAvatar ? profiles.filter((profile) => profile.id !== activeId) : profiles;
  const canOpenMenu = menuProfiles.length > 0;

  let content: ReactNode;
  let triggerLabel = '切换账号';

  if (state.kind === 'online') {
    const syncing = sync.data?.syncing === true;
    if (mode === 'brand') {
      content = syncing ? (
        <>
          <AppLogo size="sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium text-sm leading-5">Cecilia</span>
            <span className="flex items-center gap-1.5 text-[11px] text-muted leading-4">
              <Spinner size="sm" color="current" className="size-3" />
              <span className="truncate">正在同步…</span>
            </span>
          </div>
        </>
      ) : (
        <>
          <AppLogo size="sm" />
          <span className="min-w-0 flex-1 truncate font-semibold text-base tracking-tight">Cecilia</span>
        </>
      );
    } else {
      const { self } = state;
      triggerLabel = `切换账号，当前账号 ${self.nickname || self.uin}`;
      content = (
        <>
          <PeerAvatar
            peer={{ scene: 'friend', uin: self.uin }}
            name={self.nickname}
            size="sm"
            previewable={!canOpenMenu}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium text-sm leading-5">{self.nickname}</span>
            {syncing ? (
              <span className="flex items-center gap-1.5 text-[11px] text-muted leading-4">
                <Spinner size="sm" color="current" className="size-3" />
                <span className="truncate">正在同步…</span>
              </span>
            ) : (
              <span className="truncate font-mono text-[11px] text-muted leading-4">{self.uin}</span>
            )}
          </div>
        </>
      );
    }
  } else {
    const offline = state.kind === 'offline';
    const loggingIn = state.kind === 'logging-in';
    const reconnecting = offline || (loggingIn && state.withSession);
    const status = offline ? `连接已断开${state.retryAt ? '，正在重连' : ''}` : loggingIn ? '正在登录…' : '未登录';
    content = (
      <>
        <AppLogo size="sm" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-sm leading-5">Cecilia</span>
          <span
            className={`flex items-center gap-1.5 text-[11px] leading-4 ${offline ? 'text-warning-soft-foreground' : 'text-muted'}`}
          >
            {reconnecting ? (
              <Tooltip delay={300}>
                <Tooltip.Trigger
                  role="button"
                  tabIndex={0}
                  aria-label="重连"
                  onClick={() => retryLogin.mutate()}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    retryLogin.mutate();
                  }}
                  className="app-no-drag group -m-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <RotateCw
                    className="size-3 animate-spin group-hover:[animation-play-state:paused]"
                    aria-hidden="true"
                  />
                </Tooltip.Trigger>
                <Tooltip.Content placement="top" className="text-xs">
                  重连
                </Tooltip.Content>
              </Tooltip>
            ) : loggingIn ? (
              <Spinner size="sm" color="current" className="size-3" />
            ) : (
              <WifiOff className="size-3 shrink-0" />
            )}
            <span className="truncate">{status}</span>
          </span>
        </div>
      </>
    );
  }

  if (!canOpenMenu) {
    return <div className={sidebarHeaderClass}>{content}</div>;
  }

  return (
    <div className={sidebarHeaderClass}>
      <Dropdown>
        <Dropdown.Trigger
          isDisabled={switchAccount.isPending}
          aria-label={triggerLabel}
          className="app-no-drag group -mx-2 -my-1 flex h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl px-2 text-left text-foreground outline-none hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar active:scale-[0.985] aria-expanded:bg-default-hover disabled:cursor-default disabled:hover:bg-transparent data-[pressed=true]:scale-[0.985]"
        >
          {content}
          {switchAccount.isPending ? (
            <Spinner size="sm" color="current" className="size-3.5 shrink-0 text-muted" />
          ) : (
            <ChevronDown
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted transition-[color,transform] duration-200 ease-spring-gentle group-hover:text-foreground group-aria-expanded:rotate-180 group-disabled:opacity-40"
            />
          )}
        </Dropdown.Trigger>
        <Dropdown.Popover placement="bottom start" offset={4} className="app-no-drag max-h-72 w-66 rounded-xl">
          <Dropdown.Menu
            aria-label="切换账号"
            className="gap-0.5"
            onAction={(key) => {
              const id = String(key);
              if (id === activeId || switchAccount.isPending) return;
              switchAccount.mutate({ id });
            }}
          >
            {menuProfiles.map((profile) => {
              const isActive = profile.id === activeId;
              const nickname = (isActive && state.kind === 'online' ? state.self.nickname : '') || profile.nickname;
              const displayName = nickname || String(profile.uin);
              return (
                <Dropdown.Item
                  key={profile.id}
                  id={profile.id}
                  textValue={nickname ? `${nickname} ${profile.uin}` : String(profile.uin)}
                  className="gap-2.5 rounded-lg px-2 py-1.5"
                >
                  <PeerAvatar peer={{ scene: 'friend', uin: profile.uin }} name={displayName} size="sm" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={`truncate text-sm leading-5 ${nickname ? 'font-medium' : 'font-mono font-medium'}`}
                    >
                      {displayName}
                    </span>
                    {nickname && (
                      <span className="truncate font-mono text-[11px] text-muted leading-4">{profile.uin}</span>
                    )}
                  </div>
                  {isActive && (
                    <Chip size="sm" variant="soft" color="accent" className="h-5 shrink-0 px-2 text-[11px]">
                      当前
                    </Chip>
                  )}
                </Dropdown.Item>
              );
            })}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </div>
  );
}
