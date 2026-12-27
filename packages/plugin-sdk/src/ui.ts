import type { ComponentType, ReactNode, Ref } from 'react';

import type { Peer, Segment } from './model.ts';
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

/** Shows a toast notification using Cecilia's shared toast queue. */
export const toast: {
  (message: string): void;
  danger(message: string): void;
} = Object.assign((message: string) => getCeciliaSdk().toast(message), {
  danger: (message: string) => getCeciliaSdk().toast.danger(message),
});
