import {
  type FriendCategory as AcidifyFriendCategory,
  type GroupAnnouncement as AcidifyGroupAnnouncement,
  type GroupMemberLevelInfo as AcidifyGroupMemberLevelInfo,
  type FriendInfo,
  type GroupInfo,
  type GroupMemberInfo,
  type GroupMemberLevelInfoDisplayMode,
  type GroupMemberRole,
  GroupMsgMask,
  type UserGender,
  type UserInfo,
} from '@acidify/core';

import type {
  Friend,
  FriendCategory,
  Gender,
  Group,
  GroupAnnouncement,
  GroupMember,
  GroupMemberLevelDisplayMode,
  GroupMemberLevelInfo,
  MemberRole,
  GroupMsgMask as MsgMask,
  UserProfile,
} from '#core/model/contact.ts';

const memberRoles = { OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' } satisfies Record<
  GroupMemberRole['name'],
  MemberRole
>;

export function toMemberRole(role: GroupMemberRole): MemberRole {
  return memberRoles[role.name];
}

function toGender(gender: UserGender): Gender {
  switch (gender.name) {
    case 'MALE':
      return 'male';
    case 'FEMALE':
      return 'female';
    default:
      return 'unknown';
  }
}

const groupMsgMasks = {
  RECEIVE_AND_NOTIFY: 'notify',
  RECEIVE_FOLDED: 'assistant',
  BLOCK: 'shield',
  RECEIVE_SILENT: 'receive',
} satisfies Record<GroupMsgMask['name'], MsgMask>;

export function toGroupMsgMask(mask: GroupMsgMask): MsgMask {
  return groupMsgMasks[mask.name];
}

export function fromGroupMsgMask(mask: MsgMask): GroupMsgMask {
  switch (mask) {
    case 'notify':
      return GroupMsgMask.RECEIVE_AND_NOTIFY;
    case 'assistant':
      return GroupMsgMask.RECEIVE_FOLDED;
    case 'shield':
      return GroupMsgMask.BLOCK;
    case 'receive':
      return GroupMsgMask.RECEIVE_SILENT;
  }
}

export function toFriend(friend: FriendInfo): Friend {
  return {
    uin: Number(friend.uin),
    nickname: friend.nickname,
    remark: friend.remark,
    bio: friend.bio,
    qid: friend.qid,
    age: friend.age,
    gender: toGender(friend.gender),
    categoryId: friend.categoryId,
    category: friend.categoryName,
    doNotDisturb: friend.isDoNotDisturb,
    specialCare: friend.isSpecialCare,
  };
}

export function toFriendCategory(category: AcidifyFriendCategory): FriendCategory {
  return {
    id: category.id,
    name: category.name,
    sortId: category.sortId,
  };
}

export function toUserProfile(info: UserInfo): UserProfile {
  return {
    uin: Number(info.uin),
    nickname: info.nickname,
    bio: info.bio,
    gender: toGender(info.gender),
    age: info.age,
    qid: info.qid,
    level: info.level,
    country: info.country,
    city: info.city,
  };
}

const htmlEntities = new Map([
  ['nbsp', ' '],
  ['lt', '<'],
  ['gt', '>'],
  ['amp', '&'],
  ['quot', '"'],
  ['apos', "'"],
]);

const htmlEntityPattern = /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi;

/** Decodes HTML entities returned in QQ group descriptions without double-unescaping. */
function unescapeHtmlEntities(text: string) {
  if (!text.includes('&')) return text;
  return text.replace(
    htmlEntityPattern,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (named) {
        return htmlEntities.get(named.toLowerCase()) ?? match;
      }
      const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return match;
      }
      return code === 0xa0 ? ' ' : String.fromCodePoint(code);
    },
  );
}

export function toGroup(group: GroupInfo): Group {
  return {
    uin: Number(group.uin),
    name: group.name,
    remark: group.remark,
    memberCount: group.memberCount,
    capacity: group.capacity,
    createdAt: Number(group.createdAt),
    description: unescapeHtmlEntities(group.description),
    announcement: group.announcementPreview,
    msgMask: toGroupMsgMask(group.msgMask),
    wholeMuted: group.isWholeMuted,
  };
}

export function toGroupMember(member: GroupMemberInfo): GroupMember {
  return {
    uin: Number(member.uin),
    nickname: member.nickname,
    card: member.card,
    title: member.specialTitle,
    level: member.level,
    role: toMemberRole(member.role),
    joinedAt: Number(member.joinedAt),
    lastSpokeAt: Number(member.lastSpokeAt),
    mutedUntil: member.mutedUntil == null ? 0 : Number(member.mutedUntil),
    specialConcerned: member.isSpecialConcerned,
  };
}

const memberLevelDisplayModes = {
  NONE: 'none',
  LEVEL_ONLY: 'level-only',
  TITLE_ONLY: 'title-only',
  LEVEL_AND_TITLE: 'level-and-title',
} satisfies Record<GroupMemberLevelInfoDisplayMode['name'], GroupMemberLevelDisplayMode>;

export function toGroupMemberLevelInfo(info: AcidifyGroupMemberLevelInfo): GroupMemberLevelInfo {
  return {
    groupUin: Number(info.groupUin),
    showLevel: info.showLevel,
    showTitle: info.showTitle,
    displayMode: memberLevelDisplayModes[info.displayMode.name],
    levelNames: info.levelNames.map((item) => ({ level: item.level, name: item.name })),
  };
}

export function toGroupAnnouncement(announcement: AcidifyGroupAnnouncement): GroupAnnouncement {
  return {
    id: announcement.announcementId,
    senderUin: Number(announcement.senderId),
    time: Number(announcement.time),
    content: announcement.content,
    imageUrl: announcement.imageUrl ?? null,
    isPinned: announcement.isPinned,
    confirmRequired: announcement.confirmRequired,
    showToNewMember: announcement.showToNewMember,
    showEditCard: announcement.showEditCard,
    showTipWindow: announcement.showTipWindow,
  };
}
