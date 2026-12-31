import { Dropdown, Popover } from '@heroui/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Pressable } from 'react-aria-components';
import { createPortal } from 'react-dom';

import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { useMessageRowContext } from '@/lib/extensions/message-context';
import { filterSlotEntries, useSlotEntries } from '@/lib/extensions/registry';
import type { SlotContribution, SlotPropsMap } from '@/lib/extensions/types';
import { isMac } from '@/lib/preferences';

export interface MenuPosition {
  x: number;
  y: number;
}

interface PendingContextMenu {
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  button: number;
  buttons: number;
}

/**
 * Renders an open context menu as a non-modal popover paired with an explicit backdrop so React Aria does not mark the
 * rest of the page `inert` (which would clear active text selections in Chromium). Secondary clicks inside the menu
 * (or any open submenu) keep it open, while secondary clicks outside close it and forward the `contextmenu` event to
 * the underlying element once the backdrop has unmounted.
 */
function OpenContextMenu({
  at,
  onClose,
  className,
  headerEntries,
  headerProps,
  children,
}: {
  at: MenuPosition;
  onClose: () => void;
  className: string;
  headerEntries: readonly SlotContribution<'context-menu.message-header'>[];
  headerProps: SlotPropsMap['context-menu.message-header'] | undefined;
  children: ReactNode;
}) {
  const popoverRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pendingRef = useRef<PendingContextMenu | null>(null);

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const popover = popoverRef.current;
      // React Aria mounts root popovers and their portaled submenus inside a shared group wrapper div.
      const parent = popover?.parentElement;
      const menuGroup = parent && parent !== document.body ? parent : popover;
      if (event.target instanceof Node && menuGroup?.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      pendingRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        button: event.button,
        buttons: event.buttons,
      };
      onCloseRef.current();
    };

    document.addEventListener('contextmenu', onContextMenu, true);
    return () => {
      document.removeEventListener('contextmenu', onContextMenu, true);
      const pending = pendingRef.current;
      if (!pending) return;
      pendingRef.current = null;
      // Wait for React to finish unmounting the backdrop and menu before hit-testing the underlying target.
      queueMicrotask(() => {
        const target = document.elementFromPoint(pending.clientX, pending.clientY);
        if (!target) return;
        target.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            view: window,
            ...pending,
          }),
        );
      });
    };
  }, []);

  const anchor = (
    <Pressable>
      <span
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none fixed size-0"
        style={{ left: at.x, top: at.y }}
      />
    </Pressable>
  );

  // Marked as top-layer so clicking outside the menu inside a parent Modal dismisses only the menu, not the Modal.
  const underlay = (
    <div
      aria-hidden="true"
      data-react-aria-top-layer=""
      className="app-no-drag fixed inset-0 z-(--z-index-overlay)"
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse') return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const isContextClick = event.button === 2 || (isMac && event.button === 0 && event.ctrlKey);
        if (!isContextClick) onClose();
      }}
    />
  );

  const hasHeader = headerProps !== undefined && headerEntries.length > 0;
  const headerContent = hasHeader
    ? headerEntries.map((entry) => (
        <ExtensionErrorBoundary key={`${entry.extensionId}:${entry.id}`} extensionId={entry.extensionId}>
          {entry.render(headerProps)}
        </ExtensionErrorBoundary>
      ))
    : null;

  if (!children) {
    if (!hasHeader) return null;
    return createPortal(
      <>
        {underlay}
        <Popover isOpen onOpenChange={(open) => !open && onClose()}>
          {anchor}
          <Popover.Content
            ref={popoverRef}
            isNonModal
            data-react-aria-top-layer=""
            placement="top start"
            offset={6}
            className="app-no-drag rounded-full! bg-transparent! p-0! shadow-none!"
          >
            <Popover.Dialog aria-label="快捷操作" className="p-0">
              {headerContent}
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
      </>,
      document.body,
    );
  }

  // Keep the menu's own box anchored to the pointer; float the capsule above it unless near the top or right edge.
  const placeCapsuleBelow = at.y < 56;
  const alignCapsuleRight = typeof window !== 'undefined' && at.x + 232 > window.innerWidth - 12;

  return createPortal(
    <>
      {underlay}
      <Dropdown isOpen onOpenChange={(open) => !open && onClose()}>
        {anchor}
        {hasHeader ? (
          <Dropdown.Popover
            ref={popoverRef}
            isNonModal
            data-react-aria-top-layer=""
            placement="bottom start"
            offset={2}
            className="app-no-drag min-w-0! overflow-visible! rounded-none! bg-transparent! p-0! shadow-none!"
          >
            <div className="relative">
              <div
                className={`overflow-hidden rounded-xl border border-separator bg-overlay shadow-overlay ${className}`}
              >
                {children}
              </div>
              <div
                className={`absolute ${placeCapsuleBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'} ${alignCapsuleRight ? 'right-0' : 'left-0'}`}
              >
                {headerContent}
              </div>
            </div>
          </Dropdown.Popover>
        ) : (
          <Dropdown.Popover
            ref={popoverRef}
            isNonModal
            data-react-aria-top-layer=""
            placement="bottom start"
            offset={2}
            className={`app-no-drag rounded-xl border border-separator ${className}`}
          >
            {children}
          </Dropdown.Popover>
        )}
      </Dropdown>
    </>,
    document.body,
  );
}

/**
 * A desktop context menu opened at the pointer: its trigger is an empty fixed point in document.body so transformed
 * scroll containers (such as virtual lists) do not offset it. Inside a message row, renders any extension-contributed
 * floating header capsule directly above the menu (or alone when the message has no other menu items).
 */
export function ContextMenu({
  at,
  onClose,
  className = 'min-w-28',
  reactions = true,
  children,
}: {
  at: MenuPosition | undefined;
  onClose: () => void;
  className?: string;
  /** Whether to attach message context-menu header extensions; disable for non-message menus like person cards. */
  reactions?: boolean;
  children?: ReactNode;
}) {
  const rowContext = useMessageRowContext();
  const slotEntries = useSlotEntries('context-menu.message-header');
  const headerProps: SlotPropsMap['context-menu.message-header'] | undefined =
    at && reactions && rowContext
      ? {
          message: rowContext.message,
          at,
          onClose,
        }
      : undefined;
  const headerEntries = headerProps ? filterSlotEntries(slotEntries, headerProps) : [];
  if (!at || (!children && headerEntries.length === 0)) return null;

  return (
    <OpenContextMenu
      at={at}
      onClose={onClose}
      className={className}
      headerEntries={headerEntries}
      headerProps={headerProps}
    >
      {children}
    </OpenContextMenu>
  );
}

/** One row in a context menu, tighter than HeroUI's default dropdown items. */
export function ContextMenuItem({
  id,
  icon,
  label,
  variant = 'default',
}: {
  id: string;
  icon?: ReactNode;
  label: string;
  variant?: 'default' | 'danger';
}) {
  return (
    <Dropdown.Item
      id={id}
      variant={variant}
      textValue={label}
      className={`min-h-7 gap-2 rounded-lg px-2 py-1 text-[13px] ${variant === 'danger' ? 'text-danger' : ''}`}
    >
      {icon}
      {label}
    </Dropdown.Item>
  );
}

/** One row in a context menu that opens a secondary dropdown on hover, click, or ArrowRight. */
export function ContextSubmenu({
  id,
  icon,
  label,
  variant = 'default',
  popoverClassName = 'min-w-32',
  children,
}: {
  id: string;
  icon?: ReactNode;
  label: string;
  variant?: 'default' | 'danger';
  popoverClassName?: string;
  children: ReactNode;
}) {
  return (
    <Dropdown.SubmenuTrigger>
      <Dropdown.Item
        id={id}
        variant={variant}
        textValue={label}
        className={`min-h-7 gap-2 rounded-lg py-1 pr-7 pl-2 text-[13px] data-[open=true]:bg-default ${variant === 'danger' ? 'text-danger' : ''}`}
      >
        {icon}
        {label}
        <Dropdown.SubmenuIndicator />
      </Dropdown.Item>
      <Dropdown.Popover
        data-react-aria-top-layer=""
        offset={2}
        crossOffset={-6}
        className={`app-no-drag rounded-xl border border-separator ${popoverClassName}`}
      >
        {children}
      </Dropdown.Popover>
    </Dropdown.SubmenuTrigger>
  );
}
