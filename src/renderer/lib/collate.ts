import { pinyin } from 'pinyin-pro';

const keyCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const tieBreaker = new Intl.Collator('zh-Hans-CN', { numeric: true });

/** Hiragana digraphs (yoon and common katakana loanword combinations, normalized to hiragana). */
const kanaDigraphs: Readonly<Record<string, string>> = {
  きゃ: 'kya',
  きゅ: 'kyu',
  きょ: 'kyo',
  しゃ: 'sha',
  しゅ: 'shu',
  しょ: 'sho',
  ちゃ: 'cha',
  ちゅ: 'chu',
  ちょ: 'cho',
  にゃ: 'nya',
  にゅ: 'nyu',
  にょ: 'nyo',
  ひゃ: 'hya',
  ひゅ: 'hyu',
  ひょ: 'hyo',
  みゃ: 'mya',
  みゅ: 'myu',
  みょ: 'myo',
  りゃ: 'rya',
  りゅ: 'ryu',
  りょ: 'ryo',
  ぎゃ: 'gya',
  ぎゅ: 'gyu',
  ぎょ: 'gyo',
  じゃ: 'ja',
  じゅ: 'ju',
  じょ: 'jo',
  ぢゃ: 'ja',
  ぢゅ: 'ju',
  ぢょ: 'jo',
  びゃ: 'bya',
  びゅ: 'byu',
  びょ: 'byo',
  ぴゃ: 'pya',
  ぴゅ: 'pyu',
  ぴょ: 'pyo',
  ふぁ: 'fa',
  ふぃ: 'fi',
  ふぇ: 'fe',
  ふぉ: 'fo',
  てぃ: 'ti',
  でぃ: 'di',
  うぃ: 'wi',
  うぇ: 'we',
  うぉ: 'wo',
  ヴぁ: 'va',
  ヴぃ: 'vi',
  ヴぇ: 've',
  ヴぉ: 'vo',
  ちぇ: 'che',
  しぇ: 'she',
  じぇ: 'je',
};

/** Single hiragana characters mapped to Hepburn romaji (katakana is folded into hiragana before lookup). */
const kanaSingles: Readonly<Record<string, string>> = {
  あ: 'a',
  い: 'i',
  う: 'u',
  え: 'e',
  お: 'o',
  か: 'ka',
  き: 'ki',
  く: 'ku',
  け: 'ke',
  こ: 'ko',
  さ: 'sa',
  し: 'shi',
  す: 'su',
  せ: 'se',
  そ: 'so',
  た: 'ta',
  ち: 'chi',
  つ: 'tsu',
  て: 'te',
  と: 'to',
  な: 'na',
  に: 'ni',
  ぬ: 'nu',
  ね: 'ne',
  の: 'no',
  は: 'ha',
  ひ: 'hi',
  ふ: 'fu',
  へ: 'he',
  ほ: 'ho',
  ま: 'ma',
  み: 'mi',
  む: 'mu',
  め: 'me',
  も: 'mo',
  や: 'ya',
  ゆ: 'yu',
  よ: 'yo',
  ら: 'ra',
  り: 'ri',
  る: 'ru',
  れ: 're',
  ろ: 'ro',
  わ: 'wa',
  ゐ: 'wi',
  ゑ: 'we',
  を: 'wo',
  ん: 'n',
  が: 'ga',
  ぎ: 'gi',
  ぐ: 'gu',
  げ: 'ge',
  ご: 'go',
  ざ: 'za',
  じ: 'ji',
  ず: 'zu',
  ぜ: 'ze',
  ぞ: 'zo',
  だ: 'da',
  ぢ: 'ji',
  づ: 'zu',
  で: 'de',
  ど: 'do',
  ば: 'ba',
  び: 'bi',
  ぶ: 'bu',
  べ: 'be',
  ぼ: 'bo',
  ぱ: 'pa',
  ぴ: 'pi',
  ぷ: 'pu',
  ぺ: 'pe',
  ぽ: 'po',
  ぁ: 'a',
  ぃ: 'i',
  ぅ: 'u',
  ぇ: 'e',
  ぉ: 'o',
  ゃ: 'ya',
  ゅ: 'yu',
  ょ: 'yo',
  ゎ: 'wa',
  ヴ: 'vu',
};

const isHan = (code: number) =>
  (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff);

const isKana = (code: number) =>
  (code >= 0x3041 && code <= 0x3096) || (code >= 0x30a1 && code <= 0x30f6) || code === 0x30fc;

/** Folds katakana (`ァ`–`ヶ`) into hiragana (`ぁ`–`ゖ`) while leaving `ヴ` and `ー` intact. */
function toHiragana(char: string): string {
  const code = char.charCodeAt(0);
  if (code >= 0x30a1 && code <= 0x30f3) return String.fromCharCode(code - 0x60);
  return char;
}

function kanaRunToRomaji(run: string): string {
  const folded = Array.from(run, toHiragana);
  let out = '';
  let geminate = false;
  for (let index = 0; index < folded.length; index++) {
    const current = folded[index] ?? '';
    if (current === 'っ') {
      geminate = true;
      continue;
    }
    if (current === 'ー') {
      const last = out.at(-1);
      if (last && 'aeiou'.includes(last)) out += last;
      continue;
    }
    const pair = index + 1 < folded.length ? `${current}${folded[index + 1]}` : '';
    let romaji = pair ? kanaDigraphs[pair] : undefined;
    if (romaji !== undefined) {
      index += 1;
    } else {
      romaji = kanaSingles[current] ?? current;
    }
    if (geminate && romaji.length > 0 && /^[a-z]/.test(romaji)) {
      out += romaji[0];
    }
    geminate = false;
    out += romaji;
  }
  return out;
}

const sortKeyCache = new Map<string, string>();
const maxCacheSize = 4096;

/**
 * Builds a unified Latin sort key across Han (toneless pinyin), Japanese kana (Hepburn romaji), and Latin scripts so
 * mixed-script contact and member lists interleave naturally from A to Z.
 */
function sortKey(name: string): string {
  const cached = sortKeyCache.get(name);
  if (cached !== undefined) return cached;

  let out = '';
  let index = 0;
  while (index < name.length) {
    const code = name.charCodeAt(index);
    if (isHan(code)) {
      let end = index + 1;
      while (end < name.length && isHan(name.charCodeAt(end))) end += 1;
      out += pinyin(name.slice(index, end), { toneType: 'none', type: 'string', separator: '', v: true });
      index = end;
    } else if (isKana(code)) {
      let end = index + 1;
      while (end < name.length && isKana(name.charCodeAt(end))) end += 1;
      out += kanaRunToRomaji(name.slice(index, end));
      index = end;
    } else {
      out += name[index]?.toLowerCase() ?? '';
      index += 1;
    }
  }

  if (sortKeyCache.size >= maxCacheSize) sortKeyCache.clear();
  sortKeyCache.set(name, out);
  return out;
}

/** Compares display names across Chinese, Japanese kana, and Latin scripts in unified A–Z order. */
export function compareNames(a: string, b: string): number {
  return keyCollator.compare(sortKey(a), sortKey(b)) || tieBreaker.compare(a, b);
}
