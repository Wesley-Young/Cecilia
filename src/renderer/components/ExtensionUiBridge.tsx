import type {
  CeciliaUiBridge,
  PluginButtonProps,
  PluginCardProps,
  PluginChipProps,
  PluginPopoverProps,
  PluginSeparatorProps,
  PluginSettingRowProps,
  PluginSpinnerProps,
  PluginStackAlign,
  PluginStackGap,
  PluginStackJustify,
  PluginStackProps,
  PluginSwitchProps,
  PluginTextFieldProps,
} from '@acidify/cecilia-plugin-sdk/ui';
import {
  Description,
  FieldError,
  Button as HeroButton,
  Chip as HeroChip,
  Popover as HeroPopover,
  Separator as HeroSeparator,
  Spinner as HeroSpinner,
  Switch as HeroSwitch,
  TextField as HeroTextField,
  Input,
  Label,
} from '@heroui/react';

function joinClass(...parts: (string | undefined | false)[]): string | undefined {
  const joined = parts.filter(Boolean).join(' ');
  return joined || undefined;
}

const stackGapClasses: Record<PluginStackGap, string> = {
  none: 'gap-0',
  xs: 'gap-1',
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-4',
};

const stackAlignClasses: Record<PluginStackAlign, string> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
};

const stackJustifyClasses: Record<PluginStackJustify, string> = {
  start: 'justify-start',
  center: 'justify-center',
  end: 'justify-end',
  between: 'justify-between',
};

function PluginButton({
  children,
  variant = 'secondary',
  size = 'sm',
  isIconOnly,
  isDisabled,
  isPending,
  className,
  type = 'button',
  'aria-label': ariaLabel,
  onPress,
}: PluginButtonProps) {
  return (
    <HeroButton
      type={type}
      variant={variant}
      size={size}
      isIconOnly={isIconOnly}
      isDisabled={isDisabled}
      isPending={isPending}
      className={className}
      aria-label={ariaLabel}
      onPress={onPress}
    >
      {children}
    </HeroButton>
  );
}

function PluginSwitch({
  isSelected,
  onChange,
  isDisabled,
  size = 'sm',
  className,
  'aria-label': ariaLabel,
  children,
}: PluginSwitchProps) {
  return (
    <HeroSwitch
      size={size}
      isSelected={isSelected}
      onChange={onChange}
      isDisabled={isDisabled}
      className={className}
      aria-label={ariaLabel}
    >
      <HeroSwitch.Content>
        <HeroSwitch.Control>
          <HeroSwitch.Thumb />
        </HeroSwitch.Control>
        {children}
      </HeroSwitch.Content>
    </HeroSwitch>
  );
}

function PluginTextField({
  label,
  description,
  value,
  onChange,
  placeholder,
  type = 'text',
  isDisabled,
  isInvalid,
  errorMessage,
  monospace,
  className,
  onKeyDown,
}: PluginTextFieldProps) {
  return (
    <HeroTextField
      variant="secondary"
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      isInvalid={isInvalid || Boolean(errorMessage)}
      className={joinClass('w-full', className)}
    >
      {label ? <Label className="font-medium text-xs">{label}</Label> : null}
      <Input
        type={type}
        placeholder={placeholder}
        className={monospace ? 'font-mono text-xs' : undefined}
        onKeyDown={onKeyDown ? (event) => onKeyDown(event) : undefined}
      />
      {description && !errorMessage ? <Description className="text-muted text-xs">{description}</Description> : null}
      {errorMessage ? <FieldError>{errorMessage}</FieldError> : null}
    </HeroTextField>
  );
}

function PluginChip({ children, color = 'default', variant = 'soft', size = 'sm', className }: PluginChipProps) {
  return (
    <HeroChip color={color} variant={variant} size={size} className={className}>
      {children}
    </HeroChip>
  );
}

function PluginSpinner({ size = 'sm', className }: PluginSpinnerProps) {
  return <HeroSpinner size={size} className={className} />;
}

function PluginCard({ children, variant = 'surface', className }: PluginCardProps) {
  const base =
    variant === 'bubble' ? 'rounded-xl bg-bubble-in shadow-xs' : 'rounded-2xl border border-separator bg-surface';
  return <div className={joinClass(base, className)}>{children}</div>;
}

function PluginSettingRow({ title, description, children, className }: PluginSettingRowProps) {
  return (
    <div className={joinClass('flex items-center justify-between gap-3 py-1.5', className)}>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-foreground text-sm">{title}</div>
        {description ? <div className="mt-0.5 text-muted text-xs leading-relaxed">{description}</div> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function PluginSeparator({ className }: PluginSeparatorProps) {
  return <HeroSeparator className={className} />;
}

function PluginStack({ children, direction = 'vertical', gap = 'md', align, justify, className }: PluginStackProps) {
  return (
    <div
      className={joinClass(
        'flex',
        direction === 'horizontal' ? 'flex-row' : 'flex-col',
        stackGapClasses[gap],
        align ? stackAlignClasses[align] : undefined,
        justify ? stackJustifyClasses[justify] : undefined,
        className,
      )}
    >
      {children}
    </div>
  );
}

function PluginPopover({
  trigger,
  children,
  isOpen,
  onOpenChange,
  placement = 'top start',
  offset = 10,
  'aria-label': ariaLabel,
  className,
}: PluginPopoverProps) {
  return (
    <HeroPopover isOpen={isOpen} onOpenChange={onOpenChange}>
      {trigger}
      <HeroPopover.Content placement={placement} offset={offset} className={joinClass('app-no-drag', className)}>
        <HeroPopover.Dialog aria-label={ariaLabel} className="p-0 text-sm">
          {children}
        </HeroPopover.Dialog>
      </HeroPopover.Content>
    </HeroPopover>
  );
}

/** HeroUI-backed implementation of `@acidify/cecilia-plugin-sdk/ui` injected into `globalThis.__CECILIA_SDK__`. */
export const extensionUiBridge: CeciliaUiBridge = Object.freeze({
  Button: PluginButton,
  Switch: PluginSwitch,
  TextField: PluginTextField,
  Chip: PluginChip,
  Spinner: PluginSpinner,
  Card: PluginCard,
  SettingRow: PluginSettingRow,
  Separator: PluginSeparator,
  Stack: PluginStack,
  Popover: PluginPopover,
});
