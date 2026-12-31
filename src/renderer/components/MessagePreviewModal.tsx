import { friendName, groupName, memberName } from '@acidify/cecilia-core/model/contact';
import { type ChatMessage, noticeSegment, recallNoticeParts } from '@acidify/cecilia-core/model/message';
import { datalineNameOf, isSendableDatalinePeer, samePeer } from '@acidify/cecilia-core/model/peer';
import type { PluginMessageListHandle } from '@acidify/cecilia-plugin-sdk/ui';
import { Button, Modal, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, ChevronLeft, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { type ChatActions, ChatActionsContext } from '@/components/ChatActions';
import Composer, { type ComposerDraft, type ComposerHandle } from '@/components/Composer';
import PeerAvatar from '@/components/PeerAvatar';
import { StaticMessageList } from '@/components/StaticMessageView';
import { historyAroundInput } from '@/lib/cache';
import { isFriendListReady } from '@/lib/contacts';
import { useExtensionAccountSnapshot } from '@/lib/extensions/domain-events';
import {
  jumpToWorkspaceMessage,
  type MessagePreviewRequest,
  openWorkspaceChat,
  registerMessagePreviewOpener,
} from '@/lib/extensions/workspace';
import { muteComposerNotice, muteUntilTime } from '@/lib/format';
import { getReducedMotion } from '@/lib/media';
import { useMentionOnReply } from '@/lib/preferences';
import { core, errorMessage, queryClient } from '@/lib/rpc';

const isNoticeMessage = (message: ChatMessage) =>
  recallNoticeParts(message) !== undefined || noticeSegment(message) !== undefined;

const canReplyMessage = (message: ChatMessage) =>
  message.seq !== null && message.status === 'sent' && !isNoticeMessage(message);

function useMuteRemainingSeconds(mutedUntil: number): number {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (mutedUntil <= 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      const remainingMs = mutedUntil * 1000 - Date.now();
      if (remainingMs <= 0) return;
      const delay = remainingMs <= 60_000 ? remainingMs : remainingMs % 60_000 || 60_000;
      timer = setTimeout(() => {
        setTick((n) => n + 1);
        schedule();
      }, delay + 50);
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      setTick((n) => n + 1);
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [mutedUntil]);

  if (mutedUntil <= 0) return 0;
  const remainingMs = mutedUntil * 1000 - Date.now();
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

interface ActivePreviewRequest extends MessagePreviewRequest {
  id: number;
}

function MessagePreviewBody({ request, onClose }: { request: ActivePreviewRequest; onClose: () => void }) {
  const { peer, reply: allowReply, initialDraft } = request;
  const { online, self } = useExtensionAccountSnapshot();
  const selfUin = self?.uin ?? null;
  const mentionOnReply = useMentionOnReply();

  const [nav, setNav] = useState<{ stack: number[]; direction: -1 | 0 | 1 }>({
    stack: [request.seq],
    direction: 0,
  });
  const activeSeq = nav.stack.at(-1) ?? request.seq;
  const canGoBack = nav.stack.length > 1;

  const listRef = useRef<PluginMessageListHandle>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const scrolledSeqRef = useRef<number | undefined>(undefined);
  const prependAnchorRef = useRef<{ scrollHeight: number; scrollTop: number; count: number } | null>(null);
  const replyTouchedRef = useRef(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | undefined>(undefined);

  const group = peer.scene === 'group';
  const isFriend = peer.scene === 'friend';
  const dataline = peer.scene === 'dataline';
  const unsupportedDataline = dataline && !isSendableDatalinePeer(peer);

  const conversations = useQuery(core.conversations.list.queryOptions());
  const conversation = useMemo(
    () => conversations.data?.find((item) => samePeer(item.peer, peer)),
    [conversations.data, peer],
  );
  const friends = useQuery({
    ...core.contacts.friends.queryOptions(),
    enabled: online && isFriend,
  });
  const groupInfo = useQuery({
    ...core.contacts.group.queryOptions({ uin: peer.uin }),
    enabled: group,
  });
  const groupMembers = useQuery({
    ...core.contacts.members.queryOptions({ group: peer.uin }),
    enabled: group,
  });
  useQuery({
    ...core.contacts.memberLevelInfo.queryOptions({ group: peer.uin }),
    enabled: group,
  });

  const peerName = useMemo(() => {
    if (conversation?.name) return conversation.name;
    if (group && groupInfo.data) return groupName(groupInfo.data);
    if (isFriend) {
      const friend = friends.data?.find((item) => item.uin === peer.uin);
      if (friend) return friendName(friend);
    }
    if (dataline) return datalineNameOf(peer.uin);
    return String(peer.uin);
  }, [conversation?.name, dataline, friends.data, group, groupInfo.data, isFriend, peer]);

  const selfMember =
    group && selfUin !== null ? groupMembers.data?.find((member) => member.uin === selfUin) : undefined;
  const canMentionAll = selfMember?.role === 'owner' || selfMember?.role === 'admin';
  const selfMutedUntil = online && selfMember ? selfMember.mutedUntil : 0;
  const selfMuteRemaining = useMuteRemainingSeconds(selfMutedUntil);
  const selfIndividuallyMuted = selfMuteRemaining > 0;
  const selfWholeMuted = online && Boolean(groupInfo.data?.wholeMuted) && selfMember?.role === 'member';
  const selfMuted = selfWholeMuted || selfIndividuallyMuted;
  const selfMuteNotice = selfWholeMuted
    ? '全员禁言中'
    : selfIndividuallyMuted
      ? muteComposerNotice(selfMuteRemaining)
      : undefined;
  const selfMuteTooltip =
    !selfWholeMuted && selfIndividuallyMuted ? `至 ${muteUntilTime(selfMutedUntil)} 解禁` : undefined;

  const isDeletedFriend =
    isFriend &&
    peer.uin !== selfUin &&
    isFriendListReady(online, friends.data, friends.isFetching) &&
    !friends.data.some((friend) => friend.uin === peer.uin);
  const isReadOnly = isDeletedFriend || unsupportedDataline;
  const canCompose = online && !selfMuted && !isReadOnly;
  const composerDisabledNotice =
    selfMuteNotice ?? (isDeletedFriend ? '已不是好友' : unsupportedDataline ? '暂不支持向此设备发送消息' : undefined);
  const composerDisabledKind = selfMuted
    ? 'muted'
    : isDeletedFriend
      ? 'readonly'
      : unsupportedDataline
        ? 'dataline'
        : undefined;

  const refreshContacts = useMutation(core.contacts.refresh.mutationOptions());
  const { mutate: refreshFriendStatusMutate, isPending: refreshingFriendStatus } = refreshContacts;
  const handleRefreshReadOnly = useCallback(() => {
    if (!online || refreshingFriendStatus) return;
    refreshFriendStatusMutate(
      { scope: 'friends' },
      {
        onSuccess: async () => {
          const updated = await queryClient.fetchQuery(core.contacts.friends.queryOptions());
          if (!updated.some((friend) => friend.uin === peer.uin)) {
            toast('仍不是好友');
          }
        },
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  }, [online, peer.uin, refreshFriendStatusMutate, refreshingFriendStatus]);

  const contextQuery = useInfiniteQuery({
    ...core.messages.historyAround.infiniteQueryOptions(historyAroundInput(peer, activeSeq), {
      getPreviousPageParam: (firstPage) => firstPage.prevCursor,
      getNextPageParam: (lastPage) => lastPage.nextCursor,
    }),
    gcTime: 0,
  });

  const messages = useMemo(
    () => (contextQuery.data?.pages ?? []).flatMap((page) => page.messages),
    [contextQuery.data],
  );
  const hasNewer = contextQuery.data?.pages.at(-1)?.hasNewer ?? false;
  const targetMessage = useMemo(() => messages.find((message) => message.seq === activeSeq), [activeSeq, messages]);

  // Pre-fill the reply bar with the originally cited message once it loads (unless the user already changed/cleared it).
  useEffect(() => {
    if (!allowReply || dataline || replyTouchedRef.current || nav.stack.length > 1) return;
    if (!targetMessage || !canReplyMessage(targetMessage)) return;
    setReplyTo(targetMessage);
  }, [allowReply, dataline, nav.stack.length, targetMessage]);

  // Center and highlight the anchored message once its page renders, and keep it centered briefly while the reply bar
  // animation or nearby images finish settling unless the user scrolls manually.
  useEffect(() => {
    if (!targetMessage || scrolledSeqRef.current === activeSeq) return;
    scrolledSeqRef.current = activeSeq;
    const targetId = targetMessage.id;
    let cancelled = false;
    let userScrolled = false;

    const frame = requestAnimationFrame(() => {
      if (!cancelled) listRef.current?.scrollToMessage(targetId, { behavior: 'auto', flash: true });
    });

    const container = scrollContainerRef.current;
    if (!container) {
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
      };
    }

    const markUserScrolled = () => {
      userScrolled = true;
    };
    const recenter = () => {
      if (cancelled || userScrolled) return;
      listRef.current?.scrollToMessage(targetId, { behavior: 'auto', flash: false });
    };
    const observer = new ResizeObserver(recenter);
    observer.observe(container);
    const firstChild = container.firstElementChild;
    if (firstChild) observer.observe(firstChild);
    container.addEventListener('wheel', markUserScrolled, { passive: true });
    container.addEventListener('pointerdown', markUserScrolled, { passive: true });
    const stopTimer = setTimeout(() => {
      observer.disconnect();
    }, 450);

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      clearTimeout(stopTimer);
      observer.disconnect();
      container.removeEventListener('wheel', markUserScrolled);
      container.removeEventListener('pointerdown', markUserScrolled);
    };
  }, [activeSeq, targetMessage]);

  // Keep the viewport anchored once prepended older messages actually commit to the DOM.
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container || messages.length <= anchor.count) return;
    prependAnchorRef.current = null;
    const delta = container.scrollHeight - anchor.scrollHeight;
    if (delta > 0) {
      container.scrollTop = anchor.scrollTop + delta;
    }
  }, [messages.length]);

  const handleLoadOlder = useCallback(() => {
    if (!contextQuery.hasPreviousPage || contextQuery.isFetchingPreviousPage) return;
    const container = scrollContainerRef.current;
    const previousCount = messages.length;
    if (container) {
      prependAnchorRef.current = {
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
        count: previousCount,
      };
    }
    void contextQuery.fetchPreviousPage().then(
      (result) => {
        const nextCount = (result.data?.pages ?? []).reduce((sum, page) => sum + page.messages.length, 0);
        if (result.isError || nextCount <= previousCount) {
          prependAnchorRef.current = null;
        }
      },
      () => {
        prependAnchorRef.current = null;
      },
    );
  }, [contextQuery, messages.length]);

  const handleLoadNewer = useCallback(() => {
    if (!contextQuery.hasNextPage || contextQuery.isFetchingNextPage) return;
    void contextQuery.fetchNextPage();
  }, [contextQuery]);

  const handleJumpToReply = useCallback((seq: number) => {
    scrolledSeqRef.current = undefined;
    setNav((previous) => {
      if (previous.stack.at(-1) === seq) return previous;
      return {
        stack: [...previous.stack, seq],
        direction: 1,
      };
    });
  }, []);

  const handleBack = useCallback(() => {
    scrolledSeqRef.current = undefined;
    setNav((previous) => ({
      stack: previous.stack.slice(0, -1),
      direction: -1,
    }));
  }, []);

  const handleOpenInChat = useCallback(() => {
    onClose();
    void jumpToWorkspaceMessage(peer, activeSeq).then((jumped) => {
      if (!jumped) openWorkspaceChat(peer);
    });
  }, [activeSeq, onClose, peer]);

  const handleReply = useCallback(
    (message: ChatMessage) => {
      if (!allowReply || dataline || !canCompose || !canReplyMessage(message)) return;
      replyTouchedRef.current = true;
      setReplyTo(message);
      if (mentionOnReply && group && !message.outgoing && message.sender.uin > 0 && message.sender.uin !== selfUin) {
        const member = groupMembers.data?.find((item) => item.uin === message.sender.uin);
        const rawName = (member ? memberName(member) : message.sender.name).replace(/^@/, '');
        composerRef.current?.mention(message.sender.uin, rawName || String(message.sender.uin));
      }
    },
    [allowReply, canCompose, dataline, group, groupMembers.data, mentionOnReply, selfUin],
  );

  const handleCancelReply = useCallback(() => {
    replyTouchedRef.current = true;
    setReplyTo(undefined);
  }, []);

  const handleMention = useCallback((targetUin: number | null, name: string) => {
    composerRef.current?.mention(targetUin, name);
  }, []);

  const handleRecordSent = useCallback(() => {
    if (hasNewer) {
      toast('已发送');
      return;
    }
    requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) return;
      container.scrollTo({
        top: container.scrollHeight,
        behavior: getReducedMotion() ? 'auto' : 'smooth',
      });
    });
  }, [hasNewer]);

  const initialComposerDraft = useMemo<ComposerDraft | undefined>(
    () => (initialDraft ? { parts: [{ type: 'text', text: initialDraft }] } : undefined),
    [initialDraft],
  );

  const chatActions = useMemo<ChatActions>(
    () => ({
      mention: handleMention,
      openChat: (targetUin) => {
        onClose();
        openWorkspaceChat({ scene: 'friend', uin: targetUin });
      },
      nudge: undefined,
    }),
    [handleMention, onClose],
  );

  const bodyMotion =
    nav.direction > 0
      ? 'motion-safe:animate-slide-in-right'
      : nav.direction < 0
        ? 'motion-safe:animate-slide-in-left'
        : '';

  const topSlot = contextQuery.hasPreviousPage ? (
    <div className="flex justify-center pt-3 pb-1">
      <Button
        variant="ghost"
        size="sm"
        isPending={contextQuery.isFetchingPreviousPage}
        onPress={handleLoadOlder}
        className="text-muted text-xs"
      >
        查看更早消息
      </Button>
    </div>
  ) : undefined;

  const bottomSlot = contextQuery.hasNextPage ? (
    <div className="flex justify-center pt-2 pb-1">
      <Button
        variant="ghost"
        size="sm"
        isPending={contextQuery.isFetchingNextPage}
        onPress={handleLoadNewer}
        className="text-muted text-xs"
      >
        查看更新消息
      </Button>
    </div>
  ) : undefined;

  return (
    <ChatActionsContext value={chatActions}>
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-separator border-b bg-surface px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {canGoBack && (
            <Button variant="ghost" size="sm" isIconOnly aria-label="返回" onPress={handleBack} className="shrink-0">
              <ChevronLeft className="size-4" aria-hidden="true" />
            </Button>
          )}
          <PeerAvatar peer={peer} name={peerName} size="xs" className="shrink-0" />
          <Modal.Heading className="min-w-0 truncate font-medium text-foreground text-sm">{peerName}</Modal.Heading>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" onPress={handleOpenInChat}>
            前往会话
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div key={activeSeq} className={`flex min-h-0 flex-1 flex-col ${bodyMotion}`}>
        {contextQuery.isPending ? (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <Spinner />
          </div>
        ) : contextQuery.isError ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-danger text-sm">{errorMessage(contextQuery.error)}</p>
            <Button
              variant="secondary"
              size="sm"
              onPress={() => void contextQuery.refetch()}
              isPending={contextQuery.isFetching}
            >
              重试
            </Button>
          </div>
        ) : (
          <StaticMessageList
            ref={listRef}
            scrollContainerRef={scrollContainerRef}
            messages={messages}
            filePeer={peer}
            members={groupMembers.data}
            showReturnToOrigin
            onJumpToReply={handleJumpToReply}
            onReply={allowReply && !dataline && canCompose ? handleReply : undefined}
            canMentionAll={canMentionAll}
            onMention={allowReply && group && canCompose ? handleMention : undefined}
            topSlot={topSlot}
            bottomSlot={bottomSlot}
            empty={<p className="flex min-h-0 flex-1 items-center justify-center text-muted text-sm">未找到该消息</p>}
          />
        )}
      </div>

      {allowReply && (
        <Composer
          ref={composerRef}
          peer={peer}
          peerName={peerName}
          online={online}
          disabled={!canCompose}
          disabledNotice={composerDisabledNotice}
          disabledReasonKind={composerDisabledKind}
          disabledTooltip={selfMuteTooltip}
          onRefreshReadOnly={isDeletedFriend ? handleRefreshReadOnly : undefined}
          refreshingReadOnly={refreshingFriendStatus}
          isolated
          replyTo={replyTo}
          initialDraft={initialComposerDraft}
          onCancelReply={handleCancelReply}
          onRecordSent={handleRecordSent}
        />
      )}
    </ChatActionsContext>
  );
}

/**
 * Hosts the native message context preview modal triggered via `ctx.workspace.openMessagePreview(peer, seq, options?)`.
 * Owns both the message context list and the isolated native reply composer so calling extensions need no `chat:write`.
 */
export function MessagePreviewHost({ resetKey }: { resetKey?: string }) {
  const [request, setRequest] = useState<ActivePreviewRequest | undefined>(undefined);
  const nextIdRef = useRef(0);
  const prevResetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    setRequest(undefined);
  }, [resetKey]);

  useEffect(
    () =>
      registerMessagePreviewOpener((incoming) => {
        nextIdRef.current += 1;
        setRequest({ ...incoming, id: nextIdRef.current });
      }),
    [],
  );

  const close = useCallback(() => setRequest(undefined), []);

  return (
    <Modal.Backdrop
      isOpen={request !== undefined}
      onOpenChange={(isOpen) => !isOpen && close()}
      isDismissable
      className="app-no-drag"
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(84vh,660px)] overflow-hidden rounded-2xl bg-background p-0">
          {request && <MessagePreviewBody key={request.id} request={request} onClose={close} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
