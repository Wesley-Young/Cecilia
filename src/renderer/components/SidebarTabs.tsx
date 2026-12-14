import { Compass, MessagesSquare, Settings, Users } from 'lucide-react';
import { type KeyboardEvent, useRef } from 'react';

import { useIncreaseCount } from '@/components/useIncreaseCount';
import type { RegisteredNavView } from '@/lib/extensions/registry';

export type BuiltinSidebarTab = 'chats' | 'contacts' | 'qzone' | 'settings';
export type SidebarTab = BuiltinSidebarTab | (string & {});

const builtinTabs: readonly BuiltinSidebarTab[] = ['chats', 'contacts', 'qzone', 'settings'];
export const tabLabels = { chats: '会话', contacts: '联系人', qzone: '空间', settings: '设置' } satisfies Record<
  BuiltinSidebarTab,
  string
>;

const tabIcons = {
  chats: MessagesSquare,
  contacts: Users,
  qzone: Compass,
  settings: Settings,
} satisfies Record<BuiltinSidebarTab, typeof MessagesSquare>;

interface Props {
  active: SidebarTab;
  /** Whether the built-in Qzone tab is shown in the navigation bar. */
  showQzone?: boolean;
  /** Extension-contributed top-level navigation views rendered alongside the built-in tabs. */
  extraViews?: readonly RegisteredNavView[];
  /** Total unread messages across non-muted conversations, shown on the chats tab icon. */
  unreadCount?: number;
  /** Whether a newer Cecilia version is available or ready to install. */
  hasUpdate?: boolean;
  onChange: (tab: SidebarTab) => void;
  /** Called when the already-active chats tab is clicked again, to locate unread conversations or return to the top. */
  onChatsReclick?: () => void;
}

export function navViewTabId(view: Pick<RegisteredNavView, 'extensionId' | 'id'>): string {
  return `ext:${view.extensionId}:${view.id}`;
}

/** Telegram-style bottom tab bar at the foot of the sidebar to switch between main views. */
export default function SidebarTabs({
  active,
  showQzone = true,
  extraViews = [],
  unreadCount = 0,
  hasUpdate = false,
  onChange,
  onChatsReclick,
}: Props) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const unreadIncreases = useIncreaseCount(unreadCount);
  const visibleBuiltinTabs = showQzone ? builtinTabs : builtinTabs.filter((id) => id !== 'qzone');
  const allTabIds: SidebarTab[] = [...visibleBuiltinTabs, ...extraViews.map((entry) => navViewTabId(entry))];
  const activeIndex = allTabIds.indexOf(active);
  const tabCount = allTabIds.length;

  const move = (next: SidebarTab) => {
    onChange(next);
    refs.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = allTabIds.indexOf(active);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const base = index === -1 ? (offset > 0 ? -1 : 0) : index;
      const next = allTabIds[(base + offset + tabCount) % tabCount];
      if (next) move(next);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const first = allTabIds[0];
      if (first) move(first);
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = allTabIds.at(-1);
      if (last) move(last);
    }
  };

  return (
    <div
      role="tablist"
      aria-label="主视图"
      onKeyDown={onKeyDown}
      style={{ gridTemplateColumns: `repeat(${tabCount}, minmax(0, 1fr))` }}
      className="relative grid shrink-0 gap-1 border-separator border-t px-3 py-1.5"
    >
      {/* One highlight slides under the selected tab, a column (plus the gap) per step. */}
      {activeIndex >= 0 && (
        <span
          aria-hidden="true"
          style={{
            translate: `calc(${activeIndex} * (100% + 0.25rem)) 0`,
            width: `calc((100% - 1.5rem - ${(tabCount - 1) * 0.25}rem) / ${tabCount})`,
          }}
          className="pointer-events-none absolute inset-y-1.5 left-3 rounded-xl bg-accent-soft transition-[translate,width] duration-280 ease-spring-gentle motion-reduce:transition-none"
        />
      )}
      {visibleBuiltinTabs.map((id) => {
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
            className={`relative flex cursor-pointer items-center justify-center rounded-xl py-2 outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus ${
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
      {extraViews.map((entry) => {
        const id = navViewTabId(entry);
        const selected = id === active;
        return (
          <button
            key={id}
            ref={(element) => {
              refs.current[id] = element;
            }}
            type="button"
            role="tab"
            title={entry.view.title}
            aria-label={entry.view.title}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            className={`relative flex cursor-pointer items-center justify-center rounded-xl py-2 outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus ${
              selected ? 'text-accent-soft-foreground' : 'text-muted hover:bg-default-hover hover:text-foreground'
            }`}
          >
            <span className="relative inline-flex">{entry.view.icon}</span>
          </button>
        );
      })}
    </div>
  );
}
