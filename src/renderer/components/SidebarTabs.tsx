import { Dropdown, Popover, toast } from '@heroui/react';
import { Bookmark, Check, CircleEllipsis, Compass, MessagesSquare, PinOff, Settings, Users } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, type ReactNode, useRef, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useIncreaseCount } from '@/components/useIncreaseCount';
import type { RegisteredNavView } from '@/lib/extensions/registry';
import { maxPinnedNavModules } from '@/lib/preferences';

export type BuiltinSidebarTab = 'chats' | 'contacts' | 'qzone' | 'collections' | 'settings';
export type SidebarTab = BuiltinSidebarTab | (string & {});

export const tabLabels = {
  chats: '会话',
  contacts: '联系人',
  qzone: '空间',
  collections: '收藏',
  settings: '设置',
} satisfies Record<BuiltinSidebarTab, string>;

export interface SidebarNavModule {
  id: SidebarTab;
  title: string;
  icon: ReactNode;
}

export function navViewTabId(view: Pick<RegisteredNavView, 'extensionId' | 'id'>): string {
  return `ext:${view.extensionId}:${view.id}`;
}

/** Builds the unified pool of pinnable standalone modules (built-in QQ modules + extension nav views). */
export function buildNavModules(extraViews: readonly RegisteredNavView[]): SidebarNavModule[] {
  return [
    { id: 'qzone', title: tabLabels.qzone, icon: <Compass className="size-5" aria-hidden="true" /> },
    { id: 'collections', title: tabLabels.collections, icon: <Bookmark className="size-5" aria-hidden="true" /> },
    ...extraViews.map((entry) => ({
      id: navViewTabId(entry),
      title: entry.view.title,
      icon: entry.view.icon,
    })),
  ];
}

interface Props {
  active: SidebarTab;
  /** All standalone modules (built-in + extension nav views) eligible for pinning or the More menu. */
  modules: readonly SidebarNavModule[];
  /** Module IDs currently pinned into the bottom bar (capped at `maxPinnedNavModules`). */
  pinnedModuleIds: readonly string[];
  /** Whether the overflow "More" button is shown when unpinned modules exist. */
  showMoreButton?: boolean;
  /** Total unread messages across non-muted conversations, shown on the chats tab icon. */
  unreadCount?: number;
  /** Total unread friend and group requests, shown on the contacts tab icon. */
  contactUnreadCount?: number;
  /** Whether a newer Cecilia version is available or ready to install. */
  hasUpdate?: boolean;
  onChange: (tab: SidebarTab) => void;
  onTogglePin: (moduleId: string) => { ok: true; pinned: boolean } | { ok: false; reason: 'limit' };
  /** Called when the already-active chats tab is clicked again, to locate unread conversations or return to the top. */
  onChatsReclick?: () => void;
}

const moreSlotId = '__more__';

/**
 * Telegram-style bottom navigation bar: anchors Chats and Contacts on the left and Settings on the right, displays up
 * to `maxPinnedNavModules` user-pinned standalone modules in the middle, and collects remaining modules in a More
 * popover so future QQ features and plugins never crowd the 288px sidebar.
 */
export default function SidebarTabs({
  active,
  modules,
  pinnedModuleIds,
  showMoreButton = true,
  unreadCount = 0,
  contactUnreadCount = 0,
  hasUpdate = false,
  onChange,
  onTogglePin,
  onChatsReclick,
}: Props) {
  const refs = useRef<Record<string, HTMLElement | null>>({});
  const unreadIncreases = useIncreaseCount(unreadCount);
  const contactUnreadIncreases = useIncreaseCount(contactUnreadCount);
  const [moreOpen, setMoreOpen] = useState(false);
  const [pinMenu, setPinMenu] = useState<{ at: MenuPosition; module: SidebarNavModule } | undefined>();

  const moduleById = new Map(modules.map((entry) => [entry.id, entry] as const));
  const pinnedModules: SidebarNavModule[] = [];
  for (const id of pinnedModuleIds) {
    const entry = moduleById.get(id);
    if (entry && pinnedModules.length < maxPinnedNavModules) pinnedModules.push(entry);
  }
  const pinnedIdSet = new Set(pinnedModules.map((entry) => entry.id));
  const unpinnedModules = modules.filter((entry) => !pinnedIdSet.has(entry.id));
  const showMore = showMoreButton && unpinnedModules.length > 0;
  const activeUnpinned = showMore ? unpinnedModules.find((entry) => entry.id === active) : undefined;

  const slots: string[] = [
    'chats',
    'contacts',
    ...pinnedModules.map((entry) => entry.id),
    ...(showMore ? [moreSlotId] : []),
    'settings',
  ];
  const activeSlot = activeUnpinned ? moreSlotId : active;
  const activeIndex = slots.indexOf(activeSlot);
  const tabCount = slots.length;

  const moveFocus = (nextSlot: string) => {
    refs.current[nextSlot]?.focus();
    if (nextSlot === moreSlotId) {
      setMoreOpen(true);
    } else {
      setMoreOpen(false);
      onChange(nextSlot);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = slots.indexOf(activeSlot);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const base = index === -1 ? (offset > 0 ? -1 : 0) : index;
      const next = slots[(base + offset + tabCount) % tabCount];
      if (next) moveFocus(next);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const first = slots[0];
      if (first) moveFocus(first);
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = slots.at(-1);
      if (last) moveFocus(last);
    }
  };

  const handleTogglePin = (module: SidebarNavModule) => {
    const result = onTogglePin(module.id);
    if (!result.ok) {
      toast(`最多固定 ${maxPinnedNavModules} 个到导航栏`);
      return;
    }
    toast(result.pinned ? `已将「${module.title}」固定到导航栏` : `已取消固定「${module.title}」`);
  };

  const openPinnedContextMenu = (module: SidebarNavModule) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setPinMenu({ at: { x: event.clientX, y: event.clientY }, module });
  };

  const renderCoreButton = (id: 'chats' | 'contacts' | 'settings') => {
    const selected = id === active;
    const Icon = id === 'chats' ? MessagesSquare : id === 'contacts' ? Users : Settings;
    const badge = id === 'chats' ? unreadCount : id === 'contacts' ? contactUnreadCount : 0;
    const badgeIncreases = id === 'chats' ? unreadIncreases : id === 'contacts' ? contactUnreadIncreases : 0;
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
        title={canReclick && badge > 0 ? '定位未读会话' : tabLabels[id]}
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
          if (canReclick) onChatsReclick();
          else onChange(id);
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
              key={badgeIncreases}
              aria-hidden="true"
              className={`pointer-events-none absolute -top-1.5 left-3 ${badgeIncreases > 0 ? 'motion-safe:animate-pop' : ''} min-w-4 rounded-full bg-accent px-1 text-center font-medium text-[10px] text-accent-foreground leading-4 tabular-nums`}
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
  };

  return (
    <>
      <div
        role="tablist"
        aria-label="主视图"
        onKeyDown={onKeyDown}
        style={{ gridTemplateColumns: `repeat(${tabCount}, minmax(0, 1fr))` }}
        className="relative grid shrink-0 gap-1 border-separator border-t px-3 py-1.5"
      >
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

        {renderCoreButton('chats')}
        {renderCoreButton('contacts')}

        {pinnedModules.map((module) => {
          const selected = module.id === active;
          return (
            <button
              key={module.id}
              ref={(element) => {
                refs.current[module.id] = element;
              }}
              type="button"
              role="tab"
              title={module.title}
              aria-label={module.title}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(module.id)}
              onContextMenu={openPinnedContextMenu(module)}
              className={`relative flex cursor-pointer items-center justify-center rounded-xl py-2 outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus ${
                selected ? 'text-accent-soft-foreground' : 'text-muted hover:bg-default-hover hover:text-foreground'
              }`}
            >
              <span className="relative inline-flex">{module.icon}</span>
            </button>
          );
        })}

        {showMore && (
          <Popover isOpen={moreOpen} onOpenChange={setMoreOpen}>
            <Popover.Trigger
              ref={(element) => {
                refs.current[moreSlotId] = element;
              }}
              role="tab"
              title={activeUnpinned ? `${activeUnpinned.title}（更多）` : '更多'}
              aria-label={activeUnpinned ? `更多，当前为${activeUnpinned.title}` : '更多'}
              aria-selected={Boolean(activeUnpinned)}
              tabIndex={activeUnpinned ? 0 : -1}
              className={`relative flex cursor-pointer items-center justify-center rounded-xl py-2 outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus ${
                activeUnpinned
                  ? 'text-accent-soft-foreground'
                  : moreOpen
                    ? 'bg-default-hover text-foreground'
                    : 'text-muted hover:bg-default-hover hover:text-foreground'
              }`}
            >
              <span className="relative inline-flex">
                {activeUnpinned ? activeUnpinned.icon : <CircleEllipsis className="size-5" aria-hidden="true" />}
              </span>
            </Popover.Trigger>
            <Popover.Content
              placement="top"
              offset={8}
              className="app-no-drag min-w-32 max-w-44 rounded-xl p-1 shadow-overlay"
            >
              <Popover.Dialog aria-label="更多视图" className="p-0 outline-none">
                <div className="flex flex-col gap-0.5">
                  {unpinnedModules.map((module) => {
                    const selected = module.id === active;
                    return (
                      <button
                        key={module.id}
                        type="button"
                        onClick={() => {
                          onChange(module.id);
                          setMoreOpen(false);
                        }}
                        className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
                          selected ? 'bg-accent-soft text-accent-soft-foreground' : 'hover:bg-default-hover'
                        }`}
                      >
                        <span className={`inline-flex shrink-0 [&_svg]:size-4 ${selected ? '' : 'text-muted'}`}>
                          {module.icon}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{module.title}</span>
                        {selected && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </Popover.Dialog>
            </Popover.Content>
          </Popover>
        )}

        {renderCoreButton('settings')}
      </div>

      <ContextMenu at={pinMenu?.at} reactions={false} onClose={() => setPinMenu(undefined)}>
        <Dropdown.Menu
          aria-label="导航栏操作"
          onAction={(key) => {
            const target = pinMenu?.module;
            setPinMenu(undefined);
            if (key === 'unpin' && target) handleTogglePin(target);
          }}
        >
          <ContextMenuItem id="unpin" icon={<PinOff className="size-3.5" />} label="从导航栏取消固定" />
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}
