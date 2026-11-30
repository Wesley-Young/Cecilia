import { Button, Spinner, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import type { ReactNode } from 'react';

import type { LoginState } from '#core/model/login.ts';
import PeerAvatar from '@/components/PeerAvatar';
import { CopyButton } from '@/components/ProfileCard';
import SettingsForm from '@/components/SettingsForm';
import { type SettingsSection, settingsSectionLabels } from '@/components/SettingsNav';
import { core, errorMessage, shell } from '@/lib/rpc';

function platformLabel(platform: string): string {
  switch (platform) {
    case 'darwin':
      return 'macOS';
    case 'win32':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return platform;
  }
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="selectable min-w-0 truncate text-right">{children}</dd>
    </div>
  );
}

function AccountSection({ state, onLogout }: { state: LoginState; onLogout: () => void }) {
  const info = useQuery(shell.system.info.queryOptions());
  const configurable = info.data !== undefined && !info.data.mock;
  const settings = useQuery({ ...core.settings.get.queryOptions(), enabled: configurable });
  const self = state.kind === 'online' ? state.self : undefined;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3.5 rounded-2xl border border-separator bg-surface p-4">
        {self ? (
          <>
            <PeerAvatar peer={{ scene: 'friend', uin: self.uin }} name={self.nickname} size="lg" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="selectable truncate font-semibold text-base">{self.nickname}</span>
              <span className="flex items-center gap-0.5 text-muted text-xs">
                <span className="selectable font-mono">{self.uin}</span>
                <CopyButton text={String(self.uin)} label="复制 QQ 号" />
              </span>
            </div>
          </>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold text-base">Cecilia</span>
            <span className="text-muted text-xs">
              {state.kind === 'offline' ? '连接已断开' : state.kind === 'logging-in' ? '正在登录…' : '未登录'}
            </span>
          </div>
        )}
        <Button
          variant="danger-soft"
          size="sm"
          isDisabled={state.kind !== 'online'}
          onPress={onLogout}
          className="shrink-0"
        >
          <LogOut className="size-3.5" />
          退出登录
        </Button>
      </div>

      {info.data?.mock ? (
        <p className="px-1 text-muted text-sm">当前为模拟账号，无需配置登录参数。</p>
      ) : configurable ? (
        <div className="rounded-2xl border border-separator bg-surface p-5">
          <h3 className="mb-4 font-semibold text-sm">账号设置</h3>
          {settings.isPending ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : settings.isError ? (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <p className="text-danger text-sm">{errorMessage(settings.error)}</p>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => void settings.refetch()}
                isPending={settings.isFetching}
              >
                重试
              </Button>
            </div>
          ) : (
            <SettingsForm
              key={`${settings.data.uin ?? ''}:${settings.data.signUrl}:${settings.data.hasSignToken}:${settings.data.appInfo}`}
              settings={settings.data}
              autoFocus={false}
              onSaved={() => toast('账号设置已保存')}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

function AboutSection() {
  const info = useQuery(shell.system.info.queryOptions());
  if (info.isPending) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }
  if (info.isError) {
    return <p className="text-danger text-sm">{errorMessage(info.error)}</p>;
  }
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-4 rounded-2xl border border-separator bg-surface p-5">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent font-semibold text-accent-foreground text-xl">
          C
        </div>
        <div className="flex min-w-0 flex-col">
          <span className="font-semibold text-lg">{info.data.name}</span>
          <span className="selectable font-mono text-muted text-xs">v{info.data.version}</span>
        </div>
      </div>
      <dl className="divide-y divide-separator rounded-2xl border border-separator bg-surface px-4 text-sm">
        <InfoRow label="版本">
          <span className="font-mono">{info.data.version}</span>
        </InfoRow>
        {info.data.mock && <InfoRow label="运行模式">模拟账号</InfoRow>}
        <InfoRow label="系统平台">{platformLabel(info.data.platform)}</InfoRow>
      </dl>
    </div>
  );
}

interface Props {
  section: SettingsSection;
  state: LoginState;
  onLogout: () => void;
}

export default function SettingsPane({ section, state, onLogout }: Props) {
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <header className="app-drag flex h-14 shrink-0 items-center border-separator border-b px-6">
        <h2 className="font-semibold text-base">{settingsSectionLabels[section]}</h2>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-lg px-6 py-6">
          {section === 'account' ? <AccountSection state={state} onLogout={onLogout} /> : <AboutSection />}
        </div>
      </div>
    </section>
  );
}
