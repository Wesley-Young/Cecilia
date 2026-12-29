import {
  type GroupNotificationInvitationExtWaitStatus as AcidifyGroupInvitationWaitStatus,
  type GroupNotification as AcidifyGroupNotification,
  type RequestState as AcidifyRequestState,
  type FriendRequest,
  GroupNotificationAdminChange,
  GroupNotificationDisband,
  GroupNotificationInvitation,
  GroupNotificationInvitationRefused,
  GroupNotificationInvitedJoinRequest,
  GroupNotificationJoined,
  GroupNotificationJoinRequest,
  GroupNotificationJoinRequestRefused,
  GroupNotificationKick,
  GroupNotificationQuit,
  GroupNotificationTransfer,
  type Pair,
} from '@acidify/core';

import {
  type FriendNotification,
  type GroupInvitationWaitStatus,
  type GroupNotification,
  type GroupNotificationPage,
  type GroupRequestType,
  groupNotificationTime,
  type RequestState,
} from '#core/model/notification.ts';

const requestStates = {
  DEFAULT: 'default',
  PENDING: 'pending',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  IGNORED: 'ignored',
  HANDLED: 'handled',
} satisfies Record<AcidifyRequestState['name'], RequestState>;

const invitationWaitStates = {
  INIT: 'init',
  WAIT_TO_APPROVE: 'wait-to-approve',
  JOINED: 'joined',
  REFUSED_BY_ADMIN: 'refused-by-admin',
  AUTO_JOINED: 'auto-joined',
} satisfies Record<AcidifyGroupInvitationWaitStatus['name'], GroupInvitationWaitStatus>;

function toOptionalUin(uin: bigint | null | undefined): number | null {
  if (uin == null) return null;
  const value = Number(uin);
  return value > 0 ? value : null;
}

function toGroupNotificationTime(time: bigint, seq: string): number {
  const seconds = Number(time);
  if (seconds >= 946_684_800 && seconds <= 4_102_444_800) return seconds;
  return groupNotificationTime(seq);
}

function toInvitationWaitStatus(
  ext: { waitStatus: AcidifyGroupInvitationWaitStatus } | null | undefined,
): GroupInvitationWaitStatus | null {
  return ext ? invitationWaitStates[ext.waitStatus.name] : null;
}

export function toFriendNotification(request: FriendRequest): FriendNotification {
  return {
    time: Number(request.time),
    initiatorUin: Number(request.initiatorUin),
    initiatorUid: request.initiatorUid,
    targetUin: Number(request.targetUserUin),
    targetUid: request.targetUserUid,
    state: requestStates[request.state.name],
    comment: request.comment,
    via: request.via,
    isFiltered: request.isFiltered,
  };
}

const groupRequestEventTypes = {
  'join-request': 1,
  'invited-join-request': 22,
} satisfies Record<GroupRequestType, number>;

export function fromGroupRequestType(type: GroupRequestType): number {
  return groupRequestEventTypes[type];
}

function toGroupNotification(
  notification: AcidifyGroupNotification,
  isFiltered: boolean,
): GroupNotification | undefined {
  const seq = notification.notificationSeq.toString();
  const base = {
    groupUin: Number(notification.groupUin),
    groupName: notification.groupName,
    seq,
    time: toGroupNotificationTime(notification.time, seq),
    isFiltered: notification.isFiltered || isFiltered,
    warningTips: notification.warningTips,
  };

  if (notification instanceof GroupNotificationJoinRequest) {
    return {
      ...base,
      type: 'join-request',
      initiatorUin: Number(notification.initiatorUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
    };
  }
  if (notification instanceof GroupNotificationInvitedJoinRequest) {
    return {
      ...base,
      type: 'invited-join-request',
      initiatorUin: Number(notification.initiatorUin),
      targetUin: Number(notification.targetUserUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
      waitStatus: toInvitationWaitStatus(notification.invitationExt),
    };
  }
  if (notification instanceof GroupNotificationInvitation) {
    return {
      ...base,
      type: 'invitation',
      initiatorUin: Number(notification.initiatorUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
      waitStatus: toInvitationWaitStatus(notification.invitationExt),
    };
  }
  if (notification instanceof GroupNotificationJoined) {
    return {
      ...base,
      type: 'joined',
      targetUin: Number(notification.targetUserUin),
      byAdministrator: notification.byAdministrator,
      invitorUin: toOptionalUin(notification.invitorUin),
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
      waitStatus: toInvitationWaitStatus(notification.invitationExt),
    };
  }
  if (notification instanceof GroupNotificationJoinRequestRefused) {
    return {
      ...base,
      type: 'join-request-refused',
      targetUin: Number(notification.targetUserUin),
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
    };
  }
  if (notification instanceof GroupNotificationInvitationRefused) {
    return {
      ...base,
      type: 'invitation-refused',
      targetUin: Number(notification.targetUserUin),
      initiatorUin: toOptionalUin(notification.initiatorUin),
      comment: notification.comment,
    };
  }
  if (notification instanceof GroupNotificationAdminChange) {
    return {
      ...base,
      type: 'admin-change',
      targetUin: Number(notification.targetUserUin),
      isSet: notification.isSet,
      operatorUin: toOptionalUin(notification.operatorUin),
    };
  }
  if (notification instanceof GroupNotificationKick) {
    return {
      ...base,
      type: 'kick',
      targetUin: Number(notification.targetUserUin),
      operatorUin: toOptionalUin(notification.operatorUin),
    };
  }
  if (notification instanceof GroupNotificationQuit) {
    return {
      ...base,
      type: 'quit',
      targetUin: Number(notification.targetUserUin),
    };
  }
  if (notification instanceof GroupNotificationDisband) {
    return {
      ...base,
      type: 'disband',
      operatorUin: toOptionalUin(notification.operatorUin),
    };
  }
  if (notification instanceof GroupNotificationTransfer) {
    return {
      ...base,
      type: 'transfer',
      oldOwnerUin: Number(notification.oldOwnerUin),
      newOwnerUin: Number(notification.newOwnerUin),
    };
  }
  return undefined;
}

export function toGroupNotificationPage(
  result: Pair<Array<AcidifyGroupNotification>, bigint | null | undefined>,
  isFiltered: boolean,
): GroupNotificationPage {
  const notifications = result.first.flatMap((item) => toGroupNotification(item, isFiltered) ?? []);
  const next = result.second;
  return {
    notifications,
    nextSequence: next == null || next === 0n ? null : next.toString(),
  };
}
