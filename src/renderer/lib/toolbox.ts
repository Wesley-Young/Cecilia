import { useSyncExternalStore } from 'react';

import { maxImageSummaryLength } from '#core/model/segment.ts';

/** Identifiers of optional features toggled in the Toolbox settings section. */
export type ToolboxFeatureId = 'github-preview' | 'auto-pangu' | 'image-summary' | 'up-to-reedit';

export const toolboxFeatures: readonly ToolboxFeatureId[] = [
  'github-preview',
  'auto-pangu',
  'image-summary',
  'up-to-reedit',
];

export interface ToolboxFeatureMeta {
  label: string;
  description: string;
  defaultEnabled: boolean;
}

export const toolboxFeatureMeta = {
  'github-preview': {
    label: 'GitHub 链接内联预览',
    description: '在消息下方预览 GitHub 仓库、Issue、PR 等',
    defaultEnabled: false,
  },
  'auto-pangu': {
    label: 'Auto Pangu',
    description: '在中文和西文、数字间自动插入空格',
    defaultEnabled: false,
  },
  'image-summary': {
    label: '自定义图片外显',
    description: '发送图片或动画表情时自动覆盖 summary',
    defaultEnabled: false,
  },
  'up-to-reedit': {
    label: '消息快速撤回',
    description: '输入框为空时，按 ↑ 键撤回刚发送的上一条消息并重新编辑',
    defaultEnabled: false,
  },
} satisfies Record<ToolboxFeatureId, ToolboxFeatureMeta>;

const storageKey = 'cecilia:toolbox';
const listeners = new Set<() => void>();

function isToolboxFeatureId(value: string): value is ToolboxFeatureId {
  return Object.hasOwn(toolboxFeatureMeta, value);
}

function readState(): Record<ToolboxFeatureId, boolean> {
  const result: Record<ToolboxFeatureId, boolean> = {
    'github-preview': toolboxFeatureMeta['github-preview'].defaultEnabled,
    'auto-pangu': toolboxFeatureMeta['auto-pangu'].defaultEnabled,
    'image-summary': toolboxFeatureMeta['image-summary'].defaultEnabled,
    'up-to-reedit': toolboxFeatureMeta['up-to-reedit'].defaultEnabled,
  };
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return result;
    for (const [key, value] of Object.entries(parsed)) {
      if (isToolboxFeatureId(key) && typeof value === 'boolean') {
        result[key] = value;
      }
    }
  } catch {
    // Fall back to defaults when storage is unavailable or corrupted.
  }
  return result;
}

let currentState: Record<ToolboxFeatureId, boolean> = readState();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reads whether a Toolbox feature is currently enabled. */
export function getToolboxFeature(id: ToolboxFeatureId): boolean {
  return currentState[id];
}

/** Enables or disables a Toolbox feature and persists the change in localStorage. */
export function setToolboxFeature(id: ToolboxFeatureId, enabled: boolean): void {
  if (currentState[id] === enabled) return;
  currentState = { ...currentState, [id]: enabled };
  try {
    localStorage.setItem(storageKey, JSON.stringify(currentState));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of listeners) listener();
}

/** Subscribes to whether a Toolbox feature is enabled. */
export function useToolboxFeature(id: ToolboxFeatureId): boolean {
  return useSyncExternalStore(subscribe, () => currentState[id]);
}

/** Configuration options for the GitHub inline preview Toolbox feature. */
export interface GitHubPreviewOptions {
  /** Scan plain text for GitHub shorthand references such as `owner/repo` and `owner/repo#1` (requires a PAT). */
  enhanced: boolean;
}

const defaultGitHubPreviewOptions: GitHubPreviewOptions = {
  enhanced: false,
};

const githubPreviewStorageKey = 'cecilia:toolbox:github-preview';
const githubPreviewListeners = new Set<() => void>();

function readGitHubPreviewOptions(): GitHubPreviewOptions {
  const result: GitHubPreviewOptions = { ...defaultGitHubPreviewOptions };
  try {
    const raw = localStorage.getItem(githubPreviewStorageKey);
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return result;
    const record = parsed as Record<string, unknown>;
    if (typeof record.enhanced === 'boolean') result.enhanced = record.enhanced;
  } catch {
    // Fall back to defaults when storage is unavailable or corrupted.
  }
  return result;
}

let currentGitHubPreviewOptions: GitHubPreviewOptions = readGitHubPreviewOptions();

function subscribeGitHubPreview(listener: () => void): () => void {
  githubPreviewListeners.add(listener);
  return () => {
    githubPreviewListeners.delete(listener);
  };
}

/** Reads the current GitHub preview options. */
export function getGitHubPreviewOptions(): GitHubPreviewOptions {
  return currentGitHubPreviewOptions;
}

/** Updates GitHub preview options and persists them in localStorage. */
export function setGitHubPreviewOptions(patch: Partial<GitHubPreviewOptions>): void {
  const next: GitHubPreviewOptions = {
    enhanced: patch.enhanced ?? currentGitHubPreviewOptions.enhanced,
  };
  if (next.enhanced === currentGitHubPreviewOptions.enhanced) return;
  currentGitHubPreviewOptions = next;
  try {
    localStorage.setItem(githubPreviewStorageKey, JSON.stringify(currentGitHubPreviewOptions));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of githubPreviewListeners) listener();
}

/** Subscribes to the GitHub preview options. */
export function useGitHubPreviewOptions(): GitHubPreviewOptions {
  return useSyncExternalStore(subscribeGitHubPreview, () => currentGitHubPreviewOptions);
}

/** Scope configuration for the Auto Pangu Toolbox feature. */
export interface AutoPanguOptions {
  /** Format text composed and sent by the current user (does not affect +1 repeat). */
  outgoing: boolean;
  /** Format all rendered messages locally without mutating stored messages (key kept as `incoming` for compatibility). */
  incoming: boolean;
}

const defaultAutoPanguOptions: AutoPanguOptions = {
  outgoing: true,
  incoming: true,
};

const autoPanguStorageKey = 'cecilia:toolbox:auto-pangu';
const autoPanguListeners = new Set<() => void>();

function readAutoPanguOptions(): AutoPanguOptions {
  const result: AutoPanguOptions = { ...defaultAutoPanguOptions };
  try {
    const raw = localStorage.getItem(autoPanguStorageKey);
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return result;
    const record = parsed as Record<string, unknown>;
    if (typeof record.outgoing === 'boolean') result.outgoing = record.outgoing;
    if (typeof record.incoming === 'boolean') result.incoming = record.incoming;
  } catch {
    // Fall back to defaults when storage is unavailable or corrupted.
  }
  return result;
}

let currentAutoPanguOptions: AutoPanguOptions = readAutoPanguOptions();

function subscribeAutoPangu(listener: () => void): () => void {
  autoPanguListeners.add(listener);
  return () => {
    autoPanguListeners.delete(listener);
  };
}

/** Reads the current Auto Pangu scope options. */
export function getAutoPanguOptions(): AutoPanguOptions {
  return currentAutoPanguOptions;
}

/** Updates Auto Pangu scope options and persists them in localStorage. */
export function setAutoPanguOptions(patch: Partial<AutoPanguOptions>): void {
  const next: AutoPanguOptions = {
    outgoing: patch.outgoing ?? currentAutoPanguOptions.outgoing,
    incoming: patch.incoming ?? currentAutoPanguOptions.incoming,
  };
  if (next.outgoing === currentAutoPanguOptions.outgoing && next.incoming === currentAutoPanguOptions.incoming) return;
  currentAutoPanguOptions = next;
  try {
    localStorage.setItem(autoPanguStorageKey, JSON.stringify(currentAutoPanguOptions));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of autoPanguListeners) listener();
}

/** Subscribes to the Auto Pangu scope options. */
export function useAutoPanguOptions(): AutoPanguOptions {
  return useSyncExternalStore(subscribeAutoPangu, () => currentAutoPanguOptions);
}

/** Whether newly composed outgoing messages should be formatted with pangu before sending. */
export function shouldPanguOutgoing(): boolean {
  return currentState['auto-pangu'] && currentAutoPanguOptions.outgoing;
}

/** Subscribes to whether rendered messages (both incoming and outgoing) should be formatted with pangu. */
export function usePanguRender(): boolean {
  const enabled = useToolboxFeature('auto-pangu');
  const options = useAutoPanguOptions();
  return enabled && options.incoming;
}

/** Default custom summary text used when the image summary override feature is enabled. */
export const defaultCustomImageSummary = '[发自我的 Cecilia]';

const imageSummaryStorageKey = 'cecilia:toolbox:image-summary';
const imageSummaryListeners = new Set<() => void>();

function readCustomImageSummary(): string {
  try {
    const raw = localStorage.getItem(imageSummaryStorageKey);
    if (raw === null) return defaultCustomImageSummary;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > maxImageSummaryLength) return defaultCustomImageSummary;
    return trimmed;
  } catch {
    return defaultCustomImageSummary;
  }
}

let currentCustomImageSummary: string = readCustomImageSummary();

function subscribeImageSummary(listener: () => void): () => void {
  imageSummaryListeners.add(listener);
  return () => {
    imageSummaryListeners.delete(listener);
  };
}

/** Reads the configured custom summary text for outgoing images and stickers. */
export function getCustomImageSummary(): string {
  return currentCustomImageSummary;
}

/** Updates the custom image summary text and persists it in localStorage; empty values restore the default. */
export function setCustomImageSummary(value: string): void {
  const trimmed = value.trim().slice(0, maxImageSummaryLength);
  const next = trimmed || defaultCustomImageSummary;
  if (next === currentCustomImageSummary) return;
  currentCustomImageSummary = next;
  try {
    localStorage.setItem(imageSummaryStorageKey, currentCustomImageSummary);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of imageSummaryListeners) listener();
}

/** Subscribes to the configured custom image summary text. */
export function useCustomImageSummary(): string {
  return useSyncExternalStore(subscribeImageSummary, () => currentCustomImageSummary);
}

/** Returns the custom summary override for outgoing images and stickers, or undefined when disabled. */
export function getOutgoingImageSummary(): string | undefined {
  if (!currentState['image-summary']) return undefined;
  return currentCustomImageSummary;
}
