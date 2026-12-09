import { Button, Skeleton, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Megaphone, MessageCircle, Users } from 'lucide-react';
import { type ReactNode, useCallback, useState } from 'react';

import { type Friend, friendName, type Group } from '#core/model/contact.ts';
import type { Peer } from '#core/model/peer.ts';
import GroupAnnouncementsDialog from '@/components/GroupAnnouncementsDialog';
import PeerAvatar from '@/components/PeerAvatar';
import { AccountLevel, CopyButton, GenderAgeChip, locationOf, useProfile } from '@/components/ProfileCard';
import { fullDate } from '@/lib/format';
import { core } from '@/lib/rpc';

function EmptyDetail() {
  return (
    <section className="app-drag flex min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-background text-muted">
      <Users className="size-10 opacity-40" />
      <p className="text-sm">选择一个联系人查看资料</p>
    </section>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="selectable min-w-0 truncate text-right">{children}</dd>
    </div>
  );
}

function FriendDetail({ friend, onOpenChat }: { friend: Friend; onOpenChat: (peer: Peer) => void }) {
  const profile = useProfile(friend.uin);
  const loading = profile.isPending;
  const location = locationOf(profile.data);
  const level = profile.data?.level ?? 0;
  const name = friendName(friend);
  const nickname = friend.remark && friend.nickname !== friend.remark ? friend.nickname : undefined;
  const bio = friend.bio || profile.data?.bio || '';
  const qid = friend.qid || profile.data?.qid || '';

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <div className="app-drag h-14 shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-6 pt-2 pb-10">
          <div className="flex items-start gap-4">
            <PeerAvatar peer={{ scene: 'friend', uin: friend.uin }} name={name} size="xl" previewable />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h2 className="selectable break-words font-semibold text-xl leading-snug">{name}</h2>
              {nickname && <p className="selectable truncate text-muted text-sm">昵称：{nickname}</p>}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="flex items-center gap-0.5 text-muted text-xs">
                  <span className="selectable font-mono">{friend.uin}</span>
                  <CopyButton text={String(friend.uin)} label="复制 QQ 号" />
                </span>
                <GenderAgeChip gender={friend.gender} age={friend.age} />
              </div>
            </div>
          </div>

          <div>
            <Button variant="primary" onPress={() => onOpenChat({ scene: 'friend', uin: friend.uin })}>
              <MessageCircle className="size-4" />
              发消息
            </Button>
          </div>

          {bio && (
            <div className="rounded-2xl border border-separator bg-surface px-4 py-3 text-sm">
              <p className="mb-1 text-muted text-xs">签名</p>
              <p className="selectable whitespace-pre-wrap break-words leading-relaxed">{bio}</p>
            </div>
          )}

          <dl className="divide-y divide-separator rounded-2xl border border-separator bg-surface px-4 text-sm empty:hidden">
            {qid && (
              <DetailRow label="QID">
                <span className="inline-flex items-center gap-0.5">
                  <span className="selectable font-mono">{qid}</span>
                  <CopyButton text={qid} label="复制 QID" />
                </span>
              </DetailRow>
            )}
            {(loading || location) && (
              <DetailRow label="所在地">{loading ? <Skeleton className="h-4 w-20 rounded-md" /> : location}</DetailRow>
            )}
            {(loading || level > 0) && (
              <DetailRow label="等级">
                {loading ? <Skeleton className="h-4 w-20 rounded-md" /> : <AccountLevel level={level} />}
              </DetailRow>
            )}
            {friend.category && <DetailRow label="分组">{friend.category}</DetailRow>}
          </dl>
        </div>
      </div>
    </section>
  );
}

function GroupDetail({ group, onOpenChat }: { group: Group; onOpenChat: (peer: Peer) => void }) {
  const [announcementsOpen, setAnnouncementsOpen] = useState(false);
  const closeAnnouncements = useCallback(() => setAnnouncementsOpen(false), []);
  const announcement = group.announcement.trim();
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <div className="app-drag h-14 shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-6 pt-2 pb-10">
          <div className="flex items-start gap-4">
            <PeerAvatar peer={{ scene: 'group', uin: group.uin }} name={group.name} size="xl" previewable />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h2 className="selectable break-words font-semibold text-xl leading-snug">{group.name}</h2>
              <span className="flex items-center gap-0.5 text-muted text-xs">
                <span className="selectable font-mono">{group.uin}</span>
                <CopyButton text={String(group.uin)} label="复制群号" />
              </span>
            </div>
          </div>

          <div>
            <Button variant="primary" onPress={() => onOpenChat({ scene: 'group', uin: group.uin })}>
              <MessageCircle className="size-4" />
              发消息
            </Button>
          </div>

          <button
            type="button"
            onClick={() => setAnnouncementsOpen(true)}
            className="group block w-full cursor-pointer rounded-2xl border border-separator bg-surface px-4 py-3 text-left text-sm outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
          >
            <span className="mb-1 flex items-center justify-between gap-1 text-muted text-xs">
              <span className="flex items-center gap-1">
                <Megaphone className="size-3.5" />
                公告
              </span>
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
              />
            </span>
            {announcement ? (
              <span className="block whitespace-pre-wrap break-words leading-relaxed">{announcement}</span>
            ) : (
              <span className="block text-muted leading-relaxed">暂无公告</span>
            )}
          </button>

          {group.description && (
            <div className="rounded-2xl border border-separator bg-surface px-4 py-3 text-sm">
              <p className="mb-1 text-muted text-xs">简介</p>
              <p className="selectable whitespace-pre-wrap break-words leading-relaxed">{group.description}</p>
            </div>
          )}

          <dl className="divide-y divide-separator rounded-2xl border border-separator bg-surface px-4 text-sm">
            <DetailRow label="成员">
              {group.memberCount} / {group.capacity}
            </DetailRow>
            {group.createdAt > 0 && <DetailRow label="创建于">{fullDate(group.createdAt)}</DetailRow>}
          </dl>
        </div>
      </div>
      <GroupAnnouncementsDialog group={group.uin} isOpen={announcementsOpen} onClose={closeAnnouncements} />
    </section>
  );
}

interface Props {
  selected: Peer | undefined;
  onOpenChat: (peer: Peer) => void;
}

export default function ContactDetail({ selected, onOpenChat }: Props) {
  // Reuse the lists already fetched by ContactList so selecting another contact renders immediately.
  const friends = useQuery({
    ...core.contacts.friends.queryOptions(),
    enabled: selected?.scene === 'friend',
  });
  const groups = useQuery({
    ...core.contacts.groups.queryOptions(),
    enabled: selected?.scene === 'group',
  });

  if (!selected) return <EmptyDetail />;

  if (selected.scene === 'friend') {
    if (friends.isPending) {
      return (
        <section className="app-drag flex min-w-0 flex-1 items-center justify-center bg-background">
          <Spinner />
        </section>
      );
    }
    const friend = friends.data?.find((candidate) => candidate.uin === selected.uin);
    if (!friend) return <EmptyDetail />;
    return <FriendDetail key={friend.uin} friend={friend} onOpenChat={onOpenChat} />;
  }

  if (groups.isPending) {
    return (
      <section className="app-drag flex min-w-0 flex-1 items-center justify-center bg-background">
        <Spinner />
      </section>
    );
  }
  const group = groups.data?.find((candidate) => candidate.uin === selected.uin);
  if (!group) return <EmptyDetail />;
  return <GroupDetail key={group.uin} group={group} onOpenChat={onOpenChat} />;
}
