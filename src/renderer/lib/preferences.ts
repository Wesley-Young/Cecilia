import { useSyncExternalStore } from 'react';

/** Whether the window is running on macOS, where Command replaces Control in shortcuts. */
export const isMac = navigator.userAgent.includes('Macintosh');

/** Whether the window renders custom top-right caption buttons instead of native macOS traffic lights. */
export const hasCustomWindowControls = !isMac;

/** What the top-left sidebar header displays while online: the signed-in account or the Cecilia logo. */
export type SidebarHeaderMode = 'account' | 'brand';

export const sidebarHeaderModes: readonly SidebarHeaderMode[] = ['account', 'brand'];

export const sidebarHeaderModeLabels = {
  account: '账号与 QQ 号',
  brand: 'Cecilia Logo',
} satisfies Record<SidebarHeaderMode, string>;

const sidebarHeaderStorageKey = 'cecilia:sidebar-header';
const defaultSidebarHeaderMode: SidebarHeaderMode = 'account';

const sidebarHeaderListeners = new Set<() => void>();

export function isSidebarHeaderMode(value: string): value is SidebarHeaderMode {
  return value === 'account' || value === 'brand';
}

function readSidebarHeaderMode(): SidebarHeaderMode {
  try {
    const raw = localStorage.getItem(sidebarHeaderStorageKey);
    return raw !== null && isSidebarHeaderMode(raw) ? raw : defaultSidebarHeaderMode;
  } catch {
    return defaultSidebarHeaderMode;
  }
}

let currentSidebarHeaderMode: SidebarHeaderMode = readSidebarHeaderMode();

function subscribeSidebarHeader(listener: () => void): () => void {
  sidebarHeaderListeners.add(listener);
  return () => {
    sidebarHeaderListeners.delete(listener);
  };
}

/** Updates the sidebar header display mode and persists it in localStorage. */
export function setSidebarHeaderMode(next: SidebarHeaderMode): void {
  if (next === currentSidebarHeaderMode) return;
  currentSidebarHeaderMode = next;
  try {
    localStorage.setItem(sidebarHeaderStorageKey, next);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of sidebarHeaderListeners) listener();
}

/** Current sidebar header display mode, following changes across components. */
export function useSidebarHeaderMode(): SidebarHeaderMode {
  return useSyncExternalStore(subscribeSidebarHeader, () => currentSidebarHeaderMode);
}

/** Whether scrolled messages pass beneath the floating composer or disappear inside its top edge. */
export type ComposerMessageFlow = 'passthrough' | 'clip';

export const composerMessageFlows: readonly ComposerMessageFlow[] = ['passthrough', 'clip'];

export const composerMessageFlowLabels = {
  passthrough: '穿过输入框',
  clip: '消失在输入框中',
} satisfies Record<ComposerMessageFlow, string>;

const composerMessageFlowStorageKey = 'cecilia:composer-message-flow';
const defaultComposerMessageFlow: ComposerMessageFlow = 'passthrough';

const composerMessageFlowListeners = new Set<() => void>();

export function isComposerMessageFlow(value: string): value is ComposerMessageFlow {
  return value === 'passthrough' || value === 'clip';
}

function readComposerMessageFlow(): ComposerMessageFlow {
  try {
    const raw = localStorage.getItem(composerMessageFlowStorageKey);
    return raw !== null && isComposerMessageFlow(raw) ? raw : defaultComposerMessageFlow;
  } catch {
    return defaultComposerMessageFlow;
  }
}

let currentComposerMessageFlow: ComposerMessageFlow = readComposerMessageFlow();

function subscribeComposerMessageFlow(listener: () => void): () => void {
  composerMessageFlowListeners.add(listener);
  return () => {
    composerMessageFlowListeners.delete(listener);
  };
}

/** Updates how scrolled messages behave behind the floating composer, persisted in localStorage. */
export function setComposerMessageFlow(next: ComposerMessageFlow): void {
  if (next === currentComposerMessageFlow) return;
  currentComposerMessageFlow = next;
  try {
    localStorage.setItem(composerMessageFlowStorageKey, next);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of composerMessageFlowListeners) listener();
}

/** How scrolled messages behave behind the floating composer, following changes across components. */
export function useComposerMessageFlow(): ComposerMessageFlow {
  return useSyncExternalStore(subscribeComposerMessageFlow, () => currentComposerMessageFlow);
}

/** The window title template the app starts with: its name alone. `@/lib/window-title` defines the syntax. */
export const defaultWindowTitleTemplate = '{app}';
export const maxWindowTitleTemplateLength = 200;

const windowTitleStorageKey = 'cecilia:window-title';

const windowTitleListeners = new Set<() => void>();

function readWindowTitleTemplate(): string {
  try {
    const raw = localStorage.getItem(windowTitleStorageKey);
    return raw !== null && raw.length <= maxWindowTitleTemplateLength ? raw : defaultWindowTitleTemplate;
  } catch {
    return defaultWindowTitleTemplate;
  }
}

let currentWindowTitleTemplate: string = readWindowTitleTemplate();

function subscribeWindowTitle(listener: () => void): () => void {
  windowTitleListeners.add(listener);
  return () => {
    windowTitleListeners.delete(listener);
  };
}

/** Updates the window title template and persists it in localStorage. */
export function setWindowTitleTemplate(next: string): void {
  if (next === currentWindowTitleTemplate) return;
  currentWindowTitleTemplate = next;
  try {
    localStorage.setItem(windowTitleStorageKey, next);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of windowTitleListeners) listener();
}

/** Current window title template, following changes across components. */
export function useWindowTitleTemplate(): string {
  return useSyncExternalStore(subscribeWindowTitle, () => currentWindowTitleTemplate);
}

const slashFaceMenuStorageKey = 'cecilia:slash-face-menu';
const defaultSlashFaceMenu = false;

const slashFaceMenuListeners = new Set<() => void>();

function readSlashFaceMenu(): boolean {
  try {
    const raw = localStorage.getItem(slashFaceMenuStorageKey);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return defaultSlashFaceMenu;
  } catch {
    return defaultSlashFaceMenu;
  }
}

let currentSlashFaceMenu: boolean = readSlashFaceMenu();

function subscribeSlashFaceMenu(listener: () => void): () => void {
  slashFaceMenuListeners.add(listener);
  return () => {
    slashFaceMenuListeners.delete(listener);
  };
}

/** Toggles typing `/` in the composer to open an inline face typeahead menu, persisted in localStorage. */
export function setSlashFaceMenuEnabled(next: boolean): void {
  if (next === currentSlashFaceMenu) return;
  currentSlashFaceMenu = next;
  try {
    localStorage.setItem(slashFaceMenuStorageKey, String(next));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of slashFaceMenuListeners) listener();
}

/** Whether typing `/` in the composer opens the inline face menu (disabled by default). */
export function useSlashFaceMenuEnabled(): boolean {
  return useSyncExternalStore(subscribeSlashFaceMenu, () => currentSlashFaceMenu);
}

const confirmExternalLinksStorageKey = 'cecilia:confirm-external-links';
const defaultConfirmExternalLinks = true;

const confirmExternalLinksListeners = new Set<() => void>();

function readConfirmExternalLinks(): boolean {
  try {
    const raw = localStorage.getItem(confirmExternalLinksStorageKey);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return defaultConfirmExternalLinks;
  } catch {
    return defaultConfirmExternalLinks;
  }
}

let currentConfirmExternalLinks: boolean = readConfirmExternalLinks();

function subscribeConfirmExternalLinks(listener: () => void): () => void {
  confirmExternalLinksListeners.add(listener);
  return () => {
    confirmExternalLinksListeners.delete(listener);
  };
}

/** Reads whether clicking an external link in a message bubble asks for confirmation first. */
export function getConfirmExternalLinks(): boolean {
  return currentConfirmExternalLinks;
}

/** Updates whether clicking an external link in a message bubble prompts before opening, persisted in localStorage. */
export function setConfirmExternalLinks(next: boolean): void {
  if (next === currentConfirmExternalLinks) return;
  currentConfirmExternalLinks = next;
  try {
    localStorage.setItem(confirmExternalLinksStorageKey, String(next));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of confirmExternalLinksListeners) listener();
}

/** Whether clicking an external link in a message bubble shows a risk confirmation dialog (enabled by default). */
export function useConfirmExternalLinks(): boolean {
  return useSyncExternalStore(subscribeConfirmExternalLinks, () => currentConfirmExternalLinks);
}

/** A boolean preference persisted in localStorage, with a hook that follows changes across components. */
function booleanPreference(storageKey: string, fallback: boolean) {
  const listeners = new Set<() => void>();
  let current = fallback;
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === 'true') current = true;
    else if (raw === 'false') current = false;
  } catch {
    // Use the default when storage is unavailable.
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    get: () => current,
    set(next: boolean) {
      if (next === current) return;
      current = next;
      try {
        localStorage.setItem(storageKey, String(next));
      } catch {
        // Keep the in-memory value when storage is unavailable.
      }
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, () => current),
  };
}

const focusComposerOnOpen = booleanPreference('cecilia:focus-composer-on-open', true);
const typeToFocusComposer = booleanPreference('cecilia:type-to-focus-composer', true);
const assistantPinned = booleanPreference('cecilia:assistant-pinned', false);
const memberPanelOpen = booleanPreference('cecilia:member-panel-open', true);

const upToReeditStorageKey = 'cecilia:up-to-reedit';
const legacyToolboxStorageKey = 'cecilia:toolbox';
const defaultUpToReedit = false;
const upToReeditListeners = new Set<() => void>();

function readUpToReedit(): boolean {
  try {
    const raw = localStorage.getItem(upToReeditStorageKey);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    // Preserve the choice from earlier versions where this option lived in Toolbox.
    const legacyRaw = localStorage.getItem(legacyToolboxStorageKey);
    if (legacyRaw) {
      const parsed: unknown = JSON.parse(legacyRaw);
      if (parsed && typeof parsed === 'object') {
        const value = (parsed as Record<string, unknown>)['up-to-reedit'];
        if (typeof value === 'boolean') return value;
      }
    }
  } catch {
    // Fall back to the default when storage is unavailable or corrupted.
  }
  return defaultUpToReedit;
}

let currentUpToReedit: boolean = readUpToReedit();

function subscribeUpToReedit(listener: () => void): () => void {
  upToReeditListeners.add(listener);
  return () => {
    upToReeditListeners.delete(listener);
  };
}

/** Updates whether pressing the reedit shortcut in an empty composer recalls and edits the previous message. */
export function setUpToReeditEnabled(next: boolean): void {
  if (next === currentUpToReedit) return;
  currentUpToReedit = next;
  try {
    localStorage.setItem(upToReeditStorageKey, String(next));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of upToReeditListeners) listener();
}

/** Whether pressing the reedit shortcut in an empty composer recalls and edits the previous message (off by default). */
export function useUpToReeditEnabled(): boolean {
  return useSyncExternalStore(subscribeUpToReedit, () => currentUpToReedit);
}

/** Updates whether opening a conversation puts the caret in its composer. */
export const setFocusComposerOnOpen = focusComposerOnOpen.set;
/** Whether opening a conversation puts the caret in its composer (enabled by default). */
export const useFocusComposerOnOpen = focusComposerOnOpen.use;
/** Updates whether typing while nothing editable has focus moves the keystroke into the composer. */
export const setTypeToFocusComposer = typeToFocusComposer.set;
/** Whether typing while nothing editable has focus moves the keystroke into the composer (enabled by default). */
export const useTypeToFocusComposer = typeToFocusComposer.use;
/** Updates whether the group assistant entry is pinned. */
export const setAssistantPinned = assistantPinned.set;
/** Whether the group assistant entry is pinned; QQ only syncs pins of friends and groups, so this stays local. */
export const useAssistantPinned = assistantPinned.use;
/** Reads whether the right-side group member column is expanded. */
export const getMemberPanelOpen = memberPanelOpen.get;
/** Updates whether the right-side group member column is expanded. */
export const setMemberPanelOpen = memberPanelOpen.set;
/** Whether the right-side group member column is expanded (enabled by default). */
export const useMemberPanelOpen = memberPanelOpen.use;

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

const legacyBuiltInToolIds = ['file', 'face', 'superFace', 'customFace'] as const;
const composerButtonsStorageKey = 'cecilia:composer-buttons';

export const defaultComposerToolbarLayout: ComposerToolbarLayout = {
  left: ['file'],
  right: ['face', 'superFace', 'customFace'],
  hidden: [],
  showSend: true,
};

function isValidToolButtonId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value !== 'send';
}

function normalizeComposerToolbarLayout(raw: {
  left?: readonly unknown[];
  right?: readonly unknown[];
  hidden?: readonly unknown[];
  showSend?: unknown;
}): ComposerToolbarLayout {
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
  } else {
    // Legacy saved layouts lacked a `hidden` list; preserve any hidden built-in buttons.
    for (const legacyId of legacyBuiltInToolIds) {
      if (!seen.has(legacyId)) {
        seen.add(legacyId);
        hidden.push(legacyId);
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

const composerToolbarListeners = new Set<() => void>();

function readComposerToolbarLayout(): ComposerToolbarLayout {
  try {
    const raw = localStorage.getItem(composerButtonsStorageKey);
    if (!raw) return defaultComposerToolbarLayout;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return defaultComposerToolbarLayout;
    const record = parsed as Record<string, unknown>;
    if (!Array.isArray(record.left) && !Array.isArray(record.right) && typeof record.showSend !== 'boolean') {
      return defaultComposerToolbarLayout;
    }
    return normalizeComposerToolbarLayout({
      left: Array.isArray(record.left) ? record.left : defaultComposerToolbarLayout.left,
      right: Array.isArray(record.right) ? record.right : defaultComposerToolbarLayout.right,
      ...(Array.isArray(record.hidden) ? { hidden: record.hidden } : {}),
      showSend: record.showSend,
    });
  } catch {
    return defaultComposerToolbarLayout;
  }
}

let currentComposerToolbarLayout: ComposerToolbarLayout = readComposerToolbarLayout();

function subscribeComposerToolbar(listener: () => void): () => void {
  composerToolbarListeners.add(listener);
  return () => {
    composerToolbarListeners.delete(listener);
  };
}

/** Updates the composer bottom toolbar layout and persists it in localStorage. */
export function setComposerToolbarLayout(next: ComposerToolbarLayout): void {
  const normalized = normalizeComposerToolbarLayout(next);
  if (sameComposerToolbarLayout(currentComposerToolbarLayout, normalized)) return;
  currentComposerToolbarLayout = normalized;
  try {
    localStorage.setItem(composerButtonsStorageKey, JSON.stringify(normalized));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of composerToolbarListeners) listener();
}

/** Restores the composer bottom toolbar to the default arrangement for `registered` buttons. */
export function resetComposerToolbarLayout(registered?: readonly ComposerToolbarButtonDescriptor[]): void {
  setComposerToolbarLayout(registered ? buildDefaultComposerToolbarLayout(registered) : defaultComposerToolbarLayout);
}

/** Current arrangement of buttons in the composer's bottom toolbar. */
export function useComposerToolbarLayout(): ComposerToolbarLayout {
  return useSyncExternalStore(subscribeComposerToolbar, () => currentComposerToolbarLayout);
}

export const maxPinnedNavModules = 2;

const pinnedNavModulesStorageKey = 'cecilia:pinned-nav-modules';
const legacyShowQzoneInNavBarStorageKey = 'cecilia:show-qzone-in-navbar';
const pinnedNavModulesListeners = new Set<() => void>();

function normalizePinnedNavModules(raw: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of raw) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxPinnedNavModules) break;
  }
  return result;
}

function readPinnedNavModules(): readonly string[] {
  try {
    const raw = localStorage.getItem(pinnedNavModulesStorageKey);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return normalizePinnedNavModules(parsed.filter((item): item is string => typeof item === 'string'));
      }
    }
    const legacyQzone = localStorage.getItem(legacyShowQzoneInNavBarStorageKey);
    if (legacyQzone === '0' || legacyQzone === 'false') return [];
    return ['qzone'];
  } catch {
    return ['qzone'];
  }
}

let currentPinnedNavModules: readonly string[] = readPinnedNavModules();

function subscribePinnedNavModules(listener: () => void): () => void {
  pinnedNavModulesListeners.add(listener);
  return () => {
    pinnedNavModulesListeners.delete(listener);
  };
}

/** Replaces the pinned module IDs in the sidebar navigation bar (at most `maxPinnedNavModules`). */
export function setPinnedNavModules(next: readonly string[]): void {
  const normalized = normalizePinnedNavModules(next);
  if (
    normalized.length === currentPinnedNavModules.length &&
    normalized.every((id, index) => id === currentPinnedNavModules[index])
  ) {
    return;
  }
  currentPinnedNavModules = normalized;
  try {
    localStorage.setItem(pinnedNavModulesStorageKey, JSON.stringify(normalized));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of pinnedNavModulesListeners) listener();
}

/** Toggles whether a module is pinned to the sidebar navigation bar, respecting `maxPinnedNavModules`. */
export function togglePinnedNavModule(
  id: string,
  validIds?: readonly string[],
): { ok: true; pinned: boolean } | { ok: false; reason: 'limit' } {
  const existing = validIds
    ? currentPinnedNavModules.filter((entry) => validIds.includes(entry))
    : [...currentPinnedNavModules];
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
  return useSyncExternalStore(subscribePinnedNavModules, () => currentPinnedNavModules);
}

const showMoreInNavBarStorageKey = 'cecilia:show-more-in-navbar';
const showMoreInNavBarListeners = new Set<() => void>();

function readShowMoreInNavBar(): boolean {
  try {
    const raw = localStorage.getItem(showMoreInNavBarStorageKey);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

let currentShowMoreInNavBar: boolean = readShowMoreInNavBar();

function subscribeShowMoreInNavBar(listener: () => void): () => void {
  showMoreInNavBarListeners.add(listener);
  return () => {
    showMoreInNavBarListeners.delete(listener);
  };
}

/** Updates whether the overflow "More" button is shown in the sidebar navigation bar, persisted in localStorage. */
export function setShowMoreInNavBar(next: boolean): void {
  if (next === currentShowMoreInNavBar) return;
  currentShowMoreInNavBar = next;
  try {
    localStorage.setItem(showMoreInNavBarStorageKey, next ? '1' : '0');
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of showMoreInNavBarListeners) listener();
}

/** Whether the overflow "More" button is shown in the sidebar navigation bar when unpinned modules exist. */
export function useShowMoreInNavBar(): boolean {
  return useSyncExternalStore(subscribeShowMoreInNavBar, () => currentShowMoreInNavBar);
}
