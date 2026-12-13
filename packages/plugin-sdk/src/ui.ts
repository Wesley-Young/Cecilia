import type { ComponentType, ReactNode } from 'react';

import { getCeciliaSdk } from './renderer.ts';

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
  description?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: 'text' | 'password' | 'url' | 'number';
  isDisabled?: boolean;
  isInvalid?: boolean;
  errorMessage?: string;
  monospace?: boolean;
  className?: string;
  onKeyDown?: (event: { key: string; preventDefault: () => void }) => void;
}

export interface PluginChipProps {
  children?: ReactNode;
  color?: PluginChipColor;
  variant?: PluginChipVariant;
  size?: PluginControlSize;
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

/**
 * Curated, theme-aware UI primitives exposed by Cecilia's renderer host.
 * Decouples plugins from Cecilia's internal HeroUI version and Tailwind composition details.
 */
export interface CeciliaUiBridge {
  readonly Button: ComponentType<PluginButtonProps>;
  readonly Switch: ComponentType<PluginSwitchProps>;
  readonly TextField: ComponentType<PluginTextFieldProps>;
  readonly Chip: ComponentType<PluginChipProps>;
  readonly Spinner: ComponentType<PluginSpinnerProps>;
  readonly Card: ComponentType<PluginCardProps>;
  readonly SettingRow: ComponentType<PluginSettingRowProps>;
  readonly Separator: ComponentType<PluginSeparatorProps>;
  readonly Stack: ComponentType<PluginStackProps>;
  readonly Popover: ComponentType<PluginPopoverProps>;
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

/** Shows a toast notification using Cecilia's shared toast queue. */
export const toast: {
  (message: string): void;
  danger(message: string): void;
} = Object.assign((message: string) => getCeciliaSdk().toast(message), {
  danger: (message: string) => getCeciliaSdk().toast.danger(message),
});
