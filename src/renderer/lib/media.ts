import { QueryObserver } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { queryClient, type ShellOutputs, shell } from './rpc.ts';

export type MotionMode = ShellOutputs['prefs']['get']['motionMode'];

export const motionModes: readonly MotionMode[] = ['system', 'full', 'reduce'];

export const motionModeLabels = {
  system: '跟随系统',
  full: '开启',
  reduce: '减少',
} satisfies Record<MotionMode, string>;

export function isMotionMode(value: string): value is MotionMode {
  return (motionModes as readonly string[]).includes(value);
}

const legacyMotionHintStorageKey = 'cecilia:motion-mode';

function clearLegacyMotionHint(): void {
  try {
    localStorage.removeItem(legacyMotionHintStorageKey);
  } catch {
    // Ignore storage removal failures in restricted environments.
  }
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getReducedMotion(): boolean {
  return document.documentElement.dataset.motion === 'reduce';
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getReducedMotion);
}

/** Share one preference observer and one OS listener across all animated faces and views. */
export function syncMotion(): void {
  clearLegacyMotionHint();
  const system = window.matchMedia('(prefers-reduced-motion: reduce)');
  const motion = new QueryObserver(queryClient, {
    ...shell.prefs.get.queryOptions(),
    select: (prefs) => prefs.motionMode,
  });
  const apply = () => {
    const mode = motion.getCurrentResult().data ?? 'system';
    const resolved = mode === 'system' ? (system.matches ? 'reduce' : 'full') : mode;
    const { dataset } = document.documentElement;
    if (dataset.motion === resolved) return;
    dataset.motion = resolved;
    for (const listener of listeners) listener();
  };
  motion.subscribe(apply);
  system.addEventListener('change', apply);
  apply();
}
