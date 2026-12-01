import { Dropdown } from '@heroui/react';
import type { ReactNode } from 'react';
import { Pressable } from 'react-aria-components';
import { createPortal } from 'react-dom';

export interface MenuPosition {
  x: number;
  y: number;
}

/**
 * A desktop context menu opened at the pointer: its trigger is an empty fixed point in document.body so transformed
 * scroll containers (such as virtual lists) do not offset it.
 */
export function ContextMenu({
  at,
  onClose,
  className = 'min-w-28',
  children,
}: {
  at: MenuPosition | undefined;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  if (!at) return null;
  return createPortal(
    <Dropdown isOpen onOpenChange={(open) => !open && onClose()}>
      <Pressable>
        <span
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none fixed size-0"
          style={{ left: at.x, top: at.y }}
        />
      </Pressable>
      <Dropdown.Popover placement="bottom start" offset={2} className={`app-no-drag rounded-xl ${className}`}>
        {children}
      </Dropdown.Popover>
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
  icon: ReactNode;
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
