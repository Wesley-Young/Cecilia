import type { ExtensionManifest } from '@acidify/cecilia-core/model/extension';
import { Button, Dropdown } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ArrowUpToLine, ChevronDown, EyeOff, Puzzle, Users } from 'lucide-react';
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { chatHeaderActionKey, isFixedChatHeaderAction } from '@/components/ChatHeaderActions';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { PluginIcon } from '@/components/PluginIcon';
import { useSlotEntries } from '@/lib/extensions/registry';
import type { SlotContribution } from '@/lib/extensions/types';
import {
  type ChatHeaderActionKey,
  type ChatHeaderButtonsLayout,
  isDefaultChatHeaderButtonsLayout,
  resetChatHeaderButtonsLayout,
  resolveChatHeaderButtonsLayout,
  setChatHeaderButtonsLayout,
  useChatHeaderButtonsLayout,
} from '@/lib/preferences';
import { shell } from '@/lib/rpc';

const buttonSize = 32;
const buttonGap = 4;
const slotStep = buttonSize + buttonGap;
const dragThresholdPx = 5;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

type DropTarget = { zone: 'visible'; index: number } | { zone: 'hidden' };

interface DragSession {
  key: ChatHeaderActionKey;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  /** Layout with the dragged button removed so drop hit-testing is deterministic and never oscillates. */
  baseLayout: ChatHeaderButtonsLayout;
  target: DropTarget;
}

interface ButtonMenuState {
  key: ChatHeaderActionKey;
  at: MenuPosition;
}

interface ActionDisplayInfo {
  readonly key: ChatHeaderActionKey;
  readonly extensionId: string;
  readonly label: string;
  readonly entry: SlotContribution<'chat.header.actions'>;
  readonly manifest?: ExtensionManifest;
}

function renderActionIcon(info: ActionDisplayInfo | undefined, sizeClass: string): ReactNode {
  const fallback = info?.manifest ? (
    <PluginIcon manifest={info.manifest} className={sizeClass} />
  ) : (
    <Puzzle className={sizeClass} aria-hidden="true" />
  );
  const custom = info?.entry.renderIcon;
  if (!custom) return fallback;
  let icon: ReactNode;
  try {
    icon = custom(sizeClass);
  } catch (error) {
    console.error(`[extension:${info.extensionId}] chat.header.actions "${info.entry.id}" renderIcon failed`, error);
    return fallback;
  }
  return (
    <ExtensionErrorBoundary extensionId={info.extensionId} fallback={fallback}>
      {icon}
    </ExtensionErrorBoundary>
  );
}

function removeButton(layout: ChatHeaderButtonsLayout, key: ChatHeaderActionKey): ChatHeaderButtonsLayout {
  const hidden = layout.hidden.includes(key) ? layout.hidden : [...layout.hidden, key];
  return {
    visible: layout.visible.filter((item) => item !== key),
    hidden,
  };
}

function applyDropTarget(
  base: ChatHeaderButtonsLayout,
  key: ChatHeaderActionKey,
  target: DropTarget,
): ChatHeaderButtonsLayout {
  if (target.zone === 'hidden') return removeButton(base, key);
  const hidden = base.hidden.filter((item) => item !== key);
  const visible = [...base.visible];
  visible.splice(clamp(target.index, 0, visible.length), 0, key);
  return { visible, hidden };
}

function restoreButton(layout: ChatHeaderButtonsLayout, key: ChatHeaderActionKey): ChatHeaderButtonsLayout {
  const cleaned = removeButton(layout, key);
  return {
    visible: [...cleaned.visible, key],
    hidden: cleaned.hidden.filter((item) => item !== key),
  };
}

function moveButtonBy(
  layout: ChatHeaderButtonsLayout,
  key: ChatHeaderActionKey,
  delta: -1 | 1,
): ChatHeaderButtonsLayout {
  const index = layout.visible.indexOf(key);
  if (index === -1) return layout;
  const target = index + delta;
  if (target < 0 || target >= layout.visible.length) return layout;
  const visible = [...layout.visible];
  visible.splice(index, 1);
  visible.splice(target, 0, key);
  return { visible, hidden: layout.hidden };
}

function currentDropTarget(layout: ChatHeaderButtonsLayout, key: ChatHeaderActionKey): DropTarget {
  const index = layout.visible.indexOf(key);
  return index !== -1 ? { zone: 'visible', index } : { zone: 'hidden' };
}

function sameDropTarget(a: DropTarget, b: DropTarget): boolean {
  if (a.zone !== b.zone) return false;
  if (a.zone === 'visible' && b.zone === 'visible') return a.index === b.index;
  return true;
}

function computeDropTarget(
  x: number,
  y: number,
  base: ChatHeaderButtonsLayout,
  rects: { header?: DOMRect; actions?: DOMRect; tray?: DOMRect },
): DropTarget {
  const { header: headerRect, actions: actionsRect, tray: trayRect } = rects;
  if (!headerRect || !actionsRect || !trayRect) return { zone: 'hidden' };

  const splitY = (headerRect.bottom + trayRect.top) / 2;
  if (y > splitY) return { zone: 'hidden' };

  const count = base.visible.length;
  if (count === 0) return { zone: 'visible', index: 0 };

  const perRow = Math.max(1, Math.floor((actionsRect.width + buttonGap) / slotStep));
  const maxRow = Math.floor(count / perRow);
  const row = maxRow === 0 ? 0 : clamp(Math.floor((y - actionsRect.top) / slotStep), 0, maxRow);
  const col = clamp(Math.round((x - (actionsRect.left + buttonSize / 2)) / slotStep), 0, perRow);
  const index = clamp(row * perRow + col, 0, count);
  return { zone: 'visible', index };
}

/** Keeps persisted entries for currently disabled extensions so editing other buttons does not drop their config. */
function mergePreservedUnregistered(
  saved: ChatHeaderButtonsLayout,
  next: ChatHeaderButtonsLayout,
  knownKeys: ReadonlySet<string>,
): ChatHeaderButtonsLayout {
  const visible = [...next.visible];
  const hidden = [...next.hidden];
  for (const key of saved.visible) {
    if (!knownKeys.has(key) && !visible.includes(key) && !hidden.includes(key)) visible.push(key);
  }
  for (const key of saved.hidden) {
    if (!knownKeys.has(key) && !visible.includes(key) && !hidden.includes(key)) hidden.push(key);
  }
  return { visible, hidden };
}

interface MenuItemSpec {
  id: 'show' | 'hide' | 'move-left' | 'move-right';
  label: string;
  icon: ReactNode;
}

function buildMenuItems(layout: ChatHeaderButtonsLayout, key: ChatHeaderActionKey): MenuItemSpec[] {
  const index = layout.visible.indexOf(key);
  if (index === -1) {
    return [{ id: 'show', label: '添加到标题栏', icon: <ArrowUpToLine className="size-3.5" /> }];
  }
  const items: MenuItemSpec[] = [];
  if (index > 0) items.push({ id: 'move-left', label: '向左移动', icon: <ArrowLeft className="size-3.5" /> });
  if (index < layout.visible.length - 1) {
    items.push({ id: 'move-right', label: '向右移动', icon: <ArrowRight className="size-3.5" /> });
  }
  items.push({ id: 'hide', label: '隐藏按钮', icon: <EyeOff className="size-3.5" /> });
  return items;
}

/**
 * Interactive WYSIWYG configurator for the chat header action bar (excluding the always-shown group members button).
 * Supports Dock-style pointer drag-and-drop between the header bar and hidden tray, plus menu and keyboard controls.
 */
export default function ChatHeaderButtonsEditor() {
  const savedLayout = useChatHeaderButtonsLayout();
  const registeredSlotEntries = useSlotEntries('chat.header.actions');
  const extensionsQuery = useQuery(shell.extensions.state.queryOptions());

  const configurableEntries = useMemo(
    () => registeredSlotEntries.filter((entry) => !isFixedChatHeaderAction(entry)),
    [registeredSlotEntries],
  );

  const manifestMap = useMemo(() => {
    const map = new Map<string, ExtensionManifest>();
    for (const item of extensionsQuery.data?.items ?? []) {
      map.set(item.manifest.id, item.manifest);
    }
    return map;
  }, [extensionsQuery.data?.items]);

  const { registeredKeys, knownKeys, infoMap } = useMemo(() => {
    const countByExtension = new Map<string, number>();
    for (const entry of configurableEntries) {
      countByExtension.set(entry.extensionId, (countByExtension.get(entry.extensionId) ?? 0) + 1);
    }
    const keys: ChatHeaderActionKey[] = [];
    const map = new Map<ChatHeaderActionKey, ActionDisplayInfo>();
    for (const entry of configurableEntries) {
      const key = chatHeaderActionKey(entry);
      const manifest = manifestMap.get(entry.extensionId);
      const explicitLabel = entry.label?.trim();
      const count = countByExtension.get(entry.extensionId) ?? 1;
      const label =
        explicitLabel || (manifest ? (count === 1 ? manifest.name : `${manifest.name}（${entry.id}）`) : entry.id);
      keys.push(key);
      map.set(key, { key, extensionId: entry.extensionId, label, entry, manifest });
    }
    return { registeredKeys: keys, knownKeys: new Set(keys), infoMap: map };
  }, [configurableEntries, manifestMap]);

  const layout = useMemo(
    () => resolveChatHeaderButtonsLayout(savedLayout, registeredKeys),
    [registeredKeys, savedLayout],
  );
  const [drag, setDrag] = useState<DragSession | null>(null);
  const [menu, setMenu] = useState<ButtonMenuState>();
  const headerRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  dragRef.current = drag;
  const savedLayoutRef = useRef(savedLayout);
  savedLayoutRef.current = savedLayout;
  const knownKeysRef = useRef(knownKeys);
  knownKeysRef.current = knownKeys;
  const suppressClickRef = useRef(false);

  const commitLayout = (next: ChatHeaderButtonsLayout) => {
    setChatHeaderButtonsLayout(mergePreservedUnregistered(savedLayoutRef.current, next, knownKeysRef.current));
  };

  const isDragging = drag !== null;
  const dragActive = drag?.active ?? false;

  useEffect(() => {
    if (!isDragging) return;

    const finish = (commit: boolean) => {
      const current = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!current?.active) return;
      suppressClickRef.current = true;
      requestAnimationFrame(() => {
        suppressClickRef.current = false;
      });
      if (commit) {
        const next = applyDropTarget(current.baseLayout, current.key, current.target);
        setChatHeaderButtonsLayout(mergePreservedUnregistered(savedLayoutRef.current, next, knownKeysRef.current));
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const moved =
        current.active || Math.hypot(event.clientX - current.startX, event.clientY - current.startY) >= dragThresholdPx;
      if (!moved) return;
      const nextTarget = computeDropTarget(event.clientX, event.clientY, current.baseLayout, {
        header: headerRef.current?.getBoundingClientRect(),
        actions: actionsRef.current?.getBoundingClientRect(),
        tray: trayRef.current?.getBoundingClientRect(),
      });
      setDrag((previous) => {
        if (!previous || previous.pointerId !== event.pointerId) return previous;
        if (
          previous.active &&
          previous.x === event.clientX &&
          previous.y === event.clientY &&
          sameDropTarget(previous.target, nextTarget)
        ) {
          return previous;
        }
        return {
          ...previous,
          active: true,
          x: event.clientX,
          y: event.clientY,
          target: nextTarget,
        };
      });
    };

    const onPointerUp = (event: PointerEvent) => {
      if (dragRef.current && event.pointerId === dragRef.current.pointerId) finish(true);
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (dragRef.current && event.pointerId === dragRef.current.pointerId) finish(false);
    };

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      finish(false);
    };

    const onBlur = () => finish(false);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [isDragging]);

  useEffect(() => {
    if (!dragActive) return;
    const previousCursor = document.body.style.cursor;
    document.body.style.cursor = 'grabbing';
    return () => {
      document.body.style.cursor = previousCursor;
    };
  }, [dragActive]);

  if (registeredKeys.length === 0) return null;

  const startPointerDrag = (key: ChatHeaderActionKey, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    setMenu(undefined);
    const session: DragSession = {
      key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      baseLayout: removeButton(layout, key),
      target: currentDropTarget(layout, key),
    };
    dragRef.current = session;
    setDrag(session);
  };

  const openMenuAtButton = (key: ChatHeaderActionKey, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setMenu({ key, at: { x: rect.left, y: rect.bottom + 4 } });
  };

  const openMenuAtPointer = (key: ChatHeaderActionKey, event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenu({ key, at: { x: event.clientX, y: event.clientY } });
  };

  const onVisibleButtonClick = (key: ChatHeaderActionKey, event: MouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    openMenuAtButton(key, event.currentTarget);
  };

  const onHiddenButtonClick = (key: ChatHeaderActionKey) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    commitLayout(restoreButton(layout, key));
  };

  const onVisibleButtonKeyDown = (key: ChatHeaderActionKey, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      commitLayout(removeButton(layout, key));
    }
  };

  const previewLayout = dragActive && drag ? applyDropTarget(drag.baseLayout, drag.key, drag.target) : layout;
  const hiddenButtons = registeredKeys.filter((key) => !previewLayout.visible.includes(key));
  const isDefault = isDefaultChatHeaderButtonsLayout(layout, registeredKeys);

  const draggingOverHeader = dragActive && drag !== null && drag.target.zone === 'visible';
  const draggingOverTray = dragActive && drag !== null && drag.target.zone === 'hidden';

  const renderHeaderButtonItem = (key: ChatHeaderActionKey) => {
    const info = infoMap.get(key);
    const label = info?.label ?? key;
    const isPlaceholder = dragActive && drag?.key === key;
    if (isPlaceholder) {
      return (
        <span
          key={key}
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-accent border-dashed bg-accent-soft/60 text-accent-soft-foreground"
        >
          {renderActionIcon(info, 'size-3.5 opacity-70')}
        </span>
      );
    }
    return (
      <button
        key={key}
        type="button"
        draggable={false}
        title={label}
        aria-label={`${label}，拖动调整位置或点击打开操作菜单`}
        onPointerDown={(event) => startPointerDrag(key, event)}
        onClick={(event) => onVisibleButtonClick(key, event)}
        onContextMenu={(event) => openMenuAtPointer(key, event)}
        onKeyDown={(event) => onVisibleButtonKeyDown(key, event)}
        className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-muted outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus active:cursor-grabbing"
      >
        {renderActionIcon(info, 'size-3.5')}
      </button>
    );
  };

  const menuItems = menu ? buildMenuItems(layout, menu.key) : [];
  const menuLabel = menu ? (infoMap.get(menu.key)?.label ?? menu.key) : '';

  return (
    <div className="overflow-hidden rounded-2xl border border-separator bg-surface">
      <div className="px-5 pt-4 pb-3.5">
        {/* Fixed min-height so showing or hiding "恢复默认" never shifts layout. */}
        <div className="flex min-h-9 items-center justify-between gap-4 md:min-h-8">
          <span className="font-semibold text-sm">聊天标题栏按钮</span>
          {!isDefault && (
            <Button variant="ghost" size="sm" onPress={resetChatHeaderButtonsLayout}>
              恢复默认
            </Button>
          )}
        </div>
        <p className="mt-0.5 text-muted text-xs">拖动调整顺序，拖到下方隐藏</p>
      </div>

      <div className="flex flex-col gap-3 border-separator border-t bg-background p-4">
        {/* Mini chat header preview acting as the live drop surface. */}
        <div
          ref={headerRef}
          className={`flex min-h-14 items-center gap-2 rounded-2xl border bg-surface px-4 py-2.5 shadow-xs transition-colors ${
            draggingOverHeader ? 'border-accent/60' : 'border-separator'
          }`}
        >
          <div className="flex min-w-0 shrink-0 items-center gap-1 text-foreground">
            <span className="truncate font-semibold text-sm">群聊名称</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          </div>

          <span
            title="群成员按钮始终显示"
            aria-hidden="true"
            className="inline-flex h-8 shrink-0 select-none items-center gap-1 rounded-full bg-default/70 px-2.5 text-muted text-xs tabular-nums"
          >
            <Users className="size-3.5 shrink-0" />
            <span>67</span>
          </span>

          <div ref={actionsRef} className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1">
            {previewLayout.visible.length > 0 ? (
              previewLayout.visible.map(renderHeaderButtonItem)
            ) : (
              <span
                className={`flex h-8 items-center rounded-full border border-dashed px-2.5 text-xs transition-colors ${
                  draggingOverHeader
                    ? 'border-accent bg-accent-soft/45 text-accent-soft-foreground'
                    : 'border-separator text-muted/70'
                }`}
              >
                {draggingOverHeader ? '松手即可显示' : '拖入按钮以显示'}
              </span>
            )}
          </div>
        </div>

        {/* Hidden buttons dock tray. */}
        <div
          ref={trayRef}
          className={`flex min-h-12.5 flex-wrap items-center gap-1.5 rounded-2xl border border-dashed px-3 py-2 transition-colors ${
            draggingOverTray
              ? 'border-accent bg-accent-soft/45'
              : dragActive
                ? 'border-separator bg-surface/75'
                : 'border-separator/80 bg-surface/45'
          }`}
        >
          {hiddenButtons.length > 0 ? (
            hiddenButtons.map((key) => {
              const info = infoMap.get(key);
              const label = info?.label ?? key;
              const isPlaceholder = dragActive && drag?.key === key;
              if (isPlaceholder) {
                return (
                  <span
                    key={key}
                    aria-hidden="true"
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border-2 border-accent border-dashed bg-accent-soft/60 px-2.5 text-accent-soft-foreground text-xs"
                  >
                    {renderActionIcon(info, 'size-3.5 opacity-75')}
                    <span>{label}</span>
                  </span>
                );
              }
              return (
                <button
                  key={key}
                  type="button"
                  draggable={false}
                  title={`点击或拖动以显示${label}`}
                  aria-label={`显示${label}，也可拖动至上方标题栏`}
                  onPointerDown={(event) => startPointerDrag(key, event)}
                  onClick={() => onHiddenButtonClick(key)}
                  onContextMenu={(event) => openMenuAtPointer(key, event)}
                  className="inline-flex h-8 cursor-grab touch-none items-center gap-1.5 rounded-full border border-separator bg-surface px-2.5 text-foreground text-xs shadow-2xs outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus active:cursor-grabbing"
                >
                  <span className="text-muted">{renderActionIcon(info, 'size-3.5')}</span>
                  <span>{label}</span>
                </button>
              );
            })
          ) : (
            <span
              className={`w-full text-center text-xs transition-colors ${
                draggingOverTray ? 'font-medium text-accent-soft-foreground' : 'text-muted/80'
              }`}
            >
              {draggingOverTray ? '松手即可隐藏按钮' : '拖到此处隐藏'}
            </span>
          )}
        </div>
      </div>

      <ContextMenu at={menu?.at} reactions={false} onClose={() => setMenu(undefined)}>
        {menu && (
          <Dropdown.Menu
            aria-label={`${menuLabel}位置操作`}
            autoFocus="first"
            className="gap-0.5"
            onAction={(action) => {
              const target = menu.key;
              setMenu(undefined);
              if (action === 'hide') commitLayout(removeButton(layout, target));
              else if (action === 'show') commitLayout(restoreButton(layout, target));
              else if (action === 'move-left') commitLayout(moveButtonBy(layout, target, -1));
              else if (action === 'move-right') commitLayout(moveButtonBy(layout, target, 1));
            }}
          >
            {menuItems.map((item) => (
              <ContextMenuItem key={item.id} id={item.id} icon={item.icon} label={item.label} />
            ))}
          </Dropdown.Menu>
        )}
      </ContextMenu>

      {dragActive &&
        drag &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed top-0 left-0 z-50 flex size-8 items-center justify-center rounded-full border border-separator bg-overlay text-overlay-foreground shadow-overlay"
            style={{ transform: `translate3d(${drag.x}px, ${drag.y}px, 0) translate(-50%, -50%)` }}
          >
            {renderActionIcon(infoMap.get(drag.key), 'size-3.5')}
          </div>,
          document.body,
        )}
    </div>
  );
}
