import { type Friend, friendName, type Group } from '@acidify/cecilia-core/model/contact';
import {
  type FriendNotification,
  type GroupNotification,
  type GroupRequestType,
  groupNotificationTime,
  type RequestState,
} from '@acidify/cecilia-core/model/notification';
import type { NotificationScene } from '@acidify/cecilia-core/model/peer';
import { Button, Chip, Popover, Spinner, Tabs, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Bell, CircleHelp, RefreshCw, UserPlus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VList, type VListHandle } from 'virtua';

import AcceptFriendDialog from '@/components/AcceptFriendDialog';
import PeerAvatar from '@/components/PeerAvatar';
import { FriendCard, UserCard, useProfilePopover } from '@/components/ProfileCard';
import { messageTime } from '@/lib/format';
import { hasCustomWindowControls } from '@/lib/preferences';
import { core, errorMessage } from '@/lib/rpc';

/** Notification queries stay fresh briefly so switching between entries does not flash a spinner. */
const listStaleTime = 30_000;
/** Stranger profiles rarely change while scrolling through notifications. */
const profileStaleTime = 5 * 60 * 1000;
/** Friend notifications always fetch the latest 80 items. */
const friendNotificationLimit = 80;
/** Number of group notifications requested per page. */
const groupNotificationPageSize = 20;
/** Start loading the next group notification page when the bottom is within this many pixels. */
const loadThreshold = 320;
/** Cap consecutive pages that contain only unsupported server notification types. */
const maxEmptyPages = 5;

const titleLabels = {
  friend: '好友通知',
  group: '群通知',
} satisfies Record<NotificationScene, string>;

const incomingStateLabels = {
  pending: '待处理',
  accepted: '已同意',
  rejected: '已拒绝',
  default: '已处理',
} satisfies Record<RequestState, string>;

const outgoingStateLabels = {
  pending: '等待验证',
  accepted: '已同意',
  rejected: '已拒绝',
  default: '已处理',
} satisfies Record<RequestState, string>;

const groupStateLabels = {
  pending: '待处理',
  accepted: '已同意',
  rejected: '已拒绝',
  default: '已处理',
} satisfies Record<RequestState, string>;

const outgoingGroupStateLabels = {
  pending: '等待审核',
  accepted: '已同意',
  rejected: '已拒绝',
  default: '已处理',
} satisfies Record<RequestState, string>;

const statusColors = {
  pending: 'warning',
  accepted: 'success',
  rejected: 'default',
  default: 'default',
} satisfies Record<RequestState, 'warning' | 'success' | 'default'>;

interface ResolveContext {
  selfUin: number | undefined;
  selfNickname: string | undefined;
  friends: ReadonlyMap<number, Friend>;
}

/** Resolves a user's display name from self/friends first, falling back to a lazy cached profile lookup. */
function useResolvedUserName(uin: number, resolve: ResolveContext): { name: string; friend: Friend | undefined } {
  const friend = resolve.friends.get(uin);
  const isSelf = resolve.selfUin !== undefined && uin === resolve.selfUin;
  const profile = useQuery({
    ...core.contacts.profile.queryOptions({ uin }, { staleTime: profileStaleTime }),
    enabled: uin > 0 && !friend && !isSelf,
  });
  const name = isSelf
    ? resolve.selfNickname || String(uin)
    : friend
      ? friendName(friend)
      : profile.data?.nickname || String(uin);
  return { name, friend };
}

/** Clickable user avatar or name that opens their friend/public profile card in a popover. */
function UserPopoverTrigger({
  uin,
  name,
  isFriend,
  placement,
  title,
  className,
  children,
}: {
  uin: number;
  name: string;
  isFriend: boolean;
  placement: 'right top' | 'bottom';
  title?: string;
  className: string;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const popover = useProfilePopover(uin, trigger, uin > 0);
  const cardContent = useCallback((content: HTMLDivElement | null) => {
    if (!content) return;
    const observer = new ResizeObserver(() => card.current?.style.removeProperty('max-height'));
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  if (uin <= 0) return <span className={className}>{children}</span>;

  return (
    <Popover isOpen={popover.isOpen} onOpenChange={popover.onOpenChange}>
      <Popover.Trigger
        ref={trigger}
        aria-label={`${name} 的资料`}
        title={title}
        onPointerEnter={popover.schedulePrefetch}
        onPointerLeave={popover.cancelPrefetch}
        onPointerDown={popover.prefetchNow}
        onFocus={popover.schedulePrefetch}
        onBlur={popover.cancelPrefetch}
        className={`cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-focus ${className}`}
      >
        {children}
      </Popover.Trigger>
      <Popover.Content ref={card} placement={placement} offset={8} className="w-80">
        <Popover.Dialog aria-label={`${name} 的资料`} className="p-0 text-sm">
          <div ref={cardContent}>
            {isFriend ? (
              <FriendCard uin={uin} name={name} onDone={popover.close} />
            ) : (
              <UserCard uin={uin} name={name} onDone={popover.close} />
            )}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

function InlineUser({ uin, resolve, emphasis = true }: { uin: number; resolve: ResolveContext; emphasis?: boolean }) {
  const { name, friend } = useResolvedUserName(uin, resolve);
  return (
    <UserPopoverTrigger
      uin={uin}
      name={name}
      isFriend={friend !== undefined}
      placement="bottom"
      title={`${name} (${uin})`}
      className={`inline-flex max-w-44 align-bottom rounded-sm transition-colors hover:text-accent ${
        emphasis ? 'font-medium text-foreground' : 'text-foreground/80'
      }`}
    >
      <span className="truncate">{name}</span>
    </UserPopoverTrigger>
  );
}

interface QaEntry {
  question: string;
  answer: string;
}

/**
 * Matches QQ's structured Q&A verification format (`问题：...\n答案：...`, plus `回答` and numbered multi-question
 * variants). Only matches when the entire comment consists of contiguous Q&A blocks.
 */
const qaEntryPattern =
  /(?:^|(?:\r?\n)+)问题\d*[：:][ \t]*([^\r\n]*)(?:\r?\n)+(?:答案|回答)\d*[：:][ \t]*([\s\S]*?)(?=(?:\r?\n)+问题\d*[：:]|$)/g;

function parseVerificationQa(comment: string): QaEntry[] | null {
  const trimmed = comment.trim();
  if (!trimmed) return null;
  const entries: QaEntry[] = [];
  let cursor = 0;
  for (const match of trimmed.matchAll(qaEntryPattern)) {
    if (match.index !== cursor) return null;
    cursor = match.index + match[0].length;
    const question = (match[1] ?? '').trim();
    const answer = (match[2] ?? '').trim();
    if (!question && !answer) return null;
    entries.push({ question, answer });
  }
  return entries.length > 0 && cursor === trimmed.length ? entries : null;
}

function VerificationComment({ comment, fallback }: { comment: string; fallback?: string }) {
  const qa = useMemo(() => parseVerificationQa(comment), [comment]);
  if (qa) {
    return (
      <dl className="mt-2 flex flex-col gap-2 rounded-xl bg-default/60 px-3 py-2">
        {qa.map((entry, index) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: Q&A entries are parsed from a static comment string
            key={index}
            className={index > 0 ? 'border-separator/60 border-t pt-2' : undefined}
          >
            {entry.question && (
              <dt className="flex items-start gap-1 text-muted text-xs leading-4">
                <CircleHelp className="mt-0.5 size-3 shrink-0 opacity-75" aria-hidden="true" />
                <span className="selectable min-w-0 wrap-anywhere">
                  {qa.length > 1 ? `${index + 1}. ` : ''}
                  {entry.question}
                </span>
              </dt>
            )}
            <dd className="selectable mt-1 whitespace-pre-wrap wrap-anywhere text-[13px] text-foreground/90 leading-5">
              {entry.answer || <span className="text-muted">未填写</span>}
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  const text = comment || fallback;
  if (!text) return null;
  return <p className="selectable mt-1 whitespace-pre-wrap wrap-anywhere text-[13px] text-muted leading-5">{text}</p>;
}

function RequestStatus({ state, labels }: { state: RequestState; labels: Record<RequestState, string> }) {
  return (
    <Chip size="sm" variant="soft" color={statusColors[state]} className="h-5 shrink-0 px-2 text-[11px]">
      {labels[state]}
    </Chip>
  );
}

function friendNotificationKey(item: FriendNotification, index: number): string {
  return `${item.isFiltered ? 'f' : 'n'}:${item.initiatorUid}:${item.targetUid}:${item.time}:${index}`;
}

function FriendNotificationRow({
  item,
  itemKey,
  resolve,
  online,
  rejectingKey,
  onAccept,
  onReject,
}: {
  item: FriendNotification;
  itemKey: string;
  resolve: ResolveContext;
  online: boolean;
  rejectingKey: string | undefined;
  onAccept: (item: FriendNotification, name: string) => void;
  onReject: (key: string, item: FriendNotification) => void;
}) {
  const isOutgoing = resolve.selfUin !== undefined && item.initiatorUin === resolve.selfUin;
  const peerUin = isOutgoing ? item.targetUin : item.initiatorUin;
  const { name, friend } = useResolvedUserName(peerUin, resolve);
  const canHandle = !isOutgoing && item.state === 'pending' && item.initiatorUid.length > 0;
  const rejecting = rejectingKey === itemKey;

  return (
    <div className="mx-auto w-full max-w-2xl px-6 py-1.5">
      <article className="flex items-start gap-3 rounded-2xl border border-separator bg-surface px-4 py-3.5">
        <UserPopoverTrigger
          uin={peerUin}
          name={name}
          isFriend={friend !== undefined}
          placement="right top"
          className="flex shrink-0 rounded-full"
        >
          <PeerAvatar peer={{ scene: 'friend', uin: peerUin }} name={name} size="md" />
        </UserPopoverTrigger>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <UserPopoverTrigger
              uin={peerUin}
              name={name}
              isFriend={friend !== undefined}
              placement="bottom"
              title={name}
              className="inline-flex min-w-0 max-w-full rounded-sm font-medium text-foreground text-sm leading-5 transition-colors hover:text-accent"
            >
              <span className="truncate">{name}</span>
            </UserPopoverTrigger>
            <span className="selectable shrink-0 font-mono text-muted text-xs leading-4">{peerUin}</span>
            {isOutgoing && (
              <span className="inline-flex shrink-0 items-center gap-0.5 text-muted text-xs leading-4">
                <ArrowUpRight className="size-3 opacity-75" aria-hidden="true" />
                我发起的
              </span>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {!canHandle && (
                <RequestStatus state={item.state} labels={isOutgoing ? outgoingStateLabels : incomingStateLabels} />
              )}
              {item.time > 0 && (
                <time
                  dateTime={new Date(item.time * 1000).toISOString()}
                  className="shrink-0 text-muted text-xs leading-4 tabular-nums"
                >
                  {messageTime(item.time)}
                </time>
              )}
            </div>
          </div>

          <VerificationComment comment={item.comment} fallback={isOutgoing ? '已发送好友申请' : '请求添加你为好友'} />

          {(item.via || canHandle) && (
            <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
              {item.via && <span className="min-w-0 truncate text-muted text-xs leading-4">来源：{item.via}</span>}

              {canHandle && (
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  {!item.isFiltered && (
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={!online || rejectingKey !== undefined}
                      isPending={rejecting}
                      onPress={() => onReject(itemKey, item)}
                    >
                      拒绝
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!online || rejectingKey !== undefined}
                    onPress={() => onAccept(item, name)}
                  >
                    同意
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </article>
    </div>
  );
}

function FriendNotificationsBody({
  isFiltered,
  online,
  windowFocused,
  unreadCount,
  friends,
  resolve,
  onSyncHeader,
}: {
  isFiltered: boolean;
  online: boolean;
  windowFocused: boolean;
  unreadCount: number;
  friends: readonly Friend[];
  resolve: ResolveContext;
  onSyncHeader: (state: { isFetching: boolean; refreshing: boolean; refetch: () => void }) => void;
}) {
  const [rejectingKey, setRejectingKey] = useState<string>();
  const [acceptTarget, setAcceptTarget] = useState<{ item: FriendNotification; name: string }>();
  const query = useQuery(
    core.contacts.friendNotifications.queryOptions(
      { isFiltered, limit: friendNotificationLimit },
      { staleTime: listStaleTime },
    ),
  );
  const rejectMutation = useMutation(core.contacts.handleFriendRequest.mutationOptions());
  const { mutate: markNotificationsRead } = useMutation(core.contacts.markNotificationsRead.mutationOptions());
  const lastMarkedAtRef = useRef(0);

  useEffect(() => {
    if (isFiltered || !online || !windowFocused || !query.isSuccess || query.isFetching) return;
    if (unreadCount <= 0 && lastMarkedAtRef.current === query.dataUpdatedAt) return;
    lastMarkedAtRef.current = query.dataUpdatedAt;
    markNotificationsRead({ scene: 'friend' });
  }, [
    isFiltered,
    markNotificationsRead,
    online,
    query.dataUpdatedAt,
    query.isFetching,
    query.isSuccess,
    unreadCount,
    windowFocused,
  ]);

  const refreshing = query.isFetching && !query.isPending;
  const { refetch } = query;
  useEffect(() => {
    onSyncHeader({ isFetching: query.isFetching, refreshing, refetch: () => void refetch() });
  }, [onSyncHeader, query.isFetching, refreshing, refetch]);

  const onReject = (key: string, item: FriendNotification) => {
    setRejectingKey(key);
    rejectMutation.mutate(
      { initiatorUid: item.initiatorUid, accept: false, isFiltered: item.isFiltered },
      {
        onError: (error) => {
          toast.danger(errorMessage(error));
        },
        onSettled: () => {
          setRejectingKey(undefined);
        },
      },
    );
  };

  if (query.isPending) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(query.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void query.refetch()} isPending={query.isFetching}>
          重试
        </Button>
      </div>
    );
  }

  const items = query.data ?? [];
  if (items.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <UserPlus className="size-8 opacity-40" aria-hidden="true" />
        <p className="text-sm">{isFiltered ? '暂无已过滤的好友通知' : '暂无好友通知'}</p>
      </div>
    );
  }

  return (
    <>
      <VList data={items} className="min-h-0 flex-1 py-3">
        {(item, index) => {
          const key = friendNotificationKey(item, index);
          return (
            <FriendNotificationRow
              key={key}
              item={item}
              itemKey={key}
              resolve={resolve}
              online={online}
              rejectingKey={rejectingKey}
              onAccept={(target, name) => setAcceptTarget({ item: target, name })}
              onReject={onReject}
            />
          );
        }}
      </VList>
      {acceptTarget && (
        <AcceptFriendDialog
          request={acceptTarget.item}
          name={acceptTarget.name}
          friends={friends}
          online={online}
          onClose={() => setAcceptTarget(undefined)}
        />
      )}
    </>
  );
}

function GroupLabel({
  groupUin,
  group,
  onSelectGroup,
}: {
  groupUin: number;
  group: Group | undefined;
  onSelectGroup: (groupUin: number) => void;
}) {
  const label = group?.name || `群 ${groupUin}`;
  if (!group) {
    return (
      <span className="inline-flex max-w-52 align-bottom font-medium text-foreground" title={`${label} (${groupUin})`}>
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      title={`${label} (${groupUin})`}
      onClick={() => onSelectGroup(groupUin)}
      className="inline-flex max-w-52 cursor-pointer align-bottom rounded-sm font-medium text-foreground outline-none transition-colors hover:text-accent focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span className="truncate">{label}</span>
    </button>
  );
}

function groupNotificationKey(item: GroupNotification): string {
  return `${item.groupUin}:${item.seq}:${item.type}`;
}

type HandleableGroupNotification = Extract<GroupNotification, { type: GroupRequestType }>;

function GroupNotificationRow({
  item,
  itemKey,
  groups,
  resolve,
  online,
  pendingAction,
  onHandle,
  onSelectGroup,
}: {
  item: GroupNotification;
  itemKey: string;
  groups: ReadonlyMap<number, Group>;
  resolve: ResolveContext;
  online: boolean;
  pendingAction: { key: string; accept: boolean } | undefined;
  onHandle: (key: string, item: HandleableGroupNotification, accept: boolean) => void;
  onSelectGroup: (groupUin: number) => void;
}) {
  const group = groups.get(item.groupUin);
  const avatarUin = item.type === 'join-request' ? item.initiatorUin : item.targetUin;
  const { name: avatarName, friend: avatarFriend } = useResolvedUserName(avatarUin, resolve);
  const time = groupNotificationTime(item.seq);

  let headline: ReactNode;
  let detail: ReactNode = null;
  let meta: ReactNode = null;
  let status: ReactNode = null;
  let requestItem: HandleableGroupNotification | undefined;

  switch (item.type) {
    case 'join-request': {
      const isOwnRequest = resolve.selfUin !== undefined && item.initiatorUin === resolve.selfUin;
      headline = (
        <>
          <InlineUser uin={item.initiatorUin} resolve={resolve} />
          <span className="mx-1 text-muted">申请加入</span>
          <GroupLabel groupUin={item.groupUin} group={group} onSelectGroup={onSelectGroup} />
        </>
      );
      if (item.comment) {
        detail = <VerificationComment comment={item.comment} />;
      }
      if (item.operatorUin !== null) {
        meta = (
          <span className="inline-flex min-w-0 items-center text-muted text-xs">
            <span className="shrink-0">处理人：</span>
            <InlineUser uin={item.operatorUin} resolve={resolve} emphasis={false} />
          </span>
        );
      }
      if (item.state === 'pending' && !isOwnRequest) {
        requestItem = item;
      } else {
        status = (
          <RequestStatus state={item.state} labels={isOwnRequest ? outgoingGroupStateLabels : groupStateLabels} />
        );
      }
      break;
    }
    case 'invited-join-request': {
      const isOwnRequest = resolve.selfUin !== undefined && item.targetUin === resolve.selfUin;
      headline = (
        <>
          <InlineUser uin={item.initiatorUin} resolve={resolve} />
          <span className="mx-1 text-muted">邀请</span>
          <InlineUser uin={item.targetUin} resolve={resolve} />
          <span className="mx-1 text-muted">加入</span>
          <GroupLabel groupUin={item.groupUin} group={group} onSelectGroup={onSelectGroup} />
        </>
      );
      if (item.operatorUin !== null) {
        meta = (
          <span className="inline-flex min-w-0 items-center text-muted text-xs">
            <span className="shrink-0">处理人：</span>
            <InlineUser uin={item.operatorUin} resolve={resolve} emphasis={false} />
          </span>
        );
      }
      if (item.state === 'pending' && !isOwnRequest) {
        requestItem = item;
      } else {
        status = (
          <RequestStatus state={item.state} labels={isOwnRequest ? outgoingGroupStateLabels : groupStateLabels} />
        );
      }
      break;
    }
    case 'admin-change':
      headline = (
        <>
          <InlineUser uin={item.targetUin} resolve={resolve} />
          <span className="mx-1 text-muted">{item.isSet ? '被设为' : '被取消'}</span>
          <GroupLabel groupUin={item.groupUin} group={group} onSelectGroup={onSelectGroup} />
          <span className="ml-1 text-muted">管理员</span>
        </>
      );
      meta = (
        <span className="inline-flex min-w-0 items-center text-muted text-xs">
          <span className="shrink-0">操作人：</span>
          <InlineUser uin={item.operatorUin} resolve={resolve} emphasis={false} />
        </span>
      );
      break;
    case 'kick':
      headline = (
        <>
          <InlineUser uin={item.targetUin} resolve={resolve} />
          <span className="mx-1 text-muted">被移出</span>
          <GroupLabel groupUin={item.groupUin} group={group} onSelectGroup={onSelectGroup} />
        </>
      );
      meta = (
        <span className="inline-flex min-w-0 items-center text-muted text-xs">
          <span className="shrink-0">操作人：</span>
          <InlineUser uin={item.operatorUin} resolve={resolve} emphasis={false} />
        </span>
      );
      break;
    case 'quit':
      headline = (
        <>
          <InlineUser uin={item.targetUin} resolve={resolve} />
          <span className="mx-1 text-muted">退出了</span>
          <GroupLabel groupUin={item.groupUin} group={group} onSelectGroup={onSelectGroup} />
        </>
      );
      break;
  }

  const canHandle = requestItem !== undefined;
  const rowBusy = pendingAction?.key === itemKey;
  const accepting = rowBusy && pendingAction.accept;
  const rejecting = rowBusy && !pendingAction.accept;
  const hasQaDetail = item.type === 'join-request' && parseVerificationQa(item.comment) !== null;
  const hasFooter = meta !== null || canHandle;
  const multiLine = detail !== null || hasFooter;

  return (
    <div className="mx-auto w-full max-w-2xl px-6 py-1.5">
      <article
        className={`flex gap-3 rounded-2xl border border-separator bg-surface px-4 py-3.5 ${
          multiLine ? 'items-start' : 'items-center'
        }`}
      >
        <UserPopoverTrigger
          uin={avatarUin}
          name={avatarName}
          isFriend={avatarFriend !== undefined}
          placement="right top"
          className="flex shrink-0 rounded-full"
        >
          <PeerAvatar peer={{ scene: 'friend', uin: avatarUin }} name={avatarName} size="md" />
        </UserPopoverTrigger>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <p className="min-w-0 flex-1 break-words text-sm leading-5">{headline}</p>
            {(status || time > 0) && (
              <div className="flex h-5 shrink-0 items-center gap-2">
                {status}
                {time > 0 && (
                  <time
                    dateTime={new Date(time * 1000).toISOString()}
                    className="shrink-0 text-muted text-xs leading-4 tabular-nums"
                  >
                    {messageTime(time)}
                  </time>
                )}
              </div>
            )}
          </div>
          {detail}
          {hasFooter && (
            <div
              className={`flex min-w-0 flex-wrap items-center justify-between gap-2 text-muted text-xs leading-4 ${
                hasQaDetail || canHandle ? 'mt-2' : detail ? 'mt-1.5' : 'mt-1'
              }`}
            >
              {meta}
              {requestItem && (
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={!online || pendingAction !== undefined}
                    isPending={rejecting}
                    onPress={() => onHandle(itemKey, requestItem, false)}
                  >
                    拒绝
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!online || pendingAction !== undefined}
                    isPending={accepting}
                    onPress={() => onHandle(itemKey, requestItem, true)}
                  >
                    同意
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </article>
    </div>
  );
}

type GroupRow = { kind: 'item'; key: string; item: GroupNotification } | { kind: 'footer'; key: 'footer' };

function GroupNotificationsBody({
  isFiltered,
  online,
  windowFocused,
  unreadCount,
  groups,
  resolve,
  onSelectGroup,
  onSyncHeader,
}: {
  isFiltered: boolean;
  online: boolean;
  windowFocused: boolean;
  unreadCount: number;
  groups: ReadonlyMap<number, Group>;
  resolve: ResolveContext;
  onSelectGroup: (groupUin: number) => void;
  onSyncHeader: (state: { isFetching: boolean; refreshing: boolean; refetch: () => void }) => void;
}) {
  const listRef = useRef<VListHandle>(null);
  const [pendingAction, setPendingAction] = useState<{ key: string; accept: boolean }>();
  const query = useInfiniteQuery(
    core.contacts.groupNotifications.infiniteQueryOptions(
      { isFiltered, count: groupNotificationPageSize },
      {
        staleTime: listStaleTime,
        getNextPageParam: (page) => page.nextCursor,
      },
    ),
  );
  const handleMutation = useMutation(core.contacts.handleGroupRequest.mutationOptions());
  const { mutate: markNotificationsRead } = useMutation(core.contacts.markNotificationsRead.mutationOptions());
  const lastMarkedAtRef = useRef(0);

  useEffect(() => {
    if (
      isFiltered ||
      !online ||
      !windowFocused ||
      !query.isSuccess ||
      (query.isFetching && !query.isFetchingNextPage)
    ) {
      return;
    }
    if (unreadCount <= 0 && lastMarkedAtRef.current === query.dataUpdatedAt) return;
    lastMarkedAtRef.current = query.dataUpdatedAt;
    markNotificationsRead({ scene: 'group' });
  }, [
    isFiltered,
    markNotificationsRead,
    online,
    query.dataUpdatedAt,
    query.isFetching,
    query.isFetchingNextPage,
    query.isSuccess,
    unreadCount,
    windowFocused,
  ]);

  const onHandle = (key: string, item: HandleableGroupNotification, accept: boolean) => {
    setPendingAction({ key, accept });
    handleMutation.mutate(
      { group: item.groupUin, seq: item.seq, type: item.type, accept, isFiltered: item.isFiltered },
      {
        onError: (error) => {
          toast.danger(errorMessage(error));
        },
        onSettled: () => {
          setPendingAction(undefined);
        },
      },
    );
  };

  const items = useMemo(() => {
    const pages = query.data?.pages ?? [];
    const seen = new Set<string>();
    const result: GroupNotification[] = [];
    for (const page of pages) {
      for (const item of page.notifications) {
        const key = groupNotificationKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(item);
      }
    }
    return result;
  }, [query.data]);

  const loadedPages = query.data?.pages.length ?? 0;
  const trailingEmptyPages = useMemo(() => {
    const pages = query.data?.pages ?? [];
    let count = 0;
    for (let i = pages.length - 1; i >= 0; i -= 1) {
      if ((pages[i]?.notifications.length ?? 0) === 0) count += 1;
      else break;
    }
    return count;
  }, [query.data]);

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, refetch } = query;
  const refreshing = query.isFetching && !query.isPending && !isFetchingNextPage;

  useEffect(() => {
    onSyncHeader({ isFetching: query.isFetching, refreshing, refetch: () => void refetch() });
  }, [onSyncHeader, query.isFetching, refreshing, refetch]);

  const maybeLoadMore = useCallback(
    (offset?: number) => {
      if (!hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
      if (trailingEmptyPages >= maxEmptyPages) return;
      if (items.length === 0) {
        if (loadedPages > 0) void fetchNextPage();
        return;
      }
      const handle = listRef.current;
      if (!handle || handle.viewportSize <= 0 || handle.scrollSize <= 0) return;
      const scrollOffset = offset ?? handle.scrollOffset;
      if (handle.scrollSize - scrollOffset - handle.viewportSize <= loadThreshold) {
        void fetchNextPage();
      }
    },
    [
      hasNextPage,
      isFetchingNextPage,
      isFetchNextPageError,
      trailingEmptyPages,
      items.length,
      loadedPages,
      fetchNextPage,
    ],
  );

  useEffect(() => {
    if (loadedPages === 0) return;
    const raf = requestAnimationFrame(() => maybeLoadMore());
    return () => cancelAnimationFrame(raf);
  }, [loadedPages, maybeLoadMore]);

  const showFooter = isFetchingNextPage || isFetchNextPageError || (!hasNextPage && loadedPages > 1);
  const rows = useMemo<GroupRow[]>(() => {
    const mapped: GroupRow[] = items.map((item) => ({ kind: 'item', key: groupNotificationKey(item), item }));
    if (showFooter) mapped.push({ kind: 'footer', key: 'footer' });
    return mapped;
  }, [items, showFooter]);

  if (query.isPending || (items.length === 0 && isFetchingNextPage)) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (query.isError && items.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(query.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void query.refetch()} isPending={query.isFetching}>
          重试
        </Button>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <Bell className="size-8 opacity-40" aria-hidden="true" />
        <p className="text-sm">{isFiltered ? '暂无已过滤的群通知' : '暂无群通知'}</p>
      </div>
    );
  }

  return (
    <VList ref={listRef} data={rows} onScroll={maybeLoadMore} className="min-h-0 flex-1 py-3">
      {(row) => {
        if (row.kind === 'footer') {
          return (
            <div key={row.key} className="mx-auto w-full max-w-2xl px-6 py-4">
              {isFetchingNextPage ? (
                <div className="flex justify-center">
                  <Spinner size="sm" />
                </div>
              ) : isFetchNextPageError ? (
                <div className="flex flex-col items-center gap-2 text-center">
                  <p className="text-danger text-xs">{errorMessage(query.error)}</p>
                  <Button size="sm" variant="secondary" onPress={() => void fetchNextPage()}>
                    重试
                  </Button>
                </div>
              ) : (
                <p className="text-center text-muted text-xs">已显示全部群通知</p>
              )}
            </div>
          );
        }
        return (
          <GroupNotificationRow
            key={row.key}
            item={row.item}
            itemKey={row.key}
            groups={groups}
            resolve={resolve}
            online={online}
            pendingAction={pendingAction}
            onHandle={onHandle}
            onSelectGroup={onSelectGroup}
          />
        );
      }}
    </VList>
  );
}

interface Props {
  scene: NotificationScene;
  online: boolean;
  windowFocused: boolean;
  unreadCount: number;
  onSelectGroup: (groupUin: number) => void;
}

/** Right-hand detail pane for viewing friend notifications (latest 80) and paginated group notifications. */
export default function NotificationsPane({ scene, online, windowFocused, unreadCount, onSelectGroup }: Props) {
  const [isFiltered, setIsFiltered] = useState(false);
  const [headerState, setHeaderState] = useState<{
    isFetching: boolean;
    refreshing: boolean;
    refetch: () => void;
  }>({ isFetching: false, refreshing: false, refetch: () => {} });

  const login = useQuery(core.login.state.queryOptions());
  const friends = useQuery(core.contacts.friends.queryOptions());
  const groups = useQuery(core.contacts.groups.queryOptions());

  const resolve = useMemo<ResolveContext>(
    () => ({
      selfUin: login.data?.kind === 'online' ? login.data.self.uin : undefined,
      selfNickname: login.data?.kind === 'online' ? login.data.self.nickname : undefined,
      friends: new Map((friends.data ?? []).map((friend) => [friend.uin, friend])),
    }),
    [login.data, friends.data],
  );
  const groupMap = useMemo(() => new Map((groups.data ?? []).map((group) => [group.uin, group])), [groups.data]);

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background motion-safe:animate-view-enter">
      <header
        className={`app-drag flex h-14 shrink-0 items-center justify-between gap-3 border-separator border-b pl-6 ${
          hasCustomWindowControls ? 'pr-[152px]' : 'pr-6'
        }`}
      >
        <h2 className="truncate font-semibold text-base">{titleLabels[scene]}</h2>
        <div className="app-no-drag flex shrink-0 items-center gap-2">
          <Tabs
            selectedKey={isFiltered ? 'filtered' : 'normal'}
            onSelectionChange={(key) => setIsFiltered(key === 'filtered')}
            className="gap-0"
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label="通知范围">
                <Tabs.Tab id="normal" className="h-7 px-2.5 text-xs">
                  常规
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="filtered" className="h-7 px-2.5 text-xs">
                  过滤
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新"
            isDisabled={headerState.isFetching}
            onPress={headerState.refetch}
          >
            <RefreshCw className={`size-4 ${headerState.refreshing ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </header>
      <div key={`${scene}:${isFiltered}`} className="flex min-h-0 flex-1 flex-col motion-safe:animate-view-enter">
        {scene === 'friend' ? (
          <FriendNotificationsBody
            isFiltered={isFiltered}
            online={online}
            windowFocused={windowFocused}
            unreadCount={unreadCount}
            friends={friends.data ?? []}
            resolve={resolve}
            onSyncHeader={setHeaderState}
          />
        ) : (
          <GroupNotificationsBody
            isFiltered={isFiltered}
            online={online}
            windowFocused={windowFocused}
            unreadCount={unreadCount}
            groups={groupMap}
            resolve={resolve}
            onSelectGroup={onSelectGroup}
            onSyncHeader={setHeaderState}
          />
        )}
      </div>
    </section>
  );
}
