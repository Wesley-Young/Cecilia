import {
  type GroupMember,
  type GroupMemberLevelInfo,
  resolveGroupLevelName,
} from '@acidify/cecilia-core/model/contact';
import { Chip } from '@heroui/react';
import { Bot } from 'lucide-react';

import { roleLabels } from '@/lib/format';

export type MemberBadgeTone = 'owner' | 'admin' | 'titled' | 'member';

type MemberTitleType = 'special' | 'ownerRole' | 'adminRole' | 'activity';

/** Gold for the owner, teal for admins, purple for ordinary members with a custom title, grey otherwise. */
export function memberBadgeTone(member: Pick<GroupMember, 'role' | 'title'>): MemberBadgeTone {
  if (member.role === 'owner') return 'owner';
  if (member.role === 'admin') return 'admin';
  return member.title ? 'titled' : 'member';
}

export const memberToneClasses = {
  owner: 'bg-badge-owner text-badge-owner-foreground',
  admin: 'bg-badge-admin text-badge-admin-foreground',
  titled: 'bg-badge-titled text-badge-titled-foreground',
  member: 'bg-badge-member text-badge-member-foreground',
} satisfies Record<MemberBadgeTone, string>;

function resolveTitleType(member: Pick<GroupMember, 'role' | 'title'>, showTitle: boolean): MemberTitleType {
  if (!showTitle) {
    if (member.role === 'owner') return 'ownerRole';
    if (member.role === 'admin') return 'adminRole';
    return 'activity';
  }
  if (member.title) return 'special';
  if (member.role === 'owner') return 'ownerRole';
  if (member.role === 'admin') return 'adminRole';
  return 'activity';
}

function resolveBadgeTone(role: GroupMember['role'], titleType: MemberTitleType): MemberBadgeTone {
  if (role === 'owner') return 'owner';
  if (role === 'admin') return 'admin';
  return titleType === 'special' ? 'titled' : 'member';
}

interface Props {
  member: Pick<GroupMember, 'role' | 'title' | 'level'>;
  /** Group-level display flags and level tier names for message bubble badges; omitted on non-bubble surfaces. */
  levelInfo?: GroupMemberLevelInfo | undefined;
  /** Prepends the member's group level (`LV42`) when known. */
  showLevel?: boolean;
  /** Falls back to the role label (`群主` / `管理员`) when the owner or an admin has no custom title. */
  fallbackRole?: boolean;
  className?: string;
}

/** A group member's level and title tag, tinted by their role and whether they hold a custom title. */
export default function MemberBadge({
  member,
  levelInfo,
  showLevel = true,
  fallbackRole = true,
  className = '',
}: Props) {
  let level: string;
  let label: string;
  let tone: MemberBadgeTone;

  if (levelInfo) {
    level = showLevel && levelInfo.showLevel && member.level > 0 ? `LV${member.level}` : '';
    const titleType = resolveTitleType(member, levelInfo.showTitle);
    switch (titleType) {
      case 'special':
        label = member.title;
        break;
      case 'ownerRole':
        label = fallbackRole ? roleLabels.owner : '';
        break;
      case 'adminRole':
        label = fallbackRole ? roleLabels.admin : '';
        break;
      case 'activity':
        label = levelInfo.showTitle ? resolveGroupLevelName(member.level, levelInfo.levelNames) : '';
        break;
    }
    tone = resolveBadgeTone(member.role, titleType);
  } else {
    level = showLevel && member.level > 0 ? `LV${member.level}` : '';
    label = member.title || (fallbackRole && member.role !== 'member' ? roleLabels[member.role] : '');
    tone = memberBadgeTone(member);
  }

  if (!level && !label) return null;
  return (
    <Chip
      size="sm"
      variant="soft"
      className={`h-4 shrink-0 gap-1 rounded-full px-1.5 text-[11px] leading-none ${memberToneClasses[tone]} ${className}`}
    >
      {level && <span className="shrink-0 tabular-nums">{level}</span>}
      {label && <span className="min-w-0 truncate">{label}</span>}
    </Chip>
  );
}

/** Small robot icon shown to the left of a QQ bot's group card. */
export function RobotIcon({ className = 'size-3.5' }: { className?: string }) {
  return <Bot className={`shrink-0 text-muted ${className}`} aria-label="机器人" />;
}
