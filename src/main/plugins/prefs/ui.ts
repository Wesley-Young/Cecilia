/** What the top-left sidebar header displays while online: the signed-in account or the Cecilia logo. */
export type SidebarHeaderMode = 'account' | 'brand';

/** Whether scrolled messages pass beneath the floating composer or disappear inside its top edge. */
export type ComposerMessageFlow = 'passthrough' | 'clip';

/** Ordered layout of the composer bottom toolbar; when shown, the send button is always pinned to the far right. */
export interface ComposerToolbarLayout {
  left: string[];
  right: string[];
  /** Explicitly hidden tool button IDs so newly installed extensions still appear on their default side. */
  hidden: string[];
  showSend: boolean;
}

/**
 * Ordered layout of configurable buttons in the chat header action bar.
 * The group members button is excluded from configuration and always shown.
 */
export interface ChatHeaderButtonsLayout {
  visible: string[];
  /** Explicitly hidden action keys (`<extensionId>:<slotId>`) so newly installed extensions still appear by default. */
  hidden: string[];
}

/** Renderer UI and interaction preferences persisted under `shell-prefs.json` -> `ui`. */
export interface UiPrefs {
  sidebarHeader: SidebarHeaderMode;
  composerMessageFlow: ComposerMessageFlow;
  confirmExternalLinks: boolean;
  focusComposerOnOpen: boolean;
  typeToFocusComposer: boolean;
  assistantPinned: boolean;
  memberPanelOpen: boolean;
  upToReedit: boolean;
  mentionOnReply: boolean;
  showFriendRemarkInGroup: boolean;
  composerButtons: ComposerToolbarLayout;
  chatHeaderButtons: ChatHeaderButtonsLayout;
  pinnedNavModules: string[];
  showMoreInNavBar: boolean;
}

export type UiPrefsPatch = Partial<UiPrefs>;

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

export const defaultComposerToolbarLayout: ComposerToolbarLayout = {
  left: ['file', 'voice'],
  right: ['face', 'superFace', 'customFace'],
  hidden: [],
  showSend: true,
};

export const defaultChatHeaderButtonsLayout: ChatHeaderButtonsLayout = {
  visible: [],
  hidden: [],
};

export const defaultUiPrefs: UiPrefs = {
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
  composerButtons: defaultComposerToolbarLayout,
  chatHeaderButtons: defaultChatHeaderButtonsLayout,
  pinnedNavModules: [qzoneNavModuleId],
  showMoreInNavBar: true,
};

function isSidebarHeaderMode(value: unknown): value is SidebarHeaderMode {
  return value === 'account' || value === 'brand';
}

function isComposerMessageFlow(value: unknown): value is ComposerMessageFlow {
  return value === 'passthrough' || value === 'clip';
}

function isValidToolButtonId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && value !== 'send';
}

function isValidHeaderActionKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 160;
}

function normalizeChatHeaderButtonsLayout(raw: unknown, fallback: ChatHeaderButtonsLayout): ChatHeaderButtonsLayout {
  if (!raw || typeof raw !== 'object') return cloneChatHeaderButtonsLayout(fallback);
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.visible) && !Array.isArray(record.hidden)) {
    return cloneChatHeaderButtonsLayout(fallback);
  }
  const seen = new Set<string>();
  const visible: string[] = [];
  const hidden: string[] = [];
  const rawVisible = Array.isArray(record.visible) ? record.visible : fallback.visible;
  const rawHidden = Array.isArray(record.hidden) ? record.hidden : fallback.hidden;
  for (const item of rawVisible) {
    if (isValidHeaderActionKey(item) && !seen.has(item)) {
      seen.add(item);
      visible.push(item);
    }
  }
  for (const item of rawHidden) {
    if (isValidHeaderActionKey(item) && !seen.has(item)) {
      seen.add(item);
      hidden.push(item);
    }
  }
  return { visible, hidden };
}

function normalizeComposerToolbarLayout(raw: unknown, fallback: ComposerToolbarLayout): ComposerToolbarLayout {
  if (!raw || typeof raw !== 'object') return cloneComposerToolbarLayout(fallback);
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.left) && !Array.isArray(record.right) && typeof record.showSend !== 'boolean') {
    return cloneComposerToolbarLayout(fallback);
  }
  const seen = new Set<string>();
  const left: string[] = [];
  const right: string[] = [];
  const hidden: string[] = [];
  const rawLeft = Array.isArray(record.left) ? record.left : fallback.left;
  const rawRight = Array.isArray(record.right) ? record.right : fallback.right;
  for (const item of rawLeft) {
    if (isValidToolButtonId(item) && !seen.has(item)) {
      seen.add(item);
      left.push(item);
    }
  }
  for (const item of rawRight) {
    if (isValidToolButtonId(item) && !seen.has(item)) {
      seen.add(item);
      right.push(item);
    }
  }
  if (Array.isArray(record.hidden)) {
    for (const item of record.hidden) {
      if (isValidToolButtonId(item) && !seen.has(item)) {
        seen.add(item);
        hidden.push(item);
      }
    }
  }
  const showSend = typeof record.showSend === 'boolean' ? record.showSend : fallback.showSend;
  return { left, right, hidden, showSend };
}

function normalizePinnedNavModules(raw: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const rawTrimmed = item.trim();
    const trimmed = legacyPinnedNavModuleMap[rawTrimmed] ?? rawTrimmed;
    if (!trimmed || trimmed.length > 128 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxPinnedNavModules) break;
  }
  return result;
}

function cloneComposerToolbarLayout(layout: ComposerToolbarLayout): ComposerToolbarLayout {
  return {
    left: [...layout.left],
    right: [...layout.right],
    hidden: [...layout.hidden],
    showSend: layout.showSend,
  };
}

function cloneChatHeaderButtonsLayout(layout: ChatHeaderButtonsLayout): ChatHeaderButtonsLayout {
  return {
    visible: [...layout.visible],
    hidden: [...layout.hidden],
  };
}

export function cloneUiPrefs(ui: UiPrefs): UiPrefs {
  return {
    ...ui,
    composerButtons: cloneComposerToolbarLayout(ui.composerButtons),
    chatHeaderButtons: cloneChatHeaderButtonsLayout(ui.chatHeaderButtons),
    pinnedNavModules: [...ui.pinnedNavModules],
  };
}

export function mergeUiPrefs(base: UiPrefs, raw: unknown): UiPrefs {
  if (!raw || typeof raw !== 'object') return cloneUiPrefs(base);
  const record = raw as Record<string, unknown>;
  return {
    sidebarHeader: isSidebarHeaderMode(record.sidebarHeader) ? record.sidebarHeader : base.sidebarHeader,
    composerMessageFlow: isComposerMessageFlow(record.composerMessageFlow)
      ? record.composerMessageFlow
      : base.composerMessageFlow,
    confirmExternalLinks:
      typeof record.confirmExternalLinks === 'boolean' ? record.confirmExternalLinks : base.confirmExternalLinks,
    focusComposerOnOpen:
      typeof record.focusComposerOnOpen === 'boolean' ? record.focusComposerOnOpen : base.focusComposerOnOpen,
    typeToFocusComposer:
      typeof record.typeToFocusComposer === 'boolean' ? record.typeToFocusComposer : base.typeToFocusComposer,
    assistantPinned: typeof record.assistantPinned === 'boolean' ? record.assistantPinned : base.assistantPinned,
    memberPanelOpen: typeof record.memberPanelOpen === 'boolean' ? record.memberPanelOpen : base.memberPanelOpen,
    upToReedit: typeof record.upToReedit === 'boolean' ? record.upToReedit : base.upToReedit,
    mentionOnReply: typeof record.mentionOnReply === 'boolean' ? record.mentionOnReply : base.mentionOnReply,
    showFriendRemarkInGroup:
      typeof record.showFriendRemarkInGroup === 'boolean'
        ? record.showFriendRemarkInGroup
        : base.showFriendRemarkInGroup,
    composerButtons:
      record.composerButtons === undefined
        ? cloneComposerToolbarLayout(base.composerButtons)
        : normalizeComposerToolbarLayout(record.composerButtons, base.composerButtons),
    chatHeaderButtons:
      record.chatHeaderButtons === undefined
        ? cloneChatHeaderButtonsLayout(base.chatHeaderButtons)
        : normalizeChatHeaderButtonsLayout(record.chatHeaderButtons, base.chatHeaderButtons),
    pinnedNavModules:
      record.pinnedNavModules === undefined
        ? [...base.pinnedNavModules]
        : normalizePinnedNavModules(record.pinnedNavModules, base.pinnedNavModules),
    showMoreInNavBar: typeof record.showMoreInNavBar === 'boolean' ? record.showMoreInNavBar : base.showMoreInNavBar,
  };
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

function sameChatHeaderButtonsLayout(a: ChatHeaderButtonsLayout, b: ChatHeaderButtonsLayout) {
  return sameStringArray(a.visible, b.visible) && sameStringArray(a.hidden, b.hidden);
}

export function sameUiPrefs(a: UiPrefs, b: UiPrefs): boolean {
  return (
    a.sidebarHeader === b.sidebarHeader &&
    a.composerMessageFlow === b.composerMessageFlow &&
    a.confirmExternalLinks === b.confirmExternalLinks &&
    a.focusComposerOnOpen === b.focusComposerOnOpen &&
    a.typeToFocusComposer === b.typeToFocusComposer &&
    a.assistantPinned === b.assistantPinned &&
    a.memberPanelOpen === b.memberPanelOpen &&
    a.upToReedit === b.upToReedit &&
    a.mentionOnReply === b.mentionOnReply &&
    a.showFriendRemarkInGroup === b.showFriendRemarkInGroup &&
    sameComposerToolbarLayout(a.composerButtons, b.composerButtons) &&
    sameChatHeaderButtonsLayout(a.chatHeaderButtons, b.chatHeaderButtons) &&
    sameStringArray(a.pinnedNavModules, b.pinnedNavModules) &&
    a.showMoreInNavBar === b.showMoreInNavBar
  );
}
