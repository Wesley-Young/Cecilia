import { useSyncExternalStore } from 'react';

import type { Disposable, ExtensionAccountSnapshot, ExtensionDomainEventMap, ExtensionDomainEventName } from './types';

let accountSnapshot: ExtensionAccountSnapshot = Object.freeze({ online: false, self: null });
const accountListeners = new Set<() => void>();

type EventListener = (payload: unknown) => void;
const domainListeners = new Map<ExtensionDomainEventName, Set<EventListener>>();

export function getExtensionAccountSnapshot(): ExtensionAccountSnapshot {
  return accountSnapshot;
}

export function useExtensionAccountSnapshot(): ExtensionAccountSnapshot {
  return useSyncExternalStore(
    (listener) => {
      accountListeners.add(listener);
      return () => {
        accountListeners.delete(listener);
      };
    },
    () => accountSnapshot,
  );
}

/** Updates the live signed-in account snapshot and emits `account:changed` when anything actually changed. */
export function setExtensionAccountSnapshot(next: ExtensionAccountSnapshot) {
  if (
    accountSnapshot.online === next.online &&
    accountSnapshot.self?.uin === next.self?.uin &&
    accountSnapshot.self?.nickname === next.self?.nickname
  ) {
    return;
  }
  accountSnapshot = Object.freeze({
    online: next.online,
    self: next.self ? { uin: next.self.uin, nickname: next.self.nickname } : null,
  });
  for (const listener of accountListeners) listener();
  emitDomainEvent('account:changed', accountSnapshot);
}

/** Emits a typed domain event to all subscribed renderer extensions, isolating listener failures. */
export function emitDomainEvent<K extends ExtensionDomainEventName>(event: K, payload: ExtensionDomainEventMap[K]) {
  const listeners = domainListeners.get(event);
  if (!listeners || listeners.size === 0) return;
  for (const listener of [...listeners]) {
    try {
      listener(payload);
    } catch (error) {
      console.error(`[extension] domain event "${event}" listener failed`, error);
    }
  }
}

export function subscribeDomainEvent<K extends ExtensionDomainEventName>(
  event: K,
  listener: (payload: ExtensionDomainEventMap[K]) => void,
): Disposable {
  let set = domainListeners.get(event);
  if (!set) {
    set = new Set();
    domainListeners.set(event, set);
  }
  const wrapped = listener as EventListener;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
  };
}
