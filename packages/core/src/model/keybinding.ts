/**
 * Where an action's keys are listened for, from the widest reach down:
 *
 * - `system`: anywhere, also while the window is in the background.
 * - `menu`: the application menu, which hears them wherever the keyboard is inside the window.
 * - `frame`: the window itself, also above a dialog; a viewer's own use of a key comes first.
 * - `window`: anywhere inside the window, except while a dialog, menu or viewer has the keyboard.
 * - The others: only while their part of the interface has the keyboard.
 *
 * One key press does one thing, so two actions share a key only where they never listen together: see
 * `contextsOverlap`.
 */
export type KeybindingContext =
  | 'system'
  | 'menu'
  | 'frame'
  | 'window'
  | 'selection'
  | 'sidebar'
  | 'composer'
  | 'image-viewer'
  | 'video-viewer';

/**
 * Every action a key can be bound to, with the keys it starts with. `Mod` stands for Cmd on macOS and Ctrl elsewhere;
 * `mac` replaces the keys there.
 */
const actions = {
  'window.toggle': { context: 'system', keys: [] },
  'window.close': { context: 'frame', keys: ['Mod+KeyW'] },
  'window.minimize': { context: 'frame', keys: ['Mod+KeyM'] },
  'chat.next': { context: 'window', keys: ['Ctrl+Tab'] },
  'chat.previous': { context: 'window', keys: ['Ctrl+Shift+Tab'] },
  'chat.nextUnread': { context: 'window', keys: [] },
  'chat.close': { context: 'window', keys: [] },
  'chat.bottom': { context: 'window', keys: ['Mod+End'], mac: ['Mod+ArrowDown'] },
  'chat.search': { context: 'window', keys: ['Mod+Shift+KeyF'] },
  'chat.members': { context: 'window', keys: [] },
  'chat.exitSelection': { context: 'selection', keys: ['Escape'] },
  'nav.chats': { context: 'window', keys: ['Mod+Digit1'] },
  'nav.contacts': { context: 'window', keys: ['Mod+Digit2'] },
  'nav.settings': { context: 'window', keys: ['Mod+Digit3', 'Mod+Comma'] },
  'nav.search': { context: 'window', keys: ['Mod+KeyF'] },
  'nav.commands': { context: 'window', keys: ['Mod+KeyK'] },
  'nav.exitFolder': { context: 'sidebar', keys: ['Escape'] },
  'composer.send': { context: 'composer', keys: ['Enter'] },
  'composer.newline': { context: 'composer', keys: ['Mod+Enter'] },
  'composer.reedit': { context: 'composer', keys: ['ArrowUp'] },
  'composer.cancelReply': { context: 'composer', keys: ['Escape'] },
  'view.zoomIn': { context: 'menu', keys: ['Mod+Shift+Equal'] },
  'view.zoomOut': { context: 'menu', keys: ['Mod+Minus'] },
  'view.zoomReset': { context: 'menu', keys: ['Mod+Digit0'] },
  'image.previous': { context: 'image-viewer', keys: ['ArrowLeft'] },
  'image.next': { context: 'image-viewer', keys: ['ArrowRight'] },
  'image.close': { context: 'image-viewer', keys: ['Space'] },
  'video.play': { context: 'video-viewer', keys: ['Space', 'KeyK'] },
  'video.back': { context: 'video-viewer', keys: ['ArrowLeft'] },
  'video.forward': { context: 'video-viewer', keys: ['ArrowRight'] },
  'video.volumeUp': { context: 'video-viewer', keys: ['ArrowUp'] },
  'video.volumeDown': { context: 'video-viewer', keys: ['ArrowDown'] },
  'video.mute': { context: 'video-viewer', keys: ['KeyM'] },
  'video.loop': { context: 'video-viewer', keys: ['KeyL'] },
  'video.fullscreen': { context: 'video-viewer', keys: ['KeyF'] },
} satisfies Record<string, { context: KeybindingContext; keys: readonly string[]; mac?: readonly string[] }>;

export type KeybindingAction = keyof typeof actions;

export const keybindingActions = Object.keys(actions) as KeybindingAction[];

export const keybindingContexts: Readonly<Record<KeybindingAction, KeybindingContext>> = Object.fromEntries(
  keybindingActions.map((action) => [action, actions[action].context]),
) as Record<KeybindingAction, KeybindingContext>;

/** The keys of every action. A key is a chord: see `chordOf`. */
export type Keybindings = Readonly<Record<KeybindingAction, readonly string[]>>;

/** The actions whose keys differ from the defaults, which is what gets saved. */
export type KeybindingOverrides = Partial<Record<KeybindingAction, string[]>>;

export const maxChordsPerAction = 4;

const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
type Modifier = (typeof modifiers)[number];

const keyCode =
  /^(?:Key[A-Z]|Digit\d|Numpad(?:\d|Add|Subtract|Multiply|Divide|Decimal|Enter)|F(?:[1-9]|1\d|2[0-4])|Arrow(?:Up|Down|Left|Right)|Enter|Escape|Space|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote)$/;

interface Chord {
  modifiers: ReadonlySet<Modifier>;
  code: string;
}

function formatChord(held: ReadonlySet<Modifier>, code: string): string {
  return [...modifiers.filter((modifier) => held.has(modifier)), code].join('+');
}

function parseChord(chord: string): Chord | undefined {
  const parts = chord.split('+');
  const code = parts.pop() ?? '';
  const held = new Set<Modifier>();
  for (const part of parts) {
    if (!(modifiers as readonly string[]).includes(part) || held.has(part as Modifier)) return undefined;
    held.add(part as Modifier);
  }
  return keyCode.test(code) ? { modifiers: held, code } : undefined;
}

/** The saved form of a chord, or `undefined` when `chord` is not one. */
function canonicalChord(chord: string): string | undefined {
  const parsed = parseChord(chord);
  return parsed && formatChord(parsed.modifiers, parsed.code);
}

/** A default chord with `Mod` replaced by the platform's modifier. */
export function platformChord(chord: string, mac: boolean): string {
  const parts = chord.split('+').map((part) => (part === 'Mod' ? (mac ? 'Meta' : 'Ctrl') : part));
  const code = parts.pop() ?? '';
  return formatChord(new Set(parts as Modifier[]), code);
}

/**
 * Normalizes an extension-declared shortcut string (accepting both `'Mod+Shift+KeyK'` and shorthand `'Mod+Shift+K'`
 * / `'Mod+1'`) into a canonical window-scoped chord, returning `undefined` if malformed, reserved, or missing a
 * modifier.
 */
export function normalizeCommandShortcut(shortcut: string, mac: boolean): string | undefined {
  const rawParts = shortcut
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return undefined;
  const rawKey = rawParts.pop() ?? '';
  let code = rawKey;
  if (/^[A-Za-z]$/.test(rawKey)) code = `Key${rawKey.toUpperCase()}`;
  else if (/^\d$/.test(rawKey)) code = `Digit${rawKey}`;

  const held = new Set<Modifier>();
  for (const part of rawParts) {
    const mapped = part === 'Mod' ? (mac ? 'Meta' : 'Ctrl') : part;
    if (!(modifiers as readonly string[]).includes(mapped) || held.has(mapped as Modifier)) return undefined;
    held.add(mapped as Modifier);
  }
  if (!keyCode.test(code)) return undefined;
  const chord = formatChord(held, code);
  return chordProblem(chord, 'window', mac) === undefined ? chord : undefined;
}

/**
 * The chord a key press makes: the held modifiers in the order Ctrl, Alt, Shift, Meta and the key's `code`, joined by
 * `+`, such as `Ctrl+Shift+Tab`. The code names the physical key, so a chord does not change with Shift or with an
 * input method. `undefined` for a modifier pressed alone and for keys that cannot be bound.
 */
export function chordOf(event: {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  code: string;
}): string | undefined {
  if (!keyCode.test(event.code)) return undefined;
  const held = new Set<Modifier>();
  if (event.ctrlKey) held.add('Ctrl');
  if (event.altKey) held.add('Alt');
  if (event.shiftKey) held.add('Shift');
  if (event.metaKey) held.add('Meta');
  return formatChord(held, event.code);
}

export function defaultKeybindings(mac: boolean): Keybindings {
  return Object.fromEntries(
    keybindingActions.map((action) => {
      const meta: { keys: readonly string[]; mac?: readonly string[] } = actions[action];
      return [action, ((mac && meta.mac) || meta.keys).map((chord) => platformChord(chord, mac))];
    }),
  ) as Record<KeybindingAction, string[]>;
}

export function sameChords(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((chord, index) => chord === b[index]);
}

export function resolveKeybindings(overrides: KeybindingOverrides, mac: boolean): Keybindings {
  return { ...defaultKeybindings(mac), ...overrides };
}

/** What to save for `bindings`: only the actions that differ from the defaults. */
export function keybindingOverrides(bindings: Keybindings, mac: boolean): KeybindingOverrides {
  const defaults = defaultKeybindings(mac);
  const overrides: KeybindingOverrides = {};
  for (const action of keybindingActions) {
    if (!sameChords(bindings[action], defaults[action])) overrides[action] = [...bindings[action]];
  }
  return overrides;
}

/** Saved overrides as far as they can be trusted: known actions, well-formed chords, each chord once per action. */
export function normalizeKeybindingOverrides(raw: unknown): KeybindingOverrides {
  const overrides: KeybindingOverrides = {};
  if (!raw || typeof raw !== 'object') return overrides;
  const record = raw as Record<string, unknown>;
  for (const action of keybindingActions) {
    const chords = record[action];
    if (!Array.isArray(chords)) continue;
    const kept = new Set<string>();
    for (const chord of chords) {
      const canonical = typeof chord === 'string' ? canonicalChord(chord) : undefined;
      if (canonical && kept.size < maxChordsPerAction) kept.add(canonical);
    }
    overrides[action] = [...kept];
  }
  return overrides;
}

export function sameKeybindingOverrides(a: KeybindingOverrides, b: KeybindingOverrides): boolean {
  return keybindingActions.every((action) => {
    const left = a[action];
    const right = b[action];
    return left === undefined || right === undefined ? left === right : sameChords(left, right);
  });
}

/** Keys the system menu and the text fields already use; binding one would take it away from them. */
function reservedChords(mac: boolean): ReadonlySet<string> {
  const mod = (chord: string) => platformChord(chord, mac);
  return new Set([
    'Tab',
    'Shift+Tab',
    ...['Mod+KeyC', 'Mod+KeyX', 'Mod+KeyV', 'Mod+KeyA', 'Mod+KeyZ'].map(mod),
    ...(mac
      ? ['Shift+Meta+KeyZ', 'Alt+Shift+Meta+KeyV', 'Alt+Meta+KeyI', 'Ctrl+Meta+KeyF', 'Meta+KeyH', 'Alt+Meta+KeyH']
      : ['Ctrl+KeyY', 'Ctrl+Shift+KeyV', 'Ctrl+Shift+KeyI', 'F11', 'Alt+F4']),
  ]);
}

export type ChordProblem = 'reserved' | 'needs-modifier';

/** Keys that neither type nor delete a character, so a text field can spare them without a modifier. */
const nonTypingKey = /^(?:F\d+|Arrow[A-Z][a-z]+|Enter|NumpadEnter|Escape|Insert|Home|End|PageUp|PageDown)$/;

/** Why `chord` cannot be bound to an action in `context`, if it cannot. */
export function chordProblem(chord: string, context: KeybindingContext, mac: boolean): ChordProblem | undefined {
  const parsed = parseChord(chord);
  if (!parsed || reservedChords(mac).has(chord)) return 'reserved';
  // A viewer takes no text, so any key will do there.
  if (context === 'image-viewer' || context === 'video-viewer') return undefined;
  if (parsed.modifiers.has('Ctrl') || parsed.modifiers.has('Alt') || parsed.modifiers.has('Meta')) return undefined;
  if (context === 'system') return 'needs-modifier';
  // Keys heard everywhere in the window also fire while typing, where even the arrows and Enter are taken.
  const spare = context === 'window' || context === 'frame' || context === 'menu' ? /^F\d+$/ : nonTypingKey;
  return spare.test(parsed.code) ? undefined : 'needs-modifier';
}

const isViewer = (context: KeybindingContext) => context === 'image-viewer' || context === 'video-viewer';

/** Whether actions in the two contexts can hear the same key press, so that they cannot both be bound to it. */
function contextsOverlap(a: KeybindingContext, b: KeybindingContext): boolean {
  if (a === b) return true;
  return [
    [a, b],
    [b, a],
  ].some(([one, other]) => {
    if (one === 'system' || one === 'menu') return true;
    // An open viewer takes its keys first, so the same key can do something else once it is closed.
    return (one === 'frame' || one === 'window') && !isViewer(other);
  });
}

/**
 * Adds `chord` to `action`. An action listening in an overlapping context loses the chord, since one key press can
 * only do one thing; `taken` lists those actions.
 */
export function bindChord(
  bindings: Keybindings,
  action: KeybindingAction,
  chord: string,
): { bindings: Keybindings; taken: KeybindingAction[] } {
  const next: Record<KeybindingAction, readonly string[]> = { ...bindings };
  const taken: KeybindingAction[] = [];
  const context = keybindingContexts[action];
  for (const other of keybindingActions) {
    if (other === action || !bindings[other].includes(chord)) continue;
    if (!contextsOverlap(context, keybindingContexts[other])) continue;
    next[other] = bindings[other].filter((item) => item !== chord);
    taken.push(other);
  }
  if (!bindings[action].includes(chord)) next[action] = [...bindings[action], chord];
  return { bindings: next, taken };
}

const keyLabels: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Delete: 'Del',
  Insert: 'Ins',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
  NumpadEnter: 'Num Enter',
};

/** How a chord reads to the user, such as `Ctrl + Shift + Tab`. */
export function chordLabel(chord: string, mac: boolean): string {
  const parsed = parseChord(chord);
  if (!parsed) return chord;
  const names: Record<Modifier, string> = mac
    ? { Ctrl: 'Ctrl', Alt: 'Option', Shift: 'Shift', Meta: 'Cmd' }
    : { Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' };
  const held = modifiers.filter((modifier) => parsed.modifiers.has(modifier)).map((modifier) => names[modifier]);
  const key = keyLabels[parsed.code] ?? parsed.code.replace(/^(?:Key|Digit)/, '').replace(/^Numpad/, 'Num ');
  return [...held, key].join(' + ');
}

const acceleratorKeys: Readonly<Record<string, string>> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Esc',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
  NumpadEnter: 'Enter',
};

/** The chord as an Electron accelerator, for the application menu and for system-wide shortcuts. */
export function chordAccelerator(chord: string): string | undefined {
  const parsed = parseChord(chord);
  if (!parsed) return undefined;
  const names: Record<Modifier, string> = { Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift', Meta: 'Meta' };
  const held = modifiers.filter((modifier) => parsed.modifiers.has(modifier)).map((modifier) => names[modifier]);
  const key =
    acceleratorKeys[parsed.code] ?? parsed.code.replace(/^(?:Key|Digit)/, '').replace(/^Numpad(\d)$/, 'num$1');
  return [...held, key].join('+');
}
