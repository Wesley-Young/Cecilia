import { MessagesSquare, Settings, Users } from 'lucide-react';
import { type KeyboardEvent, useRef } from 'react';

export type SidebarTab = 'chats' | 'contacts' | 'settings';

const tabs: readonly SidebarTab[] = ['chats', 'contacts', 'settings'];
const tabLabels = { chats: '会话', contacts: '联系人', settings: '设置' } satisfies Record<SidebarTab, string>;

const tabIcons = {
  chats: MessagesSquare,
  contacts: Users,
  settings: Settings,
} satisfies Record<SidebarTab, typeof MessagesSquare>;

interface Props {
  active: SidebarTab;
  onChange: (tab: SidebarTab) => void;
}

/** Telegram-style bottom tab bar at the foot of the sidebar to switch between main views. */
export default function SidebarTabs({ active, onChange }: Props) {
  const refs = useRef<Partial<Record<SidebarTab, HTMLButtonElement | null>>>({});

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
      className="grid shrink-0 grid-cols-3 gap-1 border-separator border-t px-2 py-1.5"
    >
      {tabs.map((id) => {
        const selected = id === active;
        const Icon = tabIcons[id];
        return (
          <button
            key={id}
            ref={(element) => {
              refs.current[id] = element;
            }}
            type="button"
            role="tab"
            aria-label={tabLabels[id]}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            className={`flex cursor-pointer items-center justify-center rounded-xl py-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
              selected
                ? 'bg-accent-soft text-accent-soft-foreground'
                : 'text-muted hover:bg-default-hover hover:text-foreground'
            }`}
          >
            <Icon className="size-5" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
