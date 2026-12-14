import {
  emojiFromReactionCode,
  isEmojiReactionCode,
  reactionKey,
  reactionTypeEmoji,
  reactionTypeFace,
} from '@acidify/cecilia-core/model/reaction';
import { useSyncExternalStore } from 'react';

export interface EmojiReactionItem {
  /** Decimal Unicode code point string sent as NTQQ `type = 2` reaction code. */
  code: string;
  /** Color-presented single-codepoint Unicode emoji character. */
  emoji: string;
  label: string;
  searchNames: readonly string[];
}

export interface RecentReaction {
  code: string;
  type: number;
}

/**
 * Curated single-codepoint Unicode emojis accepted by NTQQ `type = 2` reactions. Every entry MUST be a single
 * Unicode scalar value (no ZWJ sequences or skin-tone modifiers) because the protocol encodes `code` as one decimal
 * code point.
 */
const rawEmojiReactions: ReadonlyArray<readonly [number, string, readonly string[]]> = [
  // Common approval & gestures
  [0x1f44d, '赞', ['点赞', '强', '好', 'thumbs up', '+1', 'ok']],
  [0x1f44e, '踩', ['弱', '不好', 'thumbs down', '-1']],
  [0x1f44f, '鼓掌', ['拍手', 'clap']],
  [0x1f64f, '祈祷', ['拜托', '感谢', '谢谢', 'pray', 'thanks']],
  [0x1f44c, 'OK', ['好的', '没问题', 'ok']],
  [0x270c, '耶', ['胜利', '剪刀手', 'peace', 'yeah']],
  [0x1f91d, '握手', ['合作', '成交', 'handshake']],
  [0x1f4aa, '加油', ['肌肉', '强壮', 'muscle']],
  [0x1f64c, '举手', ['欢呼', '太棒了', 'hooray']],
  [0x1f44b, '挥手', ['你好', '再见', '嗨', 'wave', 'hi']],
  [0x1f91e, '祝好运', ['交叉手指', '祈愿', 'luck']],
  [0x1fae1, '敬礼', ['致敬', '收到', 'salute']],
  [0x1f440, '吃瓜', ['看戏', '围观', '眼睛', 'eyes']],
  [0x1f918, '摇滚', ['rock']],

  // Faces & emotions
  [0x1f602, '笑哭', ['哈哈', '搞笑', 'joy', 'lol']],
  [0x1f923, '笑翻', ['大笑', '笑死', 'rofl']],
  [0x1f604, '开心', ['微笑', '笑', 'smile', 'happy']],
  [0x1f60a, '害羞笑', ['暖心', '微笑', 'blush']],
  [0x1f60d, '花痴', ['喜欢', '爱了', '色', 'love']],
  [0x1f970, '喜爱', ['心动', '抱抱', 'hearts']],
  [0x1f618, '飞吻', ['亲亲', '么么哒', 'kiss']],
  [0x1f60e, '墨镜', ['酷', '大佬', 'cool']],
  [0x1f929, '星星眼', ['崇拜', '惊艳', 'star']],
  [0x1f973, '庆祝', ['派对', '生日', 'party']],
  [0x1f60f, '得意', ['坏笑', 'smirk']],
  [0x1f605, '流汗', ['尴尬', '苦笑', 'sweat']],
  [0x1f643, '微笑倒转', ['无语', '呵呵', 'upside down']],
  [0x1f609, '眨眼', ['wink']],
  [0x1f60b, '馋', ['好吃', '美味', 'yum']],
  [0x1f61c, '调皮', ['吐舌', 'wink tongue']],
  [0x1f914, '思考', ['想想', '疑惑', 'thinking']],
  [0x1f928, '挑眉', ['怀疑', '真的吗', 'raised eyebrow']],
  [0x1f610, '面无表情', ['无语', '冷漠', 'neutral']],
  [0x1f644, '翻白眼', ['无语', 'eye roll']],
  [0x1f62e, '惊讶', ['吃惊', '哇', 'wow']],
  [0x1f632, '震惊', ['惊呆', 'astonished']],
  [0x1f631, '尖叫', ['吓死', '惊恐', 'scream']],
  [0x1f92f, '炸裂', ['震撼', '脑洞', 'mind blown']],
  [0x1f633, '脸红', ['社死', '尴尬', 'flushed']],
  [0x1f97a, '可怜', ['求求', '委屈', 'pleading']],
  [0x1f622, '流泪', ['难过', '伤心', 'cry']],
  [0x1f62d, '大哭', ['泪目', '哭死', 'sob']],
  [0x1f624, '傲娇', ['生气', '哼', 'triumph']],
  [0x1f621, '愤怒', ['生气', '怒', 'angry']],
  [0x1f92c, '爆粗', ['气炸', 'rage']],
  [0x1f634, '困', ['睡觉', '晚安', 'sleep']],
  [0x1f971, '打哈欠', ['困了', 'yawn']],
  [0x1f912, '生病', ['发烧', 'sick']],
  [0x1f92e, '呕吐', ['吐了', 'vomit']],
  [0x1f927, '打喷嚏', ['感冒', 'sneeze']],
  [0x1f975, '热', ['冒汗', 'hot']],
  [0x1f976, '冷', ['冻僵', 'cold']],
  [0x1f635, '晕', ['懵了', 'dizzy']],
  [0x1fae0, '融化', ['麻了', 'melt']],
  [0x1f92b, '嘘', ['安静', '保密', 'shush']],
  [0x1f92d, '捂嘴笑', ['偷笑', 'giggle']],
  [0x1f921, '小丑', ['竟是我自己', 'clown']],
  [0x1f480, '骷髅', ['笑死', '寄了', 'skull']],
  [0x1f47b, '幽灵', ['鬼', 'ghost']],
  [0x1f4a9, '便便', ['屎', 'poop']],
  [0x1f916, '机器人', ['bot', 'robot']],

  // Hearts & symbols
  [0x2764, '红心', ['爱心', '喜欢', 'heart', 'love']],
  [0x1f9e1, '橙心', ['爱心', 'orange heart']],
  [0x1f49b, '黄心', ['爱心', 'yellow heart']],
  [0x1f49a, '绿心', ['爱心', 'green heart']],
  [0x1f499, '蓝心', ['爱心', 'blue heart']],
  [0x1f49c, '紫心', ['爱心', 'purple heart']],
  [0x1f494, '心碎', ['难过', 'broken heart']],
  [0x1f525, '火', ['燃', '太强了', 'fire', 'lit']],
  [0x1f4af, '100分', ['满分', '赞同', '100']],
  [0x2728, '闪亮', ['星星', '好看', 'sparkles']],
  [0x2b50, '星星', ['收藏', 'star']],
  [0x1f31f, '闪耀', ['星光', 'glowing star']],
  [0x26a1, '闪电', ['快', '牛', 'zap']],
  [0x1f4a5, '爆炸', ['炸了', 'boom']],
  [0x2705, '通过', ['完成', '对勾', '可以', 'check', 'done']],
  [0x274c, '叉号', ['不行', '错误', 'cross', 'no']],
  [0x2753, '问号', ['疑惑', '什么', 'question']],
  [0x2757, '感叹号', ['重要', '注意', 'exclamation']],
  [0x1f4a1, '灯泡', ['想法', '灵感', 'idea']],
  [0x1f4a4, '睡觉', ['zzz', '困']],

  // Celebration, objects & food
  [0x1f389, '撒花', ['庆祝', '恭喜', 'tada', 'party']],
  [0x1f38a, '彩纸', ['祝贺', 'confetti']],
  [0x1f381, '礼物', ['gift']],
  [0x1f382, '蛋糕', ['生日', 'cake']],
  [0x1f3c6, '奖杯', ['冠军', '厉害', 'trophy']],
  [0x1f451, '皇冠', ['大佬', '王者', 'crown']],
  [0x1f680, '火箭', ['起飞', '上线', 'rocket']],
  [0x1f339, '玫瑰', ['花', 'rose']],
  [0x1f349, '西瓜', ['吃瓜', 'watermelon']],
  [0x2615, '咖啡', ['摸鱼', '提神', 'coffee']],
  [0x1f37b, '干杯', ['啤酒', '聚餐', 'cheers', 'beer']],
  [0x1f375, '喝茶', ['吃瓜', 'tea']],
  [0x1f35c, '拉面', ['干饭', '夜宵', 'ramen']],
  [0x1f436, '狗狗', ['汪', 'dog']],
  [0x1f431, '猫咪', ['喵', 'cat']],
];

export const emojiReactionCatalog: readonly EmojiReactionItem[] = rawEmojiReactions.flatMap(
  ([point, label, aliases]) => {
    const code = String(point);
    const emoji = emojiFromReactionCode(code);
    if (!emoji) return [];
    return [{ code, emoji, label, searchNames: [label, ...aliases, emoji] }];
  },
);

const emojiByCode = new Map(emojiReactionCatalog.map((item) => [item.code, item] as const));

/** Human-readable name for a `type = 2` reaction code when in the catalog. */
export function emojiReactionLabel(code: string): string | undefined {
  return emojiByCode.get(code)?.label;
}

/** Fallback quick-pick reactions shown before the user has built up a recent history. */
export const defaultQuickReactions: readonly RecentReaction[] = [
  { code: '128077', type: reactionTypeEmoji }, // 👍
  { code: '10084', type: reactionTypeEmoji }, // ❤️
  { code: '128514', type: reactionTypeEmoji }, // 😂
  { code: '128293', type: reactionTypeEmoji }, // 🔥
  { code: '66', type: reactionTypeFace }, // QQ 爱心
  { code: '178', type: reactionTypeFace }, // QQ 斜眼笑
  { code: '277', type: reactionTypeFace }, // QQ 汪汪
  { code: '14', type: reactionTypeFace }, // QQ 微笑
];

const storageKey = 'cecilia:recent-reactions';
const recentLimit = 16;
const numericFaceId = /^\d+$/;
const listeners = new Set<() => void>();

/** Only record valid QQ system faces (`type = 1`) and assigned single-codepoint Unicode emojis (`type = 2`). */
export function isRecordableReaction(code: string, type: number): boolean {
  if (type === reactionTypeFace) return numericFaceId.test(code) && Number.isSafeInteger(Number(code));
  if (type === reactionTypeEmoji) return isEmojiReactionCode(code);
  return false;
}

function readRecent(): readonly RecentReaction[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const items: RecentReaction[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      if (
        entry &&
        typeof entry === 'object' &&
        'code' in entry &&
        'type' in entry &&
        typeof entry.code === 'string' &&
        typeof entry.type === 'number' &&
        isRecordableReaction(entry.code, entry.type)
      ) {
        const key = reactionKey(entry.code, entry.type);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ code: entry.code, type: entry.type });
        if (items.length >= recentLimit) break;
      }
    }
    return items;
  } catch {
    return [];
  }
}

let currentRecent: readonly RecentReaction[] = readRecent();

function subscribeRecent(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordRecentReaction(code: string, type: number) {
  if (!isRecordableReaction(code, type)) return;
  const key = reactionKey(code, type);
  const next = [{ code, type }, ...currentRecent.filter((item) => reactionKey(item.code, item.type) !== key)].slice(
    0,
    recentLimit,
  );
  currentRecent = next;
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // Keep the in-memory list when storage is unavailable.
  }
  for (const listener of listeners) listener();
}

export function useRecentReactions(): readonly RecentReaction[] {
  return useSyncExternalStore(subscribeRecent, () => currentRecent);
}
