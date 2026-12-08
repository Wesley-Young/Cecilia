import {
  Button,
  Chip,
  Description,
  Dropdown,
  FieldError,
  Input,
  Label,
  Radio,
  RadioGroup,
  Spinner,
  Switch,
  TextArea,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Bug,
  Download,
  Ellipsis,
  FolderGit2,
  FolderOpen,
  LogOut,
  Monitor,
  Moon,
  Plus,
  RotateCw,
  Sun,
  Tag,
  Trash2,
} from 'lucide-react';
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import type { LoginState } from '#core/model/login.ts';
import AccountList from '@/components/AccountList';
import AddAccountDialog from '@/components/AddAccountDialog';
import AppLogo from '@/components/AppLogo';
import BackendCard from '@/components/BackendCard';
import { ContextMenuItem } from '@/components/ContextMenu';
import PeerAvatar from '@/components/PeerAvatar';
import { CopyButton } from '@/components/ProfileCard';
import RemoveAccountDialog from '@/components/RemoveAccountDialog';
import SettingsForm from '@/components/SettingsForm';
import { type SettingsSection, settingsSectionLabels } from '@/components/SettingsNav';
import ToolboxSection from '@/components/ToolboxSection';
import { fileSize } from '@/lib/format';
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
import { core, errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';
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

type UpdateState = ShellOutputs['updater']['state'];
type ProxyMode = ShellOutputs['prefs']['get']['proxyMode'];

const proxyModes: readonly ProxyMode[] = ['system', 'direct', 'custom'];
const proxyModeLabels = {
  system: '跟随系统',
  direct: '直连',
  custom: '自定义',
} satisfies Record<ProxyMode, string>;

const allowedProxyProtocols = new Set(['http:', 'https:', 'socks4:', 'socks5:']);

function isProxyMode(value: string): value is ProxyMode {
  return value === 'system' || value === 'direct' || value === 'custom';
}

function isValidProxyUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (!allowedProxyProtocols.has(parsed.protocol)) return false;
  if (!parsed.hostname || parsed.username || parsed.password) return false;
  return (!parsed.pathname || parsed.pathname === '/') && !parsed.search && !parsed.hash;
}

function NetworkProxyCard() {
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const [editingCustom, setEditingCustom] = useState(false);
  const [proxyDraft, setProxyDraft] = useState<string>();
  const [proxyError, setProxyError] = useState<string>();
  const proxyInputRef = useRef<HTMLInputElement | null>(null);
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.prefs.get.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const savedMode: ProxyMode =
    updatePrefs.isPending && updatePrefs.variables?.proxyMode
      ? updatePrefs.variables.proxyMode
      : (prefs.data?.proxyMode ?? 'system');
  const savedUrl = prefs.data?.proxyUrl ?? '';
  const selectedMode: ProxyMode = editingCustom ? 'custom' : savedMode;
  const currentDraft = proxyDraft ?? savedUrl;
  const trimmedDraft = currentDraft.trim();
  const dirty = savedMode !== 'custom' || trimmedDraft !== savedUrl;

  const selectMode = (next: ProxyMode) => {
    setProxyError(undefined);
    if (next === 'custom') {
      if (savedUrl) {
        setEditingCustom(false);
        if (savedMode !== 'custom') updatePrefs.mutate({ proxyMode: 'custom' });
      } else {
        setEditingCustom(true);
        requestAnimationFrame(() => proxyInputRef.current?.focus());
      }
      return;
    }
    setEditingCustom(false);
    setProxyDraft(undefined);
    if (savedMode !== next) updatePrefs.mutate({ proxyMode: next });
  };

  const submitProxy = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    if (!isValidProxyUrl(trimmedDraft)) {
      setProxyError('请输入有效的 http://、https://、socks4:// 或 socks5:// 代理地址');
      return;
    }
    setProxyError(undefined);
    updatePrefs.mutate(
      { proxyMode: 'custom', proxyUrl: trimmedDraft },
      {
        onSuccess: (next) => {
          queryClient.setQueryData(shell.prefs.get.queryKey(), next);
          setEditingCustom(false);
          setProxyDraft(undefined);
          toast('网络代理已保存');
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5">
      <div className="flex flex-col gap-1">
        <span id="network-proxy-label" className="font-semibold text-sm">
          网络代理
        </span>
        <span className="text-muted text-xs">用于软件更新、签名服务与 GitHub 链接预览</span>
      </div>
      <ToggleButtonGroup
        aria-labelledby="network-proxy-label"
        selectionMode="single"
        disallowEmptySelection
        fullWidth
        isDisabled={prefs.data === undefined || updatePrefs.isPending}
        selectedKeys={[selectedMode]}
        onSelectionChange={(keys) => {
          const [next] = keys;
          if (typeof next === 'string' && isProxyMode(next) && next !== selectedMode) {
            selectMode(next);
          }
        }}
        className="mt-1"
      >
        {proxyModes.map((id, index) => (
          <ToggleButton key={id} id={id}>
            {index > 0 && (
              <ToggleButtonGroup.Separator
                className={id === selectedMode || proxyModes[index - 1] === selectedMode ? 'opacity-0' : undefined}
              />
            )}
            {proxyModeLabels[id]}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>

      {selectedMode === 'custom' && (
        <form onSubmit={submitProxy} className="flex flex-col gap-2.5 pt-1" noValidate>
          <TextField
            variant="secondary"
            value={currentDraft}
            onChange={(value) => {
              setProxyDraft(value);
              if (proxyError) setProxyError(undefined);
            }}
            isDisabled={updatePrefs.isPending}
            isInvalid={proxyError !== undefined}
          >
            <Input
              ref={proxyInputRef}
              aria-label="自定义代理地址"
              className="font-mono"
              placeholder="http://127.0.0.1:7890"
              spellCheck={false}
            />
            <Description>支持 http://、https://、socks4://、socks5://，本地地址自动直连</Description>
            <FieldError>{proxyError}</FieldError>
          </TextField>
          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              isDisabled={!dirty || !trimmedDraft}
              isPending={updatePrefs.isPending}
            >
              应用
            </Button>
          </div>
        </form>
      )}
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

      <BackendCard />

      <NetworkProxyCard />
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

      <CustomCssCard />
    </div>
  );
}

const customCssPlaceholder = 'body {\n  font-optical-sizing: none;\n}';

function CustomCssCard() {
  const customCss = useQuery(shell.customCss.state.queryOptions());
  const state = customCss.data;
  const [draft, setDraft] = useState<string>();
  const [now, setNow] = useState(() => Date.now());

  const syncState = (next: ShellOutputs['customCss']['state']) => {
    queryClient.setQueryData(shell.customCss.state.queryKey(), next);
  };

  const applyCss = useMutation({
    ...shell.customCss.apply.mutationOptions(),
    onSuccess: (next) => {
      syncState(next);
      if (next.pendingRevertAt === null) {
        setDraft(undefined);
        toast(next.css.trim() === '' ? '已清空自定义 CSS' : '自定义 CSS 已更新');
      }
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const setEnabled = useMutation({
    ...shell.customCss.setEnabled.mutationOptions(),
    onSuccess: (next) => {
      syncState(next);
      if (!next.enabled) toast('已停用自定义 CSS');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const confirmCss = useMutation({
    ...shell.customCss.confirm.mutationOptions(),
    onSuccess: (next) => {
      syncState(next);
      setDraft(undefined);
      toast('自定义 CSS 已保存');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const revertCss = useMutation({
    ...shell.customCss.revert.mutationOptions(),
    onSuccess: (next) => {
      syncState(next);
      toast('已撤销自定义 CSS 更改');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const revealFile = useMutation({
    ...shell.customCss.revealFile.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const pendingRevertAt = state?.pendingRevertAt ?? null;
  useEffect(() => {
    if (pendingRevertAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [pendingRevertAt]);

  const savedCss = state?.css ?? '';
  const currentDraft = draft ?? savedCss;
  const normalizedDraft = currentDraft.replace(/\r\n?/g, '\n');
  const enabled = state?.enabled ?? false;
  const pending = pendingRevertAt !== null;
  const busy = applyCss.isPending || setEnabled.isPending || confirmCss.isPending || revertCss.isPending;
  const dirty = normalizedDraft !== savedCss || (normalizedDraft.trim() !== '' && !enabled);
  const remainingSeconds = pendingRevertAt !== null ? Math.max(1, Math.ceil((pendingRevertAt - now) / 1000)) : 0;

  const submitCss = (event?: FormEvent) => {
    event?.preventDefault();
    if (state === undefined || busy || (!dirty && !pending)) return;
    applyCss.mutate({ css: currentDraft });
  };

  return (
    <form
      onSubmit={submitCss}
      className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5"
      noValidate
    >
      <Switch
        isSelected={enabled}
        isDisabled={state === undefined || busy}
        onChange={(checked) => setEnabled.mutate({ enabled: checked })}
        className="w-full"
      >
        <Switch.Content className="flex w-full items-center justify-between gap-4">
          <Label className="font-semibold text-sm">自定义 CSS</Label>
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
        {state?.bypassed && <Description className="ps-0">本次启动已通过 --no-custom-css 临时跳过</Description>}
      </Switch>

      <TextField variant="secondary" value={currentDraft} onChange={setDraft} isDisabled={state === undefined || busy}>
        <TextArea
          aria-label="自定义 CSS"
          rows={5}
          placeholder={customCssPlaceholder}
          spellCheck={false}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              submitCss();
            }
          }}
          className="min-h-28 resize-y font-mono text-xs leading-relaxed"
        />
        <Description>
          {isMac
            ? '样式异常时可按 ⌘⌥⇧0、从菜单栏图标停用，或使用 --no-custom-css 启动'
            : '样式异常时可按 Ctrl+Alt+Shift+0、从托盘菜单停用，或使用 --no-custom-css 启动'}
        </Description>
      </TextField>

      {pending ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning-soft px-3.5 py-2.5">
          <span className="text-xs tabular-nums">已预览新样式，{remainingSeconds} 秒后自动撤销（Esc 立即撤销）</span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => revertCss.mutate()}>
              撤销
            </Button>
            <Button
              variant="primary"
              size="sm"
              isDisabled={busy}
              isPending={confirmCss.isPending}
              onPress={() => confirmCss.mutate()}
            >
              保留样式
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            variant="ghost"
            size="sm"
            isDisabled={state === undefined || revealFile.isPending}
            onPress={() => revealFile.mutate()}
          >
            <FolderOpen aria-hidden="true" className="size-3.5" />
            打开文件位置
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            isDisabled={state === undefined || busy || !dirty}
            isPending={applyCss.isPending}
          >
            应用
          </Button>
        </div>
      )}
    </form>
  );
}

type AccountProfile = ShellOutputs['accounts']['state']['profiles'][number];

function AccountSection({ state, onLogout }: { state: LoginState; onLogout: () => void }) {
  const info = useQuery(shell.system.info.queryOptions());
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const configurable = info.data !== undefined && !info.data.mock;
  const settings = useQuery({ ...core.settings.get.queryOptions(), enabled: configurable });
  const [adding, setAdding] = useState(false);
  const [removingActive, setRemovingActive] = useState<AccountProfile | null>(null);
  const self = state.kind === 'online' ? state.self : undefined;
  const profiles = accounts.data?.profiles ?? [];
  const activeId = accounts.data?.activeId ?? null;
  const activeProfile = profiles.find((profile) => profile.id === activeId);
  const otherProfiles = profiles.filter((profile) => profile.id !== activeId);
  const currentAccount = self
    ? { uin: self.uin, nickname: self.nickname }
    : activeProfile
      ? { uin: activeProfile.uin, nickname: activeProfile.nickname }
      : undefined;
  const connectionStatus =
    state.kind === 'offline'
      ? '连接已断开'
      : state.kind === 'logging-in'
        ? '正在登录…'
        : state.kind === 'online'
          ? undefined
          : '未登录';

  return (
    <div className="flex flex-col gap-6">
      <div className="overflow-hidden rounded-2xl border border-separator bg-surface">
        <div className="flex items-center gap-3.5 p-5">
          {currentAccount ? (
            <>
              <PeerAvatar
                peer={{ scene: 'friend', uin: currentAccount.uin }}
                name={currentAccount.nickname || String(currentAccount.uin)}
                size="lg"
                previewable
              />
              <div className="flex min-w-0 flex-1 flex-col">
                {currentAccount.nickname ? (
                  <>
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="selectable truncate font-semibold text-base">{currentAccount.nickname}</span>
                      {connectionStatus && (
                        <Chip
                          size="sm"
                          variant="soft"
                          color={state.kind === 'offline' ? 'warning' : 'default'}
                          className="h-5 shrink-0 px-2 text-[11px]"
                        >
                          {connectionStatus}
                        </Chip>
                      )}
                    </div>
                    <span className="flex min-w-0 items-center gap-0.5 text-muted text-xs">
                      <span className="selectable shrink-0 font-mono">{currentAccount.uin}</span>
                      <CopyButton text={String(currentAccount.uin)} label="复制 QQ 号" />
                    </span>
                  </>
                ) : (
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex min-w-0 items-center gap-0.5">
                      <span className="selectable truncate font-mono font-semibold text-base">
                        {currentAccount.uin}
                      </span>
                      <CopyButton text={String(currentAccount.uin)} label="复制 QQ 号" />
                    </span>
                    {connectionStatus && (
                      <Chip
                        size="sm"
                        variant="soft"
                        color={state.kind === 'offline' ? 'warning' : 'default'}
                        className="h-5 shrink-0 px-2 text-[11px]"
                      >
                        {connectionStatus}
                      </Chip>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <AppLogo size="md" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold text-base">Cecilia</span>
                <span className="text-muted text-xs">{connectionStatus ?? '未登录'}</span>
              </div>
            </>
          )}
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="danger-soft"
              size="sm"
              isDisabled={state.kind !== 'online' && state.kind !== 'offline' && state.kind !== 'logging-in'}
              onPress={onLogout}
              className="shrink-0"
            >
              <LogOut className="size-3.5" aria-hidden="true" />
              退出登录
            </Button>
            {configurable && activeProfile && (
              <Dropdown>
                <Button size="sm" variant="ghost" isIconOnly aria-label="更多账号操作">
                  <Ellipsis className="size-4 text-muted" aria-hidden="true" />
                </Button>
                <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag min-w-32 rounded-xl">
                  <Dropdown.Menu
                    aria-label="当前账号操作"
                    className="gap-0.5"
                    onAction={(key) => {
                      if (key === 'remove') setRemovingActive(activeProfile);
                    }}
                  >
                    <ContextMenuItem
                      id="remove"
                      variant="danger"
                      icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                      label="删除账号"
                    />
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
            )}
          </div>
        </div>

        {configurable && (
          <div
            className={`flex flex-col gap-3 border-separator border-t px-5 ${
              otherProfiles.length > 0 ? 'py-4' : 'py-3'
            }`}
          >
            <div className="flex items-center justify-between gap-4">
              <h3 className="font-medium text-muted text-xs">其他账号</h3>
              <Button
                size="sm"
                variant="ghost"
                isDisabled={!settings.data}
                onPress={() => setAdding(true)}
                className="shrink-0"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                添加
              </Button>
            </div>
            {otherProfiles.length > 0 && <AccountList profiles={otherProfiles} activeId={activeId} />}
          </div>
        )}
      </div>

      {info.data?.mock ? (
        <p className="px-1 text-muted text-sm">当前为模拟账号，无需配置登录参数。</p>
      ) : configurable ? (
        <>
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
                actionSize="sm"
                autoFocus={false}
                showUin={false}
                onSaved={() => toast('账号设置已保存')}
              />
            )}
          </div>

          {settings.data && (
            <AddAccountDialog
              isOpen={adding}
              settings={settings.data}
              sourceProfileId={activeId}
              onClose={() => setAdding(false)}
            />
          )}
          <RemoveAccountDialog profile={removingActive} onClose={() => setRemovingActive(null)} />
        </>
      ) : null}
    </div>
  );
}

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

function UpdateCard() {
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
  const download = useMutation({
    ...shell.updater.download.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const installAndRestart = useMutation({
    ...shell.updater.installAndRestart.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const state = update.data;
  const busy = check.isPending || download.isPending || installAndRestart.isPending;

  const retryError = (stage: 'check' | 'download' | 'apply') => {
    if (stage === 'download') download.mutate();
    else if (stage === 'apply') installAndRestart.mutate();
    else check.mutate();
  };

  const statusText = (() => {
    if (!state) return '正在获取状态…';
    switch (state.kind) {
      case 'unsupported':
        return state.reason === 'dev' ? '开发模式不支持自动更新' : '当前构建未通过安装器安装，不支持自动更新';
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
            {updateStatusLabels.downloading} <span className="font-mono text-foreground">v{state.version}</span>
          </>
        );
      case 'ready':
        return (
          <>
            <span className="font-mono text-foreground">v{state.version}</span> 已下载，重启后完成更新
          </>
        );
      case 'error':
        return state.message;
    }
  })();

  const channelLocked = state?.kind === 'downloading' || state?.kind === 'ready';

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-separator bg-surface p-5">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h4 className="font-semibold text-sm">软件更新</h4>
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
          <span className="shrink-0 font-mono text-muted text-xs tabular-nums">{state.progress}%</span>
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
            <Description className="ps-0">检查更新时包含尚未正式发布的预发布版本</Description>
          </Switch>
        </div>
      )}
    </div>
  );
}

function AboutSection() {
  const info = useQuery(shell.system.info.queryOptions());
  const backend = useQuery(shell.backend.state.queryOptions());
  if (info.isPending) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }
  if (info.isError) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-danger text-sm">{errorMessage(info.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void info.refetch()} isPending={info.isFetching}>
          重试
        </Button>
      </div>
    );
  }
  const { name, version, platform, arch, electron, mock } = info.data;

  return (
    <div className="flex flex-col gap-6">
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

      <UpdateCard />

      <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface text-sm">
        {projectLinks.map(({ label, detail, href, icon: Icon }) => (
          <a
            key={href}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between gap-4 px-5 py-3 outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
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

      <dl className="rounded-2xl border border-separator bg-surface px-5 py-1 text-sm">
        <InfoRow label="运行模式">
          <span>{backend.data?.mode === 'remote' ? '远程服务 (HTTP/2)' : '本机'}</span>
        </InfoRow>
        {backend.data?.mode === 'remote' && backend.data.serverVersion && (
          <InfoRow label="远端服务版本">
            <span className="font-mono">v{backend.data.serverVersion}</span>
          </InfoRow>
        )}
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
