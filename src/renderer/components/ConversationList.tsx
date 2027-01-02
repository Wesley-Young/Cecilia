import {
  type Conversation,
  friendName,
  type GroupMsgMask,
  groupMsgMasks,
  groupName,
  isFoldedInAssistant,
  isFoldedInShielded,
} from '@acidify/cecilia-core/model/contact';
import { chordOf } from '@acidify/cecilia-core/model/keybinding';
import { isSendableDatalinePeer, type Peer, peerKey, samePeer } from '@acidify/cecilia-core/model/peer';
import { Avatar, Button, Chip, Dropdown, SearchField, Separator, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bell, Check, CheckCheck, ChevronLeft, Inbox, MessageSquareOff, Pin, PinOff, UserX } from 'lucide-react';
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type PointerEvent,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { VList, type VListHandle } from 'virtua';

import { ContextMenu, ContextMenuItem, ContextSubmenu, type MenuPosition } from '@/components/ContextMenu';
import { ExtensionSlot } from '@/components/ExtensionSlot';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import Flash from '@/components/Flash';
import { MailRow, type MailSummary } from '@/components/MailPane';
import PeerAvatar from '@/components/PeerAvatar';
import { useIncreaseCount } from '@/components/useIncreaseCount';
import { isFriendListReady } from '@/lib/contacts';
import { hasComposerDropHandlers, useMenuItems } from '@/lib/extensions/registry';
import { listTime } from '@/lib/format';
import { carriesDraggedImage, carriesDroppableFiles, type DroppedPayload, readDroppedFiles } from '@/lib/image-drop';
import { useKeybindings } from '@/lib/keybindings';
import { useReducedMotion } from '@/lib/media';
import { friendRemarksByUin } from '@/lib/members';
import { setAssistantPinned, useAssistantPinned, useShowFriendRemarkInGroup } from '@/lib/preferences';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

/** Wait briefly for quiet bursts to settle before reordering the sidebar. */
const reorderDebounce = 400;
/** Guarantee periodic reordering even when active groups stream messages nonstop. */
const reorderMaxWait = 1800;
/** Brief grace period after the pointer leaves so brushing the edge does not reorder the list. */
const leaveGrace = 150;
/** Ignore tiny scroll offsets from trackpad bounce at the top of the list. */
const topThreshold = 4;
/** How long a user-sent message waits for its conversation row to arrive before dropping priority. */
const promoteTimeout = 3000;
/** How long a located unread conversation flashes, in ms; the length of `animate-flash`. */
const highlightDuration = 1500;
/** Synthetic row key for the folded group assistant entry; never collides with `peerKey` (`friend:` / `group:`). */
const assistantEntryKey = 'assistant';
/** Synthetic row key for the folded shielded-groups entry; permanently pinned to the bottom of the main list. */
const shieldedEntryKey = 'shielded';

/** Estimated row height (button + 2px vertical gap) so `VList` scrolls to off-screen indices accurately. */
const rowHeightHint = 64;

/** Search result buckets in priority order; lower sorts first so active conversations always outrank unstarted contacts. */
const SearchTier = {
  Main: 0,
  Assistant: 1,
  Shielded: 2,
  Contact: 3,
} as const;

type FolderKind = 'assistant' | 'shielded';

function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

function mentionPrefix(conversation: Pick<Conversation, 'atMeSeq' | 'replyMeSeq' | 'atAllSeq'>) {
  if (conversation.atMeSeq > 0 || conversation.replyMeSeq > 0) {
    return conversation.atMeSeq >= conversation.replyMeSeq ? '[有人@我]' : '[有人回复我]';
  }
  if (conversation.atAllSeq > 0) return '[@全体成员]';
  return undefined;
}

/** Replaces an incoming group preview's sender prefix with the user's friend remark when enabled and no card is set. */
function formatConversationSummary(conversation: Conversation, friendRemarks?: ReadonlyMap<number, string>) {
  const sender = conversation.summarySender;
  if (!sender || sender.hasCard || conversation.peer.scene !== 'group' || !friendRemarks) return conversation.summary;
  const remark = friendRemarks.get(sender.uin);
  if (!remark) return conversation.summary;
  const prefix = `${sender.name}: `;
  if (!conversation.summary.startsWith(prefix)) return conversation.summary;
  return `${remark}: ${conversation.summary.slice(prefix.length)}`;
}

interface AssistantSummary {
  count: number;
  time: number;
  unreadGroups: number;
  featured: Conversation;
  draft: { conversation: Conversation; text: string } | undefined;
}

interface ShieldedSummary {
  count: number;
  draft: { conversation: Conversation; text: string } | undefined;
}

type ListEntry =
  | { kind: 'mail'; key: 'mail'; summary: MailSummary }
  | { kind: 'conversation'; key: string; conversation: Conversation }
  | { kind: 'assistant'; key: typeof assistantEntryKey; summary: AssistantSummary }
  | { kind: 'shielded'; key: typeof shieldedEntryKey; summary: ShieldedSummary }
  /** A friend or group without a conversation yet; offered only while searching the main list. */
  | { kind: 'contact'; key: string; peer: Peer; name: string; names: readonly string[] };

export interface PromotedPeer {
  key: string;
  seq: number;
}

export interface ConversationListHandle {
  /** Scrolls to and flashes the next unmuted unread conversation, or scrolls to the top when none are unread. */
  locateUnread: () => void;
  /** Opens the conversation after (`1`) or before (`-1`) the selected one in the list on screen, wrapping around. */
  selectAdjacent: (offset: 1 | -1) => void;
  /** Opens the next unmuted unread conversation of the main list after the selected one, if there is one. */
  selectNextUnread: () => void;
}

const groupMsgMaskLabels = {
  notify: '接收并提醒',
  receive: '接收不提醒',
  assistant: '收进群助手',
  shield: '屏蔽消息',
} satisfies Record<GroupMsgMask, string>;

/** The mask a group conversation's flags stand for. */
function msgMaskOf(conversation: Conversation): GroupMsgMask {
  if (conversation.shielded) return 'shield';
  if (conversation.assistant) return 'assistant';
  return conversation.muted ? 'receive' : 'notify';
}

interface Props {
  ref?: Ref<ConversationListHandle>;
  conversations: Conversation[];
  online: boolean;
  selfUin?: number | null;
  selected: Peer | undefined;
  mail: MailSummary | undefined;
  mailActive: boolean;
  onMail: () => void;
  /** Unsent draft previews keyed by `peerKey(peer)`. */
  draftPreviews?: ReadonlyMap<string, string>;
  /** Set when this window sends a message, so that conversation moves to the top right away. */
  promoted?: PromotedPeer;
  onSelect: (peer: Peer) => void;
  onDropFiles: (peer: Peer, payload: DroppedPayload) => void;
  /** Entering or leaving a folder subpage, which closes the open conversation like NTQQ. */
  onFolderNavigate: () => void;
}

const ConversationRow = memo(function ConversationRow({
  conversation,
  summaryText,
  online,
  readOnly,
  active,
  dropping,
  highlighted,
  highlightSeq,
  draft,
  onSelect,
  onDragOver,
  onDragLeave,
  onDrop,
  onTogglePin,
  onSetMsgMask,
}: {
  conversation: Conversation;
  summaryText: string;
  online: boolean;
  readOnly: boolean;
  active: boolean;
  dropping: boolean;
  highlighted: boolean;
  highlightSeq: number;
  draft: string | undefined;
  onSelect: (peer: Peer) => void;
  onDragOver: (key: string, event: DragEvent<HTMLButtonElement>, disabled?: boolean, isDataline?: boolean) => void;
  onDragLeave: (key: string, event: DragEvent<HTMLButtonElement>) => void;
  onDrop: (peer: Peer, event: DragEvent<HTMLButtonElement>, disabled?: boolean) => void;
  onTogglePin: (peer: Peer, pinned: boolean) => void;
  onSetMsgMask: (group: number, msgMask: GroupMsgMask) => void;
}) {
  const key = peerKey(conversation.peer);
  const mention = mentionPrefix(conversation);
  const unreadIncreases = useIncreaseCount(conversation.unread);
  const msgMask = conversation.peer.scene === 'group' ? msgMaskOf(conversation) : undefined;
  const isDataline = conversation.peer.scene === 'dataline';
  const dropDisabled = readOnly || (isDataline && !isSendableDatalinePeer(conversation.peer));
  const canTogglePin = !readOnly || conversation.pinned;
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const extMenuItems = useMenuItems('menu.conversation', menuAt ? { conversation, online } : undefined);
  const hasMenu = canTogglePin || Boolean(msgMask) || extMenuItems.length > 0;
  useEffect(() => {
    if (menuAt && !hasMenu) setMenuAt(undefined);
  }, [hasMenu, menuAt]);
  const onContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };
  return (
    <div role="listitem" data-peer={key} className="px-3 pb-0.5">
      <div className="relative isolate">
        {highlighted && !active && <Flash key={highlightSeq} className="inset-y-0 rounded-xl" />}
        <button
          type="button"
          onClick={() => onSelect(conversation.peer)}
          onContextMenu={onContextMenu}
          onDragOver={(event) => onDragOver(key, event, dropDisabled, isDataline)}
          onDragLeave={(event) => onDragLeave(key, event)}
          onDrop={(event) => onDrop(conversation.peer, event, dropDisabled)}
          className={`relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
            active
              ? dropping
                ? 'bg-accent text-accent-foreground ring-2 ring-accent-foreground/75 ring-inset'
                : 'bg-accent text-accent-foreground'
              : dropping
                ? 'bg-accent-soft ring-2 ring-accent ring-inset'
                : 'hover:bg-default-hover'
          }`}
        >
          {highlighted && active && (
            <span
              key={highlightSeq}
              aria-hidden
              className="pointer-events-none absolute inset-0 animate-flash rounded-xl bg-accent-foreground/25"
            />
          )}
          <PeerAvatar peer={conversation.peer} name={conversation.name} onAccent={active} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="truncate font-item text-sm">{conversation.name}</span>
              <ExtensionSlot name="conversation.item.badges" props={{ conversation, active }} />
              {readOnly && (
                <UserX className={`size-3 shrink-0 ${active ? 'opacity-80' : 'text-muted'}`} aria-label="已不是好友" />
              )}
              {conversation.pinned && (
                <Pin className={`size-3 shrink-0 ${active ? 'opacity-80' : 'text-muted'}`} aria-label="已置顶" />
              )}
              <span className={`ml-auto shrink-0 text-xs ${active ? 'opacity-80' : 'text-muted'}`}>
                {listTime(conversation.time)}
              </span>
            </div>
            <div className="flex h-5 items-center gap-2">
              <span className={`truncate text-xs ${active ? 'opacity-80' : 'text-muted'}`}>
                {draft ? (
                  <>
                    <span className="text-danger">[草稿]</span> {draft}
                  </>
                ) : mention ? (
                  <>
                    <span className={active ? 'font-medium text-accent-foreground' : 'text-danger'}>{mention}</span>{' '}
                    {summaryText}
                  </>
                ) : (
                  summaryText || '\u00a0'
                )}
              </span>
              {conversation.unread > 0 && (
                <span
                  key={unreadIncreases}
                  className={`ml-auto min-w-5 ${unreadIncreases > 0 ? 'motion-safe:animate-pop' : ''} shrink-0 rounded-full px-1.5 text-center font-medium text-[11px] leading-5 tabular-nums ${
                    active
                      ? conversation.muted
                        ? 'bg-accent-foreground/20 text-accent-foreground'
                        : 'bg-accent-foreground text-accent'
                      : conversation.muted
                        ? 'bg-muted/30 text-unread-muted-foreground dark:bg-muted/20'
                        : 'bg-accent text-accent-foreground'
                  }`}
                >
                  {conversation.unread > 99 ? '99+' : conversation.unread}
                </span>
              )}
            </div>
          </div>
        </button>
        {menuAt && hasMenu && (
          <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
            <Dropdown.Menu
              aria-label="会话操作"
              autoFocus="first"
              className="gap-0.5"
              onAction={(action) => {
                setMenuAt(undefined);
                if (action === 'toggle-pin') onTogglePin(conversation.peer, !conversation.pinned);
                extMenuItems.find((item) => item.key === action)?.run();
              }}
            >
              {canTogglePin && (
                <ContextMenuItem
                  id="toggle-pin"
                  icon={conversation.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                  label={conversation.pinned ? '取消置顶' : '置顶会话'}
                />
              )}
              {msgMask && (
                <ContextSubmenu id="msg-mask" icon={<Bell className="size-3.5" />} label="消息提醒">
                  <Dropdown.Menu
                    aria-label="选择消息提醒方式"
                    className="gap-0.5"
                    onAction={(key) => {
                      setMenuAt(undefined);
                      if (key !== msgMask) onSetMsgMask(conversation.peer.uin, key as GroupMsgMask);
                    }}
                  >
                    {groupMsgMasks.map((mask) => (
                      <ContextMenuItem
                        key={mask}
                        id={mask}
                        icon={mask === msgMask ? <Check className="size-3.5" /> : <span className="size-3.5" />}
                        label={groupMsgMaskLabels[mask]}
                      />
                    ))}
                  </Dropdown.Menu>
                </ContextSubmenu>
              )}
              {(canTogglePin || Boolean(msgMask)) && extMenuItems.length > 0 && <Separator />}
              {extMenuItems.map((item) => (
                <ContextMenuItem
                  key={item.key}
                  id={item.key}
                  variant={item.variant === 'danger' ? 'danger' : 'default'}
                  icon={item.icon ?? <span className="size-3.5" />}
                  label={item.label}
                />
              ))}
            </Dropdown.Menu>
          </ContextMenu>
        )}
      </div>
    </div>
  );
});

const AssistantRow = memo(function AssistantRow({
  summary,
  featuredSummary,
  onOpen,
  onMarkAllRead,
}: {
  summary: AssistantSummary;
  featuredSummary: string;
  onOpen: () => void;
  onMarkAllRead: () => void;
}) {
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const pinned = useAssistantPinned();
  const mention = mentionPrefix(summary.featured);
  const preview = featuredSummary ? `${summary.featured.name}: ${featuredSummary}` : summary.featured.name;

  const onContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  return (
    <div role="listitem" data-peer={assistantEntryKey} className="px-3 pb-0.5">
      <div className="relative isolate">
        <button
          type="button"
          onClick={onOpen}
          onContextMenu={onContextMenu}
          className="relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar"
        >
          <Avatar size="md" color="accent" variant="soft" className="shrink-0">
            <Avatar.Fallback>
              <Inbox className="size-5" aria-hidden="true" />
            </Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-item text-sm">群助手</span>
              {summary.unreadGroups > 0 && (
                <Chip size="sm" variant="soft" color="accent" className="h-5 shrink-0 px-1.5 text-[11px] tabular-nums">
                  {summary.unreadGroups} 个未读
                </Chip>
              )}
              {pinned && <Pin className="size-3 shrink-0 text-muted" aria-label="已置顶" />}
              <span className="ml-auto shrink-0 text-muted text-xs">{listTime(summary.time)}</span>
            </div>
            <div className="flex h-5 items-center gap-2">
              <span className="truncate text-muted text-xs">
                {summary.draft ? (
                  <>
                    <span className="text-danger">[草稿]</span> {summary.draft.conversation.name}: {summary.draft.text}
                  </>
                ) : mention ? (
                  <>
                    <span className="text-danger">{mention}</span> {preview}
                  </>
                ) : (
                  preview || '\u00a0'
                )}
              </span>
            </div>
          </div>
        </button>
        {menuAt && (
          <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
            <Dropdown.Menu
              aria-label="群助手操作"
              autoFocus="first"
              className="gap-0.5"
              onAction={(key) => {
                setMenuAt(undefined);
                if (key === 'toggle-pin') setAssistantPinned(!pinned);
                else if (key === 'mark-all-read') onMarkAllRead();
              }}
            >
              <ContextMenuItem
                id="toggle-pin"
                icon={pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                label={pinned ? '取消置顶' : '置顶群助手'}
              />
              {summary.unreadGroups > 0 && (
                <ContextMenuItem id="mark-all-read" icon={<CheckCheck className="size-3.5" />} label="全部标为已读" />
              )}
            </Dropdown.Menu>
          </ContextMenu>
        )}
      </div>
    </div>
  );
});

const ShieldedRow = memo(function ShieldedRow({ summary, onOpen }: { summary: ShieldedSummary; onOpen: () => void }) {
  return (
    <div role="listitem" data-peer={shieldedEntryKey} className="px-3 pb-0.5">
      <div className="relative isolate">
        <button
          type="button"
          onClick={onOpen}
          className="relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar"
        >
          <Avatar size="md" color="default" variant="soft" className="shrink-0">
            <Avatar.Fallback>
              <MessageSquareOff className="size-5 text-muted" aria-hidden="true" />
            </Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-item text-sm">已屏蔽的群</span>
            </div>
            <div className="flex h-5 items-center gap-2">
              <span className="truncate text-muted text-xs">
                {summary.draft ? (
                  <>
                    <span className="text-danger">[草稿]</span> {summary.draft.conversation.name}: {summary.draft.text}
                  </>
                ) : (
                  <>
                    <span className="tabular-nums">{summary.count}</span> 个群聊
                  </>
                )}
              </span>
            </div>
          </div>
        </button>
      </div>
    </div>
  );
});

/** A friend or group found by searching that has no conversation yet; its number stands where a summary would be. */
const ContactRow = memo(function ContactRow({
  peer,
  name,
  active,
  dropping,
  onSelect,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  peer: Peer;
  name: string;
  active: boolean;
  dropping: boolean;
  onSelect: (peer: Peer) => void;
  onDragOver: (key: string, event: DragEvent<HTMLButtonElement>) => void;
  onDragLeave: (key: string, event: DragEvent<HTMLButtonElement>) => void;
  onDrop: (peer: Peer, event: DragEvent<HTMLButtonElement>) => void;
}) {
  const key = peerKey(peer);
  return (
    <div role="listitem" data-peer={key} className="px-3 pb-0.5">
      <button
        type="button"
        onClick={() => onSelect(peer)}
        onDragOver={(event) => onDragOver(key, event)}
        onDragLeave={(event) => onDragLeave(key, event)}
        onDrop={(event) => onDrop(peer, event)}
        className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
          active
            ? dropping
              ? 'bg-accent text-accent-foreground ring-2 ring-accent-foreground/75 ring-inset'
              : 'bg-accent text-accent-foreground'
            : dropping
              ? 'bg-accent-soft ring-2 ring-accent ring-inset'
              : 'hover:bg-default-hover'
        }`}
      >
        <PeerAvatar peer={peer} name={name} onAccent={active} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-item text-sm">{name}</span>
          <span className={`h-5 truncate font-mono text-xs leading-5 ${active ? 'opacity-80' : 'text-muted'}`}>
            {peer.uin}
          </span>
        </div>
      </button>
    </div>
  );
});

export default function ConversationList({
  ref,
  conversations,
  online,
  selfUin,
  selected,
  mail,
  mailActive,
  onMail,
  draftPreviews,
  promoted,
  onSelect,
  onDropFiles,
  onFolderNavigate,
}: Props) {
  const selectedKey = mailActive && mail ? 'mail' : selected ? peerKey(selected) : undefined;
  const [activeFolder, setActiveFolder] = useState<FolderKind>();
  const prevViewingFolderRef = useRef<FolderKind>(undefined);
  const folderMotionRef = useRef<'enter' | 'back'>(undefined);
  const [query, setQuery] = useState('');
  const assistantPinned = useAssistantPinned();

  const {
    mainConversations,
    assistantConversations,
    shieldedConversations,
    assistantKeys,
    shieldedKeys,
    conversationByKey,
  } = useMemo(() => {
    const main: Conversation[] = [];
    const assistant: Conversation[] = [];
    const shielded: Conversation[] = [];
    const assistantSet = new Set<string>();
    const shieldedSet = new Set<string>();
    const map = new Map<string, Conversation>();
    for (const conversation of conversations) {
      const key = peerKey(conversation.peer);
      map.set(key, conversation);
      if (isFoldedInAssistant(conversation)) {
        assistant.push(conversation);
        assistantSet.add(key);
      } else if (isFoldedInShielded(conversation)) {
        shielded.push(conversation);
        shieldedSet.add(key);
      } else {
        main.push(conversation);
      }
    }
    return {
      mainConversations: main,
      assistantConversations: assistant,
      shieldedConversations: shielded,
      assistantKeys: assistantSet,
      shieldedKeys: shieldedSet,
      conversationByKey: map,
    };
  }, [conversations]);

  const viewingFolder: FolderKind | undefined =
    activeFolder === 'assistant' && assistantConversations.length > 0
      ? 'assistant'
      : activeFolder === 'shielded' && shieldedConversations.length > 0
        ? 'shielded'
        : undefined;
  if (prevViewingFolderRef.current !== viewingFolder) {
    folderMotionRef.current = viewingFolder !== undefined ? 'enter' : 'back';
    prevViewingFolderRef.current = viewingFolder;
  }
  const folderMotion =
    folderMotionRef.current === 'enter'
      ? 'motion-safe:animate-slide-in-right'
      : folderMotionRef.current === 'back'
        ? 'motion-safe:animate-slide-in-left'
        : '';

  useEffect(() => {
    if (activeFolder !== undefined && viewingFolder === undefined) {
      setActiveFolder(undefined);
      setQuery('');
    }
  }, [activeFolder, viewingFolder]);

  const selectedAssistantDraftKey =
    selectedKey && assistantKeys.has(selectedKey) && draftPreviews?.has(selectedKey) ? selectedKey : undefined;
  const selectedShieldedDraftKey =
    selectedKey && shieldedKeys.has(selectedKey) && draftPreviews?.has(selectedKey) ? selectedKey : undefined;

  const assistantSummary = useMemo<AssistantSummary | undefined>(() => {
    const first = assistantConversations[0];
    if (!first) return undefined;
    let newest = first;
    let unreadGroups = 0;
    let newestAtMe: Conversation | undefined;
    let newestAtAll: Conversation | undefined;
    let newestUnread: Conversation | undefined;
    let draft: { conversation: Conversation; text: string } | undefined;
    const newer = (candidate: Conversation, current: Conversation | undefined) =>
      current === undefined || candidate.time > current.time;
    for (const conversation of assistantConversations) {
      if (conversation.time > newest.time) newest = conversation;
      if ((conversation.atMeSeq > 0 || conversation.replyMeSeq > 0) && newer(conversation, newestAtMe)) {
        newestAtMe = conversation;
      }
      if (conversation.atAllSeq > 0 && newer(conversation, newestAtAll)) newestAtAll = conversation;
      if (conversation.unread > 0) {
        unreadGroups += 1;
        if (newer(conversation, newestUnread)) newestUnread = conversation;
      }
      if (draftPreviews && newer(conversation, draft?.conversation)) {
        const key = peerKey(conversation.peer);
        if (key !== selectedAssistantDraftKey) {
          const text = draftPreviews.get(key);
          if (text) draft = { conversation, text };
        }
      }
    }
    return {
      count: assistantConversations.length,
      time: newest.time,
      unreadGroups,
      featured: newestAtMe ?? newestAtAll ?? newestUnread ?? newest,
      draft,
    };
  }, [assistantConversations, draftPreviews, selectedAssistantDraftKey]);

  const shieldedSummary = useMemo<ShieldedSummary | undefined>(() => {
    if (shieldedConversations.length === 0) return undefined;
    let draft: { conversation: Conversation; text: string } | undefined;
    if (draftPreviews) {
      for (const conversation of shieldedConversations) {
        if (draft !== undefined && conversation.time <= draft.conversation.time) continue;
        const key = peerKey(conversation.peer);
        if (key === selectedShieldedDraftKey) continue;
        const text = draftPreviews.get(key);
        if (text) draft = { conversation, text };
      }
    }
    return { count: shieldedConversations.length, draft };
  }, [shieldedConversations, draftPreviews, selectedShieldedDraftKey]);

  const mainEntries = useMemo(() => {
    const entries: ListEntry[] = [];
    let insertedAssistant = !assistantSummary;
    for (const conversation of mainConversations) {
      // A pinned assistant sorts by time among the pinned conversations, ahead of every unpinned one.
      if (
        !insertedAssistant &&
        assistantSummary &&
        (assistantPinned
          ? !conversation.pinned || assistantSummary.time >= conversation.time
          : !conversation.pinned && assistantSummary.time >= conversation.time)
      ) {
        entries.push({ kind: 'assistant', key: assistantEntryKey, summary: assistantSummary });
        insertedAssistant = true;
      }
      entries.push({ kind: 'conversation', key: peerKey(conversation.peer), conversation });
    }
    if (!insertedAssistant && assistantSummary) {
      entries.push({ kind: 'assistant', key: assistantEntryKey, summary: assistantSummary });
    }
    if (mail) {
      const time = mail.time || Number.POSITIVE_INFINITY;
      const index = entries.findIndex((entry) =>
        entry.kind === 'conversation'
          ? !entry.conversation.pinned && time >= entry.conversation.time
          : entry.kind === 'assistant' && !assistantPinned && time >= entry.summary.time,
      );
      entries.splice(index < 0 ? entries.length : index, 0, { kind: 'mail', key: 'mail', summary: mail });
    }
    if (shieldedSummary) {
      entries.push({ kind: 'shielded', key: shieldedEntryKey, summary: shieldedSummary });
    }
    return entries;
  }, [mainConversations, assistantSummary, shieldedSummary, assistantPinned, mail]);

  const assistantEntries = useMemo<ListEntry[]>(
    () =>
      assistantConversations.map((conversation) => ({
        kind: 'conversation',
        key: peerKey(conversation.peer),
        conversation,
      })),
    [assistantConversations],
  );

  const shieldedEntries = useMemo<ListEntry[]>(
    () =>
      shieldedConversations.map((conversation) => ({
        kind: 'conversation',
        key: peerKey(conversation.peer),
        conversation,
      })),
    [shieldedConversations],
  );

  const activeEntries =
    viewingFolder === 'assistant' ? assistantEntries : viewingFolder === 'shielded' ? shieldedEntries : mainEntries;
  const { entryByKey, latestKeys } = useMemo(() => {
    const map = new Map<string, ListEntry>();
    const keys: string[] = [];
    for (const entry of activeEntries) {
      map.set(entry.key, entry);
      keys.push(entry.key);
    }
    return { entryByKey: map, latestKeys: keys };
  }, [activeEntries]);

  const friends = useQuery({ ...core.contacts.friends.queryOptions(), enabled: online });
  const showFriendRemarkInGroup = useShowFriendRemarkInGroup();
  const friendRemarks = useMemo(
    () => (showFriendRemarkInGroup ? friendRemarksByUin(friends.data) : undefined),
    [showFriendRemarkInGroup, friends.data],
  );
  const friendsReady = isFriendListReady(online, friends.data, friends.isFetching);
  const friendsByUin = useMemo(
    () => new Map((friends.data ?? []).map((friend) => [friend.uin, friend])),
    [friends.data],
  );
  const groups = useQuery({ ...core.contacts.groups.queryOptions(), enabled: online });
  const groupsByUin = useMemo(() => new Map((groups.data ?? []).map((group) => [group.uin, group])), [groups.data]);
  const openExternalLink = useExternalLink();
  const markAssistantRead = useMutation(
    core.conversations.markAssistantRead.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const syncMail = useMutation(
    core.mail.sync.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const markMailRead = useMutation(
    core.mail.markRead.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const setPinned = useMutation(
    core.conversations.setPinned.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const setGroupMsgMask = useMutation(
    core.contacts.setGroupMsgMask.mutationOptions({
      onSuccess: (_, { msgMask }) => toast(`已设为${groupMsgMaskLabels[msgMask]}`),
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const { mutate: mutateAssistantRead } = markAssistantRead;
  const { mutate: mutateSyncMail } = syncMail;
  const { mutate: mutateMailRead } = markMailRead;
  const { mutate: mutatePinned } = setPinned;
  const { mutate: mutateMsgMask } = setGroupMsgMask;
  const handleMarkAssistantRead = useCallback(() => mutateAssistantRead(), [mutateAssistantRead]);
  const handleSyncMail = useCallback(() => mutateSyncMail(), [mutateSyncMail]);
  const handleMarkMailRead = useCallback(() => mutateMailRead({}), [mutateMailRead]);
  const handleOpenMailInbox = useCallback(() => openExternalLink?.('https://mail.qq.com/'), [openExternalLink]);
  const togglePin = useCallback((peer: Peer, pinned: boolean) => mutatePinned({ peer, pinned }), [mutatePinned]);
  const changeMsgMask = useCallback(
    (group: number, msgMask: GroupMsgMask) => mutateMsgMask({ group, msgMask }),
    [mutateMsgMask],
  );

  const listRef = useRef<VListHandle>(null);
  const pendingScroll = useRef(selectedKey);
  const pendingLocate = useRef<string>(undefined);
  const lastLocated = useRef<string>(undefined);
  const [highlight, setHighlight] = useState<{ key: string; seq: number }>();
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reducedMotion = useReducedMotion();

  const [orderState, setOrderState] = useState<{ folder: FolderKind | undefined; keys: string[] }>(() => ({
    folder: viewingFolder,
    keys: latestKeys,
  }));
  const latestRef = useRef(latestKeys);
  const viewingFolderRef = useRef(viewingFolder);
  const orderRef = useRef(orderState);
  const prevByKey = useRef(conversationByKey);
  const prevMailTime = useRef(mail?.time ?? 0);
  const prevAssistantPinned = useRef(assistantPinned);
  const pendingPromote = useRef<{ key: string; expiresAt: number }>(undefined);
  const hovered = useRef(false);
  const dragging = useRef(false);
  const scrolled = useRef(false);
  const [droppingKey, setDroppingKey] = useState<string>();
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const cancelReorder = useCallback(() => {
    clearTimeout(debounceTimer.current);
    clearTimeout(maxWaitTimer.current);
    debounceTimer.current = undefined;
    maxWaitTimer.current = undefined;
  }, []);

  const commitOrder = useCallback(() => {
    cancelReorder();
    const next = { folder: viewingFolderRef.current, keys: latestRef.current };
    if (orderRef.current.folder !== next.folder || !sameOrder(orderRef.current.keys, next.keys)) {
      orderRef.current = next;
      setOrderState(next);
    }
  }, [cancelReorder]);

  const endDrag = useCallback(() => {
    setDroppingKey(undefined);
    if (!dragging.current) return;
    dragging.current = false;
    if (!hovered.current && !scrolled.current) commitOrder();
  }, [commitOrder]);

  useEffect(() => {
    if (!online) setDroppingKey(undefined);
  }, [online]);

  useEffect(() => {
    if (!promoted) return;
    pendingPromote.current = { key: promoted.key, expiresAt: Date.now() + promoteTimeout };
  }, [promoted]);

  useEffect(() => {
    const onBlur = () => {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = undefined;
      endDrag();
      if (!hovered.current) return;
      hovered.current = false;
      if (!scrolled.current) commitOrder();
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('dragend', endDrag);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('dragend', endDrag);
      cancelReorder();
      clearTimeout(leaveTimer.current);
      clearTimeout(highlightTimer.current);
    };
  }, [cancelReorder, commitOrder, endDrag]);

  // Keep summaries and unread badges fresh in place while deferring row reordering during message bursts and
  // pointer/scroll interaction.
  useEffect(() => {
    latestRef.current = latestKeys;
    viewingFolderRef.current = viewingFolder;
    const prev = prevByKey.current;
    prevByKey.current = conversationByKey;
    const nextMailTime = mail?.time ?? 0;
    const mailMoved = nextMailTime > prevMailTime.current;
    prevMailTime.current = nextMailTime;
    const assistantRepinned = prevAssistantPinned.current !== assistantPinned;
    prevAssistantPinned.current = assistantPinned;
    const current = orderRef.current.keys;
    const viewChanged = orderRef.current.folder !== viewingFolder;

    let promotedLanded = false;
    const target = pendingPromote.current;
    if (target) {
      if (Date.now() > target.expiresAt) {
        pendingPromote.current = undefined;
      } else {
        const nextRow = conversationByKey.get(target.key);
        const prevRow = prev.get(target.key);
        if (nextRow && (!prevRow || nextRow !== prevRow)) {
          pendingPromote.current = undefined;
          promotedLanded = true;
        }
      }
    }

    if (!viewChanged && sameOrder(current, latestKeys)) {
      cancelReorder();
      return;
    }

    const removed = current.some((key) => !entryByKey.has(key));
    const structureChanged = [...conversationByKey.entries()].some(([key, row]) => {
      const before = prev.get(key);
      return (
        before !== undefined &&
        (before.pinned !== row.pinned || before.assistant !== row.assistant || before.shielded !== row.shielded)
      );
    });
    const selectedEntryKey =
      selectedKey && viewingFolder === undefined
        ? assistantKeys.has(selectedKey)
          ? assistantEntryKey
          : shieldedKeys.has(selectedKey)
            ? shieldedEntryKey
            : selectedKey
        : selectedKey;
    const selectedAdded =
      selectedEntryKey !== undefined && entryByKey.has(selectedEntryKey) && !current.includes(selectedEntryKey);

    const urgentReorder = [...conversationByKey.entries()].some(([key, row]) => {
      const before = prev.get(key);
      if (
        row.atMeSeq > (before?.atMeSeq ?? 0) ||
        row.replyMeSeq > (before?.replyMeSeq ?? 0) ||
        row.atAllSeq > (before?.atAllSeq ?? 0)
      ) {
        return true;
      }
      if (row.peer.scene !== 'friend') return false;
      return before === undefined
        ? row.time > 0
        : row.time > before.time || row.unread > before.unread || row.summary !== before.summary;
    });

    if (
      viewChanged ||
      current.length === 0 ||
      latestKeys.length === 0 ||
      removed ||
      structureChanged ||
      (entryByKey.has('mail') && !current.includes('mail')) ||
      mailMoved ||
      assistantRepinned ||
      selectedAdded ||
      urgentReorder ||
      promotedLanded
    ) {
      commitOrder();
      return;
    }

    if (hovered.current || dragging.current || scrolled.current) {
      cancelReorder();
      return;
    }

    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(commitOrder, reorderDebounce);
    if (maxWaitTimer.current === undefined) {
      maxWaitTimer.current = setTimeout(commitOrder, reorderMaxWait);
    }
  }, [
    conversationByKey,
    entryByKey,
    latestKeys,
    selectedKey,
    viewingFolder,
    assistantKeys,
    shieldedKeys,
    assistantPinned,
    mail?.time,
    cancelReorder,
    commitOrder,
  ]);

  const onPointerActive = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    if (leaveTimer.current !== undefined) {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = undefined;
    }
    if (!hovered.current) {
      hovered.current = true;
      cancelReorder();
    }
  };

  const onPointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      leaveTimer.current = undefined;
      hovered.current = false;
      if (!dragging.current && !scrolled.current) commitOrder();
    }, leaveGrace);
  };

  const onScroll = useCallback(
    (offset: number) => {
      const next = offset > topThreshold;
      if (next === scrolled.current) return;
      scrolled.current = next;
      if (next) {
        cancelReorder();
      } else if (!hovered.current && !dragging.current) {
        commitOrder();
      }
    },
    [cancelReorder, commitOrder],
  );

  const onQueryChange = (next: string) => {
    setQuery(next);
    if (listRef.current && listRef.current.scrollOffset > 0) {
      listRef.current.scrollTo(0);
    }
  };

  const openFolder = useCallback(
    (folder: FolderKind) => {
      setActiveFolder(folder);
      setQuery('');
      scrolled.current = false;
      listRef.current?.scrollTo(0);
      onFolderNavigate();
    },
    [onFolderNavigate],
  );

  const openAssistant = useCallback(() => openFolder('assistant'), [openFolder]);
  const openShielded = useCallback(() => openFolder('shielded'), [openFolder]);

  const closeFolder = useCallback(() => {
    setActiveFolder(undefined);
    setQuery('');
    scrolled.current = false;
    listRef.current?.scrollTo(0);
    onFolderNavigate();
  }, [onFolderNavigate]);

  const bindings = useKeybindings();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const chord = chordOf(event);
    if (viewingFolder !== undefined && chord && bindings['nav.exitFolder'].includes(chord) && !query) {
      event.preventDefault();
      closeFolder();
    }
  };

  const items = useMemo(() => {
    const keys = orderState.folder === viewingFolder && orderState.keys.length > 0 ? orderState.keys : latestKeys;
    const displayed: ListEntry[] = [];
    for (const key of keys) {
      const entry = entryByKey.get(key);
      if (entry) displayed.push(entry);
    }
    return displayed.length === 0 && activeEntries.length > 0 ? activeEntries : displayed;
  }, [orderState, viewingFolder, latestKeys, entryByKey, activeEntries]);

  const searching = query.trim() !== '';
  // Friends and groups without a conversation yet, so that searching the main list can start one.
  const contactEntries = useMemo(() => {
    if (!searching || viewingFolder !== undefined) return [];
    const entries: ListEntry[] = [];
    const add = (peer: Peer, name: string, names: readonly string[]) => {
      const key = peerKey(peer);
      if (!conversationByKey.has(key)) entries.push({ kind: 'contact', key, peer, name, names });
    };
    for (const friend of friends.data ?? []) {
      add({ scene: 'friend', uin: friend.uin }, friendName(friend), [friend.remark, friend.nickname, friend.qid]);
    }
    for (const group of groups.data ?? []) {
      add({ scene: 'group', uin: group.uin }, groupName(group), [group.remark, group.name]);
    }
    return entries;
  }, [searching, viewingFolder, friends.data, groups.data, conversationByKey]);
  const searchPool = useMemo(() => {
    if (viewingFolder === 'assistant') return assistantEntries;
    if (viewingFolder === 'shielded') return shieldedEntries;
    return [...mainEntries, ...assistantEntries, ...shieldedEntries, ...contactEntries];
  }, [viewingFolder, mainEntries, assistantEntries, shieldedEntries, contactEntries]);
  const index = useMemo(() => {
    if (!searching) return undefined;
    return new SearchIndex(searchPool, (entry) => {
      if (entry.kind === 'mail') return { names: ['QQ 邮箱', 'QQ邮箱', '邮件'], tier: SearchTier.Main };
      if (entry.kind === 'assistant') return { names: ['群助手'], tier: SearchTier.Main };
      if (entry.kind === 'shielded') return { names: ['已屏蔽的群', '屏蔽'], tier: SearchTier.Main };
      if (entry.kind === 'contact') return { names: entry.names, number: entry.peer.uin, tier: SearchTier.Contact };
      const { conversation } = entry;
      const tier = isFoldedInAssistant(conversation)
        ? SearchTier.Assistant
        : isFoldedInShielded(conversation)
          ? SearchTier.Shielded
          : SearchTier.Main;
      if (conversation.peer.scene === 'group') {
        const group = groupsByUin.get(conversation.peer.uin);
        return {
          names: group ? [...new Set([conversation.name, group.remark, group.name])] : [conversation.name],
          number: conversation.peer.uin,
          tier,
        };
      }
      if (conversation.peer.scene === 'dataline') {
        return {
          names: [conversation.name],
          tier,
        };
      }
      const friend = friendsByUin.get(conversation.peer.uin);
      return {
        names: friend
          ? [...new Set([conversation.name, friend.remark, friend.nickname, friend.qid])]
          : [conversation.name],
        number: conversation.peer.uin,
        tier,
      };
    });
  }, [searching, searchPool, friendsByUin, groupsByUin]);

  const visible = useMemo(() => (index ? index.search(query) : items), [index, query, items]);
  const visibleIndexByKey = useMemo(() => new Map(visible.map((entry, idx) => [entry.key, idx] as const)), [visible]);
  const visibleIndexRef = useRef(visibleIndexByKey);
  visibleIndexRef.current = visibleIndexByKey;

  const openMail = useCallback(() => {
    const index = searching ? undefined : visibleIndexRef.current.get('mail');
    if (index === undefined) pendingScroll.current = 'mail';
    else listRef.current?.scrollToIndex(index, { align: 'nearest' });
    setQuery('');
    setActiveFolder(undefined);
    onMail();
  }, [onMail, searching]);

  const focusRow = useCallback(
    (key: string) => {
      const targetIndex = visibleIndexRef.current.get(key);
      if (targetIndex === undefined) return;
      listRef.current?.scrollToIndex(targetIndex, { align: 'center', smooth: !reducedMotion });
      setHighlight((prev) => ({ key, seq: (prev?.seq ?? 0) + 1 }));
      clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => setHighlight(undefined), highlightDuration);
    },
    [reducedMotion],
  );

  useEffect(() => {
    if (searching || !pendingScroll.current) return;
    const target = pendingScroll.current;
    const scrollKey =
      viewingFolder === undefined
        ? assistantKeys.has(target)
          ? assistantEntryKey
          : shieldedKeys.has(target)
            ? shieldedEntryKey
            : target
        : target;
    const targetIndex = visibleIndexByKey.get(scrollKey);
    if (targetIndex === undefined) return;
    pendingScroll.current = undefined;
    listRef.current?.scrollToIndex(targetIndex, { align: 'nearest' });
  }, [searching, viewingFolder, assistantKeys, shieldedKeys, visibleIndexByKey]);

  useEffect(() => {
    if (searching || viewingFolder !== undefined || !pendingLocate.current) return;
    const target = pendingLocate.current;
    if (target !== 'mail' && !conversationByKey.has(target)) {
      pendingLocate.current = undefined;
      return;
    }
    if (!visibleIndexByKey.has(target)) return;
    pendingLocate.current = undefined;
    focusRow(target);
  }, [searching, viewingFolder, conversationByKey, visibleIndexByKey, focusRow]);

  useImperativeHandle(ref, () => {
    /** Opens `conversation` and brings its row into view. */
    const open = (conversation: Conversation) => {
      const key = peerKey(conversation.peer);
      onSelect(conversation.peer);
      if (query) setQuery('');
      const index = searching ? undefined : visibleIndexRef.current.get(key);
      // Not on screen yet: the row shows once the search or the folder it was opened from is gone.
      if (index === undefined) pendingScroll.current = key;
      else listRef.current?.scrollToIndex(index, { align: 'nearest' });
    };
    return {
      selectAdjacent: (offset) => {
        const keys = items.flatMap((entry) =>
          entry.kind === 'conversation' || entry.kind === 'mail' ? [entry.key] : [],
        );
        const at = selectedKey === undefined ? -1 : keys.indexOf(selectedKey);
        // From a conversation that is not in this list, start at the end the key leads away from.
        const next = at === -1 ? (offset === 1 ? 0 : keys.length - 1) : (at + offset + keys.length) % keys.length;
        if (keys[next] === 'mail') return openMail();
        const target = conversationByKey.get(keys[next] ?? '');
        if (target) open(target);
      },
      selectNextUnread: () => {
        const listed = mainEntries.filter(
          (entry): entry is Extract<ListEntry, { kind: 'conversation' | 'mail' }> =>
            entry.kind === 'conversation' || entry.kind === 'mail',
        );
        const at = listed.findIndex((entry) => entry.key === selectedKey);
        const target = [...listed.slice(at + 1), ...listed.slice(0, at + 1)].find((entry) =>
          entry.kind === 'mail'
            ? entry.summary.unread > 0 && entry.key !== selectedKey
            : !entry.conversation.muted && entry.conversation.unread > 0 && entry.key !== selectedKey,
        );
        if (!target) {
          toast('没有未读会话');
          return;
        }
        if (viewingFolder !== undefined) setActiveFolder(undefined);
        if (target.kind === 'mail') return openMail();
        open(target.conversation);
      },
      locateUnread: () => {
        const inFolder = viewingFolder !== undefined;
        const displayedKeys =
          !inFolder && orderRef.current.folder === undefined && orderRef.current.keys.length > 0
            ? orderRef.current.keys
            : mainEntries.map((entry) => entry.key);
        const displayedSet = new Set(displayedKeys);
        const hasMissingUnread =
          mainConversations.some(
            (conversation) =>
              !conversation.muted && conversation.unread > 0 && !displayedSet.has(peerKey(conversation.peer)),
          ) ||
          (mail !== undefined && mail.unread > 0 && !displayedSet.has('mail'));
        if (!inFolder && hasMissingUnread) commitOrder();

        const sourceEntries = inFolder || hasMissingUnread ? activeEntries : items;
        const unreadKeys = sourceEntries.flatMap((entry) => {
          if (entry.kind === 'mail') return entry.summary.unread > 0 ? [entry.key] : [];
          if (entry.kind === 'conversation' && !entry.conversation.muted && entry.conversation.unread > 0) {
            return [entry.key];
          }
          return [];
        });

        if (unreadKeys.length === 0) {
          lastLocated.current = undefined;
          if (inFolder) {
            setActiveFolder(undefined);
            onFolderNavigate();
          }
          if (query) setQuery('');
          if (reducedMotion) listRef.current?.scrollTo(0);
          else listRef.current?.scrollToIndex(0, { align: 'start', smooth: true });
          return;
        }

        const lastIndex = lastLocated.current ? unreadKeys.indexOf(lastLocated.current) : -1;
        const target = unreadKeys[(lastIndex + 1) % unreadKeys.length];
        if (!target) return;
        lastLocated.current = target;

        if (inFolder || searching || hasMissingUnread) {
          pendingLocate.current = target;
          if (inFolder) setActiveFolder(undefined);
          if (query) setQuery('');
        } else {
          focusRow(target);
        }
      },
    };
  }, [
    activeEntries,
    mainConversations,
    mainEntries,
    items,
    viewingFolder,
    query,
    searching,
    reducedMotion,
    commitOrder,
    focusRow,
    selectedKey,
    conversationByKey,
    onSelect,
    mail,
    openMail,
    onFolderNavigate,
  ]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const selectConversation = useCallback(
    (peer: Peer) => {
      clearTimeout(highlightTimer.current);
      setHighlight(undefined);
      onSelect(peer);
      if (queryRef.current.trim() !== '') pendingScroll.current = peerKey(peer);
      if (queryRef.current) setQuery('');
    },
    [onSelect],
  );
  // Has no row to scroll back to once the search clears.
  const selectContact = useCallback(
    (peer: Peer) => {
      onSelect(peer);
      setQuery('');
    },
    [onSelect],
  );
  const onRowDragOver = useCallback(
    (key: string, event: DragEvent<HTMLButtonElement>, disabled = false, isDataline = false) => {
      if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
      if (!carriesDroppableFiles(event.dataTransfer)) return;
      event.preventDefault();
      const droppable = online && !disabled && !(isDataline && carriesDraggedImage(event.dataTransfer));
      event.dataTransfer.dropEffect = droppable ? 'copy' : 'none';
      if (!dragging.current) {
        dragging.current = true;
        cancelReorder();
      }
      if (droppable) setDroppingKey((current) => (current === key ? current : key));
    },
    [cancelReorder, online],
  );
  const onRowDragLeave = useCallback((key: string, event: DragEvent<HTMLButtonElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDroppingKey((current) => (current === key ? undefined : current));
  }, []);
  const handleDropFiles = useCallback(
    (peer: Peer, event: DragEvent<HTMLButtonElement>, isContact: boolean, disabled = false) => {
      if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
      if (!carriesDroppableFiles(event.dataTransfer)) return;
      event.preventDefault();
      endDrag();
      if (!online || disabled || (peer.scene === 'dataline' && carriesDraggedImage(event.dataTransfer))) return;
      const result = readDroppedFiles(event.dataTransfer);
      if (!result) return;
      if (
        result.kind === 'files' &&
        !hasComposerDropHandlers() &&
        result.images.length === 0 &&
        result.videos.every((file) => file.size === 0) &&
        result.files.every((file) => file.size === 0)
      ) {
        if (result.skippedDirectories > 0) toast.danger('不支持发送文件夹');
        for (const file of [...result.videos, ...result.files]) toast.danger(`${file.name} 是空文件`);
        return;
      }
      if (isContact) {
        onDropFiles(peer, result);
        setQuery('');
        return;
      }
      clearTimeout(highlightTimer.current);
      setHighlight(undefined);
      onDropFiles(peer, result);
      if (queryRef.current.trim() !== '') pendingScroll.current = peerKey(peer);
      if (queryRef.current) setQuery('');
    },
    [endDrag, onDropFiles, online],
  );
  const onConversationDrop = useCallback(
    (peer: Peer, event: DragEvent<HTMLButtonElement>, disabled = false) =>
      handleDropFiles(peer, event, false, disabled),
    [handleDropFiles],
  );
  const onContactDrop = useCallback(
    (peer: Peer, event: DragEvent<HTMLButtonElement>) => handleDropFiles(peer, event, true),
    [handleDropFiles],
  );

  const searchLabel =
    viewingFolder === 'assistant' ? '搜索群助手' : viewingFolder === 'shielded' ? '搜索已屏蔽的群' : '搜索会话和联系人';
  const searchPlaceholder =
    viewingFolder === 'assistant' ? '搜索群助手' : viewingFolder === 'shielded' ? '搜索已屏蔽的群' : '搜索';

  return (
    <div key={viewingFolder ?? 'main'} onKeyDown={onKeyDown} className={`flex min-h-0 flex-1 flex-col ${folderMotion}`}>
      {viewingFolder !== undefined && (
        <div className="flex shrink-0 items-center gap-1 px-3 pb-1.5">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="返回会话列表"
            onPress={closeFolder}
            className="size-8 shrink-0 rounded-lg text-muted hover:text-foreground"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="min-w-0 truncate font-medium text-sm">
            {viewingFolder === 'assistant' ? '群助手' : '已屏蔽的群'}{' '}
            <span className="font-normal text-muted tabular-nums">
              {viewingFolder === 'assistant' ? assistantConversations.length : shieldedConversations.length}
            </span>
          </span>
          {viewingFolder === 'assistant' && assistantSummary && assistantSummary.unreadGroups > 0 && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="全部标为已读"
              isDisabled={markAssistantRead.isPending}
              onPress={() => markAssistantRead.mutate()}
              className="ml-auto size-8 shrink-0 rounded-lg text-muted hover:text-foreground"
            >
              <CheckCheck className="size-4" />
            </Button>
          )}
        </div>
      )}
      <SearchField
        aria-label={searchLabel}
        value={query}
        onChange={onQueryChange}
        onSubmit={() => {
          const first = visible[0];
          if (!searching || !first) return;
          if (first.kind === 'mail') openMail();
          else if (first.kind === 'assistant') openFolder('assistant');
          else if (first.kind === 'shielded') openFolder('shielded');
          else if (first.kind === 'contact') selectContact(first.peer);
          else selectConversation(first.conversation.peer);
        }}
        className="shrink-0 px-3 pb-1.5"
      >
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder={searchPlaceholder} />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      <div
        onPointerEnter={onPointerActive}
        onPointerMove={onPointerActive}
        onPointerLeave={onPointerLeave}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            endDrag();
          }
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        {visible.length === 0 ? (
          <p className="px-6 py-10 text-center text-muted text-sm">
            {searching ? (viewingFolder ? '没有找到群聊' : '没有找到会话或联系人') : '还没有会话'}
          </p>
        ) : (
          <VList
            ref={listRef}
            data={visible}
            itemSize={rowHeightHint}
            role="list"
            onScroll={onScroll}
            className="min-h-0 flex-1 pb-1.5"
          >
            {(entry) => {
              if (entry.kind === 'mail') {
                return (
                  <MailRow
                    key={entry.key}
                    summary={entry.summary}
                    active={mailActive}
                    highlighted={highlight?.key === entry.key}
                    highlightSeq={highlight?.seq ?? 0}
                    online={online}
                    onOpen={openMail}
                    onOpenInbox={handleOpenMailInbox}
                    onSync={handleSyncMail}
                    onMarkRead={handleMarkMailRead}
                  />
                );
              }
              if (entry.kind === 'assistant') {
                return (
                  <AssistantRow
                    key={entry.key}
                    summary={entry.summary}
                    featuredSummary={formatConversationSummary(entry.summary.featured, friendRemarks)}
                    onOpen={openAssistant}
                    onMarkAllRead={handleMarkAssistantRead}
                  />
                );
              }
              if (entry.kind === 'shielded') {
                return <ShieldedRow key={entry.key} summary={entry.summary} onOpen={openShielded} />;
              }
              if (entry.kind === 'contact') {
                return (
                  <ContactRow
                    key={entry.key}
                    peer={entry.peer}
                    name={entry.name}
                    active={selected !== undefined && samePeer(selected, entry.peer)}
                    dropping={droppingKey === entry.key}
                    onSelect={selectContact}
                    onDragOver={onRowDragOver}
                    onDragLeave={onRowDragLeave}
                    onDrop={onContactDrop}
                  />
                );
              }
              const { conversation } = entry;
              const readOnly =
                friendsReady &&
                conversation.peer.scene === 'friend' &&
                conversation.peer.uin !== selfUin &&
                !friendsByUin.has(conversation.peer.uin);
              const active = selected !== undefined && samePeer(selected, conversation.peer);
              const highlighted = highlight?.key === entry.key;
              const draft = active ? undefined : draftPreviews?.get(entry.key);
              return (
                <ConversationRow
                  key={entry.key}
                  conversation={conversation}
                  summaryText={formatConversationSummary(conversation, friendRemarks)}
                  online={online}
                  readOnly={readOnly}
                  active={active}
                  dropping={droppingKey === entry.key}
                  highlighted={highlighted}
                  highlightSeq={highlight?.seq ?? 0}
                  draft={draft}
                  onSelect={selectConversation}
                  onDragOver={onRowDragOver}
                  onDragLeave={onRowDragLeave}
                  onDrop={onConversationDrop}
                  onTogglePin={togglePin}
                  onSetMsgMask={changeMsgMask}
                />
              );
            }}
          </VList>
        )}
      </div>
    </div>
  );
}
