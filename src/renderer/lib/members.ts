import { type Friend, type GroupMember, type MemberRole, memberName } from '@acidify/cecilia-core/model/contact';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { compareNames } from '@/lib/collate';
import { useShowFriendRemarkInGroup } from '@/lib/preferences';
import { core } from '@/lib/rpc';
import type { SearchFields } from '@/lib/search';

const emptyFriendRemarks: ReadonlyMap<number, string> = new Map();

/** Roles in the order members are listed: the owner, then admins, then everyone else. */
export const memberRoles: readonly MemberRole[] = ['owner', 'admin', 'member'];

/** Resolves a group member's display name, falling back to `friendRemarks` when no group card is set. */
export function displayMemberName(
  member: Pick<GroupMember, 'card' | 'nickname' | 'uin'>,
  friendRemarks?: ReadonlyMap<number, string>,
): string {
  return memberName(member, friendRemarks?.get(member.uin));
}

/** Members in the order they are listed: by role, then by unified A–Z display name within each role. */
export function sortMembers(
  members: readonly GroupMember[],
  friendRemarks?: ReadonlyMap<number, string>,
): GroupMember[] {
  return members.toSorted(
    (a, b) =>
      memberRoles.indexOf(a.role) - memberRoles.indexOf(b.role) ||
      compareNames(displayMemberName(a, friendRemarks), displayMemberName(b, friendRemarks)),
  );
}

/** Maps friend UINs to their non-empty friend remarks. */
export function friendRemarksByUin(friends: readonly Friend[] | undefined): ReadonlyMap<number, string> {
  const map = new Map<number, string>();
  if (!friends) return map;
  for (const friend of friends) {
    if (friend.remark) map.set(friend.uin, friend.remark);
  }
  return map;
}

/**
 * Active friend-remark map for group member display: populated from the friend list when `showFriendRemarkInGroup`
 * is enabled, otherwise empty.
 */
export function useGroupFriendRemarks(enabled = true): ReadonlyMap<number, string> {
  const showFriendRemark = useShowFriendRemarkInGroup();
  const active = enabled && showFriendRemark;
  const friends = useQuery({
    ...core.contacts.friends.queryOptions(),
    enabled: active,
  });
  return useMemo(() => (active ? friendRemarksByUin(friends.data) : emptyFriendRemarks), [active, friends.data]);
}

/** Search fields for a group member: group card, nickname, friend remark (when set), and QQ number. */
export function memberSearchFields(member: GroupMember, friendRemarks?: ReadonlyMap<number, string>): SearchFields {
  const remark = friendRemarks?.get(member.uin);
  const names = [member.card, member.nickname, remark ?? ''].filter(Boolean);
  return { names: [...new Set(names)], number: member.uin };
}
