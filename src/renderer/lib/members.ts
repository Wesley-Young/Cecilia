import { type Friend, type GroupMember, type MemberRole, memberName } from '@acidify/cecilia-core/model/contact';

import { compareNames } from '@/lib/collate';
import type { SearchFields } from '@/lib/search';

/** Roles in the order members are listed: the owner, then admins, then everyone else. */
export const memberRoles: readonly MemberRole[] = ['owner', 'admin', 'member'];

/** Members in the order they are listed: by role, then by unified A–Z display name within each role. */
export function sortMembers(members: readonly GroupMember[]): GroupMember[] {
  return members.toSorted(
    (a, b) => memberRoles.indexOf(a.role) - memberRoles.indexOf(b.role) || compareNames(memberName(a), memberName(b)),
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

/** Search fields for a group member: group card, nickname, friend remark (when set), and QQ number. */
export function memberSearchFields(member: GroupMember, friendRemarks?: ReadonlyMap<number, string>): SearchFields {
  const remark = friendRemarks?.get(member.uin);
  const names = [member.card, member.nickname, remark ?? ''].filter(Boolean);
  return { names: [...new Set(names)], number: member.uin };
}
