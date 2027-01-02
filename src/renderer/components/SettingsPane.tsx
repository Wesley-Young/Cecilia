import { chordLabel } from '@acidify/cecilia-core/model/keybinding';
import type { LoginState } from '@acidify/cecilia-core/model/login';
import type { Segment } from '@acidify/cecilia-core/model/segment';
import {
  Button,
  Chip,
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  ColorSwatch,
  Description,
  Dropdown,
  FieldError,
  Header,
  Input,
  Label,
  ListBox,
  parseColor,
  Radio,
  RadioGroup,
  Select,
  Separator,
  Slider,
  Spinner,
  Switch,
  TextArea,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Bug,
  ChevronRight,
  Ellipsis,
  FolderGit2,
  FolderOpen,
  LogOut,
  Monitor,
  Moon,
  Pipette,
  Plus,
  RotateCw,
  Sun,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  type FormEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import AccountList from '@/components/AccountList';
import AddAccountDialog from '@/components/AddAccountDialog';
import AppLogo from '@/components/AppLogo';
import BackendCard from '@/components/BackendCard';
import ChatHeaderButtonsEditor from '@/components/ChatHeaderButtonsEditor';
import ComposerButtonsEditor from '@/components/ComposerButtonsEditor';
import { ContextMenuItem } from '@/components/ContextMenu';
import KeybindingsSection from '@/components/KeybindingsSection';
import NetworkProxyCard from '@/components/NetworkProxyCard';
import PeerAvatar from '@/components/PeerAvatar';
import PluginConfigPane, { isPluginConfigurable } from '@/components/PluginConfigPane';
import { PluginIcon } from '@/components/PluginIcon';
import PluginsSection from '@/components/PluginsSection';
import { CopyButton } from '@/components/ProfileCard';
import RemoveAccountDialog from '@/components/RemoveAccountDialog';
import { ReplyQuote } from '@/components/SegmentView';
import SettingsForm from '@/components/SettingsForm';
import { type SettingsSection, settingsSectionLabels } from '@/components/SettingsNav';
import { buildNavModules } from '@/components/SidebarTabs';
import StorageSection from '@/components/StorageSection';
import TelemetryCard from '@/components/TelemetryCard';
import UpdateCard from '@/components/UpdateCard';
import { useNavViews, useSettingsPanels } from '@/lib/extensions/registry';
import { useKeybindings } from '@/lib/keybindings';
import { isMotionMode, motionModeLabels, motionModes } from '@/lib/media';
import {
  composerMessageFlowLabels,
  composerMessageFlows,
  hasCustomWindowControls,
  isComposerMessageFlow,
  isMac,
  isSidebarHeaderMode,
  maxPinnedNavModules,
  setComposerMessageFlow,
  setConfirmExternalLinks,
  setFocusComposerOnOpen,
  setMentionOnReply,
  setShowFriendRemarkInGroup,
  setShowMoreInNavBar,
  setSidebarHeaderMode,
  setTypeToFocusComposer,
  setUpToReeditEnabled,
  sidebarHeaderModeLabels,
  sidebarHeaderModes,
  togglePinnedNavModule,
  useComposerMessageFlow,
  useConfirmExternalLinks,
  useFocusComposerOnOpen,
  useMentionOnReply,
  usePinnedNavModules,
  useShowFriendRemarkInGroup,
  useShowMoreInNavBar,
  useSidebarHeaderMode,
  useTypeToFocusComposer,
  useUpToReeditEnabled,
} from '@/lib/preferences';
import { pickPreviewQuote, resolvePreviewQuote } from '@/lib/preview-quotes';
import { core, errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';
import {
  type AccentColor,
  type Appearance,
  accentColorLabels,
  accentPresets,
  type ColorMode,
  colorModeLabels,
  colorModes,
  customTheme,
  defaultMessageFontSize,
  defaultTheme,
  defaultZoom,
  fontStyleLabels,
  fontStyles,
  isColorMode,
  isFontStyle,
  isValidCssFontFamily,
  maxMessageFontSize,
  maxZoom,
  minMessageFontSize,
  minZoom,
  type ThemeSummary,
  tintedTheme,
  updateAppearance,
  useAppearance,
  useDarkMode,
  zoomStep,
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

function platformLabel(platform: string) {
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
  const sidebarHeader = useSidebarHeaderMode();
  const navViews = useNavViews();
  const navModules = buildNavModules(navViews);
  const pinnedNavModules = usePinnedNavModules();
  const showMoreInNavBar = useShowMoreInNavBar();
  const validModuleIds = navModules.map((module) => module.id);
  const activePinnedCount = pinnedNavModules.filter((id) => validModuleIds.includes(id)).length;
  const info = useQuery(shell.system.info.queryOptions());
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.prefs.get.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const traySelected = isMac ? (prefs.data?.showTrayIcon ?? true) : (prefs.data?.closeToTray ?? true);
  const supportsNotifications =
    info.data?.platform === 'darwin' || info.data?.platform === 'win32' || info.data?.platform === 'linux';
  const notifications = prefs.data?.notifications;
  const notificationsEnabled = notifications?.enabled ?? true;
  const showNotificationPreview = notifications?.showPreview ?? true;
  const notificationSound = notifications?.sound ?? false;

  return (
    <div className="flex flex-col gap-6">
      {supportsNotifications && (
        <div className="flex flex-col gap-5 rounded-2xl border border-separator bg-surface p-5">
          <Switch
            isSelected={notificationsEnabled}
            isDisabled={prefs.data === undefined || updatePrefs.isPending}
            onChange={(enabled) => updatePrefs.mutate({ notifications: { enabled } })}
            className="w-full"
          >
            <Switch.Content className="flex w-full items-center justify-between gap-4">
              <Label className="font-semibold text-sm">系统通知</Label>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
          {notificationsEnabled && (
            <>
              <Separator />
              <Switch
                isSelected={showNotificationPreview}
                isDisabled={prefs.data === undefined || updatePrefs.isPending}
                onChange={(showPreview) => updatePrefs.mutate({ notifications: { showPreview } })}
                className="w-full"
              >
                <Switch.Content className="flex w-full items-center justify-between gap-4">
                  <Label className="text-sm">显示消息内容</Label>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
                <Description className="ps-0">关闭后仅提示收到新消息</Description>
              </Switch>
              <Switch
                isSelected={notificationSound}
                isDisabled={prefs.data === undefined || updatePrefs.isPending}
                onChange={(sound) => updatePrefs.mutate({ notifications: { sound } })}
                className="w-full"
              >
                <Switch.Content className="flex w-full items-center justify-between gap-4">
                  <Label className="text-sm">通知提示音</Label>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            </>
          )}
        </div>
      )}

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
          <Description className="ps-0">{isMac ? '在菜单栏显示图标' : '保持后台在线'}</Description>
        </Switch>
      </div>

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

      {navModules.length > 0 && (
        <div className="flex flex-col gap-3.5 rounded-2xl border border-separator bg-surface p-5">
          <Switch isSelected={showMoreInNavBar} onChange={setShowMoreInNavBar} className="w-full">
            <Switch.Content className="flex w-full items-center justify-between gap-4">
              <Label className="font-semibold text-sm">在导航栏显示「更多」按钮</Label>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
          <Separator />
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold text-sm">导航栏固定项</span>
            <span className="text-muted text-xs">最多固定 {maxPinnedNavModules} 个到导航栏</span>
          </div>
          <div className="flex flex-col gap-3">
            {navModules.map((module) => {
              const pinned = pinnedNavModules.includes(module.id);
              const atLimit = !pinned && activePinnedCount >= maxPinnedNavModules;
              return (
                <Switch
                  key={module.id}
                  isSelected={pinned}
                  isDisabled={atLimit}
                  onChange={() => {
                    const result = togglePinnedNavModule(module.id, validModuleIds);
                    if (!result.ok) toast(`最多固定 ${maxPinnedNavModules} 个到导航栏`);
                  }}
                  className="w-full"
                >
                  <Switch.Content className="flex w-full items-center justify-between gap-4">
                    <Label className="flex items-center gap-2 font-medium text-sm">
                      <span className="inline-flex text-muted [&_svg]:size-4">{module.icon}</span>
                      {module.title}
                    </Label>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
              );
            })}
          </div>
        </div>
      )}

      <NetworkProxyCard />

      <TelemetryCard />

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <Switch
          isSelected={prefs.data?.developerMode ?? false}
          isDisabled={prefs.data === undefined || updatePrefs.isPending}
          onChange={(developerMode) => updatePrefs.mutate({ developerMode })}
          className="w-full"
        >
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">开发者模式</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">允许链接本地插件目录并在变更时自动热重载</Description>
        </Switch>
      </div>
    </div>
  );
}

function ChatSection() {
  const focusOnOpen = useFocusComposerOnOpen();
  const typeToFocus = useTypeToFocusComposer();
  const upToReedit = useUpToReeditEnabled();
  const mentionOnReply = useMentionOnReply();
  const showFriendRemarkInGroup = useShowFriendRemarkInGroup();
  const composerMessageFlow = useComposerMessageFlow();
  const confirmExternalLinks = useConfirmExternalLinks();
  const bindings = useKeybindings();
  const reeditChords = bindings['composer.reedit'].map((chord) => chordLabel(chord, isMac));
  const reeditDescription =
    reeditChords.length > 0
      ? `输入框为空时按 ${reeditChords.join(' / ')} 撤回上一条消息并重新编辑`
      : '需在「快捷键」中为「重新编辑上一条」设置按键';

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5 rounded-2xl border border-separator bg-surface p-5">
        <h3 className="font-semibold text-sm">输入交互</h3>
        <Switch isSelected={focusOnOpen} onChange={setFocusComposerOnOpen} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-medium text-sm">打开聊天时聚焦输入框</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
        <Switch isSelected={typeToFocus} onChange={setTypeToFocusComposer} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-medium text-sm">打字时自动聚焦输入框</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
        <Separator />
        <Switch isSelected={upToReedit} onChange={setUpToReeditEnabled} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-medium text-sm">消息快速撤回</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">{reeditDescription}</Description>
        </Switch>
        <Switch isSelected={mentionOnReply} onChange={setMentionOnReply} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-medium text-sm">引用消息时自动 @ 对方</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
      </div>

      <ComposerButtonsEditor />

      <ChatHeaderButtonsEditor />

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <span id="composer-message-flow-label" className="font-semibold text-sm">
          消息经过输入框
        </span>
        <ToggleButtonGroup
          aria-labelledby="composer-message-flow-label"
          selectionMode="single"
          disallowEmptySelection
          fullWidth
          selectedKeys={[composerMessageFlow]}
          onSelectionChange={(keys) => {
            const [next] = keys;
            if (typeof next === 'string' && isComposerMessageFlow(next) && next !== composerMessageFlow) {
              setComposerMessageFlow(next);
            }
          }}
          className="mt-4"
        >
          {composerMessageFlows.map((id, index) => (
            <ToggleButton key={id} id={id}>
              {index > 0 && (
                <ToggleButtonGroup.Separator
                  className={
                    id === composerMessageFlow || composerMessageFlows[index - 1] === composerMessageFlow
                      ? 'opacity-0'
                      : undefined
                  }
                />
              )}
              {composerMessageFlowLabels[id]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </div>

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <Switch isSelected={showFriendRemarkInGroup} onChange={setShowFriendRemarkInGroup} className="w-full">
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">群聊中显示好友备注</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">未设置群名片的好友显示备注，关闭后显示昵称</Description>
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
        </Switch>
      </div>
    </div>
  );
}

function SliderTrack() {
  // Position the midpoint over the thumb using the padding box, while painting through HeroUI's end borders.
  return (
    <Slider.Track
      style={({ state }) => ({
        borderColor: 'transparent',
        backgroundImage: 'linear-gradient(to right, var(--accent) 50%, var(--default) 50%)',
        backgroundSize: '200% 100%',
        backgroundPositionX: `${(1 - state.getThumbPercent(0)) * 100}%`,
        backgroundRepeat: 'no-repeat',
      })}
    >
      <Slider.Thumb />
    </Slider.Track>
  );
}

function AppearanceSection() {
  const [basePreviewQuote] = useState(pickPreviewQuote);
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.prefs.get.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const colorMode =
    updatePrefs.isPending && updatePrefs.variables?.colorMode
      ? updatePrefs.variables.colorMode
      : (prefs.data?.colorMode ?? 'system');
  const motionMode =
    updatePrefs.isPending && updatePrefs.variables?.motionMode
      ? updatePrefs.variables.motionMode
      : (prefs.data?.motionMode ?? 'system');
  const appearance = useAppearance();
  const systemAccent = useQuery(shell.system.accentColor.queryOptions()).data?.color ?? null;
  const accent = appearance?.accent ?? 'blue';
  const messageFontSize = appearance?.messageFontSize ?? defaultMessageFontSize;
  const previewQuote = resolvePreviewQuote(messageFontSize, basePreviewQuote);
  const previewReply: Extract<Segment, { type: 'reply' }> = {
    type: 'reply',
    seq: 1,
    senderUin: 0,
    senderName: previewQuote.senderName ?? 'Cecilia',
    time: 0,
    segments: [{ type: 'text', text: previewQuote.incoming }],
  };
  const themes = useQuery({ ...shell.system.themes.queryOptions(), staleTime: Number.POSITIVE_INFINITY }).data ?? [];
  const lightTheme = appearance?.lightTheme ?? defaultTheme;
  const darkTheme = appearance?.darkTheme ?? defaultTheme;
  const dark = useDarkMode();
  const uiFont = appearance?.uiFont ?? '';
  const fontStyle = appearance?.fontStyle ?? 'antialiased';
  // Zooming rescales the page under the pointer, so a drag only previews the value and releasing applies it.
  const [zoomDraft, setZoomDraft] = useState<number>();
  const savedZoom =
    updatePrefs.isPending && updatePrefs.variables?.zoom !== undefined
      ? updatePrefs.variables.zoom
      : (prefs.data?.zoom ?? defaultZoom);
  const zoom = zoomDraft ?? savedZoom;
  const commitZoom = (next: number) => {
    setZoomDraft(undefined);
    if (next !== savedZoom) updatePrefs.mutate({ zoom: next });
  };
  const [hoveredAccent, setHoveredAccent] = useState<AccentColor>();
  // Follows the saved font until the user starts typing.
  const [editedFont, setEditedFont] = useState<string>();
  const fontDraft = editedFont ?? uiFont;
  const [fontError, setFontError] = useState<string>();
  const save = (patch: Partial<Appearance>) =>
    updateAppearance(patch).catch((error) => {
      toast.danger(errorMessage(error));
      throw error;
    });
  const setAccentColor = (next: AccentColor) => {
    if (next !== accent) save({ accent: next }).catch(() => {});
  };
  const swatchRefs = useRef<Partial<Record<AccentColor, HTMLButtonElement | null>>>({});
  // The system swatch is offered only where the OS reports an accent color, or while it is still the saved choice.
  const accentColors: readonly AccentColor[] = [
    ...accentPresets,
    ...(systemAccent !== null || accent === 'system' ? (['system'] as const) : []),
    'custom',
  ];

  const moveAccent = (next: AccentColor) => {
    setAccentColor(next);
    swatchRefs.current[next]?.focus();
  };

  const onAccentKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Ignore key events bubbling through React's portal from the custom ColorPicker popover.
    if (!event.currentTarget.contains(event.target as Node)) return;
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
    save({ uiFont: trimmedDraft })
      .then(() => {
        setEditedFont(undefined);
      })
      .catch(() => {});
  };

  const resetFont = () => {
    setFontError(undefined);
    save({ uiFont: '' })
      .then(() => {
        setEditedFont(undefined);
      })
      .catch(() => {});
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col rounded-2xl border border-separator bg-surface p-5">
        <span id="color-mode-label" className="font-semibold text-sm">
          外观模式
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

        <Separator className="my-5" />

        <span id="motion-mode-label" className="font-semibold text-sm">
          动态效果
        </span>
        <ToggleButtonGroup
          aria-labelledby="motion-mode-label"
          selectionMode="single"
          disallowEmptySelection
          fullWidth
          isDisabled={prefs.data === undefined}
          selectedKeys={[motionMode]}
          onSelectionChange={(keys) => {
            const [next] = keys;
            if (typeof next === 'string' && isMotionMode(next) && next !== motionMode) {
              updatePrefs.mutate({ motionMode: next });
            }
          }}
          className="mt-4"
        >
          {motionModes.map((id, index) => (
            <ToggleButton key={id} id={id}>
              {index > 0 && (
                <ToggleButtonGroup.Separator
                  className={id === motionMode || motionModes[index - 1] === motionMode ? 'opacity-0' : undefined}
                />
              )}
              {motionModeLabels[id]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>

        <Separator className="my-5" />

        {colorMode === 'system' ? (
          <div className="flex flex-col gap-3.5">
            <span className="font-semibold text-sm">界面主题</span>
            <ThemeRow
              label="浅色"
              active={!dark}
              dark={false}
              value={lightTheme}
              themes={themes}
              customColor={appearance?.backgroundLight}
              isDisabled={appearance === undefined}
              onChange={(id) => save({ lightTheme: id }).catch(() => {})}
              onCustomColorChange={(hex) => save({ backgroundLight: hex }).catch(() => {})}
            />
            <ThemeRow
              label="深色"
              active={dark}
              dark
              value={darkTheme}
              themes={themes}
              customColor={appearance?.backgroundDark}
              isDisabled={appearance === undefined}
              onChange={(id) => save({ darkTheme: id }).catch(() => {})}
              onCustomColorChange={(hex) => save({ backgroundDark: hex }).catch(() => {})}
            />
          </div>
        ) : (
          <ThemeRow
            heading
            label="界面主题"
            dark={colorMode === 'dark'}
            value={colorMode === 'dark' ? darkTheme : lightTheme}
            themes={themes}
            customColor={colorMode === 'dark' ? appearance?.backgroundDark : appearance?.backgroundLight}
            isDisabled={appearance === undefined}
            onChange={(id) => save(colorMode === 'dark' ? { darkTheme: id } : { lightTheme: id }).catch(() => {})}
            onCustomColorChange={(hex) =>
              save(colorMode === 'dark' ? { backgroundDark: hex } : { backgroundLight: hex }).catch(() => {})
            }
          />
        )}

        <Separator className="my-5" />

        <div className="flex items-baseline justify-between gap-4">
          <span id="accent-color-label" className="font-semibold text-sm">
            强调色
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
            const swatchClass = `flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-accent text-accent-foreground inset-ring inset-ring-foreground/10 outline-none transition-[transform,box-shadow] ${
              selected
                ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface'
                : 'hover:scale-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface'
            }`;
            return (
              <Fragment key={id}>
                {/* The system and custom choices sit apart from the presets. */}
                {id === accentColors[accentPresets.length] && (
                  <span aria-hidden="true" className="h-5 w-px shrink-0 bg-separator" />
                )}
                {id === 'custom' ? (
                  <PickedColorPopover
                    value={appearance?.customAccent ?? '#7c5cff'}
                    onChange={(hex) => save({ accent: 'custom', customAccent: hex }).catch(() => {})}
                    placement="bottom start"
                  >
                    <ColorPicker.Trigger
                      ref={(element) => {
                        swatchRefs.current.custom = element;
                      }}
                      data-accent="custom"
                      aria-pressed={selected}
                      aria-label={accentColorLabels.custom}
                      excludeFromTabOrder={!selected}
                      isDisabled={appearance === undefined}
                      onPress={() => setAccentColor('custom')}
                      onHoverStart={() => setHoveredAccent('custom')}
                      onHoverEnd={() => setHoveredAccent(undefined)}
                      onFocus={() => setHoveredAccent('custom')}
                      onBlur={() => setHoveredAccent(undefined)}
                      className={swatchClass}
                    >
                      <Pipette aria-hidden="true" className="size-3.5" />
                    </ColorPicker.Trigger>
                  </PickedColorPopover>
                ) : (
                  <button
                    ref={(element) => {
                      swatchRefs.current[id] = element;
                    }}
                    type="button"
                    role="radio"
                    data-accent={id}
                    aria-checked={selected}
                    aria-label={accentColorLabels[id]}
                    title={accentColorLabels[id]}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setAccentColor(id)}
                    onMouseEnter={() => setHoveredAccent(id)}
                    onMouseLeave={() => setHoveredAccent(undefined)}
                    onFocus={() => setHoveredAccent(id)}
                    onBlur={() => setHoveredAccent(undefined)}
                    className={swatchClass}
                  >
                    {id === 'system' && <Monitor aria-hidden="true" className="size-3.5" />}
                  </button>
                )}
              </Fragment>
            );
          })}
        </div>
      </div>

      <div className="rounded-2xl border border-separator bg-surface px-5 pt-4 pb-5">
        <Slider
          value={zoom}
          minValue={minZoom}
          maxValue={maxZoom}
          step={zoomStep}
          isDisabled={prefs.data === undefined}
          onChange={(value) => {
            if (typeof value === 'number') setZoomDraft(value);
          }}
          onChangeEnd={(value) => {
            if (typeof value === 'number') commitZoom(value);
          }}
          className="w-full gap-3"
        >
          {/* Fixed to the button's height so showing or hiding "恢复默认" never shifts the track. */}
          <div className="col-span-full flex min-h-9 items-center justify-between gap-4 md:min-h-8">
            <Label className="font-semibold text-sm">界面缩放</Label>
            <div className="flex items-center gap-3">
              {zoom !== defaultZoom && (
                <Button variant="ghost" size="sm" onPress={() => commitZoom(defaultZoom)}>
                  恢复默认
                </Button>
              )}
              <Slider.Output className="text-muted text-xs tabular-nums">
                {({ state }) => `${state.values[0]}%`}
              </Slider.Output>
            </div>
          </div>
          <SliderTrack />
        </Slider>
      </div>

      <div className="overflow-hidden rounded-2xl border border-separator bg-surface">
        <div className="px-5 pt-4 pb-5">
          <Slider
            value={messageFontSize}
            minValue={minMessageFontSize}
            maxValue={maxMessageFontSize}
            step={1}
            onChange={(value) => {
              if (typeof value === 'number' && value !== messageFontSize)
                save({ messageFontSize: value }).catch(() => {});
            }}
            className="w-full gap-3"
          >
            {/* Fixed to the button's height so showing or hiding "恢复默认" never shifts the track. */}
            <div className="col-span-full flex min-h-9 items-center justify-between gap-4 md:min-h-8">
              <Label className="font-semibold text-sm">消息字号</Label>
              <div className="flex items-center gap-3">
                {messageFontSize !== defaultMessageFontSize && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onPress={() => save({ messageFontSize: defaultMessageFontSize }).catch(() => {})}
                  >
                    恢复默认
                  </Button>
                )}
                <Slider.Output className="text-muted text-xs tabular-nums">
                  {({ state }) => `${state.values[0]} px`}
                </Slider.Output>
              </div>
            </div>
            <SliderTrack />
          </Slider>
        </div>
        <div className="flex flex-col gap-3 border-separator border-t bg-background p-5">
          <div className="max-w-[82%] self-start rounded-(--bubble-radius) rounded-tl-(--bubble-tail-radius) bg-bubble-in px-(--bubble-pad-x) py-(--bubble-pad-y) text-bubble-in-foreground text-message leading-(--bubble-line) shadow-xs">
            {previewQuote.incoming}
          </div>
          <div className="min-w-[10em] max-w-[82%] self-end rounded-(--bubble-radius) rounded-tr-(--bubble-tail-radius) bg-bubble-out px-(--bubble-pad-x) py-(--bubble-pad-y) text-bubble-out-foreground text-message leading-(--bubble-line) shadow-xs">
            <ReplyQuote segment={previewReply} />
            {previewQuote.reply}
          </div>
          {previewQuote.followUp && (
            <div className="max-w-[82%] self-start rounded-(--bubble-radius) rounded-tl-(--bubble-tail-radius) bg-bubble-in px-(--bubble-pad-x) py-(--bubble-pad-y) text-bubble-in-foreground text-message leading-(--bubble-line) shadow-xs">
              {previewQuote.followUp}
            </div>
          )}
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
            setEditedFont(value);
            if (fontError) setFontError(undefined);
          }}
          isInvalid={fontError !== undefined}
        >
          <Label className="font-semibold text-sm">界面字体</Label>
          <Input className="font-mono" placeholder='"PingFang SC", sans-serif' spellCheck={false} />
          <Description>CSS font-family 语法，留空使用系统字体</Description>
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

      {isMac && (
        <div className="rounded-2xl border border-separator bg-surface p-5">
          <span id="font-style-label" className="font-semibold text-sm">
            字体风格
          </span>
          <ToggleButtonGroup
            aria-labelledby="font-style-label"
            selectionMode="single"
            disallowEmptySelection
            fullWidth
            isDisabled={appearance === undefined}
            selectedKeys={[fontStyle]}
            onSelectionChange={(keys) => {
              const [next] = keys;
              if (typeof next === 'string' && isFontStyle(next) && next !== fontStyle) {
                save({ fontStyle: next }).catch(() => {});
              }
            }}
            className="mt-4"
          >
            {fontStyles.map((id, index) => (
              <ToggleButton key={id} id={id}>
                {index > 0 && (
                  <ToggleButtonGroup.Separator
                    className={id === fontStyle || fontStyles[index - 1] === fontStyle ? 'opacity-0' : undefined}
                  />
                )}
                {fontStyleLabels[id]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </div>
      )}

      <div className="rounded-2xl border border-separator bg-surface p-5">
        <Switch
          isSelected={appearance?.hdr ?? false}
          isDisabled={appearance === undefined}
          onChange={(hdr) => save({ hdr }).catch(() => {})}
          className="w-full"
        >
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">HDR 显示</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
          <Description className="ps-0">图片和视频以更高亮度显示</Description>
        </Switch>
      </div>

      <CustomCssCard />
    </div>
  );
}

/** Picks the surface theme for one color mode: Cecilia's own surface modes or a built-in preset. */
function ThemeRow({
  label,
  heading = false,
  active = false,
  dark,
  value,
  themes,
  customColor,
  isDisabled,
  onChange,
  onCustomColorChange,
}: {
  label: string;
  heading?: boolean;
  active?: boolean;
  dark: boolean;
  value: string;
  themes: readonly ThemeSummary[];
  customColor: string | undefined;
  isDisabled: boolean;
  onChange: (id: string) => void;
  onCustomColorChange: (hex: string) => void;
}) {
  const labelId = useId();
  const mode = dark ? 'dark' : 'light';
  const accentVar = `var(--cecilia-${mode}-accent)`;
  const customBgVar = `var(--cecilia-${mode}-custom-bg)`;
  const ownChoices = [
    { id: defaultTheme, label: '默认', background: `var(--cecilia-${mode}-default-bg)`, accent: accentVar },
    { id: tintedTheme, label: '柔和染色', background: `var(--cecilia-${mode}-tinted-bg)`, accent: accentVar },
    { id: customTheme, label: '自定义底色', background: customBgVar, accent: accentVar },
  ];
  const presetChoices = themes.filter((theme) => theme.dark === dark);

  const renderItem = (theme: { id: string; label: string; background: string; accent: string }) => (
    <ListBox.Item key={theme.id} id={theme.id} textValue={theme.label}>
      {/* One element, so the trigger shows the selected theme the same way as its row here. */}
      <span className="flex min-w-0 items-center gap-2.5">
        {/* The theme's page with its accent on it; these are the theme's colors, not the page's. */}
        <span
          aria-hidden="true"
          className="flex size-5 shrink-0 items-center justify-center rounded-md inset-ring inset-ring-foreground/15"
          style={{ backgroundColor: theme.background }}
        >
          <span className="size-2 rounded-full" style={{ backgroundColor: theme.accent }} />
        </span>
        <span className="truncate">{theme.label}</span>
      </span>
    </ListBox.Item>
  );

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-2">
        <span id={labelId} className={heading ? 'font-semibold text-sm' : 'text-sm'}>
          {label}
        </span>
        {active && (
          <Chip size="sm" variant="soft" color="accent">
            当前
          </Chip>
        )}
      </div>
      <div className="flex w-64 shrink-0 items-center gap-2">
        <Select
          aria-labelledby={labelId}
          variant="secondary"
          selectedKey={value}
          isDisabled={isDisabled}
          onSelectionChange={(key) => {
            if (key !== null && key !== value) onChange(String(key));
          }}
          className="min-w-0 flex-1"
        >
          <Select.Trigger className="w-full">
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover className="app-no-drag">
            <ListBox>
              <ListBox.Section>
                <Header>Cecilia</Header>
                {ownChoices.map(renderItem)}
              </ListBox.Section>
              <Separator className="my-1" />
              <ListBox.Section>
                <Header>预设主题</Header>
                {presetChoices.map(renderItem)}
              </ListBox.Section>
            </ListBox>
          </Select.Popover>
        </Select>
        {value === customTheme && customColor && (
          <PickedColorPopover
            value={customColor}
            onChange={onCustomColorChange}
            placement="bottom end"
            note="明度与饱和度会自动适配以保证可读性"
          >
            <ColorPicker.Trigger
              aria-label={dark ? '调整深色自定义底色' : '调整浅色自定义底色'}
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-separator bg-default px-2.5 text-muted hover:bg-default-hover"
            >
              <span
                aria-hidden="true"
                className="size-4 rounded-md inset-ring inset-ring-foreground/15"
                style={{ backgroundColor: customBgVar }}
              />
              <Pipette aria-hidden="true" className="size-3.5" />
            </ColorPicker.Trigger>
          </PickedColorPopover>
        )}
      </div>
    </div>
  );
}

/**
 * Compact color picker popover (2D HSB area, hue slider, and hex field); the main process tunes any picked color for
 * contrast.
 */
function PickedColorPopover({
  value,
  onChange,
  placement = 'bottom start',
  note,
  children,
}: {
  value: string;
  onChange: (hex: string) => void;
  placement?: 'bottom start' | 'bottom end';
  note?: string;
  children: ReactNode;
}) {
  // Multiple HSB values map to the same hex (hue 0 and 360, or any hue at 0% saturation or 0% brightness).
  // Keep the editor's own HSB color while its hex still matches the stored value so thumbs do not snap.
  const [local, setLocal] = useState(() => parseColor(value).toFormat('hsb'));
  const color = local.toString('hex').toLowerCase() === value.toLowerCase() ? local : parseColor(value).toFormat('hsb');

  const updateColor = (next: typeof color) => {
    const hsb = next.toFormat('hsb');
    setLocal(hsb);
    const hex = hsb.toString('hex').toLowerCase();
    if (hex !== value.toLowerCase()) onChange(hex);
  };

  return (
    <ColorPicker value={color} onChange={updateColor}>
      {children}
      <ColorPicker.Popover placement={placement} className="app-no-drag w-60 p-3">
        <ColorArea colorSpace="hsb" xChannel="saturation" yChannel="brightness" className="max-w-none">
          <ColorArea.Thumb />
        </ColorArea>
        <ColorSlider colorSpace="hsb" channel="hue">
          <Label className="text-xs">色相</Label>
          <ColorSlider.Output className="text-muted text-xs tabular-nums" />
          <ColorSlider.Track>
            <ColorSlider.Thumb />
          </ColorSlider.Track>
        </ColorSlider>
        <ColorField className="flex-row items-center justify-between gap-3">
          <Label className="text-xs">颜色值</Label>
          <ColorField.Group variant="secondary" className="w-32">
            <ColorField.Prefix>
              <ColorSwatch size="xs" color={value} />
            </ColorField.Prefix>
            <ColorField.Input className="min-w-0 font-mono" />
          </ColorField.Group>
        </ColorField>
        {note && <p className="text-muted text-xs">{note}</p>}
      </ColorPicker.Popover>
    </ColorPicker>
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
      }
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const setEnabled = useMutation({
    ...shell.customCss.setEnabled.mutationOptions(),
    onSuccess: (next) => {
      syncState(next);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const confirmCss = useMutation({
    ...shell.customCss.confirm.mutationOptions(),
    onSuccess: (next) => {
      syncState(next);
      setDraft(undefined);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const revertCss = useMutation({
    ...shell.customCss.revert.mutationOptions(),
    onSuccess: (next) => {
      syncState(next);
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
        {state?.bypassed && <Description className="ps-0">本次启动已用 --no-custom-css 跳过</Description>}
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
        <Description>{isMac ? '出问题时按 ⌘⌥⇧0 停用' : '出问题时按 Ctrl+Alt+Shift+0 停用'}</Description>
      </TextField>

      {pending ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning-soft px-3.5 py-2.5 motion-safe:animate-bar-enter">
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
  const retryLogin = useMutation({
    ...core.login.reconnect.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const reconnecting = state.kind === 'offline' || (state.kind === 'logging-in' && state.withSession);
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
            {reconnecting && (
              <Tooltip delay={300}>
                <Tooltip.Trigger className="inline-flex shrink-0">
                  <Button size="sm" variant="ghost" isIconOnly aria-label="重连" onPress={() => retryLogin.mutate()}>
                    <RotateCw className="size-3.5" aria-hidden="true" />
                  </Button>
                </Tooltip.Trigger>
                <Tooltip.Content placement="top" className="text-xs">
                  重连
                </Tooltip.Content>
              </Tooltip>
            )}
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
        <p className="px-1 text-muted text-sm">模拟账号无需配置。</p>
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
                key={`${settings.data.uin ?? ''}:${settings.data.signUrl}:${settings.data.hasSignToken}:${settings.data.appInfo}:${settings.data.customAppInfo?.platform ?? ''}:${settings.data.customAppInfo?.version ?? ''}:${settings.data.customAppInfo?.subAppId ?? ''}`}
                settings={settings.data}
                variant="secondary"
                actionSize="sm"
                autoFocus={false}
                showUin={false}
                onSaved={() => toast('账号设置已保存')}
              />
            )}
          </div>

          <BackendCard />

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
        <AppLogo size="xl" trackPointer className="shadow-md" />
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
          <p className="mt-1.5 text-foreground text-sm">Your favorite desktop IM, optimized.</p>
          <p className="text-muted text-xs">
            基于{' '}
            <a
              href={acidifyUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-sm text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              @acidify/core
            </a>{' '}
            构建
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
  pluginId?: string;
  state: LoginState;
  onBackToPlugins: () => void;
  onLogout: () => void;
}

export default function SettingsPane({ section, pluginId, state, onBackToPlugins, onLogout }: Props) {
  const extensionsQuery = useQuery(shell.extensions.state.queryOptions());
  const settingsPanels = useSettingsPanels();

  const targetPlugin =
    section === 'plugins' && pluginId
      ? extensionsQuery.data?.items.find((item) => item.manifest.source === 'external' && item.manifest.id === pluginId)
      : undefined;
  const activePluginPanel = targetPlugin ? settingsPanels.get(targetPlugin.manifest.id) : undefined;
  const activePlugin = targetPlugin && isPluginConfigurable(targetPlugin, settingsPanels) ? targetPlugin : undefined;
  const reloadingPlugin =
    !activePlugin && targetPlugin && targetPlugin.enabled && targetPlugin.status === 'active'
      ? targetPlugin
      : undefined;
  const displayedPlugin = activePlugin ?? reloadingPlugin;

  useEffect(() => {
    if (section !== 'plugins' || !pluginId || !extensionsQuery.data || activePlugin) return;
    // Leave immediately if the plugin is gone, disabled, or errored; give active plugins a short grace window for dev hot-reload.
    if (!reloadingPlugin) {
      onBackToPlugins();
      return;
    }
    const timer = window.setTimeout(onBackToPlugins, 350);
    return () => window.clearTimeout(timer);
  }, [activePlugin, extensionsQuery.data, onBackToPlugins, pluginId, reloadingPlugin, section]);

  const contentMaxWidth = section === 'shortcuts' ? 'max-w-3xl' : displayedPlugin ? 'max-w-2xl' : 'max-w-lg';

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <header
        className={`app-drag flex h-14 shrink-0 items-center border-separator border-b pl-6 ${
          hasCustomWindowControls ? 'pr-[152px]' : 'pr-6'
        }`}
      >
        {displayedPlugin ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={onBackToPlugins}
              className="app-no-drag -ml-1.5 shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 font-medium text-muted text-sm outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
            >
              {settingsSectionLabels.plugins}
            </button>
            <ChevronRight className="size-3.5 shrink-0 text-muted/70" aria-hidden="true" />
            <PluginIcon manifest={displayedPlugin.manifest} className="size-4 text-muted" />
            <h2 className="min-w-0 truncate font-semibold text-base">{displayedPlugin.manifest.name}</h2>
            <span className="shrink-0 font-mono text-muted text-xs">v{displayedPlugin.manifest.version}</span>
          </div>
        ) : (
          <h2 className="font-semibold text-base">{settingsSectionLabels[section]}</h2>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Rows of several keys and external plugin pages need more room than standard settings forms. */}
        <div
          key={displayedPlugin ? `plugin:${displayedPlugin.manifest.id}` : section}
          className={`mx-auto w-full px-6 py-6 motion-safe:animate-view-enter ${contentMaxWidth}`}
        >
          {section === 'general' ? (
            <GeneralSection />
          ) : section === 'chat' ? (
            <ChatSection />
          ) : section === 'appearance' ? (
            <AppearanceSection />
          ) : section === 'shortcuts' ? (
            <KeybindingsSection />
          ) : section === 'plugins' ? (
            activePlugin ? (
              <PluginConfigPane item={activePlugin} customPanel={activePluginPanel} />
            ) : reloadingPlugin ? (
              <div className="flex items-center justify-center py-12">
                <Spinner />
              </div>
            ) : (
              <PluginsSection />
            )
          ) : section === 'storage' ? (
            <StorageSection />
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
