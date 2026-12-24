import {
  friendName,
  type Gender,
  isMemberMuted,
  isRobotUin,
  memberName,
  type UserProfile,
} from '@acidify/cecilia-core/model/contact';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button, Chip, Skeleton } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import {
  BellRing,
  Cake,
  Check,
  ChevronRight,
  Compass,
  Copy,
  Crown,
  Heart,
  Mars,
  MessageCircle,
  MicOff,
  Moon,
  Star,
  Sun,
  UserX,
  Venus,
} from 'lucide-react';
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { memberBadgeTone, memberToneClasses, RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import { isFriendListReady } from '@/lib/contacts';
import { fullDate, messageTime, muteRemaining, muteUntilTime, roleLabels } from '@/lib/format';
import { openQzoneView } from '@/lib/qzone';
import { core, queryClient } from '@/lib/rpc';

/** Profiles change rarely; one this old is fetched again the next time a card opens. */
const profileLifetime = 5 * 60 * 1000;
/** Delay before hover or focus prefetches a profile, so sweeping past a list makes no requests. */
const prefetchDelay = 120;
/** Max time a click waits for an in-flight profile fetch before opening the card with placeholders. */
const openWaitLimit = 150;
/** How long the copy button shows that it copied. */
const copiedDuration = 1500;

const genderLabels = { male: '男', female: '女', unknown: '' } satisfies Record<Gender, string>;

function profileQueryOptions(uin: number) {
  return core.contacts.profile.queryOptions({ uin }, { staleTime: profileLifetime });
}

export function useProfile(uin: number) {
  return useQuery(profileQueryOptions(uin));
}

/** Looks up one friend, seeding immediately from the cached friend list when it is fresh. */
export function useFriend(uin: number) {
  return useQuery({
    ...core.contacts.friend.queryOptions({ uin }),
    initialData: () => {
      const state = queryClient.getQueryState(core.contacts.friends.queryKey());
      if (!state || state.data === undefined || state.isInvalidated) return undefined;
      return state.data.find((candidate) => candidate.uin === uin) ?? null;
    },
    initialDataUpdatedAt: () => queryClient.getQueryState(core.contacts.friends.queryKey())?.dataUpdatedAt,
  });
}

function hasFriendCache(uin: number): boolean {
  if (queryClient.getQueryData(core.contacts.friend.queryKey({ uin })) !== undefined) return true;
  const friends = queryClient.getQueryState(core.contacts.friends.queryKey());
  return friends !== undefined && friends.data !== undefined && !friends.isInvalidated;
}

function isProfileReady(uin: number): boolean {
  const state = queryClient.getQueryState(core.contacts.profile.queryKey({ uin }));
  return state?.data !== undefined && hasFriendCache(uin);
}

function isProfileFresh(uin: number): boolean {
  const state = queryClient.getQueryState(core.contacts.profile.queryKey({ uin }));
  if (!state || state.data === undefined || state.isInvalidated) return false;
  return Date.now() - state.dataUpdatedAt < profileLifetime && hasFriendCache(uin);
}

function prefetchProfile(uin: number): Promise<void> {
  const tasks: Promise<unknown>[] = [queryClient.prefetchQuery(profileQueryOptions(uin))];
  if (!hasFriendCache(uin)) {
    tasks.push(queryClient.prefetchQuery(core.contacts.friend.queryOptions({ uin })));
  }
  return Promise.allSettled(tasks).then(() => undefined);
}

/**
 * Controls a profile card popover: prefetches on hover/focus/press and briefly waits for an in-flight fetch on open
 * so the card usually appears at its final height instead of jumping as fields arrive.
 */
export function useProfilePopover(uin: number, triggerRef: RefObject<HTMLElement | null>, enabled = true) {
  const [isOpen, setIsOpen] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancelPendingOpen = useRef<(() => void) | undefined>(undefined);

  const cancelPrefetch = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  }, []);

  const cancelOpen = useCallback(() => {
    cancelPendingOpen.current?.();
    cancelPendingOpen.current = undefined;
  }, []);

  const target = useRef({ uin, enabled });
  useEffect(() => {
    if (target.current.uin !== uin || target.current.enabled !== enabled) {
      target.current = { uin, enabled };
      cancelPrefetch();
      cancelOpen();
    }
  }, [uin, enabled, cancelPrefetch, cancelOpen]);

  useEffect(() => {
    return () => {
      cancelPrefetch();
      cancelOpen();
    };
  }, [cancelPrefetch, cancelOpen]);

  const schedulePrefetch = useCallback(() => {
    if (!enabled || isProfileFresh(uin) || hoverTimer.current !== undefined) return;
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = undefined;
      void prefetchProfile(uin);
    }, prefetchDelay);
  }, [uin, enabled]);

  const prefetchNow = useCallback(() => {
    if (!enabled) return;
    cancelPrefetch();
    void prefetchProfile(uin);
  }, [uin, enabled, cancelPrefetch]);

  const open = useCallback(() => {
    cancelPrefetch();
    if (!enabled) {
      cancelOpen();
      setIsOpen(true);
      return;
    }
    if (isProfileReady(uin)) {
      cancelOpen();
      // Refresh stale cache in the background without delaying the popover.
      void prefetchProfile(uin);
      setIsOpen(true);
      return;
    }
    if (cancelPendingOpen.current) return;

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      timer = undefined;
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      if (cancelPendingOpen.current === cancel) cancelPendingOpen.current = undefined;
    };

    const cancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      setIsOpen(true);
    };

    const onOutsidePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && triggerRef.current?.contains(event.target)) return;
      cancel();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancel();
    };

    cancelPendingOpen.current = cancel;
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    timer = setTimeout(finish, openWaitLimit);
    void prefetchProfile(uin).finally(finish);
  }, [uin, enabled, triggerRef, cancelPrefetch, cancelOpen]);

  const close = useCallback(() => {
    cancelPrefetch();
    cancelOpen();
    setIsOpen(false);
  }, [cancelPrefetch, cancelOpen]);

  const onOpenChange = useCallback(
    (next: boolean) => {
      if (next) open();
      else close();
    },
    [open, close],
  );

  return { isOpen, open, close, onOpenChange, schedulePrefetch, cancelPrefetch, prefetchNow, cancelOpen };
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The window was not focused; the button stays as it was, so the copy can be tried again.
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), copiedDuration);
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      isIconOnly
      aria-label={copied ? '已复制' : label}
      onPress={copy}
      className="size-6"
    >
      {copied ? (
        <Check key="check" className="size-3.5 text-success motion-safe:animate-pop" />
      ) : (
        <Copy key="copy" className="size-3.5 motion-safe:animate-fade-in" />
      )}
    </Button>
  );
}

export function CardHeader(props: {
  peer: Peer;
  name: string;
  subtitle: string | undefined;
  copyLabel: string;
  leading?: ReactNode;
}) {
  const { peer, name, subtitle, copyLabel, leading } = props;
  return (
    <div className="flex items-center gap-3 px-4 pt-4 pb-3">
      <PeerAvatar peer={peer} name={name} size="lg" previewable />
      <div className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          {leading}
          <span className="selectable truncate font-semibold text-base">{name}</span>
        </span>
        {subtitle && <span className="selectable truncate text-muted text-xs">{subtitle}</span>}
        <span className="flex items-center gap-0.5 text-muted text-xs">
          <span className="selectable font-mono">{peer.uin}</span>
          <CopyButton text={String(peer.uin)} label={copyLabel} />
        </span>
      </div>
    </div>
  );
}

/** A bio or a group description: capped in height and scrollable when longer. */
export function About({ text }: { text: string }) {
  return (
    <div className="pb-3">
      <p className="selectable max-h-28 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words px-4 text-muted">
        {text}
      </p>
    </div>
  );
}

/** Label and value rows; hidden when every row is left out. */
export function Fields({ children }: { children: ReactNode }) {
  return <dl className="border-separator border-t px-4 py-2.5 empty:hidden">{children}</dl>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="selectable min-w-0 truncate text-right">{children}</dd>
    </div>
  );
}

/** Stands in for a value that is still loading, at about the height of a line. */
const Pending = () => <Skeleton className="h-4 w-16 rounded-md" />;

export const locationOf = (profile: UserProfile | undefined) =>
  profile && [profile.country, profile.city].filter(Boolean).join(' ');

/** A row of chips under the header; hidden when it holds none. */
export function Badges({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-1.5 px-4 pb-3 empty:hidden">{children}</div>;
}

/**
 * Gender as an icon next to the age: "♂ 20 岁". Without an age, the gender is spelled out; without a gender, a cake
 * stands in for the icon; with neither, there is no chip.
 */
export function GenderAgeChip({ gender, age }: { gender: Gender; age: number }) {
  const Icon = gender === 'male' ? Mars : gender === 'female' ? Venus : Cake;
  if (gender === 'unknown' && age <= 0) return null;
  return (
    <Chip size="sm" variant="soft" className="gap-1">
      <Icon className="size-3" aria-hidden="true" />
      {/* The icon says the gender to those who see it. */}
      {age > 0 && gender !== 'unknown' && <span className="sr-only">{genderLabels[gender]}，</span>}
      {age > 0 ? `${age} 岁` : genderLabels[gender]}
    </Chip>
  );
}

/** Stands in for a chip that is still loading. */
const PendingChip = () => <Skeleton className="h-5 w-12 rounded-full" />;

type AccountLevelTier = 'crown' | 'sun' | 'moon' | 'star';

const accountLevelIcons = {
  crown: Crown,
  sun: Sun,
  moon: Moon,
  star: Star,
} satisfies Record<AccountLevelTier, typeof Crown>;

const accountLevelUnits: readonly { tier: AccountLevelTier; value: number }[] = [
  { tier: 'crown', value: 64 },
  { tier: 'sun', value: 16 },
  { tier: 'moon', value: 4 },
  { tier: 'star', value: 1 },
];

/** Breaks a QQ account level into base-4 icons: crown (64), sun (16), moon (4), star (1). */
function accountLevelSymbols(level: number): { tier: AccountLevelTier; key: string }[] {
  let remaining = level;
  const symbols: { tier: AccountLevelTier; key: string }[] = [];
  for (const { tier, value } of accountLevelUnits) {
    const count = Math.floor(remaining / value);
    remaining %= value;
    for (let ordinal = 1; ordinal <= count; ordinal++) {
      symbols.push({ tier, key: `${tier}-${ordinal}` });
    }
  }
  return symbols;
}

/** QQ account level displayed as outlined base-4 icons (crown, sun, moon, star), with the number on hover. */
export function AccountLevel({ level }: { level: number }) {
  const n = Math.floor(level);
  if (!Number.isFinite(n) || n <= 0) return null;
  const symbols = accountLevelSymbols(n);
  const label = `${n} 级`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="flex min-h-5 flex-wrap items-center justify-end gap-0.5 whitespace-normal py-0.5 text-muted"
    >
      {symbols.map(({ tier, key }) => {
        const Icon = accountLevelIcons[tier];
        return <Icon key={key} className="-translate-y-px size-3.5 shrink-0" aria-hidden="true" />;
      })}
    </span>
  );
}

/** Full-width clickable navigation row inside a profile or group popover card. */
export function CardNavRow({ icon, label, onPress }: { icon: ReactNode; label: string; onPress: () => void }) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="group flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span className="flex min-w-0 items-center gap-2 text-foreground">
        <span
          aria-hidden="true"
          className="inline-flex shrink-0 text-muted transition-colors group-hover:text-foreground [&_svg]:size-4"
        >
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
      />
    </button>
  );
}

/** Clickable Qzone entry in the profile area; structured as a block so previews can be placed underneath later. */
function SpaceSection({ onPress }: { onPress: () => void }) {
  return (
    <div className="border-separator border-t p-1.5">
      <CardNavRow icon={<Compass />} label="QQ 空间" onPress={onPress} />
    </div>
  );
}

export function FriendCard({ uin, name, onDone }: { uin: number; name: string; onDone?: () => void }) {
  const login = useQuery(core.login.state.queryOptions());
  const online = login.data?.kind === 'online';
  const selfUin = login.data?.kind === 'online' ? login.data.self.uin : undefined;
  const friends = useQuery({ ...core.contacts.friends.queryOptions(), enabled: online });
  const friend = useFriend(uin).data ?? undefined;
  const notFriend =
    uin !== selfUin &&
    isFriendListReady(online, friends.data, friends.isFetching) &&
    !friends.data.some((candidate) => candidate.uin === uin);
  const profile = useProfile(uin);
  const displayName = friend ? friendName(friend) : profile.data?.nickname || name;
  const bio = friend?.bio || profile.data?.bio;
  const qid = friend?.qid || profile.data?.qid;
  const gender = friend ? friend.gender : profile.data?.gender;
  const age = friend ? friend.age : profile.data?.age;
  const location = locationOf(profile.data);
  const level = profile.data?.level ?? 0;
  const loading = profile.isPending;
  return (
    <>
      <CardHeader
        peer={{ scene: 'friend', uin }}
        name={displayName}
        subtitle={friend?.remark && friend.nickname !== friend.remark ? friend.nickname : undefined}
        copyLabel="复制 QQ 号"
      />
      <Badges>
        {notFriend && (
          <Chip size="sm" variant="soft" className="gap-1 text-muted">
            <UserX className="size-3" aria-hidden="true" />
            已不是好友
          </Chip>
        )}
        {friend?.specialCare && (
          <Chip size="sm" variant="soft" color="danger" className="gap-1">
            <Heart className="size-3 fill-current" aria-hidden="true" />
            特别关心
          </Chip>
        )}
        {gender !== undefined && age !== undefined && <GenderAgeChip gender={gender} age={age} />}
      </Badges>
      {bio && <About text={bio} />}
      <Fields>
        {qid && (
          <Field label="QID">
            <span className="font-mono">{qid}</span>
          </Field>
        )}
        {(loading || location) && <Field label="所在地">{loading ? <Pending /> : location}</Field>}
        {(loading || level > 0) && <Field label="等级">{loading ? <Pending /> : <AccountLevel level={level} />}</Field>}
        {friend?.category && <Field label="分组">{friend.category}</Field>}
      </Fields>
      {onDone && uin > 0 && !isRobotUin(uin) && (
        <SpaceSection
          onPress={() => {
            onDone();
            openQzoneView({ kind: 'user', uin, name: displayName });
          }}
        />
      )}
    </>
  );
}

/** Someone who is not a friend, such as this account itself: only what their public profile says. */
export function UserCard({ uin, name, onDone }: { uin: number; name: string; onDone?: () => void }) {
  const profile = useProfile(uin);
  const { data } = profile;
  const loading = profile.isPending;
  const displayName = data?.nickname || name;
  const location = locationOf(data);
  const level = data?.level ?? 0;
  return (
    <>
      <CardHeader peer={{ scene: 'friend', uin }} name={displayName} subtitle={undefined} copyLabel="复制 QQ 号" />
      <Badges>
        {loading && <PendingChip />}
        {data && <GenderAgeChip gender={data.gender} age={data.age} />}
      </Badges>
      {data?.bio && <About text={data.bio} />}
      <Fields>
        {data?.qid && (
          <Field label="QID">
            <span className="font-mono">{data.qid}</span>
          </Field>
        )}
        {(loading || location) && <Field label="所在地">{loading ? <Pending /> : location}</Field>}
        {(loading || level > 0) && <Field label="等级">{loading ? <Pending /> : <AccountLevel level={level} />}</Field>}
      </Fields>
      {onDone && uin > 0 && !isRobotUin(uin) && (
        <SpaceSection
          onPress={() => {
            onDone();
            openQzoneView({ kind: 'user', uin, name: displayName });
          }}
        />
      )}
    </>
  );
}

interface MemberCardProps {
  group: number;
  uin: number;
  /** The name to show until the member list has loaded. */
  name: string;
  /** Whether this member is the signed-in account. */
  isSelf?: boolean;
  /** Puts a mention of the member in the composer; absent outside a chat pane. */
  onMention: (() => void) | undefined;
  /** Opens the chat with the member; absent when they are not a friend. */
  onOpenChat: (() => void) | undefined;
  /** Closes the card after navigating away (e.g. to Qzone). */
  onDone?: (() => void) | undefined;
}

/** A group member: their place in the group first, then their public profile. */
export function MemberCard({ group, uin, name, isSelf = false, onMention, onOpenChat, onDone }: MemberCardProps) {
  const members = useQuery(core.contacts.members.queryOptions({ group }));
  const member = members.data?.find((candidate) => candidate.uin === uin);
  const friend = useFriend(uin).data ?? undefined;
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000));
  const muted = isMemberMuted(member, nowSeconds);
  useEffect(() => {
    if (!muted) return;
    setNowSeconds(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSeconds(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(timer);
  }, [muted]);
  const profile = useProfile(uin);
  const { data } = profile;
  const loading = profile.isPending;
  const location = locationOf(data);
  const display = member ? memberName(member) : name;
  const spaceName = friend ? friendName(friend) : data?.nickname || member?.nickname || display;
  return (
    <>
      <CardHeader
        peer={{ scene: 'friend', uin }}
        name={display}
        subtitle={member?.card && member.nickname !== member.card ? `昵称：${member.nickname}` : undefined}
        copyLabel="复制 QQ 号"
        leading={isRobotUin(uin) ? <RobotIcon className="size-4" /> : undefined}
      />
      <Badges>
        {member && member.role !== 'member' && (
          <Chip size="sm" variant="soft" className={memberToneClasses[member.role]}>
            {roleLabels[member.role]}
          </Chip>
        )}
        {member?.title && (
          <Chip size="sm" variant="soft" className={memberToneClasses[memberBadgeTone(member)]}>
            {member.title}
          </Chip>
        )}
        {member && member.level > 0 && (
          <Chip size="sm" variant="soft" className={memberToneClasses.member}>
            LV{member.level}
          </Chip>
        )}
        {muted && (
          <Chip size="sm" variant="soft" color="warning" className="gap-1">
            <MicOff className="size-3" aria-hidden="true" />
            禁言中
          </Chip>
        )}
        {loading && <PendingChip />}
        {data && <GenderAgeChip gender={data.gender} age={data.age} />}
      </Badges>
      {data?.bio && <About text={data.bio} />}
      <Fields>
        {muted && member && (
          <Field label="禁言剩余">
            <span className="tabular-nums" title={`至 ${muteUntilTime(member.mutedUntil)} 解禁`}>
              {muteRemaining(member.mutedUntil - nowSeconds)}
            </span>
          </Field>
        )}
        {(loading || location) && <Field label="所在地">{loading ? <Pending /> : location}</Field>}
        {member && member.joinedAt > 0 && <Field label="入群时间">{fullDate(member.joinedAt)}</Field>}
        {member && member.lastSpokeAt > 0 && <Field label="最后发言">{messageTime(member.lastSpokeAt)}</Field>}
      </Fields>
      {onDone && uin > 0 && !isRobotUin(uin) && (
        <SpaceSection
          onPress={() => {
            onDone();
            openQzoneView({ kind: 'user', uin, name: spaceName });
          }}
        />
      )}
      {(onMention || onOpenChat) && (
        <div className="flex gap-1 border-separator border-t p-1.5">
          {onMention && (
            <Button variant="ghost" size="sm" className="flex-1" onPress={onMention}>
              <BellRing className="size-4" />
              {isSelf ? '@自己' : '@TA'}
            </Button>
          )}
          {onOpenChat && (
            <Button variant="ghost" size="sm" className="flex-1" onPress={onOpenChat}>
              <MessageCircle className="size-4" />
              发消息
            </Button>
          )}
        </div>
      )}
    </>
  );
}
