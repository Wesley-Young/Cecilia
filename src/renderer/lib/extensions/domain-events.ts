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

function sameAccountSnapshot(a: ExtensionAccountSnapshot, b: ExtensionAccountSnapshot): boolean {
  return (
    a.online === b.online &&
    a.self?.uin === b.self?.uin &&
    a.self?.nickname === b.self?.nickname &&
    a.profileId === b.profileId &&
    a.loginState === b.loginState &&
    a.profile?.id === b.profile?.id &&
    a.profile?.uin === b.profile?.uin &&
    a.profile?.nickname === b.profile?.nickname
  );
}

/** Updates the live signed-in account snapshot and emits `account:changed` when anything actually changed. */
export function setExtensionAccountSnapshot(next: ExtensionAccountSnapshot) {
  const normalized: ExtensionAccountSnapshot = Object.freeze({
    online: next.online,
    self: next.self ? Object.freeze({ uin: next.self.uin, nickname: next.self.nickname }) : null,
    ...(next.profileId !== undefined ? { profileId: next.profileId } : {}),
    ...(next.loginState !== undefined ? { loginState: next.loginState } : {}),
    ...(next.profile !== undefined
      ? {
          profile: next.profile
            ? Object.freeze({
                id: next.profile.id,
                uin: next.profile.uin,
                nickname: next.profile.nickname,
              })
            : null,
        }
      : {}),
  });
  if (sameAccountSnapshot(accountSnapshot, normalized)) return;
  accountSnapshot = normalized;
  for (const listener of accountListeners) listener();
  emitDomainEvent('account:changed', accountSnapshot);
}

/** Partially updates the account snapshot while preserving untouched fields (e.g. saved profile metadata). */
export function patchExtensionAccountSnapshot(patch: Partial<ExtensionAccountSnapshot>) {
  setExtensionAccountSnapshot({
    ...accountSnapshot,
    ...patch,
  });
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
