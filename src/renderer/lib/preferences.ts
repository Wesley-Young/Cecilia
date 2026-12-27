import {
  bundledExtensionIds,
  defaultWindowTitleTemplate,
  maxWindowTitleTemplateLength,
} from '@acidify/cecilia-core/model/extension';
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

export type ComposerToolbarSide = 'left' | 'right';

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
  left: ['file'],
  right: ['face', 'superFace', 'customFace'],
  hidden: [],
  showSend: true,
};

export const maxPinnedNavModules = 2;

const qzoneNavModuleId = 'ext:cecilia.qzone:qzone';
const collectionsNavModuleId = 'ext:cecilia.collections:collections';

/**
 * Maps legacy built-in nav module IDs (`'qzone'`, `'collections'`) to their bundled extension `NavView` tab IDs.
 *
 * Migration introduced in v0.26.0 (2026-12-27): Qzone and Collections were extracted from hardcoded `MainView` tabs
 * into toggleable bundled extensions registering standard `NavView` tabs.
 */
const legacyPinnedNavModuleMap: Readonly<Record<string, string>> = {
  qzone: qzoneNavModuleId,
  collections: collectionsNavModuleId,
};

const defaultUiPrefs: UiPrefs = {
  sidebarHeader: 'account',
  composerMessageFlow: 'passthrough',
  slashFaceMenu: false,
  customFaceSuggest: false,
  confirmExternalLinks: true,
  focusComposerOnOpen: true,
  typeToFocusComposer: true,
  assistantPinned: false,
  memberPanelOpen: true,
  upToReedit: false,
  mentionOnReply: false,
  composerButtons: {
    left: [...defaultComposerToolbarLayout.left],
    right: [...defaultComposerToolbarLayout.right],
    hidden: [...defaultComposerToolbarLayout.hidden],
    showSend: defaultComposerToolbarLayout.showSend,
  },
  pinnedNavModules: [qzoneNavModuleId],
  showMoreInNavBar: true,
};

const prefsKey = shell.prefs.get.queryKey();

function getUiPrefs(): UiPrefs {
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
function updateUiPrefs(patch: UiPrefsPatch): Promise<void> {
  queryClient.setQueryData(prefsKey, (prev) => (prev ? { ...prev, ui: { ...prev.ui, ...patch } } : prev));
  pendingPatch = { ...pendingPatch, ...patch };
  const done = new Promise<void>((resolve, reject) => waiters.push({ resolve, reject }));
  if (!saving) void saveUiPrefs();
  return done;
}

function saveUiPrefsFireAndForget(patch: UiPrefsPatch): void {
  updateUiPrefs(patch).catch(() => {
    // Reverted by query invalidation inside `saveUiPrefs`.
  });
}

async function saveUiPrefs(): Promise<void> {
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
const selectSlashFaceMenu = (prefs: ShellPrefsOutput) => prefs.ui.slashFaceMenu;
const selectCustomFaceSuggest = (prefs: ShellPrefsOutput) => prefs.ui.customFaceSuggest;
const selectConfirmExternalLinks = (prefs: ShellPrefsOutput) => prefs.ui.confirmExternalLinks;
const selectFocusComposerOnOpen = (prefs: ShellPrefsOutput) => prefs.ui.focusComposerOnOpen;
const selectTypeToFocusComposer = (prefs: ShellPrefsOutput) => prefs.ui.typeToFocusComposer;
const selectAssistantPinned = (prefs: ShellPrefsOutput) => prefs.ui.assistantPinned;
const selectMemberPanelOpen = (prefs: ShellPrefsOutput) => prefs.ui.memberPanelOpen;
const selectUpToReedit = (prefs: ShellPrefsOutput) => prefs.ui.upToReedit;
const selectMentionOnReply = (prefs: ShellPrefsOutput) => prefs.ui.mentionOnReply;
const selectComposerButtons = (prefs: ShellPrefsOutput) => prefs.ui.composerButtons;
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

/** Toggles typing `/` in the composer to open an inline face typeahead menu, persisted in `shell-prefs.json`. */
export function setSlashFaceMenuEnabled(next: boolean): void {
  if (next === getUiPrefs().slashFaceMenu) return;
  saveUiPrefsFireAndForget({ slashFaceMenu: next });
}

/** Whether typing `/` in the composer opens the inline face menu (disabled by default). */
export function useSlashFaceMenuEnabled(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectSlashFaceMenu }).data ?? defaultUiPrefs.slashFaceMenu
  );
}

/** Toggles suggesting favorited custom faces by remark above the composer, persisted in `shell-prefs.json`. */
export function setCustomFaceSuggestEnabled(next: boolean): void {
  if (next === getUiPrefs().customFaceSuggest) return;
  saveUiPrefsFireAndForget({ customFaceSuggest: next });
}

/** Whether typing short matching text shows a favorited custom face suggestion strip above the composer. */
export function useCustomFaceSuggestEnabled(): boolean {
  return (
    useQuery({ ...shell.prefs.get.queryOptions(), select: selectCustomFaceSuggest }).data ??
    defaultUiPrefs.customFaceSuggest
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

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameComposerToolbarLayout(a: ComposerToolbarLayout, b: ComposerToolbarLayout): boolean {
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

function normalizePinnedNavModules(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of raw) {
    const rawTrimmed = id.trim();
    const trimmed = legacyPinnedNavModuleMap[rawTrimmed] ?? rawTrimmed;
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

/** Where earlier versions kept UI preferences in this page's localStorage. */
const legacyKeys = {
  sidebarHeader: 'cecilia:sidebar-header',
  composerMessageFlow: 'cecilia:composer-message-flow',
  windowTitle: 'cecilia:window-title',
  slashFaceMenu: 'cecilia:slash-face-menu',
  confirmExternalLinks: 'cecilia:confirm-external-links',
  focusComposerOnOpen: 'cecilia:focus-composer-on-open',
  typeToFocusComposer: 'cecilia:type-to-focus-composer',
  assistantPinned: 'cecilia:assistant-pinned',
  memberPanelOpen: 'cecilia:member-panel-open',
  upToReedit: 'cecilia:up-to-reedit',
  composerButtons: 'cecilia:composer-buttons',
  pinnedNavModules: 'cecilia:pinned-nav-modules',
  // Legacy key from before v0.21.0 (2026-12-17), replaced by `pinnedNavModules` when navbar pinning was generalized.
  legacyShowQzoneInNavBar: 'cecilia:show-qzone-in-navbar',
  showMoreInNavBar: 'cecilia:show-more-in-navbar',
} as const;

function parseLegacyBoolean(raw: string | null): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function readLegacyUiPrefs(): { hasLegacy: boolean; patch: UiPrefsPatch; windowTitle?: string } {
  const hasDirectKey = Object.values(legacyKeys).some((key) => localStorage.getItem(key) !== null);
  if (!hasDirectKey) {
    return { hasLegacy: false, patch: {} };
  }

  const patch: UiPrefsPatch = {};

  const sidebarHeader = localStorage.getItem(legacyKeys.sidebarHeader);
  if (sidebarHeader !== null && isSidebarHeaderMode(sidebarHeader)) patch.sidebarHeader = sidebarHeader;

  const flow = localStorage.getItem(legacyKeys.composerMessageFlow);
  if (flow !== null && isComposerMessageFlow(flow)) patch.composerMessageFlow = flow;

  const rawWindowTitle = localStorage.getItem(legacyKeys.windowTitle);
  const windowTitle =
    rawWindowTitle !== null &&
    rawWindowTitle.trim() !== '' &&
    rawWindowTitle !== defaultWindowTitleTemplate &&
    rawWindowTitle.length <= maxWindowTitleTemplateLength
      ? rawWindowTitle
      : undefined;

  const slashFaceMenu = parseLegacyBoolean(localStorage.getItem(legacyKeys.slashFaceMenu));
  if (slashFaceMenu !== undefined) patch.slashFaceMenu = slashFaceMenu;

  const confirmExternalLinks = parseLegacyBoolean(localStorage.getItem(legacyKeys.confirmExternalLinks));
  if (confirmExternalLinks !== undefined) patch.confirmExternalLinks = confirmExternalLinks;

  const focusComposerOnOpen = parseLegacyBoolean(localStorage.getItem(legacyKeys.focusComposerOnOpen));
  if (focusComposerOnOpen !== undefined) patch.focusComposerOnOpen = focusComposerOnOpen;

  const typeToFocusComposer = parseLegacyBoolean(localStorage.getItem(legacyKeys.typeToFocusComposer));
  if (typeToFocusComposer !== undefined) patch.typeToFocusComposer = typeToFocusComposer;

  const assistantPinned = parseLegacyBoolean(localStorage.getItem(legacyKeys.assistantPinned));
  if (assistantPinned !== undefined) patch.assistantPinned = assistantPinned;

  const memberPanelOpen = parseLegacyBoolean(localStorage.getItem(legacyKeys.memberPanelOpen));
  if (memberPanelOpen !== undefined) patch.memberPanelOpen = memberPanelOpen;

  const upToReedit = parseLegacyBoolean(localStorage.getItem(legacyKeys.upToReedit));
  if (upToReedit !== undefined) patch.upToReedit = upToReedit;

  const composerButtonsRaw = localStorage.getItem(legacyKeys.composerButtons);
  if (composerButtonsRaw) {
    try {
      const parsed: unknown = JSON.parse(composerButtonsRaw);
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        if (Array.isArray(record.left) || Array.isArray(record.right) || typeof record.showSend === 'boolean') {
          patch.composerButtons = normalizeComposerToolbarLayout({
            left: Array.isArray(record.left) ? record.left : defaultComposerToolbarLayout.left,
            right: Array.isArray(record.right) ? record.right : defaultComposerToolbarLayout.right,
            ...(Array.isArray(record.hidden) ? { hidden: record.hidden } : {}),
            showSend: record.showSend,
          });
        }
      }
    } catch {
      // Ignore malformed legacy composer layout.
    }
  }

  const pinnedRaw = localStorage.getItem(legacyKeys.pinnedNavModules);
  if (pinnedRaw !== null) {
    try {
      const parsed: unknown = JSON.parse(pinnedRaw);
      if (Array.isArray(parsed)) {
        patch.pinnedNavModules = normalizePinnedNavModules(
          parsed.filter((item): item is string => typeof item === 'string'),
        );
      }
    } catch {
      // Ignore malformed legacy pinned modules.
    }
  } else {
    const legacyQzone = localStorage.getItem(legacyKeys.legacyShowQzoneInNavBar);
    if (legacyQzone === '0' || legacyQzone === 'false') patch.pinnedNavModules = [];
    else if (legacyQzone === '1' || legacyQzone === 'true') patch.pinnedNavModules = [qzoneNavModuleId];
  }

  const showMoreRaw = localStorage.getItem(legacyKeys.showMoreInNavBar);
  if (showMoreRaw === '0' || showMoreRaw === 'false') patch.showMoreInNavBar = false;
  else if (showMoreRaw === '1' || showMoreRaw === 'true') patch.showMoreInNavBar = true;

  return { hasLegacy: true, patch, ...(windowTitle !== undefined ? { windowTitle } : {}) };
}

/**
 * Moves UI preferences saved by earlier versions in localStorage into `shell-prefs.json` once, then clears them.
 *
 * Migration introduced in v0.21.1 (2026-12-18): consolidates renderer UI preferences from Chromium localStorage
 * into main-process `data/shell-prefs.json` (`ui`) so settings survive origin changes and back up cleanly with `data/`.
 */
export async function migrateLegacyUiPrefs(): Promise<void> {
  let legacy: { hasLegacy: boolean; patch: UiPrefsPatch; windowTitle?: string };
  try {
    legacy = readLegacyUiPrefs();
  } catch {
    return;
  }
  if (!legacy.hasLegacy) return;
  const forget = () => {
    try {
      for (const key of Object.values(legacyKeys)) localStorage.removeItem(key);
    } catch {
      // Ignore storage write failures.
    }
  };
  if (Object.keys(legacy.patch).length === 0 && legacy.windowTitle === undefined) {
    forget();
    return;
  }
  try {
    if (Object.keys(legacy.patch).length > 0) {
      await updateUiPrefs(legacy.patch);
    }
    if (legacy.windowTitle !== undefined) {
      // Migration introduced in v0.26.0 (2026-12-27): forward legacy localStorage `cecilia:window-title`
      // directly into the `cecilia.window-title` bundled extension config and enablement.
      await shellClient.extensions.updateConfig.mutate({
        id: bundledExtensionIds.windowTitle,
        patch: { template: legacy.windowTitle },
      });
      await shellClient.extensions.setEnabled.mutate({
        id: bundledExtensionIds.windowTitle,
        enabled: true,
      });
    }
    forget();
  } catch {
    // Keep the legacy keys and try again on the next start.
  }
}
