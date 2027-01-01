import {
  type ForwardedMessage as AcidifyForwardedMessage,
  type InlineKeyboard as AcidifyInlineKeyboard,
  type InlineKeyboardClickResult as AcidifyInlineKeyboardClickResult,
  DatalineDeviceType,
  type DatalineMessage,
  type GroupMessageReactionUser,
  type IncomingMessage,
  type IncomingMessageReaction,
  type MessageRecallReceiptInput,
  type ProtocolEventFriendNudge,
  type ProtocolEventGroupNudge,
} from '@acidify/core';

import type { RecallReceipt } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';
import {
  datalineSessionDedupKey,
  type ForwardedMessage,
  type InlineKeyboard,
  type InlineKeyboardClickResult,
  type NudgeEvent,
  type RemoteDatalineMessage,
  type RemoteMessage,
} from '#core/model/message.ts';
import { type DatalineDevice, datalineDeviceOf, datalinePeer } from '#core/model/peer.ts';
import { type MessageReaction, type ReactionUser, reactionKey } from '#core/model/reaction.ts';
import { normalizeRemoteImageUrl, toPeer } from './common.ts';
import { toMemberRole } from './contact.ts';
import { toSegments } from './segment.ts';

export function fromRecallReceipt(receipt: RecallReceipt): MessageRecallReceiptInput {
  return {
    clientSequence: BigInt(receipt.clientSeq),
    random: receipt.random,
    timestamp: BigInt(receipt.time),
  };
}

function toMessageReactions(reactions: readonly IncomingMessageReaction[]) {
  const result: MessageReaction[] = [];
  const seen = new Set<string>();
  for (const item of reactions) {
    const code = item.faceId;
    if (!code || item.count <= 0) continue;
    const key = reactionKey(code, item.type);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ code, type: item.type, count: item.count, isAdded: item.isAdded, sampleUins: [] });
  }
  return result;
}

function toInlineKeyboard(keyboard: AcidifyInlineKeyboard | null | undefined): InlineKeyboard | undefined {
  if (!keyboard) return undefined;
  const rows = keyboard.rows
    .map((row) => ({
      buttons: row.buttons.map((button) => {
        const modal = button.action.modal;
        return {
          id: button.id,
          label: button.label,
          visitedLabel: button.visitedLabel,
          style: button.style,
          action: {
            type: button.action.type,
            data: button.action.data,
            unsupportTips: button.action.unsupportTips,
            permission: {
              type: button.action.permission.type,
              specifyRoleIds: [...button.action.permission.specifyRoleIds],
              specifyUserIds: [...button.action.permission.specifyUserIds],
            },
            isReply: button.action.isReply,
            enter: button.action.enter,
            anchor: button.action.anchor,
            clickLimit: button.action.clickLimit,
            modal:
              modal && (modal.content || modal.confirmText || modal.cancelText)
                ? {
                    content: modal.content,
                    confirmText: modal.confirmText,
                    cancelText: modal.cancelText,
                  }
                : null,
          },
        };
      }),
    }))
    .filter((row) => row.buttons.length > 0);
  if (rows.length === 0) return undefined;
  return {
    botAppId: keyboard.botAppId.toString(),
    rows,
  };
}

export function toInlineKeyboardClickResult(result: AcidifyInlineKeyboardClickResult): InlineKeyboardClickResult {
  return {
    status: result.status,
    promptText: result.promptText,
    promptType: result.promptType,
    promptIcon: result.promptIcon,
  };
}

export function toReactionUser(user: GroupMessageReactionUser): ReactionUser {
  return { uin: Number(user.uin), nickname: user.nickname };
}

export function toDatalineDeviceType(uin: number): DatalineDeviceType {
  switch (datalineDeviceOf(uin)) {
    case 'phone':
      return DatalineDeviceType.PHONE;
    case 'pad':
      return DatalineDeviceType.PAD;
    case 'pc':
      return DatalineDeviceType.PC;
    default:
      throw new AppError('bad_request', '暂不支持向此设备发送消息');
  }
}

/** Official QQ NT virtual UIDs (`com.tencent.qqnt.kernel.nativeinterface.PeerUid`). */
const datalinePcUid = 'u_rK7NMsbv2ZjEGPdCuOiCfw';
const datalinePhoneUid = 'u_Wcc5rknRRqRO8y5gxMD6sA';
const datalinePadUid = 'u_l7jpPIZxQo0mzJwoEt-SKw';

function toDatalineDevice(device: DatalineDeviceType): DatalineDevice {
  switch (device.name) {
    case 'PHONE':
      return 'phone';
    case 'PAD':
      return 'pad';
    case 'PC':
      return 'pc';
    default:
      return 'unknown';
  }
}

/**
 * Workaround for `@acidify/core` 2.0.0-rc.99 (`DatalineDeviceType.kt`), which rotated `terType` / `clientType` /
 * `virtualUid` across `PC` (1) -> `PHONE`, `PHONE` (2) -> `PAD`, and `PAD` (3) -> `PC`.
 * Detects the mismatch via `peerUid` so this automatically becomes a no-op once upstream fixes the enum.
 */
function hasRotatedDatalineDeviceEnum(message: DatalineMessage) {
  const name = message.peerDevice.name;
  return (
    (name === 'PHONE' && message.peerUid === datalinePcUid) ||
    (name === 'PAD' && message.peerUid === datalinePhoneUid) ||
    (name === 'PC' && message.peerUid === datalinePadUid)
  );
}

function unrotateDatalineDevice(device: DatalineDeviceType): DatalineDevice {
  switch (device.name) {
    case 'PHONE':
      return 'pc';
    case 'PAD':
      return 'phone';
    case 'PC':
      return 'pad';
    default:
      return 'unknown';
  }
}

export function toDatalineMessage(message: DatalineMessage): RemoteDatalineMessage | undefined {
  // Ignore thumbnail (`subCmd = 9 / 10`) and NFC LAN file (`subCmd = 2`) notifications, which carry no segments.
  if (message.isThumb || message.segments.length === 0) return undefined;
  const segments = toSegments(message.segments);
  if (segments.length === 0) return undefined;
  let peerDevice: DatalineDevice;
  let outgoing: boolean;
  if (hasRotatedDatalineDeviceEnum(message)) {
    const srcDevice = unrotateDatalineDevice(message.header.srcDevice);
    const dstDevice = unrotateDatalineDevice(message.header.dstDevice);
    outgoing = srcDevice === 'pc';
    peerDevice = outgoing ? dstDevice : srcDevice;
  } else {
    peerDevice = toDatalineDevice(message.peerDevice);
    outgoing = message.isSelfSend;
  }
  const uidPart =
    message.messageUid !== 0n
      ? `uid:${message.messageUid.toString()}`
      : `seq:${message.sequence.toString()}:r:${message.random}:t:${message.timestamp.toString()}`;
  const dedupKey = `${uidPart}:c:${message.subCmd}:s:${message.sessionId.toString()}`;
  const sessionDedupKey =
    message.sessionId !== 0n ? datalineSessionDedupKey(message.subCmd, message.sessionId) : undefined;
  return {
    peer: datalinePeer(peerDevice),
    dedupKey,
    ...(sessionDedupKey ? { sessionDedupKey } : {}),
    time: Number(message.timestamp) || Math.floor(Date.now() / 1000),
    outgoing,
    segments,
  };
}

export function toRemoteMessage(message: IncomingMessage): RemoteMessage | undefined {
  const peer = toPeer(message.scene, message.peerUin);
  if (!peer) return undefined;
  const extra = message.extraInfo;
  const senderMember =
    peer.scene === 'group' && extra
      ? {
          nickname: extra.nick,
          card: extra.groupCard,
          title: extra.specialTitle,
          level: extra.level,
          role: toMemberRole(extra.role),
        }
      : undefined;
  const inlineKeyboard = toInlineKeyboard(message.inlineKeyboard);
  return {
    peer,
    seq: Number(message.sequence),
    time: Number(message.timestamp),
    // Friend messages carry no name; the store fills it in from the contact list.
    sender: { uin: Number(message.senderUin), name: extra ? extra.groupCard || extra.nick : '' },
    ...(senderMember ? { senderMember } : {}),
    segments: toSegments(message.segments),
    reactions: peer.scene === 'group' ? toMessageReactions(message.reactions) : [],
    ...(inlineKeyboard ? { inlineKeyboard } : {}),
    clientSeq: Number(message.clientSequence),
    random: message.random,
  };
}

export function toForwardedMessage(message: AcidifyForwardedMessage): ForwardedMessage {
  return {
    seq: Number(message.sequence),
    senderName: message.senderName,
    avatarUrl: normalizeRemoteImageUrl(message.avatarUrl),
    time: Number(message.timestamp),
    segments: toSegments(message.segments),
  };
}

export function toFriendNudgeEvent(event: ProtocolEventFriendNudge, selfUin: number): NudgeEvent {
  const friendUin = Number(event.userUin);
  return {
    peer: { scene: 'friend', uin: friendUin },
    senderUin: event.isSelfSend ? selfUin : friendUin,
    receiverUin: event.isSelfReceive ? selfUin : friendUin,
    senderSelf: event.isSelfSend,
    receiverSelf: event.isSelfReceive,
    action: event.displayAction,
    suffix: event.displaySuffix,
    actionImgUrl: normalizeRemoteImageUrl(event.displayActionImgUrl),
  };
}

export function toGroupNudgeEvent(event: ProtocolEventGroupNudge, selfUin: number): NudgeEvent {
  const senderUin = Number(event.senderUin);
  const receiverUin = Number(event.receiverUin);
  return {
    peer: { scene: 'group', uin: Number(event.groupUin) },
    senderUin,
    receiverUin,
    senderSelf: senderUin === selfUin,
    receiverSelf: receiverUin === selfUin,
    action: event.displayAction,
    suffix: event.displaySuffix,
    actionImgUrl: normalizeRemoteImageUrl(event.displayActionImgUrl),
  };
}
