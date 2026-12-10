import { Dropdown, Popover } from '@heroui/react';
import type { ReactNode } from 'react';
import { Pressable } from 'react-aria-components';
import { createPortal } from 'react-dom';

import { QuickReactionStrip, useMessageReactionMenu } from '@/components/ReactionBar';

export interface MenuPosition {
  x: number;
  y: number;
}

/**
 * A desktop context menu opened at the pointer: its trigger is an empty fixed point in document.body so transformed
 * scroll containers (such as virtual lists) do not offset it. Inside a reactable group message, renders the floating
 * quick-reaction capsule directly above the menu (or alone when the message has no other menu items).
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
  /** Whether to attach the enclosing message's quick-reaction capsule; disable for non-message menus like person cards. */
  reactions?: boolean;
  children?: ReactNode;
}) {
  const enclosingReactionMenu = useMessageReactionMenu();
  const reactionMenu = reactions ? enclosingReactionMenu : undefined;
  if (!at) return null;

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

  if (!children) {
    if (!reactionMenu) return null;
    return createPortal(
      <Popover isOpen onOpenChange={(open) => !open && onClose()}>
        {anchor}
        <Popover.Content
          placement="top start"
          offset={6}
          className="app-no-drag rounded-full! bg-transparent! p-0! shadow-none!"
        >
          <Popover.Dialog aria-label="快捷表情回应" className="p-0">
            <QuickReactionStrip menu={reactionMenu} at={at} onClose={onClose} />
          </Popover.Dialog>
        </Popover.Content>
      </Popover>,
      document.body,
    );
  }

  // Keep the menu's own box anchored to the pointer; float the capsule above it unless near the top or right edge.
  const placeCapsuleBelow = at.y < 56;
  const alignCapsuleRight = typeof window !== 'undefined' && at.x + 232 > window.innerWidth - 12;

  return createPortal(
    <Dropdown isOpen onOpenChange={(open) => !open && onClose()}>
      {anchor}
      {reactionMenu ? (
        <Dropdown.Popover
          placement="bottom start"
          offset={2}
          className="app-no-drag min-w-0! overflow-visible! rounded-none! bg-transparent! p-0! shadow-none!"
        >
          <div className="relative">
            <div className={`overflow-hidden rounded-xl bg-overlay shadow-overlay ${className}`}>{children}</div>
            <div
              className={`absolute ${placeCapsuleBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'} ${alignCapsuleRight ? 'right-0' : 'left-0'}`}
            >
              <QuickReactionStrip menu={reactionMenu} at={at} onClose={onClose} />
            </div>
          </div>
        </Dropdown.Popover>
      ) : (
        <Dropdown.Popover placement="bottom start" offset={2} className={`app-no-drag rounded-xl ${className}`}>
          {children}
        </Dropdown.Popover>
      )}
    </Dropdown>,
    document.body,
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
      <Dropdown.Popover offset={2} crossOffset={-6} className={`app-no-drag rounded-xl ${popoverClassName}`}>
        {children}
      </Dropdown.Popover>
    </Dropdown.SubmenuTrigger>
  );
}
