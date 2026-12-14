import {
  canMuteMember,
  friendName,
  type GroupMember,
  isMemberMuted,
  isRobotUin,
  memberName,
} from '@acidify/cecilia-core/model/contact';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Dropdown, Popover, Separator, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Award, BellRing, MessageCircle, Mic, MicOff, PenLine, Pointer } from 'lucide-react';
import { type Key, type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { useChatActions } from '@/components/ChatActions';
import { ContextMenu, ContextMenuItem, ContextSubmenu, type MenuPosition } from '@/components/ContextMenu';
import EditCardDialog from '@/components/EditCardDialog';
import EditTitleDialog from '@/components/EditTitleDialog';
import MuteMemberDialog from '@/components/MuteMemberDialog';
import { FriendCard, MemberCard, UserCard, useFriend, useProfilePopover } from '@/components/ProfileCard';
import { openQzoneView } from '@/lib/qzone';
import { core, errorMessage } from '@/lib/rpc';

/** The owner can change anyone's group card, an admin those of ordinary members, and everyone their own. */
function canEditCard(me: GroupMember | undefined, target: GroupMember | undefined): boolean {
  if (!me || !target) return false;
  return me.uin === target.uin || me.role === 'owner' || (me.role === 'admin' && target.role === 'member');
}

/** Only the group owner can grant or clear a member's special title. */
function canEditTitle(me: GroupMember | undefined, target: GroupMember | undefined): boolean {
  return Boolean(me && target && me.role === 'owner');
}

/** What the card and the menu need to know about the person, looked up only while either is open. */
function usePerson(chat: Peer, uin: number) {
  const login = useQuery(core.login.state.queryOptions());
  const self = login.data?.kind === 'online' ? login.data.self.uin : undefined;
  const group = chat.scene === 'group' ? chat.uin : undefined;
  const members = useQuery({
    ...core.contacts.members.queryOptions({ group: group ?? 0 }),
    enabled: group !== undefined,
  });
  const friend = useFriend(uin).data ?? undefined;
  return {
    group,
    isSelf: uin === self,
    me: members.data?.find((member) => member.uin === self),
    member: members.data?.find((member) => member.uin === uin),
    friend,
  };
}

interface Target {
  /** The conversation the person is shown in. */
  chat: Peer;
  uin: number;
  /** The name shown until their details load. */
  name: string;
}

function PersonCard({ chat, uin, name, onDone }: Target & { onDone: () => void }) {
  const actions = useChatActions();
  const { group, isSelf, member, friend } = usePerson(chat, uin);
  if (group === undefined) {
    return uin === chat.uin ? <FriendCard uin={uin} name={name} onDone={onDone} /> : <UserCard uin={uin} name={name} />;
  }
  const mention = actions ? () => actions.mention(uin, member ? memberName(member) : name) : undefined;
  const openChat = actions && friend && !isSelf ? () => actions.openChat(uin) : undefined;
  const openSpace =
    friend && !isSelf && !isRobotUin(uin)
      ? () => openQzoneView({ kind: 'user', uin, name: friendName(friend) })
      : undefined;
  return (
    <MemberCard
      group={group}
      uin={uin}
      name={name}
      isSelf={isSelf}
      onMention={
        mention &&
        (() => {
          onDone();
          mention();
        })
      }
      onOpenChat={
        openChat &&
        (() => {
          onDone();
          openChat();
        })
      }
      onOpenSpace={
        openSpace &&
        (() => {
          onDone();
          openSpace();
        })
      }
    />
  );
}

type MutePresetAction = 'mute-10m' | 'mute-1h' | 'mute-1d';

type Action = 'mention' | 'nudge' | 'chat' | 'edit-card' | 'edit-title' | 'unmute' | MutePresetAction | 'mute-custom';

const mutePresets: readonly { id: MutePresetAction; duration: number; label: string }[] = [
  { id: 'mute-10m', duration: 10 * 60, label: '10 分钟' },
  { id: 'mute-1h', duration: 60 * 60, label: '1 小时' },
  { id: 'mute-1d', duration: 24 * 60 * 60, label: '1 天' },
];

const mutePresetDurations: Record<MutePresetAction, number> = {
  'mute-10m': 10 * 60,
  'mute-1h': 60 * 60,
  'mute-1d': 24 * 60 * 60,
};

/** Wait window to tell a single click (open card) from a double click (nudge) on message avatars. */
const doubleClickDelay = 250;
/** Duration of `--animate-nudge` in `styles.css`. */
const nudgeAnimationMs = 380;

function PersonMenu({
  chat,
  uin,
  name,
  onAction,
}: Target & { onAction: (action: Action, member?: GroupMember) => void }) {
  const actions = useChatActions();
  const { group, isSelf, me, member, friend } = usePerson(chat, uin);
  const inGroup = group !== undefined;
  const editable = inGroup && canEditCard(me, member);
  const titleEditable = inGroup && canEditTitle(me, member);
  const mutable = inGroup && canMuteMember(me, member);
  const muted = mutable && isMemberMuted(member);
  const canNudge = Boolean(actions?.nudge);
  const hasPrimary = Boolean((inGroup && actions) || canNudge);
  const hasManage = editable || titleEditable || mutable;
  return (
    // Opened without a trigger, the menu takes focus itself so the arrow keys and Enter work at once.
    <Dropdown.Menu
      aria-label={`${name} 的操作`}
      autoFocus="first"
      className="gap-0.5"
      onAction={(key: Key) => {
        if (key === 'mute') return;
        onAction(key as Action, member);
      }}
    >
      {inGroup && actions && (
        <ContextMenuItem id="mention" icon={<BellRing className="size-3.5" />} label={isSelf ? '@自己' : '@TA'} />
      )}
      {canNudge && <ContextMenuItem id="nudge" icon={<Pointer className="size-3.5" />} label="戳一戳" />}
      {inGroup && actions && friend && !isSelf && (
        <ContextMenuItem id="chat" icon={<MessageCircle className="size-3.5" />} label="发消息" />
      )}
      {hasPrimary && hasManage && <Separator />}
      {editable && (
        <ContextMenuItem
          id="edit-card"
          icon={<PenLine className="size-3.5" />}
          label={isSelf ? '修改我的群名片…' : '修改群名片…'}
        />
      )}
      {titleEditable && <ContextMenuItem id="edit-title" icon={<Award className="size-3.5" />} label="授予群头衔…" />}
      {mutable &&
        (muted ? (
          <ContextMenuItem id="unmute" icon={<Mic className="size-3.5" />} label="解除禁言" />
        ) : (
          <ContextSubmenu id="mute" icon={<MicOff className="size-3.5" />} label="禁言" popoverClassName="min-w-32">
            <Dropdown.Menu
              aria-label="选择禁言时长"
              className="gap-0.5"
              onAction={(key: Key) => onAction(key as Action, member)}
            >
              {mutePresets.map((preset) => (
                <ContextMenuItem key={preset.id} id={preset.id} label={preset.label} />
              ))}
              <Separator />
              <ContextMenuItem id="mute-custom" label="自定义时长…" />
            </Dropdown.Menu>
          </ContextSubmenu>
        ))}
    </Dropdown.Menu>
  );
}

interface Props extends Target {
  /** Where the card opens, next to the button. */
  placement: 'left top' | 'right top' | 'bottom' | 'top';
  /** Enables double-clicking to send a nudge and shakes the trigger when nudged (for message avatars). */
  nudgeOnDoubleClick?: boolean;
  /** Optional tooltip shown on hover (useful when the trigger truncates a long name). */
  title?: string;
  className: string;
  children: ReactNode;
}

/**
 * Someone shown in a chat, as an avatar or a member row: a click opens their card, a right click opens their action
 * menu, and when `nudgeOnDoubleClick` is set, a double click sends a nudge.
 */
export default function PersonButton({
  chat,
  uin,
  name,
  placement,
  nudgeOnDoubleClick = false,
  title,
  className,
  children,
}: Props) {
  const actions = useChatActions();
  const trigger = useRef<HTMLDivElement>(null);
  const cardPopover = useProfilePopover(uin, trigger);
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const [dialog, setDialog] = useState<{ kind: 'card' | 'title' | 'mute'; member: GroupMember }>();
  const setMute = useMutation(core.contacts.setMemberMute.mutationOptions());
  const [shaking, setShaking] = useState(false);
  const card = useRef<HTMLElement>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shakeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pointerTriggered = useRef(false);
  const suppressNextOpen = useRef(false);
  const canDoubleClickNudge = nudgeOnDoubleClick && Boolean(actions?.nudge);
  const hasMenu = Boolean(actions && (chat.scene === 'group' || actions.nudge));

  const clearClickTimer = useCallback(() => {
    clearTimeout(clickTimer.current);
    clickTimer.current = undefined;
  }, []);

  useEffect(
    () => () => {
      clearTimeout(clickTimer.current);
      clearTimeout(shakeTimer.current);
    },
    [],
  );

  // React Aria caps the card's height at the room it had when it opened, so a card that grows as the profile loads
  // would spill past its bottom. Lifting the cap lets the card grow, which makes React Aria place it again.
  const cardContent = useCallback((content: HTMLDivElement | null) => {
    if (!content) return;
    const observer = new ResizeObserver(() => card.current?.style.removeProperty('max-height'));
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const triggerNudge = () => {
    const sendNudge = actions?.nudge;
    if (!sendNudge) return;
    sendNudge(uin);
    if (!nudgeOnDoubleClick) return;
    clearTimeout(shakeTimer.current);
    setShaking(false);
    requestAnimationFrame(() => {
      setShaking(true);
      shakeTimer.current = setTimeout(() => setShaking(false), nudgeAnimationMs);
    });
  };

  const onPopoverOpenChange = (next: boolean) => {
    if (!next) {
      clearClickTimer();
      cardPopover.onOpenChange(false);
      return;
    }
    if (suppressNextOpen.current) {
      suppressNextOpen.current = false;
      pointerTriggered.current = false;
      return;
    }
    if (canDoubleClickNudge && pointerTriggered.current) {
      pointerTriggered.current = false;
      clearClickTimer();
      clickTimer.current = setTimeout(() => {
        clickTimer.current = undefined;
        cardPopover.onOpenChange(true);
      }, doubleClickDelay);
      return;
    }
    pointerTriggered.current = false;
    cardPopover.onOpenChange(true);
  };

  const onMouseDown = (event: MouseEvent) => {
    if (!canDoubleClickNudge || event.button !== 0) return;
    if (clickTimer.current !== undefined || event.detail >= 2) {
      event.preventDefault();
      clearClickTimer();
      cardPopover.cancelOpen();
      suppressNextOpen.current = true;
      pointerTriggered.current = false;
    } else {
      suppressNextOpen.current = false;
      pointerTriggered.current = true;
    }
  };

  const onPointerDown = () => {
    cardPopover.prefetchNow();
  };

  const onDoubleClick = (event: MouseEvent) => {
    if (!canDoubleClickNudge) return;
    event.stopPropagation();
    clearClickTimer();
    suppressNextOpen.current = false;
    pointerTriggered.current = false;
    cardPopover.close();
    triggerNudge();
  };

  const openMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    clearClickTimer();
    cardPopover.cancelOpen();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const applyMute = (member: GroupMember, duration: number) => {
    if (chat.scene !== 'group') return;
    setMute.mutate(
      { group: chat.uin, uin: member.uin, duration },
      { onError: (error) => toast.danger(errorMessage(error)) },
    );
  };

  const act = (action: Action, member?: GroupMember) => {
    setMenuAt(undefined);
    switch (action) {
      case 'mention':
        actions?.mention(uin, member ? memberName(member) : name);
        break;
      case 'nudge':
        triggerNudge();
        break;
      case 'chat':
        actions?.openChat(uin);
        break;
      case 'edit-card':
        if (member) setDialog({ kind: 'card', member });
        break;
      case 'edit-title':
        if (member) setDialog({ kind: 'title', member });
        break;
      case 'unmute':
        if (member) applyMute(member, 0);
        break;
      case 'mute-10m':
      case 'mute-1h':
      case 'mute-1d':
        if (member) applyMute(member, mutePresetDurations[action]);
        break;
      case 'mute-custom':
        if (member) setDialog({ kind: 'mute', member });
        break;
    }
  };

  return (
    <>
      {/* HeroUI's popovers take their look from their root, so each one opens from inside it. */}
      <Popover isOpen={cardPopover.isOpen} onOpenChange={onPopoverOpenChange}>
        <Popover.Trigger
          ref={trigger}
          aria-label={`${name} 的资料`}
          title={title}
          onContextMenu={hasMenu ? openMenu : undefined}
          onDoubleClick={canDoubleClickNudge ? onDoubleClick : undefined}
          onPointerEnter={cardPopover.schedulePrefetch}
          onPointerLeave={cardPopover.cancelPrefetch}
          onMouseDown={canDoubleClickNudge ? onMouseDown : undefined}
          onPointerDown={onPointerDown}
          onKeyDown={() => {
            pointerTriggered.current = false;
          }}
          onFocus={cardPopover.schedulePrefetch}
          onBlur={cardPopover.cancelPrefetch}
          className={`app-no-drag cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-focus ${
            shaking ? 'animate-nudge motion-reduce:animate-none' : ''
          } ${className}`}
        >
          {children}
        </Popover.Trigger>
        <Popover.Content ref={card} placement={placement} offset={8} className="app-no-drag w-80">
          <Popover.Dialog aria-label={`${name} 的资料`} className="p-0 text-sm">
            <div ref={cardContent}>
              <PersonCard chat={chat} uin={uin} name={name} onDone={cardPopover.close} />
            </div>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      {hasMenu && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)} reactions={false} className="min-w-36">
          <PersonMenu chat={chat} uin={uin} name={name} onAction={act} />
        </ContextMenu>
      )}
      {dialog?.kind === 'card' && chat.scene === 'group' && (
        <EditCardDialog group={chat.uin} member={dialog.member} onClose={() => setDialog(undefined)} />
      )}
      {dialog?.kind === 'title' && chat.scene === 'group' && (
        <EditTitleDialog group={chat.uin} member={dialog.member} onClose={() => setDialog(undefined)} />
      )}
      {dialog?.kind === 'mute' && chat.scene === 'group' && (
        <MuteMemberDialog group={chat.uin} member={dialog.member} onClose={() => setDialog(undefined)} />
      )}
    </>
  );
}
