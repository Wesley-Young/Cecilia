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

/** Renderer UI and interaction preferences persisted under `shell-prefs.json` -> `ui`. */
export interface UiPrefs {
  sidebarHeader: SidebarHeaderMode;
  composerMessageFlow: ComposerMessageFlow;
  windowTitle: string;
  slashFaceMenu: boolean;
  customFaceSuggest: boolean;
  confirmExternalLinks: boolean;
  focusComposerOnOpen: boolean;
  typeToFocusComposer: boolean;
  assistantPinned: boolean;
  memberPanelOpen: boolean;
  upToReedit: boolean;
  mentionOnReply: boolean;
  composerButtons: ComposerToolbarLayout;
  pinnedNavModules: string[];
  showMoreInNavBar: boolean;
}

export type UiPrefsPatch = Partial<UiPrefs>;

export const defaultWindowTitleTemplate = '{app}';
export const maxWindowTitleTemplateLength = 200;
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
  left: ['file'],
  right: ['face', 'superFace', 'customFace'],
  hidden: [],
  showSend: true,
};

export const defaultUiPrefs: UiPrefs = {
  sidebarHeader: 'account',
  composerMessageFlow: 'passthrough',
  windowTitle: defaultWindowTitleTemplate,
  slashFaceMenu: false,
  customFaceSuggest: false,
  confirmExternalLinks: true,
  focusComposerOnOpen: true,
  typeToFocusComposer: true,
  assistantPinned: false,
  memberPanelOpen: true,
  upToReedit: false,
  mentionOnReply: false,
  composerButtons: defaultComposerToolbarLayout,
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

export function cloneUiPrefs(ui: UiPrefs): UiPrefs {
  return {
    ...ui,
    composerButtons: cloneComposerToolbarLayout(ui.composerButtons),
    pinnedNavModules: [...ui.pinnedNavModules],
  };
}

export function mergeUiPrefs(base: UiPrefs, raw: unknown): UiPrefs {
  if (!raw || typeof raw !== 'object') return cloneUiPrefs(base);
  const record = raw as Record<string, unknown>;
  const windowTitle =
    typeof record.windowTitle === 'string' && record.windowTitle.length <= maxWindowTitleTemplateLength
      ? record.windowTitle
      : base.windowTitle;
  return {
    sidebarHeader: isSidebarHeaderMode(record.sidebarHeader) ? record.sidebarHeader : base.sidebarHeader,
    composerMessageFlow: isComposerMessageFlow(record.composerMessageFlow)
      ? record.composerMessageFlow
      : base.composerMessageFlow,
    windowTitle,
    slashFaceMenu: typeof record.slashFaceMenu === 'boolean' ? record.slashFaceMenu : base.slashFaceMenu,
    customFaceSuggest:
      typeof record.customFaceSuggest === 'boolean' ? record.customFaceSuggest : base.customFaceSuggest,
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
    composerButtons:
      record.composerButtons === undefined
        ? cloneComposerToolbarLayout(base.composerButtons)
        : normalizeComposerToolbarLayout(record.composerButtons, base.composerButtons),
    pinnedNavModules:
      record.pinnedNavModules === undefined
        ? [...base.pinnedNavModules]
        : normalizePinnedNavModules(record.pinnedNavModules, base.pinnedNavModules),
    showMoreInNavBar: typeof record.showMoreInNavBar === 'boolean' ? record.showMoreInNavBar : base.showMoreInNavBar,
  };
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

export function sameUiPrefs(a: UiPrefs, b: UiPrefs): boolean {
  return (
    a.sidebarHeader === b.sidebarHeader &&
    a.composerMessageFlow === b.composerMessageFlow &&
    a.windowTitle === b.windowTitle &&
    a.slashFaceMenu === b.slashFaceMenu &&
    a.customFaceSuggest === b.customFaceSuggest &&
    a.confirmExternalLinks === b.confirmExternalLinks &&
    a.focusComposerOnOpen === b.focusComposerOnOpen &&
    a.typeToFocusComposer === b.typeToFocusComposer &&
    a.assistantPinned === b.assistantPinned &&
    a.memberPanelOpen === b.memberPanelOpen &&
    a.upToReedit === b.upToReedit &&
    a.mentionOnReply === b.mentionOnReply &&
    sameComposerToolbarLayout(a.composerButtons, b.composerButtons) &&
    sameStringArray(a.pinnedNavModules, b.pinnedNavModules) &&
    a.showMoreInNavBar === b.showMoreInNavBar
  );
}
