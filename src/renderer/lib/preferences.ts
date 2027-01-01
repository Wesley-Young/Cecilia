import type { ComposerToolbarSide } from '@acidify/cecilia-plugin-sdk/renderer';
import { useQuery } from '@tanstack/react-query';

import { queryClient, type ShellInputs, type ShellOutputs, shell, shellClient } from '@/lib/rpc';

/** Whether the window is running on macOS, where Command replaces Control in shortcuts. */
export const isMac = navigator.userAgent.includes('Macintosh');

/** Whether the window renders custom top-right caption buttons instead of native macOS traffic lights. */
export const hasCustomWindowControls = !isMac;

type ShellPrefsOutput = ShellOutputs['prefs']['get'];
type UiPrefs = ShellPrefsOutput['ui'];
type UiPrefsPatch = NonNullable<ShellInputs['prefs']['update']['ui']>;

/** What the top-left sidebar header displays while online: the signed-in account or the Cecilia logo. */
export type SidebarHeaderMode = UiPrefs['sidebarHeader'];

export const sidebarHeaderModes: readonly SidebarHeaderMode[] = ['account', 'brand'];

export const sidebarHeaderModeLabels = {
  account: '账号与 QQ 号',
  brand: 'Cecilia Logo',
} satisfies Record<SidebarHeaderMode, string>;

export function isSidebarHeaderMode(value: string): value is SidebarHeaderMode {
  return value === 'account' || value === 'brand';
}

/** Whether scrolled messages pass beneath the floating composer or disappear inside its top edge. */
export type ComposerMessageFlow = UiPrefs['composerMessageFlow'];

export const composerMessageFlows: readonly ComposerMessageFlow[] = ['passthrough', 'clip'];

export const composerMessageFlowLabels = {
  passthrough: '穿过输入框',
  clip: '消失在输入框中',
} satisfies Record<ComposerMessageFlow, string>;

export function isComposerMessageFlow(value: string): value is ComposerMessageFlow {
  return value === 'passthrough' || value === 'clip';
}

/** Movable tool button ID (built-in or extension-contributed) arranged on either side of the composer toolbar or hidden. */
export type ComposerToolButton = string;

/** Individual action button ID in the composer bottom toolbar (any tool button ID or `'send'`). */
export type ComposerButton = ComposerToolButton | 'send';

export type { ComposerToolbarSide };

export interface ComposerToolbarButtonDescriptor {
  readonly id: string;
  readonly defaultSide: ComposerToolbarSide;
}

/** Ordered layout of the composer bottom toolbar; when shown, the send button is always pinned to the far right. */
export interface ComposerToolbarLayout {
  left: readonly ComposerToolButton[];
  right: readonly ComposerToolButton[];
  /** Explicitly hidden tool button IDs so newly installed extensions still appear on their default side. */
  hidden: readonly ComposerToolButton[];
  showSend: boolean;
}

export const defaultComposerToolbarLayout: ComposerToolbarLayout = {
  left: ['file', 'voice'],
  right: ['face', 'superFace', 'customFace'],
  hidden: [],
  showSend: true,
};

/** Configurable action key (`<extensionId>:<slotId>`) in the chat header action bar. */
export type ChatHeaderActionKey = string;

/** Ordered layout of configurable buttons in the chat header action bar (excluding the always-shown group members button). */
export interface ChatHeaderButtonsLayout {
  visible: readonly ChatHeaderActionKey[];
  /** Explicitly hidden action keys so newly installed extensions still appear in the header by default. */
  hidden: readonly ChatHeaderActionKey[];
}

export const defaultChatHeaderButtonsLayout: ChatHeaderButtonsLayout = {
  visible: [],
  hidden: [],
};

export const maxPinnedNavModules = 2;

const qzoneNavModuleId = 'ext:cecilia.qzone:qzone';

const defaultUiPrefs: UiPrefs = {
  sidebarHeader: 'account',
  composerMessageFlow: 'passthrough',
  confirmExternalLinks: true,
  focusComposerOnOpen: true,
  typeToFocusComposer: true,
  assistantPinned: false,
  memberPanelOpen: true,
  upToReedit: false,
  mentionOnReply: false,
  showFriendRemarkInGroup: true,
  composerButtons: {
    left: [...defaultComposerToolbarLayout.left],
    right: [...defaultComposerToolbarLayout.right],
    hidden: [...defaultComposerToolbarLayout.hidden],
    showSend: defaultComposerToolbarLayout.showSend,
  },
  chatHeaderButtons: {
    visible: [...defaultChatHeaderButtonsLayout.visible],
    hidden: [...defaultChatHeaderButtonsLayout.hidden],
  },
  pinnedNavModules: [qzoneNavModuleId],
  showMoreInNavBar: true,
};

const prefsKey = shell.prefs.get.queryKey();

function getUiPrefs() {
  return queryClient.getQueryData(prefsKey)?.ui ?? defaultUiPrefs;
}

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

let pendingPatch: UiPrefsPatch | null = null;
let waiters: Waiter[] = [];
let saving = false;

/**
 * Optimistically applies a UI preference patch and persists it to `shell-prefs.json` via the main process. Rapid
 * updates while a save is in flight are coalesced so only the latest state is written.
 */
function updateUiPrefs(patch: UiPrefsPatch) {
  queryClient.setQueryData(prefsKey, (prev) => (prev ? { ...prev, ui: { ...prev.ui, ...patch } } : prev));
  pendingPatch = { ...pendingPatch, ...patch };
  const done = new Promise<void>((resolve, reject) => waiters.push({ resolve, reject }));
  if (!saving) void saveUiPrefs();
  return done;
}

function saveUiPrefsFireAndForget(patch: UiPrefsPatch) {
  updateUiPrefs(patch).catch(() => {
    // Reverted by query invalidation inside `saveUiPrefs`.
  });
}

async function saveUiPrefs() {
  saving = true;
  while (pendingPatch) {
    const patch = pendingPatch;
    const batch = waiters;
    pendingPatch = null;
    waiters = [];
    try {
      const next = await shellClient.prefs.update.mutate({ ui: patch });
      // A newer change already shows optimistically; its own save brings the final state.
      if (!pendingPatch) queryClient.setQueryData(prefsKey, next);
      for (const waiter of batch) waiter.resolve();
    } catch (error) {
      void queryClient.invalidateQueries({ queryKey: prefsKey });
      for (const waiter of batch) waiter.reject(error);
    }
  }
  saving = false;
}

const selectSidebarHeader = (prefs: ShellPrefsOutput) => prefs.ui.sidebarHeader;
const selectComposerMessageFlow = (prefs: ShellPrefsOutput) => prefs.ui.composerMessageFlow;
const selectConfirmExternalLinks = (prefs: ShellPrefsOutput) => prefs.ui.confirmExternalLinks;
const selectFocusComposerOnOpen = (prefs: ShellPrefsOutput) => prefs.ui.focusComposerOnOpen;
const selectTypeToFocusComposer = (prefs: ShellPrefsOutput) => prefs.ui.typeToFocusComposer;
const selectAssistantPinned = (prefs: ShellPrefsOutput) => prefs.ui.assistantPinned;
const selectMemberPanelOpen = (prefs: ShellPrefsOutput) => prefs.ui.memberPanelOpen;
const selectUpToReedit = (prefs: ShellPrefsOutput) => prefs.ui.upToReedit;
const selectMentionOnReply = (prefs: ShellPrefsOutput) => prefs.ui.mentionOnReply;
const selectShowFriendRemarkInGroup = (prefs: ShellPrefsOutput) => prefs.ui.showFriendRemarkInGroup;
const selectComposerButtons = (prefs: ShellPrefsOutput) => prefs.ui.composerButtons;
const selectChatHeaderButtons = (prefs: ShellPrefsOutput) => prefs.ui.chatHeaderButtons;
const selectPinnedNavModules = (prefs: ShellPrefsOutput) => prefs.ui.pinnedNavModules;
const selectShowMoreInNavBar = (prefs: ShellPrefsOutput) => prefs.ui.showMoreInNavBar;

/** Updates the sidebar header display mode and persists it in `shell-prefs.json`. */
export function setSidebarHeaderMode(next: SidebarHeaderMode): void {
  if (next === getUiPrefs().sidebarHeader) return;
  saveUiPrefsFireAndForget({ sidebarHeader: next });
}

/** Current sidebar header display mode, following changes across components. */
export function useSidebarHeaderMode(): SidebarHeaderMode {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectSidebarHeader }).data ?? defaultUiPrefs.sidebarHeader
  );
}

/** Updates how scrolled messages behave behind the floating composer, persisted in `shell-prefs.json`. */
export function setComposerMessageFlow(next: ComposerMessageFlow): void {
  if (next === getUiPrefs().composerMessageFlow) return;
  saveUiPrefsFireAndForget({ composerMessageFlow: next });
}

/** How scrolled messages behave behind the floating composer, following changes across components. */
export function useComposerMessageFlow(): ComposerMessageFlow {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectComposerMessageFlow }).data ??
    defaultUiPrefs.composerMessageFlow
  );
}

/** Reads whether clicking an external link in a message bubble asks for confirmation first. */
export function getConfirmExternalLinks(): boolean {
  return getUiPrefs().confirmExternalLinks;
}

/** Updates whether clicking an external link in a message bubble prompts before opening, persisted in `shell-prefs.json`. */
export function setConfirmExternalLinks(next: boolean): void {
  if (next === getUiPrefs().confirmExternalLinks) return;
  saveUiPrefsFireAndForget({ confirmExternalLinks: next });
}

/** Whether clicking an external link in a message bubble shows a risk confirmation dialog (enabled by default). */
export function useConfirmExternalLinks(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectConfirmExternalLinks }).data ??
    defaultUiPrefs.confirmExternalLinks
  );
}

/** Updates whether opening a conversation puts the caret in its composer. */
export function setFocusComposerOnOpen(next: boolean): void {
  if (next === getUiPrefs().focusComposerOnOpen) return;
  saveUiPrefsFireAndForget({ focusComposerOnOpen: next });
}

/** Whether opening a conversation puts the caret in its composer (enabled by default). */
export function useFocusComposerOnOpen(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectFocusComposerOnOpen }).data ??
    defaultUiPrefs.focusComposerOnOpen
  );
}

/** Updates whether typing while nothing editable has focus moves the keystroke into the composer. */
export function setTypeToFocusComposer(next: boolean): void {
  if (next === getUiPrefs().typeToFocusComposer) return;
  saveUiPrefsFireAndForget({ typeToFocusComposer: next });
}

/** Whether typing while nothing editable has focus moves the keystroke into the composer (enabled by default). */
export function useTypeToFocusComposer(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectTypeToFocusComposer }).data ??
    defaultUiPrefs.typeToFocusComposer
  );
}

/** Updates whether the group assistant entry is pinned. */
export function setAssistantPinned(next: boolean): void {
  if (next === getUiPrefs().assistantPinned) return;
  saveUiPrefsFireAndForget({ assistantPinned: next });
}

/** Whether the group assistant entry is pinned; QQ only syncs pins of friends and groups, so this stays local. */
export function useAssistantPinned(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectAssistantPinned }).data ??
    defaultUiPrefs.assistantPinned
  );
}

/** Reads whether the right-side group member column is expanded. */
export function getMemberPanelOpen(): boolean {
  return getUiPrefs().memberPanelOpen;
}

/** Updates whether the right-side group member column is expanded. */
export function setMemberPanelOpen(next: boolean): void {
  if (next === getUiPrefs().memberPanelOpen) return;
  saveUiPrefsFireAndForget({ memberPanelOpen: next });
}

/** Whether the right-side group member column is expanded (enabled by default). */
export function useMemberPanelOpen(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectMemberPanelOpen }).data ??
    defaultUiPrefs.memberPanelOpen
  );
}

/** Updates whether pressing the reedit shortcut in an empty composer recalls and edits the previous message. */
export function setUpToReeditEnabled(next: boolean): void {
  if (next === getUiPrefs().upToReedit) return;
  saveUiPrefsFireAndForget({ upToReedit: next });
}

/** Whether pressing the reedit shortcut in an empty composer recalls and edits the previous message (off by default). */
export function useUpToReeditEnabled(): boolean {
  return useQuery({ ...shell.prefs.get.queryOptions(), select: selectUpToReedit }).data ?? defaultUiPrefs.upToReedit;
}

/** Updates whether replying to another member's message in a group inserts an `@mention ` at the caret. */
export function setMentionOnReply(next: boolean): void {
  if (next === getUiPrefs().mentionOnReply) return;
  saveUiPrefsFireAndForget({ mentionOnReply: next });
}

/** Whether replying to another member's message in a group inserts an `@mention ` at the caret (off by default). */
export function useMentionOnReply(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectMentionOnReply }).data ?? defaultUiPrefs.mentionOnReply
  );
}

/** Updates whether group members without a group card show the user's friend remark instead of their nickname. */
export function setShowFriendRemarkInGroup(next: boolean): void {
  if (next === getUiPrefs().showFriendRemarkInGroup) return;
  saveUiPrefsFireAndForget({ showFriendRemarkInGroup: next });
}

/** Whether group members without a group card show the user's friend remark instead of their nickname (on by default). */
export function useShowFriendRemarkInGroup(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectShowFriendRemarkInGroup }).data ??
    defaultUiPrefs.showFriendRemarkInGroup
  );
}

function isValidToolButtonId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && value !== 'send';
}

function normalizeComposerToolbarLayout(raw: {
  left?: readonly unknown[];
  right?: readonly unknown[];
  hidden?: readonly unknown[];
  showSend?: unknown;
}): UiPrefs['composerButtons'] {
  const seen = new Set<string>();
  const left: string[] = [];
  const right: string[] = [];
  const hidden: string[] = [];
  if (Array.isArray(raw.left)) {
    for (const item of raw.left) {
      if (isValidToolButtonId(item) && !seen.has(item)) {
        seen.add(item);
        left.push(item);
      }
    }
  }
  if (Array.isArray(raw.right)) {
    for (const item of raw.right) {
      if (isValidToolButtonId(item) && !seen.has(item)) {
        seen.add(item);
        right.push(item);
      }
    }
  }
  if (Array.isArray(raw.hidden)) {
    for (const item of raw.hidden) {
      if (isValidToolButtonId(item) && !seen.has(item)) {
        seen.add(item);
        hidden.push(item);
      }
    }
  }
  const showSend = typeof raw.showSend === 'boolean' ? raw.showSend : defaultComposerToolbarLayout.showSend;
  return { left, right, hidden, showSend };
}

function sameStringArray(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameComposerToolbarLayout(a: ComposerToolbarLayout, b: ComposerToolbarLayout) {
  return (
    a.showSend === b.showSend &&
    sameStringArray(a.left, b.left) &&
    sameStringArray(a.right, b.right) &&
    sameStringArray(a.hidden, b.hidden)
  );
}

/** Builds the default toolbar arrangement from the currently registered tool buttons. */
export function buildDefaultComposerToolbarLayout(
  registered: readonly ComposerToolbarButtonDescriptor[],
): ComposerToolbarLayout {
  const left: string[] = [];
  const right: string[] = [];
  for (const item of registered) {
    if (item.defaultSide === 'left') left.push(item.id);
    else right.push(item.id);
  }
  return { left, right, hidden: [], showSend: true };
}

/**
 * Projects a persisted toolbar layout onto the currently registered tool buttons: drops unavailable buttons
 * (e.g. disabled extensions) while appending newly registered non-hidden buttons onto their default side.
 */
export function resolveComposerToolbarLayout(
  layout: ComposerToolbarLayout,
  registered: readonly ComposerToolbarButtonDescriptor[],
): ComposerToolbarLayout {
  const knownIds = new Set(registered.map((item) => item.id));
  const placed = new Set<string>();
  const left: string[] = [];
  const right: string[] = [];
  const hidden: string[] = [];
  for (const id of layout.left) {
    if (knownIds.has(id) && !placed.has(id)) {
      placed.add(id);
      left.push(id);
    }
  }
  for (const id of layout.right) {
    if (knownIds.has(id) && !placed.has(id)) {
      placed.add(id);
      right.push(id);
    }
  }
  for (const id of layout.hidden) {
    if (knownIds.has(id) && !placed.has(id)) {
      placed.add(id);
      hidden.push(id);
    }
  }
  for (const item of registered) {
    if (placed.has(item.id)) continue;
    placed.add(item.id);
    if (item.defaultSide === 'left') left.push(item.id);
    else right.push(item.id);
  }
  return { left, right, hidden, showSend: layout.showSend };
}

/** Whether `layout` matches the default toolbar arrangement for the currently registered buttons. */
export function isDefaultComposerToolbarLayout(
  layout: ComposerToolbarLayout,
  registered: readonly ComposerToolbarButtonDescriptor[],
): boolean {
  const resolved = resolveComposerToolbarLayout(layout, registered);
  const expected = buildDefaultComposerToolbarLayout(registered);
  return sameComposerToolbarLayout(resolved, expected);
}

/** Updates the composer bottom toolbar layout and persists it in `shell-prefs.json`. */
export function setComposerToolbarLayout(next: ComposerToolbarLayout): void {
  const normalized = normalizeComposerToolbarLayout(next);
  if (sameComposerToolbarLayout(getUiPrefs().composerButtons, normalized)) return;
  saveUiPrefsFireAndForget({ composerButtons: normalized });
}

/** Restores the composer bottom toolbar to the default arrangement for `registered` buttons. */
export function resetComposerToolbarLayout(registered?: readonly ComposerToolbarButtonDescriptor[]): void {
  setComposerToolbarLayout(registered ? buildDefaultComposerToolbarLayout(registered) : defaultComposerToolbarLayout);
}

/** Current arrangement of buttons in the composer's bottom toolbar. */
export function useComposerToolbarLayout(): ComposerToolbarLayout {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectComposerButtons }).data ??
    defaultUiPrefs.composerButtons
  );
}

function isValidHeaderActionKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 160;
}

function normalizeChatHeaderButtonsLayout(raw: {
  visible?: readonly unknown[];
  hidden?: readonly unknown[];
}): UiPrefs['chatHeaderButtons'] {
  const seen = new Set<string>();
  const visible: string[] = [];
  const hidden: string[] = [];
  if (Array.isArray(raw.visible)) {
    for (const item of raw.visible) {
      if (isValidHeaderActionKey(item) && !seen.has(item)) {
        seen.add(item);
        visible.push(item);
      }
    }
  }
  if (Array.isArray(raw.hidden)) {
    for (const item of raw.hidden) {
      if (isValidHeaderActionKey(item) && !seen.has(item)) {
        seen.add(item);
        hidden.push(item);
      }
    }
  }
  return { visible, hidden };
}

function sameChatHeaderButtonsLayout(a: ChatHeaderButtonsLayout, b: ChatHeaderButtonsLayout) {
  return sameStringArray(a.visible, b.visible) && sameStringArray(a.hidden, b.hidden);
}

/** Builds the default chat header action bar arrangement from the currently registered configurable action keys. */
export function buildDefaultChatHeaderButtonsLayout(
  registeredKeys: readonly ChatHeaderActionKey[],
): ChatHeaderButtonsLayout {
  return { visible: [...registeredKeys], hidden: [] };
}

/**
 * Projects a persisted chat header button layout onto currently registered configurable actions: drops unavailable
 * actions (e.g. disabled extensions) while appending newly registered non-hidden actions in priority order.
 */
export function resolveChatHeaderButtonsLayout(
  layout: ChatHeaderButtonsLayout,
  registeredKeys: readonly ChatHeaderActionKey[],
): ChatHeaderButtonsLayout {
  const knownKeys = new Set(registeredKeys);
  const placed = new Set<string>();
  const visible: string[] = [];
  const hidden: string[] = [];
  for (const key of layout.visible) {
    if (knownKeys.has(key) && !placed.has(key)) {
      placed.add(key);
      visible.push(key);
    }
  }
  for (const key of layout.hidden) {
    if (knownKeys.has(key) && !placed.has(key)) {
      placed.add(key);
      hidden.push(key);
    }
  }
  for (const key of registeredKeys) {
    if (placed.has(key)) continue;
    placed.add(key);
    visible.push(key);
  }
  return { visible, hidden };
}

/** Whether `layout` matches the default chat header arrangement for the currently registered configurable actions. */
export function isDefaultChatHeaderButtonsLayout(
  layout: ChatHeaderButtonsLayout,
  registeredKeys: readonly ChatHeaderActionKey[],
): boolean {
  const resolved = resolveChatHeaderButtonsLayout(layout, registeredKeys);
  const expected = buildDefaultChatHeaderButtonsLayout(registeredKeys);
  return sameChatHeaderButtonsLayout(resolved, expected);
}

/** Updates the chat header action bar layout and persists it in `shell-prefs.json`. */
export function setChatHeaderButtonsLayout(next: ChatHeaderButtonsLayout): void {
  const normalized = normalizeChatHeaderButtonsLayout(next);
  if (sameChatHeaderButtonsLayout(getUiPrefs().chatHeaderButtons, normalized)) return;
  saveUiPrefsFireAndForget({ chatHeaderButtons: normalized });
}

/** Restores the chat header action bar to its default priority order with all configurable buttons shown. */
export function resetChatHeaderButtonsLayout(): void {
  setChatHeaderButtonsLayout(defaultChatHeaderButtonsLayout);
}

/** Current arrangement of configurable buttons in the chat header action bar. */
export function useChatHeaderButtonsLayout(): ChatHeaderButtonsLayout {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectChatHeaderButtons }).data ??
    defaultUiPrefs.chatHeaderButtons
  );
}

function normalizePinnedNavModules(raw: readonly string[]) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of raw) {
    const trimmed = id.trim();
    if (!trimmed || trimmed.length > 128 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxPinnedNavModules) break;
  }
  return result;
}

/** Replaces the pinned module IDs in the sidebar navigation bar (at most `maxPinnedNavModules`). */
export function setPinnedNavModules(next: readonly string[]): void {
  const normalized = normalizePinnedNavModules(next);
  if (sameStringArray(getUiPrefs().pinnedNavModules, normalized)) return;
  saveUiPrefsFireAndForget({ pinnedNavModules: normalized });
}

/** Toggles whether a module is pinned to the sidebar navigation bar, respecting `maxPinnedNavModules`. */
export function togglePinnedNavModule(
  id: string,
  validIds?: readonly string[],
): { ok: true; pinned: boolean } | { ok: false; reason: 'limit' } {
  const current = getUiPrefs().pinnedNavModules;
  const existing = validIds ? current.filter((entry) => validIds.includes(entry)) : [...current];
  if (existing.includes(id)) {
    setPinnedNavModules(existing.filter((entry) => entry !== id));
    return { ok: true, pinned: false };
  }
  if (existing.length >= maxPinnedNavModules) {
    return { ok: false, reason: 'limit' };
  }
  setPinnedNavModules([...existing, id]);
  return { ok: true, pinned: true };
}

/** Module IDs currently pinned between Contacts and More/Settings in the sidebar navigation bar. */
export function usePinnedNavModules(): readonly string[] {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectPinnedNavModules }).data ??
    defaultUiPrefs.pinnedNavModules
  );
}

/** Updates whether the overflow "More" button is shown in the sidebar navigation bar, persisted in `shell-prefs.json`. */
export function setShowMoreInNavBar(next: boolean): void {
  if (next === getUiPrefs().showMoreInNavBar) return;
  saveUiPrefsFireAndForget({ showMoreInNavBar: next });
}

/** Whether the overflow "More" button is shown in the sidebar navigation bar when unpinned modules exist. */
export function useShowMoreInNavBar(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectShowMoreInNavBar }).data ??
    defaultUiPrefs.showMoreInNavBar
  );
}
