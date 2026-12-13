export const defaultQuickReplies: readonly string[] = [
  '收到，我马上看下',
  '好的，没问题',
  '稍等一下，马上回复',
  '辛苦了，谢谢！',
];

export const maxQuickReplyCount = 50;
export const maxQuickReplyLength = 500;

export interface QuickReplyConfig {
  autoSend: boolean;
  replies: string[];
}

export function readQuickReplyConfig(raw: Record<string, unknown>): QuickReplyConfig {
  const autoSend = raw.autoSend === true;
  if (!Array.isArray(raw.replies)) {
    return { autoSend, replies: [...defaultQuickReplies] };
  }

  const replies: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.replies) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxQuickReplyLength);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    replies.push(trimmed);
    if (replies.length >= maxQuickReplyCount) break;
  }

  return { autoSend, replies };
}

export function isDefaultQuickReplies(replies: readonly string[]): boolean {
  if (replies.length !== defaultQuickReplies.length) return false;
  return replies.every((reply, index) => reply === defaultQuickReplies[index]);
}

export function validateQuickReplyText(
  value: string,
  existing: readonly string[],
  ignoreIndex?: number,
): { ok: true; text: string } | { ok: false; message: string } {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, message: '请输入回复内容' };
  }
  if (trimmed.length > maxQuickReplyLength) {
    return { ok: false, message: `最多 ${maxQuickReplyLength} 个字` };
  }
  const duplicateIndex = existing.indexOf(trimmed);
  if (duplicateIndex !== -1 && duplicateIndex !== ignoreIndex) {
    return { ok: false, message: '该快捷回复已存在' };
  }
  return { ok: true, text: trimmed };
}
