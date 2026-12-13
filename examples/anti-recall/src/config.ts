import type { ChatMessage } from '@acidify/cecilia-plugin-sdk/model';

export interface AntiRecallConfig {
  showInPlace: boolean;
  ignoreSelf: boolean;
}

export function readAntiRecallConfig(raw: Record<string, unknown>): AntiRecallConfig {
  return {
    showInPlace: raw.showInPlace !== false,
    ignoreSelf: raw.ignoreSelf === true,
  };
}

/**
 * Whether `message` is a recalled message whose original segments are preserved locally (not a server-side
 * `[已删除]` placeholder for messages recalled before this client ever received them).
 */
export function hasPreservedRecalledContent(message: ChatMessage): boolean {
  if (message.status !== 'recalled') return false;
  if (message.sender.uin <= 0 || message.segments.length === 0) return false;
  if (
    message.segments.length === 1 &&
    message.segments[0]?.type === 'text' &&
    message.segments[0].text === '[已删除]'
  ) {
    return false;
  }
  return true;
}

export function shouldInterceptRecall(message: ChatMessage, config: AntiRecallConfig): boolean {
  if (!hasPreservedRecalledContent(message)) return false;
  if (config.ignoreSelf && (message.recalledBy?.self === true || (message.recalledBy === null && message.outgoing))) {
    return false;
  }
  return true;
}
