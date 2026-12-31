import { peerKey } from '@acidify/cecilia-core/model/peer';
import { isMarkdownFallbackSegment, summarize } from '@acidify/cecilia-core/model/segment';
import type {
  CeciliaUiBridge,
  PluginAlertDialogProps,
  PluginAvatarProps,
  PluginButtonProps,
  PluginCardProps,
  PluginCheckboxProps,
  PluginChipProps,
  PluginContextMenuProps,
  PluginDialogProps,
  PluginFaceViewProps,
  PluginMessageSegmentsProps,
  PluginPeerAvatarProps,
  PluginPopoverProps,
  PluginQrCodeProps,
  PluginSelectProps,
  PluginSeparatorProps,
  PluginSettingRowProps,
  PluginSkeletonProps,
  PluginSpinnerProps,
  PluginStackAlign,
  PluginStackGap,
  PluginStackJustify,
  PluginStackProps,
  PluginSwitchProps,
  PluginTabsProps,
  PluginTextAreaProps,
  PluginTextFieldProps,
  PluginTooltipProps,
} from '@acidify/cecilia-plugin-sdk/ui';
import {
  Description,
  Dropdown,
  FieldError,
  AlertDialog as HeroAlertDialog,
  Avatar as HeroAvatar,
  Button as HeroButton,
  Checkbox as HeroCheckbox,
  Chip as HeroChip,
  Modal as HeroModal,
  Popover as HeroPopover,
  Select as HeroSelect,
  Separator as HeroSeparator,
  Skeleton as HeroSkeleton,
  Spinner as HeroSpinner,
  Switch as HeroSwitch,
  Tabs as HeroTabs,
  TextArea as HeroTextArea,
  TextField as HeroTextField,
  Tooltip as HeroTooltip,
  Input,
  Label,
  ListBox,
} from '@heroui/react';
import { useState } from 'react';

import { ContextMenu as HostContextMenu, ContextMenuItem as HostContextMenuItem } from '@/components/ContextMenu';
import { FaceView as HostFaceView } from '@/components/FaceView';
import HostPeerAvatar from '@/components/PeerAvatar';
import HostQrCode from '@/components/QrCode';
import { SegmentView } from '@/components/SegmentView';
import {
  MessageTimeSeparator as HostMessageTimeSeparator,
  StaticMessageBubble as HostStaticMessageBubble,
  StaticMessageList as HostStaticMessageList,
} from '@/components/StaticMessageView';
import { useDisplayTextTransform } from '@/lib/extensions/registry';
import { initial } from '@/lib/format';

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

function PluginCheckbox({ isSelected, onChange, isDisabled, label, description, className }: PluginCheckboxProps) {
  return (
    <HeroCheckbox
      variant="secondary"
      isSelected={isSelected}
      onChange={onChange}
      isDisabled={isDisabled}
      className={className}
    >
      <HeroCheckbox.Content>
        <HeroCheckbox.Control>
          <HeroCheckbox.Indicator />
        </HeroCheckbox.Control>
        {label ? <Label>{label}</Label> : null}
      </HeroCheckbox.Content>
      {description ? <Description>{description}</Description> : null}
    </HeroCheckbox>
  );
}

function PluginTextField({
  label,
  labelAction,
  description,
  value,
  onChange,
  placeholder,
  type = 'text',
  maxLength,
  autoFocus,
  spellCheck,
  isDisabled,
  isInvalid,
  errorMessage,
  monospace,
  className,
  inputRef,
  onBlur,
  onKeyDown,
}: PluginTextFieldProps) {
  return (
    <HeroTextField
      variant="secondary"
      value={value}
      maxLength={maxLength}
      onChange={onChange}
      isDisabled={isDisabled}
      isInvalid={isInvalid || Boolean(errorMessage)}
      className={joinClass('w-full', className)}
    >
      {label && labelAction !== undefined ? (
        <div className="flex min-h-8 items-center justify-between gap-4">
          <Label className="font-medium text-xs">{label}</Label>
          {labelAction}
        </div>
      ) : label ? (
        <Label className="font-medium text-xs">{label}</Label>
      ) : null}
      <Input
        ref={inputRef}
        type={type}
        autoFocus={autoFocus}
        spellCheck={spellCheck}
        placeholder={placeholder}
        className={monospace ? 'font-mono text-xs' : undefined}
        onBlur={onBlur}
        onKeyDown={onKeyDown ? (event) => onKeyDown(event) : undefined}
      />
      {description && !errorMessage ? <Description className="text-muted text-xs">{description}</Description> : null}
      {errorMessage ? <FieldError>{errorMessage}</FieldError> : null}
    </HeroTextField>
  );
}

function PluginTextArea({
  label,
  description,
  value,
  onChange,
  placeholder,
  rows = 3,
  isDisabled,
  isInvalid,
  errorMessage,
  monospace,
  className,
}: PluginTextAreaProps) {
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
      <HeroTextArea rows={rows} placeholder={placeholder} className={monospace ? 'font-mono text-xs' : undefined} />
      {description && !errorMessage ? <Description className="text-muted text-xs">{description}</Description> : null}
      {errorMessage ? <FieldError>{errorMessage}</FieldError> : null}
    </HeroTextField>
  );
}

function PluginSelect({
  label,
  description,
  value,
  onChange,
  options,
  placeholder,
  isDisabled,
  className,
}: PluginSelectProps) {
  return (
    <div className={joinClass('flex w-full flex-col gap-1', className)}>
      <HeroSelect
        variant="secondary"
        value={value}
        isDisabled={isDisabled}
        placeholder={placeholder}
        onChange={(next) => {
          if (typeof next === 'string') onChange(next);
        }}
      >
        {label ? <Label className="font-medium text-xs">{label}</Label> : null}
        <HeroSelect.Trigger>
          <HeroSelect.Value />
          <HeroSelect.Indicator />
        </HeroSelect.Trigger>
        <HeroSelect.Popover className="app-no-drag">
          <ListBox>
            {options.map((option) => (
              <ListBox.Item key={option.value} id={option.value} textValue={option.label}>
                {option.label}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </HeroSelect.Popover>
      </HeroSelect>
      {description ? <p className="text-muted text-xs">{description}</p> : null}
    </div>
  );
}

function PluginTabs({
  selectedKey,
  onSelectionChange,
  items,
  size = 'md',
  'aria-label': ariaLabel,
  className,
}: PluginTabsProps) {
  const compact = size === 'sm';
  return (
    <HeroTabs
      selectedKey={selectedKey}
      onSelectionChange={(key) => onSelectionChange(String(key))}
      className={joinClass(compact ? 'shrink-0 gap-0' : undefined, className)}
    >
      <HeroTabs.ListContainer>
        <HeroTabs.List aria-label={ariaLabel}>
          {items.map((item) => (
            <HeroTabs.Tab
              key={item.id}
              id={item.id}
              className={compact ? 'h-7 w-auto shrink-0 whitespace-nowrap px-3 text-xs' : undefined}
            >
              {item.label}
              <HeroTabs.Indicator />
            </HeroTabs.Tab>
          ))}
        </HeroTabs.List>
      </HeroTabs.ListContainer>
      {items.map((item) =>
        item.content !== undefined ? (
          <HeroTabs.Panel key={item.id} id={item.id}>
            {item.content}
          </HeroTabs.Panel>
        ) : null,
      )}
    </HeroTabs>
  );
}

function PluginChip({ children, color = 'default', variant = 'soft', size = 'sm', title, className }: PluginChipProps) {
  return (
    <HeroChip color={color} variant={variant} size={size} title={title} className={className}>
      {children}
    </HeroChip>
  );
}

function PluginAvatar({ src, name, fallback, size = 'sm', className }: PluginAvatarProps) {
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const showImage = Boolean(src) && brokenSrc !== src;
  return (
    <HeroAvatar size={size} color="accent" variant="soft" className={joinClass('shrink-0', className)}>
      {showImage && src ? (
        <HeroAvatar.Image
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBrokenSrc(src)}
        />
      ) : null}
      <HeroAvatar.Fallback>{fallback ?? (name ? initial(name) : '')}</HeroAvatar.Fallback>
    </HeroAvatar>
  );
}

function PluginPeerAvatar(props: PluginPeerAvatarProps) {
  return <HostPeerAvatar {...props} />;
}

function PluginSkeleton({ className }: PluginSkeletonProps) {
  return <HeroSkeleton className={className} />;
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

function PluginTooltip({ content, children, placement = 'top' }: PluginTooltipProps) {
  return (
    <HeroTooltip delay={300}>
      {children}
      <HeroTooltip.Content placement={placement} className="app-no-drag text-xs">
        {content}
      </HeroTooltip.Content>
    </HeroTooltip>
  );
}

function PluginDialog({
  isOpen,
  onClose,
  title,
  children,
  footer,
  isDismissable = true,
  scroll,
  chrome = 'default',
  className,
}: PluginDialogProps) {
  return (
    <HeroModal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={isDismissable}
      className="app-no-drag"
    >
      <HeroModal.Container scroll={scroll}>
        {chrome === 'none' ? (
          <HeroModal.Dialog className={joinClass('overflow-hidden rounded-2xl bg-background p-0', className)}>
            {children}
          </HeroModal.Dialog>
        ) : (
          <HeroModal.Dialog className={joinClass('w-96 max-w-[calc(100vw-2rem)]', className)}>
            {title !== undefined ? (
              <HeroModal.Header>
                <HeroModal.Heading>{title}</HeroModal.Heading>
              </HeroModal.Header>
            ) : null}
            <HeroModal.Body className="text-foreground">{children}</HeroModal.Body>
            {footer !== undefined ? <HeroModal.Footer>{footer}</HeroModal.Footer> : null}
          </HeroModal.Dialog>
        )}
      </HeroModal.Container>
    </HeroModal.Backdrop>
  );
}

function PluginAlertDialog({
  isOpen,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger,
  isPending,
  onCancel,
  onConfirm,
}: PluginAlertDialogProps) {
  return (
    <HeroAlertDialog.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && !isPending && onCancel()}
      className="app-no-drag"
    >
      <HeroAlertDialog.Container>
        <HeroAlertDialog.Dialog className="w-88 max-w-[calc(100vw-2rem)]">
          <HeroAlertDialog.Header>
            <HeroAlertDialog.Heading>{title}</HeroAlertDialog.Heading>
          </HeroAlertDialog.Header>
          {description !== undefined ? (
            <HeroAlertDialog.Body>
              <p className="text-muted text-sm">{description}</p>
            </HeroAlertDialog.Body>
          ) : null}
          <HeroAlertDialog.Footer className="flex justify-end gap-2">
            <HeroButton variant="secondary" size="sm" isDisabled={isPending} onPress={onCancel}>
              {cancelLabel}
            </HeroButton>
            <HeroButton variant={danger ? 'danger' : 'primary'} size="sm" isPending={isPending} onPress={onConfirm}>
              {confirmLabel}
            </HeroButton>
          </HeroAlertDialog.Footer>
        </HeroAlertDialog.Dialog>
      </HeroAlertDialog.Container>
    </HeroAlertDialog.Backdrop>
  );
}

function PluginContextMenu({
  at,
  onClose,
  items,
  'aria-label': ariaLabel = '上下文菜单',
  className,
  onAction,
  includeMessageHeader = false,
}: PluginContextMenuProps) {
  const disabledKeys = items
    .filter(
      (item): item is Extract<(typeof items)[number], { id: string }> =>
        item.type !== 'separator' && Boolean(item.isDisabled),
    )
    .map((item) => item.id);

  return (
    <HostContextMenu at={at} onClose={onClose} reactions={includeMessageHeader} className={className}>
      {items.length > 0 ? (
        <Dropdown.Menu
          aria-label={ariaLabel}
          autoFocus="first"
          className="gap-0.5"
          disabledKeys={disabledKeys.length > 0 ? disabledKeys : undefined}
          onAction={(key) => {
            const id = String(key);
            onClose();
            const matched = items.find((item) => item.type !== 'separator' && item.id === id);
            if (matched && matched.type !== 'separator') {
              matched.onAction?.();
            }
            onAction?.(id);
          }}
        >
          {items.map((item, index) =>
            item.type === 'separator' ? (
              <HeroSeparator key={item.id ?? `sep-${index}`} />
            ) : (
              <HostContextMenuItem
                key={item.id}
                id={item.id}
                icon={item.icon}
                label={item.label}
                variant={item.variant}
              />
            ),
          )}
        </Dropdown.Menu>
      ) : null}
    </HostContextMenu>
  );
}

function PluginQrCode(props: PluginQrCodeProps) {
  return <HostQrCode {...props} />;
}

function PluginFaceView({ faceId, summary = '[表情]', mode = 'preview', size = 'md' }: PluginFaceViewProps) {
  return <HostFaceView faceId={faceId} summary={summary} mode={mode} size={size} />;
}

function PluginMessageSegments({ segments, peer, outgoing, className }: PluginMessageSegmentsProps) {
  const transformText = useDisplayTextTransform();
  const hasMarkdown = segments.some((segment) => segment.type === 'markdown');
  const peerId = peer ? peerKey(peer) : undefined;
  const fileContext = peer ? { peer, outgoing: outgoing ?? false } : undefined;
  return (
    <div className={joinClass('whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed', className)}>
      {segments.map((segment, index) => {
        if (isMarkdownFallbackSegment(segment, hasMarkdown)) return null;
        if (segment.type === 'reply') {
          const preview = summarize(segment.segments);
          return (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: read-only segments never reorder
              key={index}
              className="mb-1.5 rounded-lg border-accent/60 border-l-2 bg-default/70 px-2 py-1 text-muted text-xs"
            >
              {segment.senderName ? <span className="mr-1 font-medium">{segment.senderName}:</span> : null}
              <span>{preview || '[引用消息]'}</span>
            </div>
          );
        }
        return (
          <SegmentView
            // biome-ignore lint/suspicious/noArrayIndexKey: read-only segments never reorder
            key={index}
            segment={segment}
            peer={peerId}
            outgoing={outgoing}
            transformText={transformText}
            faceSize="sm"
            fileContext={fileContext}
          />
        );
      })}
    </div>
  );
}

/** HeroUI-backed implementation of `@acidify/cecilia-plugin-sdk/ui` injected into `globalThis.__CECILIA_SDK__`. */
export const extensionUiBridge: CeciliaUiBridge = Object.freeze({
  Button: PluginButton,
  Switch: PluginSwitch,
  Checkbox: PluginCheckbox,
  TextField: PluginTextField,
  TextArea: PluginTextArea,
  Select: PluginSelect,
  Tabs: PluginTabs,
  Chip: PluginChip,
  Avatar: PluginAvatar,
  PeerAvatar: PluginPeerAvatar,
  Skeleton: PluginSkeleton,
  Spinner: PluginSpinner,
  Card: PluginCard,
  SettingRow: PluginSettingRow,
  Separator: PluginSeparator,
  Stack: PluginStack,
  Popover: PluginPopover,
  Tooltip: PluginTooltip,
  Dialog: PluginDialog,
  AlertDialog: PluginAlertDialog,
  ContextMenu: PluginContextMenu,
  QrCode: PluginQrCode,
  FaceView: PluginFaceView,
  MessageSegments: PluginMessageSegments,
  MessageBubble: HostStaticMessageBubble,
  MessageList: HostStaticMessageList,
  MessageTimeSeparator: HostMessageTimeSeparator,
});
