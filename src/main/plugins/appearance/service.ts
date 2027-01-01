import { serviceToken } from '@fraqjs/kernel';
import { systemPreferences } from 'electron';

import type { AppearancePrefs, ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { SystemAccentState } from '#main/shell-rpc.ts';
import { appearanceCss, windowBackground } from './colors.ts';

/** Reads the OS accent color as `#rrggbb`; `null` where the platform has none or reports something unusable. */
function readSystemAccent() {
  try {
    const raw = systemPreferences.getAccentColor();
    if (typeof raw !== 'string') return null;
    const hex = raw.replace(/^#/, '');
    return /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex) ? `#${hex.slice(0, 6).toLowerCase()}` : null;
  } catch {
    return null;
  }
}

/** Turns the appearance preferences and the OS accent color into the window's stylesheet and background color. */
export class AppearanceService {
  static readonly token = serviceToken<AppearanceService>('cecilia/AppearanceService');
  private readonly prefs: ShellPrefsStore;
  private readonly accentListeners = new Set<(state: SystemAccentState | null) => void>();
  private readonly changeListeners = new Set<() => void>();
  private systemAccent: string | null = null;
  private lastAppearance: AppearancePrefs;
  private macAccentSubscription: number | undefined;
  private offPrefs: (() => void) | undefined;
  private readonly onSystemAccentChanged = () => this.syncSystemAccent();

  constructor(prefs: ShellPrefsStore) {
    this.prefs = prefs;
    this.lastAppearance = prefs.get().appearance;
  }

  /** Starts following the OS accent color and appearance preference changes. */
  start() {
    this.systemAccent = readSystemAccent();
    this.offPrefs = this.prefs.onChange((next) => {
      const changed = (Object.keys(next.appearance) as (keyof AppearancePrefs)[]).some(
        (key) => next.appearance[key] !== this.lastAppearance[key],
      );
      this.lastAppearance = next.appearance;
      if (changed) this.notifyChange();
    });
    if (process.platform === 'darwin') {
      this.macAccentSubscription = systemPreferences.subscribeNotification(
        'AppleColorPreferencesChangedNotification',
        this.onSystemAccentChanged,
      );
    } else {
      systemPreferences.on('accent-color-changed', this.onSystemAccentChanged);
    }
  }

  /** Re-reads the OS accent color, e.g. after the system theme changed. */
  syncSystemAccent() {
    const next = readSystemAccent();
    if (next === this.systemAccent) return;
    this.systemAccent = next;
    for (const listener of this.accentListeners) listener({ color: next });
    this.notifyChange();
  }

  getSystemAccent(): SystemAccentState {
    return { color: this.systemAccent };
  }

  /** Emits the latest OS accent color whenever it changes, or `null` when the service disposes. */
  onSystemAccentChange(listener: (state: SystemAccentState | null) => void): () => void {
    this.accentListeners.add(listener);
    return () => {
      this.accentListeners.delete(listener);
    };
  }

  /** Fires whenever the stylesheet or window background would come out differently. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  css(): string {
    const prefs = this.prefs.get().appearance;
    return appearanceCss({
      prefs: process.platform === 'darwin' ? prefs : { ...prefs, fontStyle: 'antialiased' },
      systemAccent: this.systemAccent,
    });
  }

  windowBackground(dark: boolean): string {
    return windowBackground({ prefs: this.prefs.get().appearance, systemAccent: this.systemAccent }, dark);
  }

  private notifyChange() {
    for (const listener of this.changeListeners) listener();
  }

  dispose() {
    this.offPrefs?.();
    this.offPrefs = undefined;
    if (this.macAccentSubscription !== undefined) {
      systemPreferences.unsubscribeNotification(this.macAccentSubscription);
      this.macAccentSubscription = undefined;
    }
    systemPreferences.off('accent-color-changed', this.onSystemAccentChanged);
    for (const listener of this.accentListeners) listener(null);
    this.accentListeners.clear();
    this.changeListeners.clear();
  }
}
