import { useSyncExternalStore } from 'react';

/** Identifiers of optional features toggled in the Toolbox settings section. */
export type ToolboxFeatureId = 'github-preview' | 'auto-pangu';

export const toolboxFeatures: readonly ToolboxFeatureId[] = ['github-preview', 'auto-pangu'];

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

/** Scope configuration for the Auto Pangu Toolbox feature. */
export interface AutoPanguOptions {
  /** Format text composed and sent by the current user (does not affect +1 repeat). */
  outgoing: boolean;
  /** Format incoming messages locally on render (does not mutate stored messages). */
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

/** Subscribes to whether incoming messages should be formatted with pangu when rendered. */
export function usePanguIncoming(): boolean {
  const enabled = useToolboxFeature('auto-pangu');
  const options = useAutoPanguOptions();
  return enabled && options.incoming;
}
