/** Protocol reaction type for QQ system faces (`qSid`). */
export const reactionTypeFace = 1;

/** Protocol reaction type for standard Unicode emojis (decimal code point). */
export const reactionTypeEmoji = 2;

/** Aggregate summary of one emoji reaction on a group message. */
export interface MessageReaction {
  /** Protocol reaction code: QQ face `qSid` when `type === 1`, decimal Unicode code point when `type === 2`. */
  code: string;
  /** Protocol reaction type (`1` = QQ system face, `2` = Unicode emoji; numeric to preserve unknown protocol types). */
  type: number;
  count: number;
  /** Whether this account has reacted with this emoji. */
  isAdded: boolean;
  /** Up to 3 known reactor UINs (newest first), learned from live pushes, self toggles, or fetched user lists. */
  sampleUins: number[];
}

/** One group member who added a specific reaction to a message. */
export interface ReactionUser {
  uin: number;
  /** Group card or nickname; falls back to the server's nickname when the member is not in the cached list. */
  nickname: string;
}

/** Real-time delta pushed by the server when a group member adds or removes a reaction. */
export interface GroupReactionEvent {
  group: number;
  seq: number;
  userUin: number;
  code: string;
  type: number;
  isAdd: boolean;
}

/** Stable identifier for a single reaction option on a message. */
export function reactionKey(code: string, type: number): string {
  return `${type}:${code}`;
}

const decimalCodePoint = /^\d+$/;
const emojiChar = /^\p{Emoji}$/u;
const extendedPictographic = /^\p{Extended_Pictographic}$/u;
const emojiPresentation = /^\p{Emoji_Presentation}$/u;

function parseCodePoint(code: string): number | null {
  if (!decimalCodePoint.test(code)) return null;
  const point = Number(code);
  if (!Number.isInteger(point) || point < 0 || point > 0x10ffff) return null;
  // UTF-16 surrogates are not valid Unicode scalar values.
  if (point >= 0xd800 && point <= 0xdfff) return null;
  return point;
}

/** Whether a single Unicode character is an assigned pictographic emoji (excluding ASCII digits, `#`, `*`, letters, etc.). */
export function isEmojiReactionChar(char: string): boolean {
  return emojiChar.test(char) && extendedPictographic.test(char);
}

/** Whether `code` is a valid decimal code point for an assigned single-codepoint Unicode emoji. */
export function isEmojiReactionCode(code: string): boolean {
  const point = parseCodePoint(code);
  if (point === null) return false;
  return isEmojiReactionChar(String.fromCodePoint(point));
}

/**
 * Decodes a `type = 2` decimal Unicode code point string into a color-presented emoji character, or `null` when
 * `code` is not a valid Unicode scalar value.
 */
export function emojiFromReactionCode(code: string): string | null {
  const point = parseCodePoint(code);
  if (point === null) return null;
  const char = String.fromCodePoint(point);
  // Force emoji presentation for symbols such as U+2764 (❤) that otherwise default to monochrome text glyphs.
  if (!emojiPresentation.test(char) && emojiChar.test(char)) return `${char}\uFE0F`;
  return char;
}

/**
 * Parses user input containing exactly one pictographic emoji (with an optional trailing U+FE0F presentation selector)
 * into its `type = 2` decimal code point string; returns `null` for multi-codepoint sequences or non-emoji text.
 */
export function singleEmojiCodeFromInput(input: string): string | null {
  const trimmed = input.trim().replace(/\uFE0F$/, '');
  const chars = [...trimmed];
  const [only] = chars;
  if (chars.length !== 1 || !only || !isEmojiReactionChar(only)) return null;
  const point = only.codePointAt(0);
  return point === undefined ? null : String(point);
}

/** Encodes the leading Unicode code point of an emoji string into a `type = 2` reaction code. */
export function reactionCodeFromEmoji(emoji: string): string | null {
  const point = emoji.codePointAt(0);
  if (point === undefined) return null;
  return String(point);
}

/** Whether two `sampleUins` arrays contain the same UINs in the same order. */
export function sameSampleUins(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/** Whether two reaction summary arrays carry the exact same entries in the same order. */
export function sameReactions(a: readonly MessageReaction[], b: readonly MessageReaction[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const left = a[index];
    const right = b[index];
    if (!left || !right) return false;
    if (
      left.code !== right.code ||
      left.type !== right.type ||
      left.count !== right.count ||
      left.isAdded !== right.isAdded ||
      !sameSampleUins(left.sampleUins, right.sampleUins)
    ) {
      return false;
    }
  }
  return true;
}
