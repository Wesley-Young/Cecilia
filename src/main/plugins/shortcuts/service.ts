import { chordAccelerator, resolveKeybindings, sameChords } from '@acidify/cecilia-core/model/keybinding';
import { serviceToken } from '@fraqjs/kernel';
import { globalShortcut } from 'electron';

import type { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';

/** Registers the shortcuts that work while the window is in the background. */
export class GlobalShortcutService {
  static readonly token = serviceToken<GlobalShortcutService>('cecilia/GlobalShortcutService');
  private readonly prefs: ShellPrefsStore;
  private readonly window: WindowService;
  /** The chords last asked for; `undefined` before the first registration. */
  private chords: readonly string[] | undefined;
  private registered: string[] = [];
  private failed: string[] = [];
  private offPrefs: (() => void) | undefined;

  constructor(prefs: ShellPrefsStore, window: WindowService) {
    this.prefs = prefs;
    this.window = window;
  }

  start() {
    this.offPrefs = this.prefs.onChange(() => this.sync());
    this.sync();
  }

  private sync() {
    const chords = resolveKeybindings(this.prefs.get().keybindings, process.platform === 'darwin')['window.toggle'];
    if (this.chords && sameChords(chords, this.chords)) return;
    this.chords = chords;
    this.release();
    for (const chord of chords) {
      const accelerator = chordAccelerator(chord);
      let registered = false;
      try {
        // A key another program holds is refused without an error.
        registered = accelerator !== undefined && globalShortcut.register(accelerator, () => this.window.toggle());
      } catch {
        // Electron throws on a key it cannot express as an accelerator.
      }
      if (registered && accelerator) this.registered.push(accelerator);
      else this.failed.push(chord);
    }
  }

  private release() {
    for (const accelerator of this.registered) globalShortcut.unregister(accelerator);
    this.registered = [];
    this.failed = [];
  }

  /** The system-wide chords that could not be registered, usually because another program holds them. */
  getFailed(): string[] {
    return [...this.failed];
  }

  dispose() {
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.release();
  }
}
