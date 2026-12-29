import type { KickedType, ProtocolEventDisconnected, QrCodeStatus } from '@acidify/core';

import type { DisconnectNotice, KickReason, QrCodeState } from '#core/model/login.ts';

const kickDefaultMessages = {
  'multi-instance': '你的账号已在其他客户端登录，当前设备已下线。',
  mobile: '你的账号已在手机端操作下线。',
  'password-change': '你的账号密码已变更，当前设备已下线，请重新登录。',
  'low-version': '当前协议版本过低，已被服务器要求下线。',
  unknown: '账号已被服务器强制下线。',
} satisfies Record<KickReason, string>;

function toKickReason(type: KickedType): KickReason {
  switch (type.name) {
    case 'MULTI_INST':
      return 'multi-instance';
    case 'MOBILE':
      return 'mobile';
    case 'PASSWORD_CHANGE':
      return 'password-change';
    case 'LOW_VERSION':
      return 'low-version';
    default:
      return 'unknown';
  }
}

/** Maps a non-reconnectable `@acidify/core` disconnect event into a user-facing notice for the login dialog. */
export function toDisconnectNotice(event: ProtocolEventDisconnected, at: number): DisconnectNotice {
  const kick = event.kickInfo;
  if (kick) {
    const kickReason = toKickReason(kick.kickedType);
    const title = kick.title.trim() || '下线通知';
    const message = kick.tip.trim() || kickDefaultMessages[kickReason];
    return { at, title, message, kickReason };
  }
  const rawReason = event.reason.trim();
  if (!rawReason || rawReason === 'Kicked by server') {
    return {
      at,
      title: '下线通知',
      message: '你的账号已在其他设备登录或被服务器强制下线。',
      kickReason: 'unknown',
    };
  }
  return {
    at,
    title: '连接已断开',
    message: rawReason,
  };
}

/** Null for states that need no change on screen (the code was confirmed, or the state is unknown). */
export function toQrCodeState(state: QrCodeStatus): QrCodeState | null {
  switch (state.name) {
    case 'WAITING_FOR_SCAN':
      return 'waiting';
    case 'WAITING_FOR_CONFIRMATION':
      return 'scanned';
    case 'EXPIRED':
      return 'expired';
    case 'CANCELLED':
      return 'canceled';
    default:
      return null;
  }
}

export function toDataUrl(png: Int8Array): string {
  return `data:image/png;base64,${Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString('base64')}`;
}
