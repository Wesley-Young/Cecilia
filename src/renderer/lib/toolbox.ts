import { useSyncExternalStore } from 'react';

/** Identifiers of optional features toggled in the Toolbox settings section. */
export type ToolboxFeatureId = 'github-preview';

export const toolboxFeatures: readonly ToolboxFeatureId[] = ['github-preview'];

export interface ToolboxFeatureMeta {
  label: string;
  description: string;
  defaultEnabled: boolean;
}

export const toolboxFeatureMeta = {
  'github-preview': {
    label: 'GitHub 链接内联预览',
    description: '在消息下方预览 GitHub 仓库、Issue、PR、Release、提交、代码片段与主页',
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
