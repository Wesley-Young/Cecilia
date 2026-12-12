import { MessagesSquare, Settings, Users } from 'lucide-react';
import { type KeyboardEvent, useRef } from 'react';

import { useIncreaseCount } from '@/components/useIncreaseCount';

export type SidebarTab = 'chats' | 'contacts' | 'settings';

const tabs: readonly SidebarTab[] = ['chats', 'contacts', 'settings'];
export const tabLabels = { chats: '会话', contacts: '联系人', settings: '设置' } satisfies Record<SidebarTab, string>;

const tabIcons = {
  chats: MessagesSquare,
  contacts: Users,
  settings: Settings,
} satisfies Record<SidebarTab, typeof MessagesSquare>;

interface Props {
  active: SidebarTab;
  /** Total unread messages across non-muted conversations, shown on the chats tab icon. */
  unreadCount?: number;
  /** Whether a newer Cecilia version is available or ready to install. */
  hasUpdate?: boolean;
  onChange: (tab: SidebarTab) => void;
  /** Called when the already-active chats tab is clicked again, to locate unread conversations or return to the top. */
  onChatsReclick?: () => void;
}

/** Telegram-style bottom tab bar at the foot of the sidebar to switch between main views. */
export default function SidebarTabs({ active, unreadCount = 0, hasUpdate = false, onChange, onChatsReclick }: Props) {
  const refs = useRef<Partial<Record<SidebarTab, HTMLButtonElement | null>>>({});
  const unreadIncreases = useIncreaseCount(unreadCount);
  const activeIndex = tabs.indexOf(active);

  const move = (next: SidebarTab) => {
    onChange(next);
    refs.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.indexOf(active);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const next = tabs[(index + offset + tabs.length) % tabs.length];
      if (next) move(next);
    } else if (event.key === 'Home') {
      event.preventDefault();
      move('chats');
    } else if (event.key === 'End') {
      event.preventDefault();
      move('settings');
    }
  };

  return (
    <div
      role="tablist"
      aria-label="主视图"
      onKeyDown={onKeyDown}
      className="relative grid shrink-0 grid-cols-3 gap-1 border-separator border-t px-2 py-1.5"
    >
      {/* One highlight slides under the selected tab, a column (plus the gap) per step. */}
      <span
        aria-hidden="true"
        style={{ translate: `calc(${activeIndex} * (100% + 0.25rem)) 0` }}
        className="pointer-events-none absolute inset-y-1.5 left-2 w-[calc((100%-1.5rem)/3)] rounded-xl bg-accent-soft transition-[translate] duration-250 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none"
      />
      {tabs.map((id) => {
        const selected = id === active;
        const Icon = tabIcons[id];
        const badge = id === 'chats' ? unreadCount : 0;
        const badgeText = badge > 99 ? '99+' : String(badge);
        const showUpdateDot = id === 'settings' && hasUpdate;
        const canReclick = id === 'chats' && selected && onChatsReclick !== undefined;
        return (
          <button
            key={id}
            ref={(element) => {
              refs.current[id] = element;
            }}
            type="button"
            role="tab"
            title={canReclick && badge > 0 ? '定位未读会话' : undefined}
            aria-label={
              badge > 0
                ? `${tabLabels[id]}，${badge} 条未读`
                : showUpdateDot
                  ? `${tabLabels[id]}，有可用更新`
                  : tabLabels[id]
            }
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => {
              if (canReclick) {
                onChatsReclick();
              } else {
                onChange(id);
              }
            }}
            className={`relative flex cursor-pointer items-center justify-center rounded-xl py-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
              selected
                ? `text-accent-soft-foreground ${canReclick ? 'hover:bg-accent-soft-hover' : ''}`
                : 'text-muted hover:bg-default-hover hover:text-foreground'
            }`}
          >
            <span className="relative inline-flex">
              <Icon className="size-5" aria-hidden="true" />
              {badge > 0 && (
                <span
                  key={unreadIncreases}
                  aria-hidden="true"
                  className={`pointer-events-none absolute -top-1.5 left-3 ${unreadIncreases > 0 ? 'motion-safe:animate-pop' : ''} min-w-4 rounded-full bg-accent px-1 text-center font-medium text-[10px] text-accent-foreground leading-4 tabular-nums`}
                >
                  {badgeText}
                </span>
              )}
              {showUpdateDot && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-0.5 -right-0.5 size-2 rounded-full bg-accent ring-2 ring-sidebar"
                />
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
