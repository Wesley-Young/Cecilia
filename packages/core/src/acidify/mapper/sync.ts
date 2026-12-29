import type {
  OnlineDevice as AcidifyOnlineDevice,
  SyncCursor as AcidifySyncCursor,
  SyncFriendMessages as AcidifySyncFriendMessages,
  SyncFriendSession as AcidifySyncFriendSession,
  SyncGroupMessages as AcidifySyncGroupMessages,
  SyncGroupNode as AcidifySyncGroupNode,
  InfoSyncResult,
  SyncCursorInput,
} from '@acidify/core';

import type { RemoteMessage } from '#core/model/message.ts';
import type {
  InfoSyncSnapshot,
  OnlineDevice,
  SyncCursor,
  SyncFriendMessages,
  SyncFriendSession,
  SyncGroupMessages,
  SyncGroupNode,
} from '#core/model/sync.ts';
import { toUinList } from './common.ts';
import { toGroupMsgMask } from './contact.ts';
import { toDatalineMessage, toRemoteMessage } from './message.ts';

export function fromSyncCursor(cursor: SyncCursor): SyncCursorInput {
  return {
    c2cCookie: cursor.c2cCookie,
    lastC2cCookie: cursor.lastC2cCookie,
    c2cLastMsgTime: BigInt(cursor.c2cLastMsgTime),
    groupLastMsgTime: BigInt(cursor.groupLastMsgTime),
  };
}

function toSyncCursor(cursor: AcidifySyncCursor): SyncCursor {
  return {
    c2cCookie: cursor.c2cCookie ?? null,
    lastC2cCookie: cursor.lastC2cCookie ?? null,
    c2cLastMsgTime: Number(cursor.c2cLastMsgTime),
    groupLastMsgTime: Number(cursor.groupLastMsgTime),
  };
}

function toSyncGroupNode(node: AcidifySyncGroupNode): SyncGroupNode {
  return {
    groupUin: Number(node.groupUin),
    groupName: node.groupName,
    lastMsgSeq: Number(node.lastMsgSeq),
    totalSeq: Number(node.totalSeq),
    lastMsgTime: Number(node.lastMsgTime),
    readSeq: Number(node.readSeq),
    msgMask: toGroupMsgMask(node.msgMask),
    allMsgExpired: node.allMsgExpired,
    noFurtherMsgs: node.noFurtherMsgs,
    serviceMaxEventSeq: Number(node.serviceMaxEventSeq),
    needCheckSeqOnOpen: node.needCheckSeqOnOpen,
  };
}

export function toSyncGroupMessages(batch: AcidifySyncGroupMessages): SyncGroupMessages {
  const messages: RemoteMessage[] = [];
  for (const raw of batch.messages) {
    const mapped = toRemoteMessage(raw);
    if (mapped) messages.push(mapped);
  }
  return {
    groupUin: Number(batch.groupUin),
    beginSeq: Number(batch.beginSeq),
    endSeq: Number(batch.endSeq),
    messages,
  };
}

function toSyncFriendSession(session: AcidifySyncFriendSession): SyncFriendSession {
  const messages: RemoteMessage[] = [];
  for (const raw of session.messages) {
    const mapped = toRemoteMessage(raw);
    if (mapped) messages.push(mapped);
  }
  return {
    peerUin: Number(session.peerUin),
    peerUid: session.peerUid,
    lastMsgSeq: Number(session.lastMsgSeq),
    lastMsgTime: Number(session.lastMsgTime),
    lastReadSeq: Number(session.lastReadSeq),
    lastReadTime: Number(session.lastReadTime),
    isComplete: session.isComplete,
    c2cType: session.c2cType,
    serviceType: session.serviceType,
    messages,
  };
}

export function toSyncFriendMessages(batch: AcidifySyncFriendMessages): SyncFriendMessages {
  const messages: RemoteMessage[] = [];
  for (const raw of batch.messages) {
    const mapped = toRemoteMessage(raw);
    if (mapped) messages.push(mapped);
  }
  return {
    peerUin: Number(batch.peerUin),
    peerUid: batch.peerUid,
    messages,
  };
}

function toOnlineDevice(device: AcidifyOnlineDevice): OnlineDevice {
  return {
    instanceId: device.instanceId,
    clientType: device.clientType,
    newClientType: device.newClientType,
    platformId: device.platformId,
    state: device.state,
    lockStatus: device.lockStatus,
    deviceName: device.deviceName,
    subInfo: device.subInfo,
  };
}

export function toInfoSyncSnapshot(result: InfoSyncResult): InfoSyncSnapshot {
  const pinned = result.pinnedChats;
  return {
    cursor: toSyncCursor(result.cursor),
    groupNodes: result.groupNodes.map(toSyncGroupNode),
    groupMessages: result.groupMessages.map(toSyncGroupMessages),
    friendSessions: result.friendSessions.map(toSyncFriendSession),
    datalineMessages: result.datalineMessages.flatMap((message) => toDatalineMessage(message) ?? []),
    pinnedChats: pinned ? { friends: toUinList(pinned.friendUins), groups: toUinList(pinned.groupUins) } : null,
    onlineDevices: result.onlineDevices.map(toOnlineDevice),
    suggestSyncInterval: result.suggestSyncInterval,
    groupReplenishLimit: result.groupReplenishLimit,
    friendListSmallSeq: result.friendListSmallSeq,
    friendListBigSeq: result.friendListBigSeq,
    groupMsgStorageTime: Number(result.groupMsgStorageTime),
  };
}
