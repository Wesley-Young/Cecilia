import {
  Button,
  Chip,
  Description,
  FieldError,
  Input,
  Label,
  Radio,
  RadioGroup,
  Spinner,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Bug, FolderGit2, LogOut, Monitor, Moon, Sun, Tag } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, type ReactNode, useRef, useState } from 'react';

import type { LoginState } from '#core/model/login.ts';
import AppLogo from '@/components/AppLogo';
import PeerAvatar from '@/components/PeerAvatar';
import { CopyButton } from '@/components/ProfileCard';
import SettingsForm from '@/components/SettingsForm';
import { type SettingsSection, settingsSectionLabels } from '@/components/SettingsNav';
import ToolboxSection from '@/components/ToolboxSection';
import {
  hasCustomWindowControls,
  isMac,
  isSendShortcut,
  isSidebarHeaderMode,
  sendShortcutActionLabels,
  sendShortcutNewlineLabels,
  sendShortcuts,
  setConfirmExternalLinks,
  setSendShortcut,
  setSidebarHeaderMode,
  setSlashFaceMenuEnabled,
  sidebarHeaderModeLabels,
  sidebarHeaderModes,
  useConfirmExternalLinks,
  useSendShortcut,
  useSidebarHeaderMode,
  useSlashFaceMenuEnabled,
} from '@/lib/preferences';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';
import {
  type AccentColor,
  accentColorLabels,
  accentColors,
  type ColorMode,
  colorModeLabels,
  colorModes,
  isColorMode,
  isValidCssFontFamily,
  setAccentColor,
  setHdrEnabled,
  setUiFont,
  useAccentColor,
  useHdrEnabled,
  useUiFont,
} from '@/lib/theme';

const colorModeIcons = {
  system: Monitor,
  light: Sun,
  dark: Moon,
} satisfies Record<ColorMode, typeof Monitor>;

const projectUrl = 'https://github.com/Wesley-Young/Cecilia';
const acidifyUrl = 'https://github.com/LagrangeDev/acidify';

const projectLinks = [
  {
    label: '项目主页',
    detail: 'github.com/Wesley-Young/Cecilia',
    href: projectUrl,
    icon: FolderGit2,
  },
  {
    label: '问题反馈',
    detail: 'GitHub Issues',
    href: `${projectUrl}/issues`,
    icon: Bug,
  },
  {
    label: '更新日志',
    detail: 'Releases',
    href: `${projectUrl}/releases`,
    icon: Tag,
  },
] as const;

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

function GeneralSection() {
  const sendShortcut = useSendShortcut();
  const slashFaceMenu = useSlashFaceMenuEnabled();
  const confirmExternalLinks = useConfirmExternalLinks();
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.prefs.get.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const traySelected = isMac ? (prefs.data?.showTrayIcon ?? true) : (prefs.data?.closeToTray ?? true);

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-2xl border border-separator bg-surface p-5">
        <RadioGroup
          variant="secondary"
          value={sendShortcut}
          onChange={(value) => {
            if (isSendShortcut(value)) setSendShortcut(value);
          }}
        >
          <Label className="font-semibold text-sm">发送消息</Label>
          {sendShortcuts.map((id) => (
            <Radio key={id} value={id}>
              <Radio.Content>
                <Radio.Control>
                  <Radio.Indicator />
                </Radio.Control>
                <Label>{sendShortcutActionLabels[id]}</Label>
              </Radio.Content>
              <Description>{sendShortcutNewlineLabels[id]}</Description>
            </Radio>
          ))}
        </RadioGroup>
      </div>

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <Switch isSelected={slashFaceMenu} onChange={setSlashFaceMenuEnabled} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">斜杠快捷输入表情</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">输入 / 唤起表情候选菜单，通过表情名称或拼音简写快速插入</Description>
        </Switch>
      </div>

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <Switch isSelected={confirmExternalLinks} onChange={setConfirmExternalLinks} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">打开外部链接前提示</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">点击消息中的链接时提醒安全风险</Description>
        </Switch>
      </div>

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <Switch
          isSelected={traySelected}
          isDisabled={prefs.data === undefined || updatePrefs.isPending}
          onChange={(checked) => updatePrefs.mutate(isMac ? { showTrayIcon: checked } : { closeToTray: checked })}
          className="w-full"
        >
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">{isMac ? '菜单栏图标' : '关闭窗口时驻留托盘'}</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">
            {isMac ? '在顶部菜单栏显示 Cecilia 图标' : '点击关闭按钮时隐藏到系统托盘，保持后台在线'}
          </Description>
        </Switch>
      </div>
    </div>
  );
}

function AppearanceSection() {
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.prefs.get.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const colorMode: ColorMode =
    updatePrefs.isPending && updatePrefs.variables?.colorMode
      ? updatePrefs.variables.colorMode
      : (prefs.data?.colorMode ?? 'system');
  const accent = useAccentColor();
  const uiFont = useUiFont();
  const hdrEnabled = useHdrEnabled();
  const sidebarHeader = useSidebarHeaderMode();
  const [hoveredAccent, setHoveredAccent] = useState<AccentColor>();
  const [fontDraft, setFontDraft] = useState(uiFont);
  const [fontError, setFontError] = useState<string>();
  const swatchRefs = useRef<Partial<Record<AccentColor, HTMLButtonElement | null>>>({});

  const moveAccent = (next: AccentColor) => {
    setAccentColor(next);
    swatchRefs.current[next]?.focus();
  };

  const onAccentKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = accentColors.indexOf(accent);
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = accentColors[(index + 1) % accentColors.length];
      if (next) moveAccent(next);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = accentColors[(index - 1 + accentColors.length) % accentColors.length];
      if (next) moveAccent(next);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const first = accentColors[0];
      if (first) moveAccent(first);
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = accentColors[accentColors.length - 1];
      if (last) moveAccent(last);
    }
  };

  const trimmedDraft = fontDraft.trim();
  const fontDirty = trimmedDraft !== uiFont;

  const submitFont = (event: FormEvent) => {
    event.preventDefault();
    if (!fontDirty) return;
    if (!isValidCssFontFamily(trimmedDraft)) {
      setFontError('CSS font-family 语法无效');
      return;
    }
    setFontError(undefined);
    setUiFont(trimmedDraft);
    setFontDraft(trimmedDraft);
    toast(trimmedDraft ? '界面字体已更新' : '已恢复默认字体');
  };

  const resetFont = () => {
    setFontError(undefined);
    setUiFont('');
    setFontDraft('');
    toast('已恢复默认字体');
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-2xl border border-separator bg-surface p-5">
        <span id="color-mode-label" className="font-semibold text-sm">
          颜色模式
        </span>
        <ToggleButtonGroup
          aria-labelledby="color-mode-label"
          selectionMode="single"
          disallowEmptySelection
          fullWidth
          isDisabled={prefs.data === undefined}
          selectedKeys={[colorMode]}
          onSelectionChange={(keys) => {
            const [next] = keys;
            if (typeof next === 'string' && isColorMode(next) && next !== colorMode) {
              updatePrefs.mutate({ colorMode: next });
            }
          }}
          className="mt-4"
        >
          {colorModes.map((id, index) => {
            const Icon = colorModeIcons[id];
            return (
              <ToggleButton key={id} id={id}>
                {index > 0 && (
                  <ToggleButtonGroup.Separator
                    className={id === colorMode || colorModes[index - 1] === colorMode ? 'opacity-0' : undefined}
                  />
                )}
                <Icon aria-hidden="true" />
                {colorModeLabels[id]}
              </ToggleButton>
            );
          })}
        </ToggleButtonGroup>
      </div>

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <div className="flex items-baseline justify-between gap-4">
          <span id="accent-color-label" className="font-semibold text-sm">
            主题色
          </span>
          <span className="text-muted text-xs">{accentColorLabels[hoveredAccent ?? accent]}</span>
        </div>
        <div
          role="radiogroup"
          aria-labelledby="accent-color-label"
          onKeyDown={onAccentKeyDown}
          className="mt-4 flex flex-wrap items-center gap-3.5"
        >
          {accentColors.map((id) => {
            const selected = id === accent;
            return (
              <button
                key={id}
                ref={(element) => {
                  swatchRefs.current[id] = element;
                }}
                type="button"
                role="radio"
                data-accent={id}
                aria-checked={selected}
                aria-label={accentColorLabels[id]}
                tabIndex={selected ? 0 : -1}
                onClick={() => setAccentColor(id)}
                onMouseEnter={() => setHoveredAccent(id)}
                onMouseLeave={() => setHoveredAccent(undefined)}
                onFocus={() => setHoveredAccent(id)}
                onBlur={() => setHoveredAccent(undefined)}
                className={`size-7 shrink-0 cursor-pointer rounded-full bg-accent inset-ring inset-ring-foreground/10 outline-none transition-transform ${
                  selected
                    ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface'
                    : 'hover:scale-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface'
                }`}
              />
            );
          })}
        </div>
      </div>

      <form
        onSubmit={submitFont}
        className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5"
        noValidate
      >
        <TextField
          variant="secondary"
          value={fontDraft}
          onChange={(value) => {
            setFontDraft(value);
            if (fontError) setFontError(undefined);
          }}
          isInvalid={fontError !== undefined}
        >
          <Label className="font-semibold text-sm">界面字体</Label>
          <Input className="font-mono" placeholder='"PingFang SC", sans-serif' spellCheck={false} />
          <Description>使用 CSS font-family 语法，留空恢复系统默认</Description>
          <FieldError>{fontError}</FieldError>
        </TextField>
        <div className="flex justify-end gap-2 pt-1">
          {uiFont !== '' && (
            <Button variant="ghost" size="sm" onPress={resetFont}>
              恢复默认
            </Button>
          )}
          <Button type="submit" variant="primary" size="sm" isDisabled={!fontDirty}>
            应用
          </Button>
        </div>
      </form>

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <RadioGroup
          variant="secondary"
          value={sidebarHeader}
          onChange={(value) => {
            if (isSidebarHeaderMode(value)) setSidebarHeaderMode(value);
          }}
        >
          <Label className="font-semibold text-sm">窗口左上角展示</Label>
          {sidebarHeaderModes.map((id) => (
            <Radio key={id} value={id}>
              <Radio.Content>
                <Radio.Control>
                  <Radio.Indicator />
                </Radio.Control>
                <Label>{sidebarHeaderModeLabels[id]}</Label>
              </Radio.Content>
            </Radio>
          ))}
        </RadioGroup>
      </div>

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <Switch isSelected={hdrEnabled} onChange={setHdrEnabled} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">HDR 显示</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">允许高动态范围图片和视频以更高亮度显示</Description>
        </Switch>
      </div>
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
          <>
            <AppLogo size="md" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="font-semibold text-base">Cecilia</span>
              <span className="text-muted text-xs">
                {state.kind === 'offline' ? '连接已断开' : state.kind === 'logging-in' ? '正在登录…' : '未登录'}
              </span>
            </div>
          </>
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
              variant="secondary"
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
  const { name, version, platform, arch, electron, mock } = info.data;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-separator bg-surface px-6 py-7 text-center">
        <AppLogo size="xl" className="shadow-md" />
        <div className="flex flex-col items-center gap-1">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-xl">{name}</h3>
            {mock && (
              <Chip size="sm" variant="soft" color="warning">
                模拟账号
              </Chip>
            )}
          </div>
          <span className="selectable font-mono text-muted text-xs">v{version}</span>
          <p className="mt-1 text-muted text-sm">
            基于{' '}
            <a
              href={acidifyUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-sm text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              @acidify/core
            </a>{' '}
            的桌面 IM 客户端
          </p>
        </div>
      </div>

      <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface text-sm">
        {projectLinks.map(({ label, detail, href, icon: Icon }) => (
          <a
            key={href}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between gap-4 px-4 py-3 outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
          >
            <span className="flex shrink-0 items-center gap-2.5">
              <Icon className="size-4 text-muted" aria-hidden="true" />
              <span>{label}</span>
            </span>
            <span className="flex min-w-0 items-center gap-1 text-muted text-xs">
              <span className="truncate">{detail}</span>
              <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
            </span>
          </a>
        ))}
      </div>

      <dl className="divide-y divide-separator rounded-2xl border border-separator bg-surface px-4 text-sm">
        <InfoRow label="Electron 版本">
          <span className="font-mono">{electron}</span>
        </InfoRow>
        <InfoRow label="系统平台">
          <span>
            {platformLabel(platform)} ({arch})
          </span>
        </InfoRow>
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
      <header
        className={`app-drag flex h-14 shrink-0 items-center border-separator border-b pl-6 ${
          hasCustomWindowControls ? 'pr-[152px]' : 'pr-6'
        }`}
      >
        <h2 className="font-semibold text-base">{settingsSectionLabels[section]}</h2>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-lg px-6 py-6">
          {section === 'general' ? (
            <GeneralSection />
          ) : section === 'appearance' ? (
            <AppearanceSection />
          ) : section === 'toolbox' ? (
            <ToolboxSection />
          ) : section === 'account' ? (
            <AccountSection state={state} onLogout={onLogout} />
          ) : (
            <AboutSection />
          )}
        </div>
      </div>
    </section>
  );
}
