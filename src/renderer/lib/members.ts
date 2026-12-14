import { type GroupMember, type MemberRole, memberName } from '@acidify/cecilia-core/model/contact';

import { compareNames } from '@/lib/collate';

/** Roles in the order members are listed: the owner, then admins, then everyone else. */
export const memberRoles: readonly MemberRole[] = ['owner', 'admin', 'member'];

/** Members in the order they are listed: by role, then by unified A–Z display name within each role. */
export function sortMembers(members: readonly GroupMember[]): GroupMember[] {
  return members.toSorted(
    (a, b) => memberRoles.indexOf(a.role) - memberRoles.indexOf(b.role) || compareNames(memberName(a), memberName(b)),
  );
}
