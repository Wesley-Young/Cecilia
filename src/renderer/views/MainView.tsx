import {
  type Conversation,
  friendName,
  groupName,
  isGroupAssistant,
  isGroupMuted,
  isGroupShielded,
  memberName,
} from '@acidify/cecilia-core/model/contact';
import type { LoginState } from '@acidify/cecilia-core/model/login';
import { type ChatMessage, isForwardableMessage } from '@acidify/cecilia-core/model/message';
import {
  datalineNameOf,
  isSendableDatalinePeer,
  type NotificationScene,
  type Peer,
  peerKey,
  samePeer,
} from '@acidify/cecilia-core/model/peer';
import { maxForwardMessages } from '@acidify/cecilia-core/model/segment';
import { toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { Mail, MessageSquareDot, MessagesSquare, Settings, Upload, Users, X } from 'lucide-react';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';

import AppLogo from '@/components/AppLogo';
import { type ChatActions, ChatActionsContext } from '@/components/ChatActions';
import ChatHeaderActions, { chatHeaderRightPaddingClass } from '@/components/ChatHeaderActions';
import ChatTitle from '@/components/ChatTitle';
import { CommandPalette } from '@/components/CommandPalette';
import Composer, {
  type ComposerDraft,
  type ComposerHandle,
  draftSummary,
  estimateComposerHeight,
  selectionBarHeight as idleSelectionBarHeight,
} from '@/components/Composer';
import ContactDetail from '@/components/ContactDetail';
import ContactList, { type ContactSelection } from '@/components/ContactList';
import ConversationList, { type ConversationListHandle, type PromotedPeer } from '@/components/ConversationList';
import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { useRegisterPeerOpener } from '@/components/ExternalLinkDialog';
import ForwardTargetDialog, { type ForwardTargetPeer } from '@/components/ForwardTargetDialog';
import LogoutDialog from '@/components/LogoutDialog';
import { MailPane } from '@/components/MailPane';
import MessageList, {
  type MentionTarget,
  type MessageListHandle,
  minUnreadJumpCount,
  type UnreadTarget,
} from '@/components/MessageList';
import NoticeBanner from '@/components/NoticeBanner';
import NotificationsPane from '@/components/NotificationsPane';
import SelectionActionBar from '@/components/SelectionActionBar';
import SettingsNav, { type SettingsSection } from '@/components/SettingsNav';
import SettingsPane from '@/components/SettingsPane';
import SidebarHeader from '@/components/SidebarHeader';
import SidebarTabs, {
  type BuiltinSidebarTab,
  buildNavModules,
  navViewTabId,
  type SidebarTab,
  tabLabels,
} from '@/components/SidebarTabs';
import { UpdateDialog } from '@/components/UpdateCard';
import { groupMembersPanelId } from '@/extensions/group-members';
import { historyInput, subscribeForwardFailure, watchOutgoingForward } from '@/lib/cache';
import { isFriendListReady } from '@/lib/contacts';
import { type ChatSession, setActiveChatSession } from '@/lib/extensions/chat-session';
import {
  executeCommand,
  type RegisteredNavView,
  registerCommand,
  resolveMessageRowKind,
  useChatSidePanels,
  useNavViews,
} from '@/lib/extensions/registry';
import {
  registerWorkspaceController,
  setActiveWorkspaceView,
  setWorkspaceWindowContext,
} from '@/lib/extensions/workspace';
import { muteComposerNotice, muteUntilTime } from '@/lib/format';
import { carriesExternalFiles, type DroppedPayload } from '@/lib/image-drop';
import { useKeybindingAction } from '@/lib/keybindings';
import {
  hasCustomWindowControls,
  setMemberPanelOpen,
  togglePinnedNavModule,
  useComposerMessageFlow,
  useMemberPanelOpen,
  useMentionOnReply,
  usePinnedNavModules,
  useShowMoreInNavBar,
} from '@/lib/preferences';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';
import { stopVoicePlayback } from '@/lib/voice-player';

/** Starts fetching a conversation's newest history page (and group members) immediately on click, before `ChatPane` mounts. */
function prefetchPeer(peer: Peer) {
  void queryClient.prefetchInfiniteQuery(
    core.messages.history.infiniteQueryOptions(historyInput(peer), {
      getNextPageParam: (page) => page.nextCursor,
    }),
  );
  if (peer.scene === 'group') {
    void queryClient.prefetchQuery(core.contacts.members.queryOptions({ group: peer.uin }));
  }
}

/** Minimum gap between window-focus staleness checks so rapid app switching does not send redundant RPCs. */
const focusContactCheckInterval = 60_000;
/** Minimum gap between window-focus friend re-checks while viewing a read-only deleted-friend conversation. */
const readOnlyFocusRefreshGap = 15_000;

/** Maximum number of recently sent outgoing messages kept in memory for re-editing in one conversation. */
const recentSentLimit = 10;
/**
 * Overlap kept behind the top of the floating composer in clip mode (in px) so messages tucked inside its rounded-2xl
 * top corners meet the curved border cleanly while ending well before its bottom edge.
 */
const composerClipOverlap = 12;

/** Remaining mute seconds for a Unix expiration timestamp (`mutedUntil`), ticking on minute boundaries and right at expiry. */
function useMuteRemainingSeconds(mutedUntil: number) {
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

interface ChatPaneProps {
  conversation: Conversation;
  online: boolean;
  selfUin: number | null;
  windowFocused: boolean;
  /** Vertical direction from the previously open conversation (`1` moved down, `-1` moved up, `0` initial/other). */
  enterDirection: -1 | 0 | 1;
  initialDraft: ComposerDraft | undefined;
  pendingDropSeq: number;
  takePendingDrop: (key: string) => DroppedPayload | undefined;
  onDraftChange: (peer: Peer, draft: ComposerDraft | undefined) => void;
  onOpenChat: (peer: Peer) => void;
  onSendMessage: (peer: Peer) => void;
}

function pickMentionTarget(
  conversation: Pick<Conversation, 'atMeSeq' | 'replyMeSeq' | 'atAllSeq'>,
): MentionTarget | undefined {
  if (conversation.atMeSeq > 0 || conversation.replyMeSeq > 0) {
    return conversation.atMeSeq >= conversation.replyMeSeq
      ? { kind: 'me', seq: conversation.atMeSeq }
      : { kind: 'reply', seq: conversation.replyMeSeq };
  }
  if (conversation.atAllSeq > 0) return { kind: 'all', seq: conversation.atAllSeq };
  return undefined;
}

const ChatPane = memo(function ChatPane({
  conversation,
  online,
  selfUin,
  windowFocused,
  enterDirection,
  initialDraft,
  pendingDropSeq,
  takePendingDrop,
  onDraftChange,
  onOpenChat,
  onSendMessage,
}: ChatPaneProps) {
  const markRead = useMutation(core.conversations.markRead.mutationOptions());
  const sendNudge = useMutation(core.messages.nudge.mutationOptions());
  const sendBotCommand = useMutation(core.messages.send.mutationOptions());
  const forwardMerged = useMutation(core.messages.forward.mutationOptions());
  const forwardSingle = useMutation(core.messages.forwardSingle.mutationOptions());
  const composerMessageFlow = useComposerMessageFlow();
  const mentionOnReply = useMentionOnReply();
  const sidePanels = useChatSidePanels();
  const membersOpen = useMemberPanelOpen();
  const [customSidePanel, setCustomSidePanel] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState(() => initialDraft?.replyTo);
  const cancelReply = useCallback(() => setReplyTo(undefined), []);
  const [droppingFiles, setDroppingFiles] = useState(false);
  const [composerHeight, setComposerHeight] = useState(estimateComposerHeight);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set());
  const lastSelectedIdRef = useRef<number>(undefined);
  const [forwardModal, setForwardModal] = useState<{ kind: 'merged' } | { kind: 'single'; messageId: number }>();
  const lastForwardHeadingRef = useRef('转发消息');
  const [selectionBarHeight, setSelectionBarHeight] = useState(idleSelectionBarHeight);
  const selectionBarRef = useRef<HTMLDivElement>(null);
  const [recentSent, setRecentSent] = useState<ReadonlyMap<number, ComposerDraft | null>>(() => new Map());
  const recordSent = useCallback((messageId: number, draft: ComposerDraft | null) => {
    setRecentSent((prev) => {
      const next = new Map(prev);
      next.delete(messageId);
      next.set(messageId, draft);
      while (next.size > recentSentLimit) {
        const oldest = next.keys().next().value;
        if (oldest === undefined) break;
        next.delete(oldest);
      }
      return next;
    });
  }, []);
  const { peer, unread, atMeSeq, replyMeSeq, atAllSeq } = conversation;
  const firstUnreadSeq = conversation.firstUnreadSeq ?? 0;
  const { scene, uin } = peer;
  const startForwardSingle = useCallback((message: ChatMessage) => {
    setForwardModal({ kind: 'single', messageId: message.id });
  }, []);
  const startSelect = useCallback((message: ChatMessage) => {
    setForwardModal(undefined);
    setSelecting(true);
    setSelectedIds(new Set([message.id]));
    lastSelectedIdRef.current = message.id;
  }, []);
  const exitSelect = useCallback(() => {
    setForwardModal(undefined);
    setSelecting(false);
    setSelectedIds(new Set());
    lastSelectedIdRef.current = undefined;
  }, []);
  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    lastSelectedIdRef.current = undefined;
  }, []);
  const toggleSelect = useCallback(
    (message: ChatMessage, shiftKey: boolean, orderedMessages: readonly ChatMessage[]) => {
      let capped = false;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastSelectedIdRef.current !== undefined) {
          const anchorIndex = orderedMessages.findIndex((item) => item.id === lastSelectedIdRef.current);
          const targetIndex = orderedMessages.findIndex((item) => item.id === message.id);
          if (anchorIndex !== -1 && targetIndex !== -1) {
            const [start, end] = anchorIndex <= targetIndex ? [anchorIndex, targetIndex] : [targetIndex, anchorIndex];
            for (let index = start; index <= end; index += 1) {
              const candidate = orderedMessages[index];
              if (!candidate || resolveMessageRowKind(candidate) !== 'bubble' || !isForwardableMessage(candidate)) {
                continue;
              }
              if (next.has(candidate.id)) continue;
              if (next.size >= maxForwardMessages) {
                capped = true;
                break;
              }
              next.add(candidate.id);
            }
            return next;
          }
        }
        if (next.has(message.id)) {
          next.delete(message.id);
          return next;
        }
        if (next.size >= maxForwardMessages) {
          capped = true;
          return prev;
        }
        next.add(message.id);
        return next;
      });
      lastSelectedIdRef.current = message.id;
      if (capped) toast(`一次最多合并转发 ${maxForwardMessages} 条消息`);
    },
    [],
  );
  const pruneSelection = useCallback((invalidIds: readonly number[]) => {
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of invalidIds) {
        if (next.delete(id)) changed = true;
      }
      return changed ? next : prev;
    });
  }, []);
  const handleMarqueeSelect = useCallback((ids: readonly number[]) => {
    if (ids.length === 0) return;
    let capped = false;
    setSelecting(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (next.has(id)) continue;
        if (next.size >= maxForwardMessages) {
          capped = true;
          break;
        }
        next.add(id);
      }
      return next;
    });
    const lastId = ids.at(-1);
    if (lastId !== undefined) lastSelectedIdRef.current = lastId;
    if (capped) toast(`一次最多合并转发 ${maxForwardMessages} 条消息`);
  }, []);
  useKeybindingAction('chat.exitSelection', selecting && forwardModal === undefined ? exitSelect : undefined);
  useEffect(() => {
    const element = selectionBarRef.current;
    if (!element) return;
    let last = -1;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      const raw = entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
      const next = Math.ceil(raw);
      if (next <= 0 || next === last) return;
      last = next;
      setSelectionBarHeight(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const saveDraft = useCallback(
    (draft: ComposerDraft | undefined) => onDraftChange({ scene, uin }, draft),
    [onDraftChange, scene, uin],
  );
  const group = peer.scene === 'group';
  const dataline = peer.scene === 'dataline';
  const unsupportedDataline = dataline && !isSendableDatalinePeer(peer);
  const isFriend = peer.scene === 'friend';
  const friends = useQuery({
    ...core.contacts.friends.queryOptions(),
    enabled: online && isFriend,
  });
  const isDeletedFriend =
    isFriend &&
    peer.uin !== selfUin &&
    isFriendListReady(online, friends.data, friends.isFetching) &&
    !friends.data.some((friend) => friend.uin === peer.uin);
  const groupInfo = useQuery({
    ...core.contacts.group.queryOptions({ uin: peer.uin }),
    enabled: group,
  });
  const groupMembers = useQuery({
    ...core.contacts.members.queryOptions({ group: peer.uin }),
    enabled: group,
  });
  const selfMember =
    group && selfUin !== null ? groupMembers.data?.find((member) => member.uin === selfUin) : undefined;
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
  const isReadOnly = isDeletedFriend || unsupportedDataline;
  const composerDisabledNotice =
    selfMuteNotice ?? (isDeletedFriend ? '已不是好友' : unsupportedDataline ? '暂不支持向此设备发送消息' : undefined);
  const composerDisabledKind = selfMuted
    ? 'muted'
    : isDeletedFriend
      ? 'readonly'
      : unsupportedDataline
        ? 'dataline'
        : undefined;
  const canCompose = online && !selfMuted && !isReadOnly;
  const refreshFriendStatus = useMutation(core.contacts.refresh.mutationOptions());
  const { mutate: refreshFriendStatusMutate, isPending: refreshingFriendStatus } = refreshFriendStatus;
  const lastReadOnlyRefreshRef = useRef(0);
  const prevWindowFocusedRef = useRef(windowFocused);
  useEffect(() => {
    if (isDeletedFriend) setReplyTo(undefined);
  }, [isDeletedFriend]);
  useEffect(() => {
    const becameFocused = windowFocused && !prevWindowFocusedRef.current;
    prevWindowFocusedRef.current = windowFocused;
    if (!becameFocused || !isDeletedFriend || !online) return;
    const now = Date.now();
    if (now - lastReadOnlyRefreshRef.current < readOnlyFocusRefreshGap) return;
    lastReadOnlyRefreshRef.current = now;
    refreshFriendStatusMutate({ scope: 'friends' });
  }, [isDeletedFriend, online, refreshFriendStatusMutate, windowFocused]);
  const handleRefreshReadOnly = useCallback(() => {
    if (!online || refreshingFriendStatus) return;
    lastReadOnlyRefreshRef.current = Date.now();
    refreshFriendStatusMutate(
      { scope: 'friends' },
      {
        onSuccess: async () => {
          const updated = await queryClient.fetchQuery(core.contacts.friends.queryOptions());
          if (!updated.some((friend) => friend.uin === uin)) {
            toast('仍不是好友');
          }
        },
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  }, [online, refreshFriendStatusMutate, refreshingFriendStatus, uin]);
  useKeybindingAction('chat.bottom', () => messageList.current?.jumpToBottom());
  useKeybindingAction('chat.search', () => void executeCommand('chat.search.toggle'));
  useKeybindingAction('chat.members', group ? () => void executeCommand('group.members.toggle') : undefined);
  const [mentionTarget, setMentionTarget] = useState(() => pickMentionTarget({ atMeSeq, replyMeSeq, atAllSeq }));
  useEffect(() => {
    const incoming = pickMentionTarget({ atMeSeq, replyMeSeq, atAllSeq });
    if (!incoming) return;
    setMentionTarget((prev) => {
      if (!prev || incoming.kind !== 'all') return incoming;
      return prev.kind === 'all' ? incoming : prev;
    });
  }, [atAllSeq, atMeSeq, replyMeSeq]);
  const dismissMention = useCallback(() => setMentionTarget(undefined), []);
  const [unreadTarget, setUnreadTarget] = useState<UnreadTarget | undefined>(() =>
    unread > 0 && firstUnreadSeq > 0 ? { count: unread, seq: firstUnreadSeq } : undefined,
  );
  const hasUnreadTargetRef = useRef(unreadTarget !== undefined);
  hasUnreadTargetRef.current = unreadTarget !== undefined;
  const dismissedUnreadRef = useRef(false);
  const markReadCalledRef = useRef(false);
  const dismissUnread = useCallback(() => {
    dismissedUnreadRef.current = true;
    setUnreadTarget(undefined);
  }, []);
  const composer = useRef<ComposerHandle>(null);
  const messageList = useRef<MessageListHandle>(null);
  const focusComposerAfterExitSelectRef = useRef(false);
  const chatKey = peerKey(peer);
  useEffect(() => {
    if (pendingDropSeq === 0) return;
    const dropped = takePendingDrop(chatKey);
    if (!dropped || !canCompose) return;
    const shouldFocus = composer.current?.insertDroppedFiles(dropped) ?? false;
    if (selecting) {
      focusComposerAfterExitSelectRef.current = shouldFocus;
      exitSelect();
    }
  }, [canCompose, chatKey, exitSelect, pendingDropSeq, selecting, takePendingDrop]);
  useEffect(() => {
    if (!selecting && focusComposerAfterExitSelectRef.current) {
      focusComposerAfterExitSelectRef.current = false;
      composer.current?.focus();
    }
  }, [selecting]);
  useEffect(() => {
    if (unread === 0 || firstUnreadSeq === 0) {
      // Preserve the snapshotted unread anchor after our own `markRead` clears `unread`; clear it if another device
      // read the conversation before this window ever marked it read locally.
      if (!markReadCalledRef.current) setUnreadTarget(undefined);
      return;
    }
    const atLiveBottom = messageList.current?.isAtLiveBottom() ?? true;
    // Unread messages arriving while scrolled up belong to the bottom-right jump button, not the top-right pill.
    if (!atLiveBottom) return;
    if (!windowFocused) {
      // Keep an earlier undismissed anchor intact instead of overwriting it when a few messages trickle in unfocused.
      if (markReadCalledRef.current && hasUnreadTargetRef.current) return;
      markReadCalledRef.current = false;
      dismissedUnreadRef.current = false;
      setUnreadTarget((prev) =>
        prev && prev.count === unread && prev.seq === firstUnreadSeq ? prev : { count: unread, seq: firstUnreadSeq },
      );
      return;
    }
    if (markReadCalledRef.current || dismissedUnreadRef.current) return;
    setUnreadTarget((prev) => {
      if (!prev && unread < minUnreadJumpCount) return prev;
      if (prev && prev.count === unread && prev.seq === firstUnreadSeq) return prev;
      return { count: unread, seq: firstUnreadSeq };
    });
  }, [firstUnreadSeq, unread, windowFocused]);
  const { mutate } = markRead;
  const onReachEnd = useCallback(() => {
    if (!windowFocused) return;
    if (unread > 0 || atMeSeq > 0 || replyMeSeq > 0 || atAllSeq > 0) {
      markReadCalledRef.current = true;
      mutate({ peer });
    }
  }, [atAllSeq, atMeSeq, mutate, peer, replyMeSeq, unread, windowFocused]);
  const selectedIdList = useMemo(() => [...selectedIds], [selectedIds]);

  const handleSend = useCallback(() => {
    dismissUnread();
    messageList.current?.jumpToBottom();
    onSendMessage({ scene, uin });
  }, [dismissUnread, onSendMessage, scene, uin]);
  const forwardMutate = forwardMerged.mutate;
  const forwardSingleMutate = forwardSingle.mutate;
  const handleConfirmForward = useCallback(
    (targets: readonly ForwardTargetPeer[]) => {
      if (!forwardModal || targets.length === 0) return;
      const targetPeers = targets.map((target) => target.peer);
      const onForwarded = (sentMessages: ChatMessage[], closeSelection: boolean) => {
        const targetNames = new Map(targets.map((target) => [peerKey(target.peer), target.name] as const));
        for (const sent of sentMessages) {
          const targetName = targetNames.get(peerKey(sent.peer)) ?? String(sent.peer.uin);
          watchOutgoingForward(sent.id, sent.peer, targetName);
        }
        let forwardedToCurrent = false;
        for (const target of targets) {
          if (samePeer(target.peer, { scene, uin })) forwardedToCurrent = true;
          onSendMessage(target.peer);
        }
        if (closeSelection) exitSelect();
        else setForwardModal(undefined);
        if (forwardedToCurrent) {
          dismissUnread();
          messageList.current?.jumpToBottom();
        }
        if (targets.length === 1) {
          toast(`已转发给 ${targets[0]?.name ?? ''}`);
        } else {
          toast(`已转发给 ${targets.length} 个会话`);
        }
      };

      if (forwardModal.kind === 'single') {
        forwardSingleMutate(
          { sourcePeer: { scene, uin }, messageId: forwardModal.messageId, targetPeers },
          {
            onSuccess: (sentMessages) => onForwarded(sentMessages, false),
            onError: (error) => toast.danger(errorMessage(error)),
          },
        );
        return;
      }

      const messageIds = [...selectedIds];
      if (messageIds.length === 0) return;
      forwardMutate(
        { sourcePeer: { scene, uin }, messageIds, targetPeers },
        {
          onSuccess: (sentMessages) => onForwarded(sentMessages, true),
          onError: (error) => toast.danger(errorMessage(error)),
        },
      );
    },
    [
      dismissUnread,
      exitSelect,
      forwardModal,
      forwardMutate,
      forwardSingleMutate,
      onSendMessage,
      scene,
      selectedIds,
      uin,
    ],
  );
  if (forwardModal) {
    lastForwardHeadingRef.current = forwardModal.kind === 'single' ? '转发消息' : `合并转发 ${selectedIds.size} 条消息`;
  }
  const handleReply = useCallback(
    (message: ChatMessage) => {
      if (dataline) return;
      setReplyTo(message);
      if (
        mentionOnReply &&
        group &&
        canCompose &&
        !message.outgoing &&
        message.sender.uin > 0 &&
        message.sender.uin !== selfUin
      ) {
        // Use the public group name (card/nickname) when inserting an outgoing @mention so private remarks are not sent.
        const member = queryClient
          .getQueryData(core.contacts.members.queryKey({ group: uin }))
          ?.find((item) => item.uin === message.sender.uin);
        const name =
          (member ? memberName(member) : message.sender.name).replace(/^@/, '') || String(message.sender.uin);
        composer.current?.mention(message.sender.uin, name);
      }
    },
    [canCompose, dataline, group, mentionOnReply, selfUin, uin],
  );
  const reedit = useCallback(
    (draft: ComposerDraft) => {
      if (!canCompose) return;
      setReplyTo(draft.replyTo);
      composer.current?.restore(draft);
    },
    [canCompose],
  );
  const upToReedit = useCallback(() => messageList.current?.recallLatestForReedit() ?? false, []);
  const nudgeMutate = sendNudge.mutate;
  const sendBotCommandMutate = sendBotCommand.mutate;
  const actions = useMemo<ChatActions>(
    () => ({
      mention: (targetUin, name) => {
        if (group && targetUin !== null && targetUin > 0) {
          const member = queryClient
            .getQueryData(core.contacts.members.queryKey({ group: uin }))
            ?.find((item) => item.uin === targetUin);
          if (member) {
            composer.current?.mention(targetUin, memberName(member));
            return;
          }
        }
        composer.current?.mention(targetUin, name);
      },
      openChat: (targetUin) => onOpenChat({ scene: 'friend', uin: targetUin }),
      nudge:
        online && !isReadOnly && !dataline
          ? (targetUin) =>
              nudgeMutate(
                { peer: { scene, uin }, targetUin },
                { onError: (error) => toast.danger(errorMessage(error)) },
              )
          : undefined,
      invokeBotCommand: ({ command, enter, reply, anchor, bot, message }) => {
        const mentionBot = scene === 'group' ? bot : undefined;
        if (enter && anchor !== 1) {
          if (!online) {
            toast.danger('离线中');
            return false;
          }
          if (selfMuted) {
            toast.danger(selfMuteNotice ?? '禁言中');
            return false;
          }
          if (isDeletedFriend) {
            toast.danger('已不是好友');
            return false;
          }
          if (unsupportedDataline) {
            toast.danger('暂不支持向此设备发送消息');
            return false;
          }
          if (!mentionBot && !command.trim()) return false;
          const targetPeer: Peer = { scene, uin };
          const content = mentionBot
            ? command
              ? [
                  {
                    type: 'mention' as const,
                    uin: mentionBot.uin,
                    name: mentionBot.name.replace(/^@/, '') || String(mentionBot.uin),
                  },
                  { type: 'text' as const, text: /^\s/.test(command) ? command : ` ${command}` },
                ]
              : [
                  {
                    type: 'mention' as const,
                    uin: mentionBot.uin,
                    name: mentionBot.name.replace(/^@/, '') || String(mentionBot.uin),
                  },
                ]
            : [{ type: 'text' as const, text: command }];
          sendBotCommandMutate(
            { peer: targetPeer, content, reply: !dataline && reply && message ? message.seq : undefined },
            {
              onSuccess: () => {
                dismissUnread();
                messageList.current?.jumpToBottom();
                onSendMessage(targetPeer);
              },
              onError: (error) => toast.danger(errorMessage(error)),
            },
          );
          return true;
        }
        if (!canCompose) return false;
        if (!dataline && reply && message) setReplyTo(message);
        if (command || mentionBot) composer.current?.insertCommand(command, mentionBot);
        if (anchor === 1) composer.current?.pickImages();
        return true;
      },
    }),
    [
      canCompose,
      dataline,
      dismissUnread,
      group,
      isDeletedFriend,
      isReadOnly,
      nudgeMutate,
      onOpenChat,
      onSendMessage,
      online,
      scene,
      selfMuted,
      selfMuteNotice,
      sendBotCommandMutate,
      uin,
      unsupportedDataline,
    ],
  );
  const activeSidePanel = customSidePanel ?? (group && membersOpen ? groupMembersPanelId : null);
  const openSidePanel = useCallback((id: string) => {
    if (id === groupMembersPanelId) {
      setCustomSidePanel(null);
      setMemberPanelOpen(true);
    } else {
      setMemberPanelOpen(false);
      setCustomSidePanel(id);
    }
  }, []);
  const closeSidePanel = useCallback(() => {
    setCustomSidePanel((current) => {
      if (current !== null) return null;
      setMemberPanelOpen(false);
      return null;
    });
  }, []);
  const toggleSidePanel = useCallback(
    (id: string) => {
      if (activeSidePanel === id) closeSidePanel();
      else openSidePanel(id);
    },
    [activeSidePanel, closeSidePanel, openSidePanel],
  );
  const openMembers = useCallback(() => openSidePanel(groupMembersPanelId), [openSidePanel]);

  const session = useMemo<ChatSession>(
    () => ({
      conversation,
      peer,
      online,
      canSend: canCompose,
      actions,
      activeSidePanel,
      openSidePanel,
      toggleSidePanel,
      closeSidePanel,
      jumpToSeq: (seq) => messageList.current?.jumpToSeq(seq) ?? Promise.resolve(false),
      openChat: onOpenChat,
      insertText: (text) => composer.current?.insertText(text),
      mention: (targetUin, name) => composer.current?.mention(targetUin, name),
      setReply: setReplyTo,
      notifyMessageSent: (sent) => {
        if (sent && samePeer(sent.peer, { scene, uin })) {
          messageList.current?.recordSentMessage(sent);
        }
        handleSend();
      },
    }),
    [
      actions,
      activeSidePanel,
      canCompose,
      closeSidePanel,
      conversation,
      handleSend,
      onOpenChat,
      online,
      openSidePanel,
      peer,
      scene,
      toggleSidePanel,
      uin,
    ],
  );
  useEffect(() => {
    setActiveChatSession(session);
    return () => setActiveChatSession(null);
  }, [session]);

  useEffect(() => () => stopVoicePlayback(), []);
  const headerRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const headerActionSlotProps = useMemo(
    () => ({
      conversation,
      online,
      activeSidePanel,
      openSidePanel,
      toggleSidePanel,
      closeSidePanel,
    }),
    [activeSidePanel, closeSidePanel, conversation, online, openSidePanel, toggleSidePanel],
  );
  const dockHeight = selecting ? selectionBarHeight : composerHeight;
  const bottomClip = composerMessageFlow === 'clip' ? Math.max(0, dockHeight - composerClipOverlap) : 0;
  const listBottomInset = dockHeight - bottomClip;
  const titleMotion = enterDirection < 0 ? 'motion-safe:animate-chat-title-down' : 'motion-safe:animate-chat-title-up';

  return (
    <ChatActionsContext value={actions}>
      <section
        onDragOver={(event) => {
          // Ignore React-portal dialog events bubbling from outside this pane's DOM subtree.
          if (selecting || !(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
          if (!carriesExternalFiles(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = canCompose ? 'copy' : 'none';
          if (canCompose) setDroppingFiles(true);
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            setDroppingFiles(false);
          }
        }}
        onDrop={(event) => {
          if (selecting || !(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
          if (!carriesExternalFiles(event.dataTransfer)) return;
          event.preventDefault();
          setDroppingFiles(false);
          if (!canCompose) return;
          composer.current?.dropFiles(event.dataTransfer, { x: event.clientX, y: event.clientY });
        }}
        className="flex min-w-0 flex-1 flex-col bg-background"
      >
        <header
          ref={headerRef}
          className={`app-drag flex h-14 shrink-0 items-center gap-2 overflow-x-clip border-separator border-b pl-5 ${chatHeaderRightPaddingClass}`}
        >
          <h2 ref={titleRef} className={`-ml-2 flex min-w-0 ${titleMotion}`}>
            <ChatTitle
              conversation={conversation}
              onShowMembers={group && activeSidePanel !== groupMembersPanelId ? openMembers : undefined}
              openSidePanel={openSidePanel}
            />
          </h2>
          <ChatHeaderActions
            headerRef={headerRef}
            titleRef={titleRef}
            titleText={conversation.name}
            slotProps={headerActionSlotProps}
            className={titleMotion}
          />
        </header>
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="relative isolate flex min-w-0 flex-1 flex-col">
            <MessageList
              ref={messageList}
              peer={peer}
              peerName={conversation.name}
              enterDirection={enterDirection}
              unread={unread}
              bottomInset={listBottomInset}
              bottomClip={bottomClip}
              mentionTarget={mentionTarget}
              onDismissMention={dismissMention}
              unreadTarget={unreadTarget}
              onDismissUnread={dismissUnread}
              onReachEnd={onReachEnd}
              muted={selfMuted}
              readOnly={isReadOnly}
              onReply={handleReply}
              onSend={handleSend}
              recentSent={recentSent}
              onRecordSent={recordSent}
              onReedit={reedit}
              selecting={selecting}
              selectedIds={selectedIds}
              onForwardSingle={startForwardSingle}
              onStartSelect={startSelect}
              onToggleSelect={toggleSelect}
              onMarqueeSelect={handleMarqueeSelect}
              onPruneSelection={pruneSelection}
            />
            <Composer
              ref={composer}
              peer={peer}
              peerName={conversation.name}
              online={online}
              disabled={!canCompose}
              disabledNotice={composerDisabledNotice}
              disabledReasonKind={composerDisabledKind}
              disabledTooltip={selfMuteTooltip}
              onRefreshReadOnly={isDeletedFriend ? handleRefreshReadOnly : undefined}
              refreshingReadOnly={refreshingFriendStatus}
              hidden={selecting}
              replyTo={replyTo}
              initialDraft={initialDraft}
              onDraftChange={saveDraft}
              onCancelReply={cancelReply}
              onSend={handleSend}
              onRecordSent={recordSent}
              onUpToReedit={dataline ? undefined : upToReedit}
              onHeightChange={setComposerHeight}
            />
            <div
              ref={selectionBarRef}
              role="toolbar"
              aria-label="多选操作"
              inert={!selecting}
              data-hidden={!selecting}
              className="dock-bar pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pb-3.5"
            >
              <SelectionActionBar
                conversation={conversation}
                selectedIds={selectedIdList}
                online={online}
                onClear={clearSelection}
                onCancel={exitSelect}
                onForward={() => setForwardModal({ kind: 'merged' })}
              />
            </div>
            <div
              aria-hidden="true"
              data-visible={droppingFiles && canCompose}
              className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-3xl border-2 border-accent border-dashed bg-background/70 backdrop-blur-xs transition-[opacity,scale,visibility] duration-200 ease-spring-gentle data-[visible=false]:invisible data-[visible=false]:scale-[0.97] data-[visible=false]:opacity-0 data-[visible=false]:duration-150 data-[visible=false]:ease-exit motion-reduce:transition-none"
            >
              <div className="flex flex-col items-center gap-2 rounded-2xl border border-separator bg-surface/95 px-6 py-4 shadow-overlay">
                <span className="flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent-soft-foreground">
                  <Upload className="size-5" strokeWidth={1.75} />
                </span>
                <p className="font-medium text-foreground text-sm">
                  {dataline ? '松开以发送文件' : '松开以发送图片、视频或文件'}
                </p>
              </div>
            </div>
          </div>
          {sidePanels.map((entry) => {
            if (entry.panel.when && !entry.panel.when({ conversation, online })) return null;
            const isOpen = activeSidePanel === entry.id;
            // Built-in panels with width-transition wrappers stay mounted when closed; unmount other extension panels.
            if (!isOpen && entry.id !== groupMembersPanelId) return null;
            return (
              <ExtensionErrorBoundary key={`${entry.extensionId}:${entry.id}`} extensionId={entry.extensionId}>
                {entry.panel.render({
                  conversation,
                  isOpen,
                  close: closeSidePanel,
                })}
              </ExtensionErrorBoundary>
            );
          })}
        </div>
        <ForwardTargetDialog
          isOpen={forwardModal !== undefined}
          online={online}
          heading={lastForwardHeadingRef.current}
          isSubmitting={forwardMerged.isPending || forwardSingle.isPending}
          onClose={() => setForwardModal(undefined)}
          onConfirm={handleConfirmForward}
        />
      </section>
    </ChatActionsContext>
  );
});

function isWindowFocused() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

const builtinTabOrder: Record<BuiltinSidebarTab, number> = {
  chats: 0,
  contacts: 1,
  settings: 98,
};

function renderNavViewSidebar(entry: RegisteredNavView) {
  return (
    <ExtensionErrorBoundary extensionId={entry.extensionId}>
      {entry.view.renderSidebar ? (
        entry.view.renderSidebar()
      ) : (
        <div className="px-4 py-3 font-medium text-muted text-xs">{entry.view.title}</div>
      )}
    </ExtensionErrorBoundary>
  );
}

function renderNavViewMain(entry: RegisteredNavView) {
  if (entry.view.layout === 'custom') {
    return (
      <ExtensionErrorBoundary extensionId={entry.extensionId}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">{entry.view.renderMain()}</div>
      </ExtensionErrorBoundary>
    );
  }
  return (
    <ExtensionErrorBoundary extensionId={entry.extensionId}>
      <section className="flex min-w-0 flex-1 flex-col bg-background">
        <header
          className={`app-drag flex h-14 shrink-0 items-center justify-between gap-2 border-separator border-b pl-5 ${
            hasCustomWindowControls ? 'pr-[152px]' : 'pr-5'
          }`}
        >
          <h2 className="min-w-0 truncate font-semibold text-base">{entry.view.title}</h2>
          {entry.view.renderHeaderActions ? (
            <div className="app-no-drag flex shrink-0 items-center gap-1.5">{entry.view.renderHeaderActions()}</div>
          ) : null}
        </header>
        <div className="min-h-0 flex-1 overflow-auto">{entry.view.renderMain()}</div>
      </section>
    </ExtensionErrorBoundary>
  );
}

export default function MainView({
  state,
  conversations,
  initialChat,
}: {
  state: LoginState;
  conversations: Conversation[];
  initialChat?: Peer;
}) {
  const navViews = useNavViews();
  const navModules = useMemo(() => buildNavModules(navViews), [navViews]);
  const validModuleIds = useMemo(() => navModules.map((module) => module.id), [navModules]);
  const pinnedNavModules = usePinnedNavModules();
  const showMoreInNavBar = useShowMoreInNavBar();
  const handleTogglePin = useCallback(
    (moduleId: string) => togglePinnedNavModule(moduleId, validModuleIds),
    [validModuleIds],
  );
  const [tabState, setTabState] = useState<{ tab: SidebarTab; direction: -1 | 0 | 1 }>({ tab: 'chats', direction: 0 });
  const { tab, direction: tabDirection } = tabState;
  const tabIndexOf = useCallback(
    (id: SidebarTab) => {
      if (id in builtinTabOrder) return builtinTabOrder[id as BuiltinSidebarTab];
      const extIndex = navViews.findIndex((entry) => navViewTabId(entry) === id);
      return extIndex === -1 ? 99 : 2 + extIndex;
    },
    [navViews],
  );
  const setTab = useCallback(
    (next: SidebarTab) => {
      setTabState((prev) => {
        if (prev.tab === next) return prev;
        return { tab: next, direction: tabIndexOf(next) > tabIndexOf(prev.tab) ? 1 : -1 };
      });
    },
    [tabIndexOf],
  );
  const activeNavView = navViews.find((entry) => navViewTabId(entry) === tab);
  const activeKeepAliveTabId = activeNavView?.view.keepAlive ? navViewTabId(activeNavView) : undefined;
  const [visitedKeepAliveIds, setVisitedKeepAliveIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!activeKeepAliveTabId) return;
    setVisitedKeepAliveIds((prev) => {
      if (prev.has(activeKeepAliveTabId)) return prev;
      const next = new Set(prev);
      next.add(activeKeepAliveTabId);
      return next;
    });
  }, [activeKeepAliveTabId]);
  const mountedKeepAliveNavViews = useMemo(
    () =>
      navViews.filter((entry) => {
        if (!entry.view.keepAlive) return false;
        const id = navViewTabId(entry);
        return id === activeKeepAliveTabId || visitedKeepAliveIds.has(id);
      }),
    [activeKeepAliveTabId, navViews, visitedKeepAliveIds],
  );
  const navViewsRef = useRef(navViews);
  navViewsRef.current = navViews;
  useEffect(() => {
    if (activeNavView) {
      setActiveWorkspaceView({
        kind: 'nav-view',
        extensionId: activeNavView.extensionId,
        viewId: activeNavView.id,
      });
    } else if (tab in builtinTabOrder) {
      setActiveWorkspaceView({ kind: 'builtin', tab: tab as BuiltinSidebarTab });
    }
  }, [activeNavView, tab]);
  const selfUin = state.kind === 'online' ? state.self.uin : null;
  useEffect(() => {
    if (!(tab in builtinTabOrder) && !activeNavView) {
      setTabState({ tab: 'chats', direction: -1 });
    }
  }, [activeNavView, tab]);
  const [windowFocused, setWindowFocused] = useState(isWindowFocused);
  useEffect(() => {
    const sync = () => setWindowFocused(isWindowFocused());
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  const conversationList = useRef<ConversationListHandle>(null);
  const locateUnread = useCallback(() => conversationList.current?.locateUnread(), []);
  const [chatSelection, setChatSelection] = useState<{
    mail?: boolean;
    peer?: Peer | undefined;
    direction: -1 | 0 | 1;
  }>(() => ({
    peer: initialChat,
    direction: 0,
  }));
  const mailQuery = useQuery(core.mail.summary.queryOptions());
  const mail = mailQuery.data ?? { subject: '', time: 0, unread: 0, mailboxUnread: null };
  const selectedChat = chatSelection.peer;
  const mailActive = !!chatSelection.mail;
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  // Let the sidebar highlight paint on the first frame while the heavy ChatPane swap runs in a transition.
  const activeSelection = useDeferredValue(chatSelection);
  const activeChat = activeSelection.peer;
  const pendingDropRef = useRef<{ peerKey: string; payload: DroppedPayload }>(undefined);
  const [pendingDropSeq, setPendingDropSeq] = useState(0);
  const switchChat = useCallback((peer: Peer) => {
    setChatSelection((prev) => {
      if (prev.peer && samePeer(prev.peer, peer)) return prev;
      let direction: -1 | 0 | 1 = 0;
      if (prev.peer) {
        const list = conversationsRef.current;
        const prevIndex = list.findIndex((item) => samePeer(item.peer, prev.peer as Peer));
        const nextIndex = list.findIndex((item) => samePeer(item.peer, peer));
        if (prevIndex !== -1 && nextIndex !== -1) direction = nextIndex > prevIndex ? 1 : -1;
      }
      return { peer, direction };
    });
    prefetchPeer(peer);
  }, []);
  const selectChat = useCallback(
    (peer: Peer) => {
      pendingDropRef.current = undefined;
      switchChat(peer);
    },
    [switchChat],
  );
  const closeChat = useCallback(() => {
    pendingDropRef.current = undefined;
    setChatSelection((prev) => (prev.peer || prev.mail ? { direction: 0 } : prev));
  }, []);
  const dropFilesOnChat = useCallback(
    (peer: Peer, payload: DroppedPayload) => {
      pendingDropRef.current = { peerKey: peerKey(peer), payload };
      setPendingDropSeq((seq) => seq + 1);
      switchChat(peer);
      setTab('chats');
    },
    [setTab, switchChat],
  );
  const takePendingDrop = useCallback((key: string) => {
    const pending = pendingDropRef.current;
    if (!pending || pending.peerKey !== key) return undefined;
    pendingDropRef.current = undefined;
    return pending.payload;
  }, []);
  const [selectedContact, setSelectedContact] = useState<ContactSelection>();
  const selectGroupContact = useCallback((groupUin: number) => {
    setSelectedContact({ kind: 'peer', peer: { scene: 'group', uin: groupUin } });
  }, []);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  const [settingsPluginId, setSettingsPluginId] = useState<string>();
  const [pluginsNavExpanded, setPluginsNavExpanded] = useState(false);
  const selectSettingsSection = useCallback((section: SettingsSection) => {
    setSettingsSection(section);
    setSettingsPluginId(undefined);
  }, []);
  const selectSettingsPlugin = useCallback((pluginId: string) => {
    setSettingsSection('plugins');
    setSettingsPluginId(pluginId);
    setPluginsNavExpanded(true);
  }, []);
  const [promoted, setPromoted] = useState<PromotedPeer>();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ComposerDraft>>(() => new Map());
  const setDraft = useCallback((peer: Peer, draft: ComposerDraft | undefined) => {
    const key = peerKey(peer);
    setDrafts((prev) => {
      if (!draft) {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      }
      const next = new Map(prev);
      next.set(key, draft);
      return next;
    });
  }, []);
  const draftPreviews = useMemo(() => {
    const previews = new Map<string, string>();
    for (const [key, draft] of drafts) {
      const summary = draftSummary(draft);
      if (summary) previews.set(key, summary);
    }
    return previews;
  }, [drafts]);
  const setActiveChat = useMutation(shell.window.setActiveChat.mutationOptions());
  const { mutate: syncActiveChat } = setActiveChat;
  useEffect(() => {
    syncActiveChat({ peer: selectedChat ?? null, viewing: tab === 'chats' });
  }, [selectedChat, syncActiveChat, tab]);
  const viewingNotificationScene =
    tab === 'contacts' && selectedContact?.kind === 'notifications' ? selectedContact.scene : null;
  const { mutate: syncViewingNotifications } = useMutation(shell.window.setViewingNotifications.mutationOptions());
  useEffect(() => {
    syncViewingNotifications({ scene: viewingNotificationScene });
    return () => {
      if (viewingNotificationScene !== null) syncViewingNotifications({ scene: null });
    };
  }, [syncViewingNotifications, viewingNotificationScene]);
  const viewingMail = tab === 'chats' && mailActive;
  const { mutate: syncViewingMail } = useMutation(shell.window.setViewingMail.mutationOptions());
  useEffect(() => {
    syncViewingMail({ viewing: viewingMail });
    return () => {
      if (viewingMail) syncViewingMail({ viewing: false });
    };
  }, [syncViewingMail, viewingMail]);
  const { mutate: refreshContactsIfStale } = useMutation(core.contacts.refresh.mutationOptions());
  const lastFocusContactCheck = useRef(0);
  const online = state.kind === 'online';
  useEffect(() => {
    if (!online) {
      lastFocusContactCheck.current = 0;
      return;
    }
    const checkStale = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastFocusContactCheck.current < focusContactCheckInterval) return;
      lastFocusContactCheck.current = now;
      refreshContactsIfStale({ ifStale: true });
    };
    window.addEventListener('focus', checkStale);
    document.addEventListener('visibilitychange', checkStale);
    return () => {
      window.removeEventListener('focus', checkStale);
      document.removeEventListener('visibilitychange', checkStale);
    };
  }, [online, refreshContactsIfStale]);
  const promotePeer = useCallback((peer: Peer) => {
    setPromoted((prev) => ({ key: peerKey(peer), seq: (prev?.seq ?? 0) + 1 }));
  }, []);
  const openChat = useCallback(
    (peer: Peer) => {
      pendingDropRef.current = undefined;
      switchChat(peer);
      setTab('chats');
    },
    [setTab, switchChat],
  );
  const openNotifications = useCallback(
    (scene: NotificationScene) => {
      setSelectedContact({ kind: 'notifications', scene });
      setTab('contacts');
    },
    [setTab],
  );
  const sidebar = useRef<HTMLElement>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  useKeybindingAction('nav.chats', () => setTab('chats'));
  useKeybindingAction('nav.contacts', () => setTab('contacts'));
  useKeybindingAction('nav.settings', () => setTab('settings'));
  useKeybindingAction('nav.commands', () => setCommandPaletteOpen((open) => !open));
  // The conversation and contact lists each have a search field; the settings have none.
  useKeybindingAction(
    'nav.search',
    tab === 'settings'
      ? undefined
      : () => sidebar.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus(),
  );
  const openMail = useCallback(() => {
    pendingDropRef.current = undefined;
    setChatSelection({ mail: true, direction: 0 });
    setTab('chats');
  }, [setTab]);
  useKeybindingAction('chat.close', selectedChat || mailActive ? closeChat : undefined);
  // The conversation list only exists on its own page; from another one, the key comes back to it first.
  const inList = (run: (list: ConversationListHandle) => void) => () => {
    if (conversationList.current) run(conversationList.current);
    else setTab('chats');
  };
  useKeybindingAction(
    'chat.next',
    inList((list) => list.selectAdjacent(1)),
  );
  useKeybindingAction(
    'chat.previous',
    inList((list) => list.selectAdjacent(-1)),
  );
  useKeybindingAction(
    'chat.nextUnread',
    inList((list) => list.selectNextUnread()),
  );
  useRegisterPeerOpener(openChat);
  useEffect(
    () =>
      registerWorkspaceController({
        openChat,
        openNavView: (extensionId, viewId) => {
          const target = navViewsRef.current.find((entry) => entry.extensionId === extensionId && entry.id === viewId);
          if (!target) return;
          setTab(navViewTabId(target));
        },
      }),
    [openChat, setTab],
  );
  useSubscription(shell.window.openChatEvents.subscriptionOptions(undefined, { onData: openChat }));
  useSubscription(shell.window.openNotificationsEvents.subscriptionOptions(undefined, { onData: openNotifications }));
  useSubscription(shell.window.openMailEvents.subscriptionOptions(undefined, { onData: openMail }));
  useEffect(() => subscribeForwardFailure(({ targetName }) => toast.danger(`转发给 ${targetName} 失败`)), []);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const listed = activeChat && conversations.find((conversation) => samePeer(conversation.peer, activeChat));
  // A friend or group opened from Contacts or a card may have no conversation yet; sending the first message starts one.
  const unlistedFriend = activeChat?.scene === 'friend' && !listed ? activeChat.uin : undefined;
  const unlistedGroup = activeChat?.scene === 'group' && !listed ? activeChat.uin : undefined;
  const friend = useQuery({
    ...core.contacts.friend.queryOptions({ uin: unlistedFriend ?? 0 }),
    enabled: unlistedFriend !== undefined,
  }).data;
  const group = useQuery({
    ...core.contacts.group.queryOptions({ uin: unlistedGroup ?? 0 }),
    enabled: unlistedGroup !== undefined,
  }).data;
  const unlistedName =
    activeChat?.scene === 'dataline'
      ? datalineNameOf(activeChat.uin)
      : friend
        ? friendName(friend)
        : group
          ? groupName(group)
          : undefined;
  const unlistedMuted = friend ? friend.doNotDisturb : group ? isGroupMuted(group) : false;
  const unlistedAssistant = group ? isGroupAssistant(group) : false;
  const unlistedShielded = group ? isGroupShielded(group) : false;
  const updateState = useQuery(shell.updater.state.queryOptions()).data;
  const pluginUpdateState = useQuery(shell.extensions.updateState.queryOptions()).data;
  const hasUpdate = updateState?.kind === 'available' || updateState?.kind === 'ready';
  const hasPluginUpdate = Object.values(pluginUpdateState?.items ?? {}).some((item) => item.kind === 'available');
  const notificationUnreadQuery = useQuery({
    ...core.contacts.notificationUnread.queryOptions(),
    enabled: online,
  });
  const notificationUnread = useMemo(
    () => (online && notificationUnreadQuery.data ? notificationUnreadQuery.data : { friend: 0, group: 0 }),
    [online, notificationUnreadQuery.data],
  );
  const contactUnreadCount = notificationUnread.friend + notificationUnread.group;
  const chatUnread = useMemo(
    () => conversations.reduce((total, conversation) => (conversation.muted ? total : total + conversation.unread), 0),
    [conversations],
  );
  const unreadCount = chatUnread + mail.unread;
  const workspaceCommandRef = useRef({
    hasActiveChat: false,
    unreadCount: 0,
    setTab,
    closeChat,
    openMail,
    nextUnread: () => {},
  });
  workspaceCommandRef.current = {
    hasActiveChat: tab === 'chats' && (selectedChat !== undefined || mailActive),
    unreadCount,
    setTab,
    closeChat,
    openMail,
    nextUnread: () => {
      if (conversationList.current) conversationList.current.selectNextUnread();
      else setTab('chats');
    },
  };
  useEffect(() => {
    const disposers = [
      registerCommand('cecilia.workspace', {
        id: 'workspace.nav.chats',
        title: '切到会话页',
        category: '导航',
        keywords: ['会话', '聊天', 'chats'],
        icon: <MessagesSquare className="size-4" aria-hidden="true" />,
        priority: 100,
        run: () => workspaceCommandRef.current.setTab('chats'),
      }),
      registerCommand('cecilia.workspace', {
        id: 'workspace.nav.contacts',
        title: '切到联系人页',
        category: '导航',
        keywords: ['联系人', '好友', '群聊', 'contacts'],
        icon: <Users className="size-4" aria-hidden="true" />,
        priority: 90,
        run: () => workspaceCommandRef.current.setTab('contacts'),
      }),
      registerCommand('cecilia.workspace', {
        id: 'workspace.nav.settings',
        title: '切到设置页',
        category: '导航',
        keywords: ['设置', '偏好', 'settings'],
        icon: <Settings className="size-4" aria-hidden="true" />,
        priority: 60,
        run: () => workspaceCommandRef.current.setTab('settings'),
      }),
      registerCommand('cecilia.workspace', {
        id: 'workspace.mail.open',
        title: '打开 QQ 邮箱',
        category: '导航',
        keywords: ['邮箱', '邮件', 'mail', 'qq'],
        icon: <Mail className="size-4" aria-hidden="true" />,
        priority: 55,
        run: () => workspaceCommandRef.current.openMail(),
      }),
      registerCommand('cecilia.workspace', {
        id: 'workspace.chat.nextUnread',
        title: '下一个未读会话',
        category: '当前会话',
        keywords: ['未读', 'unread'],
        icon: <MessageSquareDot className="size-4" aria-hidden="true" />,
        priority: 20,
        when: () => workspaceCommandRef.current.unreadCount > 0,
        run: () => workspaceCommandRef.current.nextUnread(),
      }),
      registerCommand('cecilia.workspace', {
        id: 'workspace.chat.close',
        title: '关闭当前会话',
        category: '当前会话',
        keywords: ['关闭', '退出会话', 'close'],
        icon: <X className="size-4" aria-hidden="true" />,
        priority: 10,
        when: () => workspaceCommandRef.current.hasActiveChat,
        run: () => workspaceCommandRef.current.closeChat(),
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, []);
  const lastConversationRef = useRef<Conversation>(undefined);
  if (listed) lastConversationRef.current = listed;
  const current = useMemo<Conversation | undefined>(() => {
    if (listed) return listed;
    if (activeChat && unlistedName !== undefined) {
      return {
        peer: activeChat,
        name: unlistedName,
        summary: '',
        time: 0,
        unread: 0,
        pinned: false,
        muted: unlistedMuted,
        assistant: unlistedAssistant,
        shielded: unlistedShielded,
        atMeSeq: 0,
        replyMeSeq: 0,
        atAllSeq: 0,
        firstUnreadSeq: 0,
      };
    }
    if (activeChat && lastConversationRef.current && samePeer(lastConversationRef.current.peer, activeChat)) {
      return { ...lastConversationRef.current, summary: '', time: 0, unread: 0 };
    }
    return undefined;
  }, [listed, activeChat, unlistedName, unlistedMuted, unlistedAssistant, unlistedShielded]);
  const currentTabLabel =
    tab in tabLabels ? tabLabels[tab as BuiltinSidebarTab] : (activeNavView?.view.title ?? tabLabels.chats);
  useEffect(() => {
    setWorkspaceWindowContext({
      inMainView: true,
      tabLabel: currentTabLabel,
      selectedChat: current ?? null,
    });
  }, [currentTabLabel, current]);
  useEffect(
    () => () => {
      setWorkspaceWindowContext({ inMainView: false, tabLabel: '', selectedChat: null });
    },
    [],
  );
  const sidebarMotion =
    tabDirection > 0
      ? 'motion-safe:animate-slide-in-right'
      : tabDirection < 0
        ? 'motion-safe:animate-slide-in-left'
        : 'motion-safe:animate-fade-in';
  const mainPaneMotion =
    tab === 'chats' && (current || activeSelection.mail)
      ? 'motion-safe:animate-fade-in'
      : 'motion-safe:animate-view-enter';

  return (
    <div className="flex h-full motion-safe:animate-fade-in">
      <aside ref={sidebar} className="flex w-72 shrink-0 flex-col border-separator border-r bg-sidebar">
        {/* Leaves room for the macOS traffic lights and drags the window. */}
        {!hasCustomWindowControls && <div className="app-drag h-10 shrink-0" />}
        <SidebarHeader state={state} onOpenUpdater={() => setUpdateDialogOpen(true)} />
        <NoticeBanner
          className="mx-3 mb-2"
          onOpenUpdater={() => setUpdateDialogOpen(true)}
          onOpenSettings={(section) => {
            selectSettingsSection(section);
            setTab('settings');
          }}
        />
        {/* Keyed by tab, so each tab's list glides in the direction of the sliding indicator. */}
        {!activeKeepAliveTabId && (
          <div key={tab} className={`flex min-h-0 flex-1 flex-col ${sidebarMotion}`}>
            {tab === 'chats' ? (
              <ConversationList
                ref={conversationList}
                conversations={conversations}
                online={online}
                selfUin={selfUin}
                selected={selectedChat}
                mail={mail}
                mailActive={mailActive}
                onMail={openMail}
                draftPreviews={draftPreviews}
                promoted={promoted}
                onSelect={selectChat}
                onDropFiles={dropFilesOnChat}
                onFolderNavigate={closeChat}
              />
            ) : tab === 'contacts' ? (
              <ContactList
                online={online}
                selected={selectedContact}
                notificationUnread={notificationUnread}
                onSelect={setSelectedContact}
                onOpenChat={openChat}
              />
            ) : tab === 'settings' ? (
              <SettingsNav
                active={settingsSection}
                activePluginId={settingsSection === 'plugins' ? settingsPluginId : undefined}
                pluginsExpanded={pluginsNavExpanded}
                hasUpdate={hasUpdate}
                hasPluginUpdate={hasPluginUpdate}
                onChange={selectSettingsSection}
                onSelectPlugin={selectSettingsPlugin}
                onTogglePluginsExpanded={() => setPluginsNavExpanded((prev) => !prev)}
              />
            ) : activeNavView ? (
              renderNavViewSidebar(activeNavView)
            ) : null}
          </div>
        )}
        {mountedKeepAliveNavViews.map((entry) => {
          const id = navViewTabId(entry);
          const isActive = id === activeKeepAliveTabId;
          return (
            <div
              key={id}
              hidden={!isActive}
              inert={!isActive}
              className={isActive ? `flex min-h-0 flex-1 flex-col ${sidebarMotion}` : 'hidden'}
            >
              {renderNavViewSidebar(entry)}
            </div>
          );
        })}
        <SidebarTabs
          active={tab}
          modules={navModules}
          pinnedModuleIds={pinnedNavModules}
          showMoreButton={showMoreInNavBar}
          unreadCount={unreadCount}
          contactUnreadCount={contactUnreadCount}
          hasUpdate={hasUpdate || hasPluginUpdate}
          onChange={setTab}
          onTogglePin={handleTogglePin}
          onChatsReclick={locateUnread}
        />
      </aside>
      {/* Keyed by top-level pane (not peer) so switching between chats keeps the header frame & composer anchored while content glides. */}
      {!activeKeepAliveTabId && (
        <div
          key={tab === 'chats' ? (current ? 'chat' : activeSelection.mail ? 'mail' : 'empty') : tab}
          className={`flex min-w-0 flex-1 ${mainPaneMotion}`}
        >
          {activeNavView ? (
            renderNavViewMain(activeNavView)
          ) : tab === 'settings' ? (
            <SettingsPane
              section={settingsSection}
              pluginId={settingsSection === 'plugins' ? settingsPluginId : undefined}
              state={state}
              onBackToPlugins={() => setSettingsPluginId(undefined)}
              onLogout={() => setLogoutOpen(true)}
            />
          ) : tab === 'contacts' ? (
            selectedContact?.kind === 'notifications' ? (
              <NotificationsPane
                key={selectedContact.scene}
                scene={selectedContact.scene}
                online={state.kind === 'online'}
                windowFocused={windowFocused}
                unreadCount={notificationUnread[selectedContact.scene]}
                onSelectGroup={selectGroupContact}
              />
            ) : (
              <ContactDetail selected={selectedContact?.peer} online={online} onOpenChat={openChat} />
            )
          ) : activeSelection.mail ? (
            <MailPane focused={windowFocused} unread={mail.unread} online={online} />
          ) : current ? (
            // Everything in it, from the draft to the message being replied to, belongs to one conversation.
            <ChatPane
              key={peerKey(current.peer)}
              conversation={current}
              online={state.kind === 'online'}
              selfUin={selfUin}
              windowFocused={windowFocused}
              enterDirection={activeSelection.direction}
              initialDraft={drafts.get(peerKey(current.peer))}
              pendingDropSeq={pendingDropSeq}
              takePendingDrop={takePendingDrop}
              onDraftChange={setDraft}
              onOpenChat={openChat}
              onSendMessage={promotePeer}
            />
          ) : (
            <section className="flex flex-1 flex-col">
              {/* Keep the top strip draggable while leaving the body open to pointer events so the eyes can track it. */}
              <div className="app-drag h-14 shrink-0" />
              <div className="flex flex-1 flex-col items-center justify-center gap-4 pb-14 text-muted">
                <AppLogo size="lg" trackPointer className="shadow-sm" />
                <p className="text-sm">选择一个会话</p>
              </div>
            </section>
          )}
        </div>
      )}
      {mountedKeepAliveNavViews.map((entry) => {
        const id = navViewTabId(entry);
        const isActive = id === activeKeepAliveTabId;
        return (
          <div
            key={id}
            hidden={!isActive}
            inert={!isActive}
            className={isActive ? `flex min-w-0 flex-1 ${mainPaneMotion}` : 'hidden'}
          >
            {renderNavViewMain(entry)}
          </div>
        );
      })}
      <LogoutDialog isOpen={logoutOpen} onClose={() => setLogoutOpen(false)} />
      <UpdateDialog isOpen={updateDialogOpen} onClose={() => setUpdateDialogOpen(false)} autoCheck />
      <CommandPalette isOpen={commandPaletteOpen} onClose={() => setCommandPaletteOpen(false)} />
    </div>
  );
}
