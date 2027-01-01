import type { ExtensionPermission } from '@acidify/cecilia-core/model/extension';
import { useSyncExternalStore } from 'react';

import { shellClient } from '@/lib/rpc';
import { hasMessageRowRenderer, invalidateMessageRowLayout } from './registry';
import type { Disposable } from './types';

interface ExtensionEventChannel {
  listeners: Map<string, Set<(payload: unknown) => void>>;
  subscription: { unsubscribe: () => void };
}

const essentialIds = new Set<string>();
const configStore = new Map<string, Record<string, unknown>>();
const permissionStore = new Map<string, ReadonlySet<ExtensionPermission>>();
const configListeners = new Map<string, Set<() => void>>();
const configChangeCallbacks = new Map<string, Set<(config: Record<string, unknown>) => void>>();
const eventChannels = new Map<string, ExtensionEventChannel>();
const rendererErrors = new Map<string, string>();
const errorListeners = new Set<() => void>();
let errorSnapshot: ReadonlyMap<string, string> = new Map();
const emptyConfig: Record<string, unknown> = Object.freeze({});

function notifyConfig(id: string, next: Record<string, unknown>) {
  const listeners = configListeners.get(id);
  if (listeners) {
    for (const listener of listeners) listener();
  }
  const callbacks = configChangeCallbacks.get(id);
  if (callbacks) {
    for (const cb of callbacks) {
      try {
        cb({ ...next });
      } catch (error) {
        console.error(`[extension:${id}] config onChange listener failed`, error);
      }
    }
  }
  if (hasMessageRowRenderer(id)) invalidateMessageRowLayout();
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(bRec, key) || !deepEqualJson(aRec[key], bRec[key])) return false;
  }
  return true;
}

export function getEssentialExtensionIds(): ReadonlySet<string> {
  return essentialIds;
}

export function addEssentialExtensionId(id: string) {
  essentialIds.add(id);
}

export function replaceEssentialExtensionIds(ids: Iterable<string>) {
  essentialIds.clear();
  for (const id of ids) essentialIds.add(id);
}

export function syncExtensionPermissionsAndConfig(
  id: string,
  permissions: readonly ExtensionPermission[],
  config: Record<string, unknown>,
) {
  permissionStore.set(id, new Set(permissions));
  const prevConfig = configStore.get(id);
  if (!prevConfig || !deepEqualJson(prevConfig, config)) {
    const nextConfig = { ...config };
    configStore.set(id, nextConfig);
    notifyConfig(id, nextConfig);
  }
}

export function setRendererError(id: string, message: string | undefined) {
  if (message === undefined) {
    if (!rendererErrors.delete(id)) return;
  } else {
    if (rendererErrors.get(id) === message) return;
    rendererErrors.set(id, message);
  }
  errorSnapshot = new Map(rendererErrors);
  for (const listener of errorListeners) listener();
}

export function useRendererExtensionErrors(): ReadonlyMap<string, string> {
  return useSyncExternalStore(
    (listener) => {
      errorListeners.add(listener);
      return () => {
        errorListeners.delete(listener);
      };
    },
    () => errorSnapshot,
  );
}

export function getExtensionConfig<T extends Record<string, unknown> = Record<string, unknown>>(id: string): T {
  return (configStore.get(id) ?? emptyConfig) as T;
}

export function useExtensionConfig<T extends Record<string, unknown> = Record<string, unknown>>(id: string): T {
  return useSyncExternalStore(
    (listener) => {
      let set = configListeners.get(id);
      if (!set) {
        set = new Set();
        configListeners.set(id, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    () => (configStore.get(id) ?? emptyConfig) as T,
  );
}

export function subscribeExtensionConfigChange(
  id: string,
  listener: (config: Record<string, unknown>) => void,
): Disposable {
  let set = configChangeCallbacks.get(id);
  if (!set) {
    set = new Set();
    configChangeCallbacks.set(id, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function subscribeExtensionEvent(id: string, event: string, listener: (payload: unknown) => void): Disposable {
  let channel = eventChannels.get(id);
  if (!channel) {
    const listeners = new Map<string, Set<(payload: unknown) => void>>();
    const subscription = shellClient.extensions.events.subscribe(
      { id },
      {
        onData(message) {
          const handlers = listeners.get(message.event);
          if (!handlers) return;
          for (const handler of [...handlers]) {
            try {
              handler(message.payload);
            } catch (error) {
              console.error(`[extension:${id}] event listener "${message.event}" failed`, error);
            }
          }
        },
        onError(error) {
          console.error(`[extension:${id}] event subscription error`, error);
        },
      },
    );
    channel = { listeners, subscription };
    eventChannels.set(id, channel);
  }

  let handlers = channel.listeners.get(event);
  if (!handlers) {
    handlers = new Set();
    channel.listeners.set(event, handlers);
  }
  handlers.add(listener);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = eventChannels.get(id);
    if (!current) return;
    const set = current.listeners.get(event);
    set?.delete(listener);
    if (set && set.size === 0) current.listeners.delete(event);
    if (current.listeners.size === 0) {
      eventChannels.delete(id);
      current.subscription.unsubscribe();
    }
  };
}

export function hasExtensionPermission(id: string, permission: ExtensionPermission): boolean {
  if (essentialIds.has(id)) return true;
  return permissionStore.get(id)?.has(permission) ?? false;
}

export function assertExtensionPermission(id: string, permission: ExtensionPermission) {
  if (!hasExtensionPermission(id, permission)) {
    throw new Error(`插件 ${id} 未声明 ${permission} 权限`);
  }
}
