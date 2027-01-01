import type { ComponentType, ReactNode, Ref } from 'react';

import type {
  GroupMember,
  InlineKeyboard,
  MessageReaction,
  MessageStatus,
  Peer,
  RecallOperator,
  Segment,
} from './model.ts';
import { type ContentInlineFaceSize, getCeciliaSdk } from './renderer.ts';

export type PluginButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'ghost' | 'danger' | 'danger-soft';
export type PluginControlSize = 'sm' | 'md' | 'lg';
export type PluginChipColor = 'default' | 'accent' | 'success' | 'warning' | 'danger';
export type PluginChipVariant = 'primary' | 'secondary' | 'soft';
export type PluginStackGap = 'none' | 'xs' | 'sm' | 'md' | 'lg';
export type PluginStackAlign = 'start' | 'center' | 'end' | 'stretch';
export type PluginStackJustify = 'start' | 'center' | 'end' | 'between';
export type PluginPopoverPlacement =
  | 'top'
  | 'top start'
  | 'top end'
  | 'bottom'
  | 'bottom start'
  | 'bottom end'
  | 'left'
  | 'right';

export interface PluginButtonProps {
  children?: ReactNode;
  variant?: PluginButtonVariant;
  size?: PluginControlSize;
  isIconOnly?: boolean;
  isDisabled?: boolean;
  isPending?: boolean;
  className?: string;
  type?: 'button' | 'submit' | 'reset';
  'aria-label'?: string;
  onPress?: () => void;
}

export interface PluginSwitchProps {
  isSelected: boolean;
  onChange: (selected: boolean) => void;
  isDisabled?: boolean;
  size?: PluginControlSize;
  className?: string;
  'aria-label'?: string;
  children?: ReactNode;
}

export interface PluginTextFieldProps {
  label?: string;
  /** Optional trailing control rendered on the same row as `label` (e.g. a reset button). */
  labelAction?: ReactNode;
  description?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: 'text' | 'password' | 'url' | 'number';
  maxLength?: number;
  autoFocus?: boolean;
  spellCheck?: boolean;
  isDisabled?: boolean;
  isInvalid?: boolean;
  errorMessage?: string;
  monospace?: boolean;
  className?: string;
  inputRef?: Ref<HTMLInputElement>;
  onBlur?: () => void;
  onKeyDown?: (event: { key: string; preventDefault: () => void }) => void;
}

export interface PluginChipProps {
  children?: ReactNode;
  color?: PluginChipColor;
  variant?: PluginChipVariant;
  size?: PluginControlSize;
  title?: string;
  className?: string;
}

export interface PluginSpinnerProps {
  size?: PluginControlSize;
  className?: string;
}

export interface PluginCardProps {
  children?: ReactNode;
  /** `'surface'` matches page/panel cards (`bg-surface border-separator`); `'bubble'` matches message-stream cards (`bg-bubble-in shadow-xs`). */
  variant?: 'surface' | 'bubble';
  className?: string;
}

export interface PluginSettingRowProps {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}

export interface PluginSeparatorProps {
  className?: string;
}

export interface PluginStackProps {
  children?: ReactNode;
  direction?: 'vertical' | 'horizontal';
  gap?: PluginStackGap;
  align?: PluginStackAlign;
  justify?: PluginStackJustify;
  className?: string;
}

export interface PluginPopoverProps {
  /** Trigger element (typically a SDK `Button`); clicks automatically toggle the popover. */
  trigger: ReactNode;
  /** Content rendered inside the portal-mounted popover dialog so it never clips inside overflow containers. */
  children?: ReactNode;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  placement?: PluginPopoverPlacement;
  offset?: number;
  'aria-label'?: string;
  className?: string;
}

export interface PluginCheckboxProps {
  isSelected: boolean;
  onChange: (selected: boolean) => void;
  isDisabled?: boolean;
  label?: ReactNode;
  description?: ReactNode;
  className?: string;
}

export interface PluginTextAreaProps {
  label?: string;
  description?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  isDisabled?: boolean;
  isInvalid?: boolean;
  errorMessage?: string;
  monospace?: boolean;
  className?: string;
}

export interface PluginSelectOption {
  value: string;
  label: string;
}

export interface PluginSelectProps {
  label?: string;
  description?: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly PluginSelectOption[];
  placeholder?: string;
  isDisabled?: boolean;
  className?: string;
}

export interface PluginTabItem {
  id: string;
  label: string;
  content?: ReactNode;
}

export interface PluginTabsProps {
  selectedKey: string;
  onSelectionChange: (key: string) => void;
  items: readonly PluginTabItem[];
  size?: 'sm' | 'md';
  'aria-label'?: string;
  className?: string;
}

export interface PluginAvatarProps {
  src?: string | null;
  name?: string;
  fallback?: ReactNode;
  size?: PluginControlSize;
  className?: string;
}

export type PluginPeerAvatarSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export interface PluginPeerAvatarProps {
  peer: Peer;
  name: string;
  size?: PluginPeerAvatarSize;
  /** Clicking opens the high-resolution avatar in Cecilia's image viewer (skipped in mock mode). */
  previewable?: boolean;
  /** Adapts fallback/icon colors when rendered on top of a solid `bg-accent` surface. */
  onAccent?: boolean;
  className?: string;
}

export interface PluginSkeletonProps {
  className?: string;
}

export interface PluginTooltipProps {
  content: ReactNode;
  children: ReactNode;
  placement?: PluginPopoverPlacement;
}

export interface PluginDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  isDismissable?: boolean;
  scroll?: 'inside' | 'outside';
  /** `'none'` renders `children` directly inside the modal dialog without default header/body/footer padding. */
  chrome?: 'default' | 'none';
  className?: string;
}

export interface PluginAlertDialogProps {
  isOpen: boolean;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  isPending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export interface PluginFaceViewProps {
  faceId: number;
  summary?: string;
  mode?: 'animated' | 'preview';
  size?: ContentInlineFaceSize;
}

export interface PluginMessageSegmentsProps {
  segments: readonly Segment[];
  peer?: Peer;
  outgoing?: boolean;
  className?: string;
}

export type PluginMessageBubbleAlign = 'chat' | 'left';

/** Sender metadata for `MessageBubble` and `MessageList`; compatible with `Sender` and extended for custom avatars. */
export interface PluginMessageSender {
  /** QQ UIN used to resolve Cecilia's cached avatar and group member info when `avatarUrl` is not provided. */
  uin?: number;
  /** Display name shown in group chats, reply quotes, avatar fallback, and recall tips. */
  name?: string;
  /** Custom avatar image URL (overrides QQ UIN avatar lookup when set). */
  avatarUrl?: string | null;
  /** Custom avatar fallback content rendered when no avatar image is available. */
  avatarFallback?: ReactNode;
  /**
   * Explicit consecutive-sender grouping key for `MessageList`.
   * Pass `null` to prevent anonymous/placeholder senders from grouping with neighbors, a string to group by key,
   * or omit to group automatically by positive `uin` or matching `name` + `avatarUrl`.
   */
  groupKey?: string | null;
}

/**
 * Message input accepted by `MessageBubble` and `MessageList`.
 * Any domain `ChatMessage` is directly assignable; optional fields allow rendering synthetic or archived previews
 * (e.g. AI context, exported logs, or custom senders) without fabricating unused protocol fields.
 */
export interface PluginMessageBubbleMessage {
  /** Stable identifier within a list (used for keys, image gallery IDs, and highlighting). */
  id?: string | number;
  /** Conversation peer; omit for synthetic/offline previews (defaults to a neutral friend scene). */
  peer?: Peer;
  /** Server sequence number when known; used for in-list reply quote jumping. */
  seq?: number | null;
  /** Unix timestamp in seconds; used for time separators when `> 0`. */
  time?: number;
  /** Message sender metadata (defaults to an anonymous sender when omitted). */
  sender?: PluginMessageSender;
  /** Ordered message segments rendered with Cecilia's native bubble and standalone segment renderers. */
  segments: readonly Segment[];
  /** Delivery/recall state (defaults to `'sent'`). */
  status?: MessageStatus;
  /** Renders right-aligned with outgoing bubble styling when true (defaults to `false`). */
  outgoing?: boolean;
  /** Recall operator metadata used when rendering recall grey-tip notices. */
  recalledBy?: RecallOperator | null;
  /** Optional reactions carried on `ChatMessage` (rendered read-only when `showReactions` is enabled). */
  reactions?: readonly MessageReaction[];
  /** Optional QQ bot inline keyboard attached below the message bubble (rendered read-only in static views). */
  inlineKeyboard?: InlineKeyboard | null;
}

export interface PluginMessageTimeSeparatorProps {
  /** Unix timestamp in seconds, formatted with Cecilia's native message timestamp style. */
  time: number;
  className?: string;
}

export interface PluginMessageBubbleProps {
  message: PluginMessageBubbleMessage;
  /** Stable key used for media gallery and voice playback ids (defaults to `message.id`). */
  messageKey?: string | number;
  /** Optional fallback peer used as file download / nested-forward context when `message.peer` is omitted. */
  filePeer?: Peer;
  /** Group member record of the sender, used for level/title badges and live group card name. */
  senderMember?: GroupMember;
  /** Optional display name override (takes precedence over `senderMember` and `message.sender.name`). */
  senderName?: string;
  /** Optional custom avatar image URL override (takes precedence over `message.sender.avatarUrl` and QQ UIN lookup). */
  avatarUrl?: string | null;
  /** Optional custom avatar fallback content when no avatar image is available. */
  avatarFallback?: ReactNode;
  /** Optional custom avatar node rendered in the avatar column (replaces the default static avatar). */
  avatar?: ReactNode;
  /** Show or hide the avatar column (defaults to `true`). */
  showAvatar?: boolean;
  /** Show or hide the sender header above the bubble (defaults to group-only in `'chat'` align, or whenever a name exists in `'left'` align). */
  showSenderName?: boolean;
  /** Resolves display names by UIN for reply quotes, recall tips, and system notices. */
  resolveSenderName?: (uin: number) => string | undefined;
  /** Previous message is from the same sender, hiding avatar and sender header and tightening top spacing. */
  continued?: boolean;
  /** Next message is from the same sender, flattening the bottom tail corner to visually join it. */
  followed?: boolean;
  /** Directly follows a time separator, removing top spacing. */
  separated?: boolean;
  /** Briefly flashes the row highlight animation (e.g. after jumping to a reply or search match). */
  highlighted?: boolean;
  /** Visually dims the bubble, avatar, and sender header while keeping `beside` content crisp. */
  dimmed?: boolean;
  /** Renders the bubble directly even when `message.status === 'recalled'` or contains a notice segment. */
  forceBubble?: boolean;
  /** `'chat'` (default) aligns outgoing messages right with outgoing bubble colors; `'left'` aligns all messages left. */
  align?: PluginMessageBubbleAlign;
  /** Renders below-bubble preview slots such as link previews (defaults to `true`). */
  showLinkPreviews?: boolean;
  /** Renders read-only reaction pills below the bubble when the message carries reactions (defaults to `false`). */
  showReactions?: boolean;
  /** Invoked when the user clicks a reply quote block inside the bubble. */
  onJumpToReply?: (replySeq: number) => void;
  /** Optional custom badges rendered inline after the sender name (only visible when the sender header is shown). */
  headerBadges?: ReactNode;
  /** Optional custom content anchored beside the bubble (left of outgoing bubbles, right of incoming bubbles). */
  beside?: ReactNode;
  /** Optional custom items appended to the bubble's native right-click context menu. */
  menuItems?: readonly PluginContextMenuItem[];
  className?: string;
}

export interface PluginMessageReplyJumpEvent {
  /** Index of the message whose reply quote was clicked. */
  originIndex: number;
  /** `id` of the origin message, when present. */
  originId?: string | number;
  /** Index of the resolved target message in `messages`. */
  targetIndex: number;
  /** `id` of the target message, when present. */
  targetId?: string | number;
  /** Quoted sequence number. */
  targetSeq: number;
  /** Whether the target row was already fully visible inside the scroll container before jumping. */
  targetVisible: boolean;
}

export interface PluginMessageListHandle {
  /** Scrolls to the message matching `id` and optionally flashes its highlight animation. */
  scrollToMessage: (id: string | number, options?: { flash?: boolean; behavior?: 'auto' | 'smooth' }) => boolean;
}

export interface PluginMessageListProps {
  ref?: Ref<PluginMessageListHandle>;
  messages: readonly PluginMessageBubbleMessage[];
  /** Optional fallback peer used as file download / nested-forward context when individual messages omit `peer`. */
  filePeer?: Peer;
  /** Group members used to display level/title badges and resolve live sender names. */
  members?: readonly GroupMember[];
  /** Resolves display names by UIN for reply quotes, recall tips, and system notices (takes precedence over `members`). */
  resolveSenderName?: (uin: number) => string | undefined;
  /** Inserts Cecilia's 5-minute time separators between messages with `time > 0` (defaults to `true`). */
  showTimeSeparators?: boolean;
  /** Automatically groups consecutive bubbles from the same sender (defaults to `true`). */
  groupMessages?: boolean;
  /** `'chat'` (default) aligns outgoing messages right; `'left'` aligns all messages left. */
  align?: PluginMessageBubbleAlign;
  /** Show or hide the avatar column on all bubbles (defaults to `true`). */
  showAvatar?: boolean;
  /** Show or hide sender headers on all bubbles (defaults to group-only in `'chat'` align, or whenever a name exists in `'left'` align). */
  showSenderName?: boolean;
  /** Renders below-bubble preview slots such as link previews (defaults to `true`). */
  showLinkPreviews?: boolean;
  /** Renders read-only reaction pills below bubbles that carry reactions (defaults to `false`). */
  showReactions?: boolean;
  /** Renders recalled/notice rows as bubbles directly when `true` (defaults to `false`). */
  forceBubble?: boolean;
  /** Highlights the message whose `id` matches this value. */
  highlightedId?: string | number;
  /**
   * Renders `MessageList` as a self-contained scrollable viewport (`min-h-0 flex-1 overflow-y-auto`) with a
   * floating "return to origin" button after jumping to an off-screen reply quote inside `messages`.
   */
  showReturnToOrigin?: boolean;
  /**
   * Called when a reply quote is clicked and the target message is not present in `messages`.
   * When the quoted `seq` exists inside `messages`, `MessageList` automatically scrolls to and flashes it.
   */
  onJumpToReply?: (replySeq: number, message: PluginMessageBubbleMessage) => void;
  /** Invoked after `MessageList` handles an in-list reply quote jump. */
  onLocalReplyJump?: (event: PluginMessageReplyJumpEvent) => void;
  /** Optional per-message custom badges rendered inline after the sender name. */
  renderHeaderBadges?: (message: PluginMessageBubbleMessage, index: number) => ReactNode;
  /** Optional per-message custom content rendered beside the bubble. */
  renderBeside?: (message: PluginMessageBubbleMessage, index: number) => ReactNode;
  /** Optional per-message custom avatar node override. */
  renderAvatar?: (message: PluginMessageBubbleMessage, index: number) => ReactNode;
  /** Optional per-message custom items appended to the bubble's right-click context menu. */
  getMenuItems?: (message: PluginMessageBubbleMessage, index: number) => readonly PluginContextMenuItem[] | undefined;
  /** Optional fallback content rendered when `messages` is empty. */
  empty?: ReactNode;
  className?: string;
}

export interface PluginContextMenuPosition {
  x: number;
  y: number;
}

export type PluginContextMenuItem =
  | {
      type?: 'item';
      id: string;
      label: string;
      icon?: ReactNode;
      variant?: 'default' | 'danger';
      isDisabled?: boolean;
      onAction?: () => void;
    }
  | {
      type: 'separator';
      id?: string;
    };

export interface PluginContextMenuProps {
  at: PluginContextMenuPosition | undefined;
  onClose: () => void;
  items: readonly PluginContextMenuItem[];
  'aria-label'?: string;
  className?: string;
  /** Optional menu-level action handler invoked with the selected item's `id` after the menu closes. */
  onAction?: (id: string) => void;
  /** Attach message context-menu header extensions when rendered inside a message row (defaults to `false`). */
  includeMessageHeader?: boolean;
}

export type PluginQrCodeModuleStyle = 'rounded' | 'dots' | 'square';
export type PluginQrCodeFinderStyle = 'rounded' | 'square';
export type PluginQrCodeEcc = 'L' | 'M' | 'Q' | 'H';

export interface PluginQrCodeProps {
  /** Payload encoded into the QR code matrix. */
  value: string;
  /** Visual style for data and alignment modules (defaults to `'rounded'`). */
  moduleStyle?: PluginQrCodeModuleStyle;
  /** Visual style for the three 7×7 finder eyes. */
  finderStyle?: PluginQrCodeFinderStyle;
  /** Error correction level (defaults to `'Q'` when `center` is set, otherwise `'M'`). */
  ecc?: PluginQrCodeEcc;
  /** Extra quiet-zone modules added inside the SVG `viewBox` (defaults to `0`). */
  quietZone?: number;
  /** Optional centered badge (e.g. an avatar or logo); automatically excavates the center modules. */
  center?: ReactNode;
  /** Accessible label for the rendered QR code SVG. */
  label?: string;
  /** Additional classes for the root element. */
  className?: string;
}

/**
 * Curated, theme-aware UI primitives exposed by Cecilia's renderer host.
 * Decouples plugins from Cecilia's internal HeroUI version and Tailwind composition details.
 */
export interface CeciliaUiBridge {
  readonly Button: ComponentType<PluginButtonProps>;
  readonly Switch: ComponentType<PluginSwitchProps>;
  readonly Checkbox: ComponentType<PluginCheckboxProps>;
  readonly TextField: ComponentType<PluginTextFieldProps>;
  readonly TextArea: ComponentType<PluginTextAreaProps>;
  readonly Select: ComponentType<PluginSelectProps>;
  readonly Tabs: ComponentType<PluginTabsProps>;
  readonly Chip: ComponentType<PluginChipProps>;
  readonly Avatar: ComponentType<PluginAvatarProps>;
  readonly PeerAvatar: ComponentType<PluginPeerAvatarProps>;
  readonly Skeleton: ComponentType<PluginSkeletonProps>;
  readonly Spinner: ComponentType<PluginSpinnerProps>;
  readonly Card: ComponentType<PluginCardProps>;
  readonly SettingRow: ComponentType<PluginSettingRowProps>;
  readonly Separator: ComponentType<PluginSeparatorProps>;
  readonly Stack: ComponentType<PluginStackProps>;
  readonly Popover: ComponentType<PluginPopoverProps>;
  readonly Tooltip: ComponentType<PluginTooltipProps>;
  readonly Dialog: ComponentType<PluginDialogProps>;
  readonly AlertDialog: ComponentType<PluginAlertDialogProps>;
  readonly ContextMenu: ComponentType<PluginContextMenuProps>;
  readonly QrCode: ComponentType<PluginQrCodeProps>;
  readonly FaceView: ComponentType<PluginFaceViewProps>;
  readonly MessageSegments: ComponentType<PluginMessageSegmentsProps>;
  readonly MessageBubble: ComponentType<PluginMessageBubbleProps>;
  readonly MessageList: ComponentType<PluginMessageListProps>;
  readonly MessageTimeSeparator: ComponentType<PluginMessageTimeSeparatorProps>;
}

export function Button(props: PluginButtonProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Button, props);
}

export function Switch(props: PluginSwitchProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Switch, props);
}

export function TextField(props: PluginTextFieldProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.TextField, props);
}

export function Chip(props: PluginChipProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Chip, props);
}

export function Spinner(props: PluginSpinnerProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Spinner, props);
}

export function Card(props: PluginCardProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Card, props);
}

export function SettingRow(props: PluginSettingRowProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.SettingRow, props);
}

export function Separator(props: PluginSeparatorProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Separator, props);
}

export function Stack(props: PluginStackProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Stack, props);
}

export function Popover(props: PluginPopoverProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Popover, props);
}

export function Checkbox(props: PluginCheckboxProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Checkbox, props);
}

export function TextArea(props: PluginTextAreaProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.TextArea, props);
}

export function Select(props: PluginSelectProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Select, props);
}

export function Tabs(props: PluginTabsProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Tabs, props);
}

export function Avatar(props: PluginAvatarProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Avatar, props);
}

/** Renders a cached QQ friend/group/dataline avatar using Cecilia's native avatar resolver and mock fallback. */
export function PeerAvatar(props: PluginPeerAvatarProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.PeerAvatar, props);
}

export function Skeleton(props: PluginSkeletonProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Skeleton, props);
}

export function Tooltip(props: PluginTooltipProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Tooltip, props);
}

export function Dialog(props: PluginDialogProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.Dialog, props);
}

export function AlertDialog(props: PluginAlertDialogProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.AlertDialog, props);
}

/** Renders a desktop pointer-anchored context menu using Cecilia's native menu surface. */
export function ContextMenu(props: PluginContextMenuProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.ContextMenu, props);
}

/** Renders a styled local SVG QR code. */
export function QrCode(props: PluginQrCodeProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.QrCode, props);
}

/** Renders a QQ system face using Cecilia's cached face assets. */
export function FaceView(props: PluginFaceViewProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.FaceView, props);
}

/** Renders read-only message segments using Cecilia's native segment renderers. */
export function MessageSegments(props: PluginMessageSegmentsProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.MessageSegments, props);
}

/** Renders a chat-consistent, read-only message row (bubble, standalone media/card, recall tip, or system notice). */
export function MessageBubble(props: PluginMessageBubbleProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.MessageBubble, props);
}

/**
 * Renders a sequence of messages with Cecilia's native bubble styling, time separators, consecutive-sender grouping,
 * shared image gallery navigation, and in-list reply jumping.
 */
export function MessageList(props: PluginMessageListProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.MessageList, props);
}

/** Renders Cecilia's standard centered message timestamp divider for custom message lists. */
export function MessageTimeSeparator(props: PluginMessageTimeSeparatorProps): ReactNode {
  const sdk = getCeciliaSdk();
  return sdk.h(sdk.ui.MessageTimeSeparator, props);
}

/** Shows a toast notification using Cecilia's shared toast queue. */
export const toast: {
  (message: string): void;
  danger(message: string): void;
} = Object.assign((message: string) => getCeciliaSdk().toast(message), {
  danger: (message: string) => getCeciliaSdk().toast.danger(message),
});
