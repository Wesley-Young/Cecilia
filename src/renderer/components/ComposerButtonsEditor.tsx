import { Button, Dropdown } from '@heroui/react';
import { ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, ArrowUp, EyeOff, Puzzle } from 'lucide-react';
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

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useComposerToolbarButtons } from '@/lib/extensions/registry';
import type { ComposerToolbarButtonContribution } from '@/lib/extensions/types';
import {
  type ComposerButton,
  type ComposerToolButton,
  type ComposerToolbarLayout,
  type ComposerToolbarSide,
  isDefaultComposerToolbarLayout,
  resetComposerToolbarLayout,
  resolveComposerToolbarLayout,
  setComposerToolbarLayout,
  useComposerToolbarLayout,
} from '@/lib/preferences';

const buttonSize = 32;
const buttonGap = 4;
const slotStep = buttonSize + buttonGap;
const toolbarPaddingX = 10;
const sendGap = 8;
const dragThresholdPx = 5;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

type DropTarget =
  | { zone: 'left'; index: number }
  | { zone: 'right'; index: number }
  | { zone: 'send' }
  | { zone: 'hidden' };

interface DragSession {
  button: ComposerButton;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  /** Layout with the dragged button removed so drop hit-testing is deterministic and never oscillates. */
  baseLayout: ComposerToolbarLayout;
  target: DropTarget;
}

interface ButtonMenuState {
  button: ComposerButton;
  at: MenuPosition;
}

function buttonIcon(
  button: ComposerButton,
  sizeClass: string,
  buttonMap: ReadonlyMap<string, ComposerToolbarButtonContribution>,
): ReactNode {
  if (button === 'send') {
    return <ArrowUp className={sizeClass} strokeWidth={2.25} aria-hidden="true" />;
  }
  const contribution = buttonMap.get(button);
  return contribution ? contribution.renderIcon(sizeClass) : <Puzzle className={sizeClass} aria-hidden="true" />;
}

function buttonLabel(
  button: ComposerButton,
  buttonMap: ReadonlyMap<string, ComposerToolbarButtonContribution>,
): string {
  if (button === 'send') return '发送按钮';
  return buttonMap.get(button)?.label ?? button;
}

function removeButton(layout: ComposerToolbarLayout, button: ComposerButton): ComposerToolbarLayout {
  if (button === 'send') return { ...layout, showSend: false };
  const hidden = layout.hidden.includes(button) ? layout.hidden : [...layout.hidden, button];
  return {
    left: layout.left.filter((item) => item !== button),
    right: layout.right.filter((item) => item !== button),
    hidden,
    showSend: layout.showSend,
  };
}

function applyDropTarget(
  base: ComposerToolbarLayout,
  button: ComposerButton,
  target: DropTarget,
): ComposerToolbarLayout {
  if (target.zone === 'hidden') return removeButton(base, button);
  if (button === 'send') return { ...base, showSend: true };
  const hidden = base.hidden.filter((item) => item !== button);
  if (target.zone === 'left') {
    const left = [...base.left];
    left.splice(clamp(target.index, 0, left.length), 0, button);
    return { left, right: base.right, hidden, showSend: base.showSend };
  }
  if (target.zone === 'right') {
    const right = [...base.right];
    right.splice(clamp(target.index, 0, right.length), 0, button);
    return { left: base.left, right, hidden, showSend: base.showSend };
  }
  return base;
}

function restoreButton(
  layout: ComposerToolbarLayout,
  button: ComposerButton,
  buttonMap: ReadonlyMap<string, ComposerToolbarButtonContribution>,
  preferredSide?: ComposerToolbarSide,
): ComposerToolbarLayout {
  if (button === 'send') return { ...layout, showSend: true };
  const cleaned = removeButton(layout, button);
  const hidden = cleaned.hidden.filter((item) => item !== button);
  const side = preferredSide ?? buttonMap.get(button)?.defaultSide ?? 'right';
  return side === 'left'
    ? { ...cleaned, hidden, left: [...cleaned.left, button] }
    : { ...cleaned, hidden, right: [...cleaned.right, button] };
}

function moveToolButtonBy(
  layout: ComposerToolbarLayout,
  button: ComposerToolButton,
  delta: -1 | 1,
): ComposerToolbarLayout {
  const leftIndex = layout.left.indexOf(button);
  if (leftIndex !== -1) {
    const target = leftIndex + delta;
    if (target < 0 || target >= layout.left.length) return layout;
    const left = [...layout.left];
    left.splice(leftIndex, 1);
    left.splice(target, 0, button);
    return { ...layout, left };
  }
  const rightIndex = layout.right.indexOf(button);
  if (rightIndex !== -1) {
    const target = rightIndex + delta;
    if (target < 0 || target >= layout.right.length) return layout;
    const right = [...layout.right];
    right.splice(rightIndex, 1);
    right.splice(target, 0, button);
    return { ...layout, right };
  }
  return layout;
}

function moveToolButtonToSide(
  layout: ComposerToolbarLayout,
  button: ComposerToolButton,
  side: ComposerToolbarSide,
): ComposerToolbarLayout {
  const cleaned = removeButton(layout, button);
  const hidden = cleaned.hidden.filter((item) => item !== button);
  // Moving left -> right places the button at the start of the right group; right -> left appends at the end of left.
  return side === 'left'
    ? { ...cleaned, hidden, left: [...cleaned.left, button] }
    : { ...cleaned, hidden, right: [button, ...cleaned.right] };
}

function currentDropTarget(layout: ComposerToolbarLayout, button: ComposerButton): DropTarget {
  if (button === 'send') return layout.showSend ? { zone: 'send' } : { zone: 'hidden' };
  const leftIndex = layout.left.indexOf(button);
  if (leftIndex !== -1) return { zone: 'left', index: leftIndex };
  const rightIndex = layout.right.indexOf(button);
  if (rightIndex !== -1) return { zone: 'right', index: rightIndex };
  return { zone: 'hidden' };
}

function sameDropTarget(a: DropTarget, b: DropTarget): boolean {
  if (a.zone !== b.zone) return false;
  if ((a.zone === 'left' && b.zone === 'left') || (a.zone === 'right' && b.zone === 'right')) {
    return a.index === b.index;
  }
  return true;
}

function computeDropTarget(
  x: number,
  y: number,
  button: ComposerButton,
  base: ComposerToolbarLayout,
  rects: { composer?: DOMRect; toolbar?: DOMRect; tray?: DOMRect },
): DropTarget {
  const { composer: composerRect, toolbar: toolbarRect, tray: trayRect } = rects;
  if (!composerRect || !toolbarRect || !trayRect) return { zone: 'hidden' };

  const splitY = (composerRect.bottom + trayRect.top) / 2;
  if (y > splitY) return { zone: 'hidden' };
  if (button === 'send') return { zone: 'send' };

  const innerLeft = toolbarRect.left + toolbarPaddingX;
  const innerRight = toolbarRect.right - toolbarPaddingX;
  const rightEnd = base.showSend ? innerRight - buttonSize - sendGap : innerRight;
  const leftCount = base.left.length;
  const rightCount = base.right.length;
  const leftOccupiedEnd = innerLeft + (leftCount > 0 ? leftCount * slotStep - buttonGap : 0);
  const rightOccupiedStart = rightEnd - (rightCount > 0 ? rightCount * slotStep - buttonGap : 0);
  const splitX = (leftOccupiedEnd + rightOccupiedStart) / 2;

  if (x < splitX) {
    const index = clamp(Math.round((x - (innerLeft + buttonSize / 2)) / slotStep), 0, leftCount);
    return { zone: 'left', index };
  }
  const totalRightWidth = (rightCount + 1) * slotStep - buttonGap;
  const rightStart = rightEnd - totalRightWidth;
  const index = clamp(Math.round((x - (rightStart + buttonSize / 2)) / slotStep), 0, rightCount);
  return { zone: 'right', index };
}

interface MenuItemSpec {
  id: 'hide' | 'show-send' | 'add-left' | 'add-right' | 'move-left' | 'move-right' | 'to-left' | 'to-right';
  label: string;
  icon: ReactNode;
}

function buildMenuItems(layout: ComposerToolbarLayout, button: ComposerButton): MenuItemSpec[] {
  if (button === 'send') {
    return layout.showSend
      ? [{ id: 'hide', label: '隐藏按钮', icon: <EyeOff className="size-3.5" /> }]
      : [{ id: 'show-send', label: '显示在最右侧', icon: <ArrowRightToLine className="size-3.5" /> }];
  }
  const leftIndex = layout.left.indexOf(button);
  const rightIndex = layout.right.indexOf(button);
  if (leftIndex === -1 && rightIndex === -1) {
    return [
      { id: 'add-left', label: '添加到左侧', icon: <ArrowLeftToLine className="size-3.5" /> },
      { id: 'add-right', label: '添加到右侧', icon: <ArrowRightToLine className="size-3.5" /> },
    ];
  }
  const side: ComposerToolbarSide = leftIndex !== -1 ? 'left' : 'right';
  const index = side === 'left' ? leftIndex : rightIndex;
  const count = side === 'left' ? layout.left.length : layout.right.length;
  const items: MenuItemSpec[] = [];
  if (index > 0) items.push({ id: 'move-left', label: '向左移动', icon: <ArrowLeft className="size-3.5" /> });
  if (index < count - 1) items.push({ id: 'move-right', label: '向右移动', icon: <ArrowRight className="size-3.5" /> });
  items.push(
    side === 'left'
      ? { id: 'to-right', label: '移至右侧', icon: <ArrowRightToLine className="size-3.5" /> }
      : { id: 'to-left', label: '移至左侧', icon: <ArrowLeftToLine className="size-3.5" /> },
  );
  items.push({ id: 'hide', label: '隐藏按钮', icon: <EyeOff className="size-3.5" /> });
  return items;
}

/**
 * Interactive WYSIWYG configurator for the chat composer's bottom toolbar. Supports Dock-style pointer drag-and-drop
 * across the left zone, right zone, and hidden tray, plus click/context-menu and keyboard controls.
 */
export default function ComposerButtonsEditor() {
  const savedLayout = useComposerToolbarLayout();
  const registeredEntries = useComposerToolbarButtons();
  const descriptors = useMemo(
    () => registeredEntries.map((entry) => ({ id: entry.button.id, defaultSide: entry.button.defaultSide })),
    [registeredEntries],
  );
  const buttonMap = useMemo(
    () => new Map(registeredEntries.map((entry) => [entry.button.id, entry.button])),
    [registeredEntries],
  );
  const allButtons = useMemo<readonly ComposerButton[]>(
    () => [...registeredEntries.map((entry) => entry.button.id), 'send'],
    [registeredEntries],
  );
  const layout = useMemo(() => resolveComposerToolbarLayout(savedLayout, descriptors), [descriptors, savedLayout]);
  const [drag, setDrag] = useState<DragSession | null>(null);
  const [menu, setMenu] = useState<ButtonMenuState>();
  const composerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  dragRef.current = drag;
  const suppressClickRef = useRef(false);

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
        setComposerToolbarLayout(applyDropTarget(current.baseLayout, current.button, current.target));
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const moved =
        current.active || Math.hypot(event.clientX - current.startX, event.clientY - current.startY) >= dragThresholdPx;
      if (!moved) return;
      const nextTarget = computeDropTarget(event.clientX, event.clientY, current.button, current.baseLayout, {
        composer: composerRef.current?.getBoundingClientRect(),
        toolbar: toolbarRef.current?.getBoundingClientRect(),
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

  const startPointerDrag = (button: ComposerButton, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    setMenu(undefined);
    const session: DragSession = {
      button,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      baseLayout: removeButton(layout, button),
      target: currentDropTarget(layout, button),
    };
    dragRef.current = session;
    setDrag(session);
  };

  const openMenuAtButton = (button: ComposerButton, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setMenu({ button, at: { x: rect.left, y: rect.bottom + 4 } });
  };

  const openMenuAtPointer = (button: ComposerButton, event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenu({ button, at: { x: event.clientX, y: event.clientY } });
  };

  const onVisibleButtonClick = (button: ComposerButton, event: MouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    openMenuAtButton(button, event.currentTarget);
  };

  const onHiddenButtonClick = (button: ComposerButton) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setComposerToolbarLayout(restoreButton(layout, button, buttonMap));
  };

  const onVisibleButtonKeyDown = (button: ComposerButton, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      setComposerToolbarLayout(removeButton(layout, button));
    }
  };

  const previewLayout = dragActive && drag ? applyDropTarget(drag.baseLayout, drag.button, drag.target) : layout;
  const hiddenButtons = allButtons.filter((button) => {
    if (button === 'send') return !previewLayout.showSend;
    return !previewLayout.left.includes(button) && !previewLayout.right.includes(button);
  });
  const isDefault = isDefaultComposerToolbarLayout(layout, descriptors);

  const draggingTool = dragActive && drag !== null && drag.button !== 'send';
  const draggingOverComposer = dragActive && drag !== null && drag.target.zone !== 'hidden';
  const draggingOverTray = dragActive && drag !== null && drag.target.zone === 'hidden';
  const allToolbarEmpty =
    !dragActive && previewLayout.left.length === 0 && previewLayout.right.length === 0 && !previewLayout.showSend;

  const renderToolbarToolItem = (button: ComposerToolButton) => {
    const label = buttonLabel(button, buttonMap);
    const isPlaceholder = dragActive && drag?.button === button;
    if (isPlaceholder) {
      return (
        <span
          key={button}
          aria-hidden="true"
          className="flex size-8 items-center justify-center rounded-full border-2 border-accent border-dashed bg-accent-soft/60 text-accent-soft-foreground"
        >
          {buttonIcon(button, 'size-4 opacity-70', buttonMap)}
        </span>
      );
    }
    return (
      <button
        key={button}
        type="button"
        draggable={false}
        title={label}
        aria-label={`${label}，拖动调整位置或点击打开操作菜单`}
        onPointerDown={(event) => startPointerDrag(button, event)}
        onClick={(event) => onVisibleButtonClick(button, event)}
        onContextMenu={(event) => openMenuAtPointer(button, event)}
        onKeyDown={(event) => onVisibleButtonKeyDown(button, event)}
        className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-muted outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus active:cursor-grabbing"
      >
        {buttonIcon(button, 'size-4', buttonMap)}
      </button>
    );
  };

  const renderSendItem = () => {
    const gapClass = previewLayout.right.length > 0 ? 'ml-1 ' : '';
    const isPlaceholder = dragActive && drag?.button === 'send';
    if (isPlaceholder) {
      return (
        <span
          aria-hidden="true"
          className={`${gapClass}flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-accent border-dashed bg-accent-soft/70 text-accent-soft-foreground`}
        >
          {buttonIcon('send', 'size-4 opacity-75', buttonMap)}
        </span>
      );
    }
    return (
      <button
        type="button"
        draggable={false}
        title="发送按钮（固定在最右侧）"
        aria-label="发送按钮，固定在最右侧，拖至下方可隐藏"
        onPointerDown={(event) => startPointerDrag('send', event)}
        onClick={(event) => onVisibleButtonClick('send', event)}
        onContextMenu={(event) => openMenuAtPointer('send', event)}
        onKeyDown={(event) => onVisibleButtonKeyDown('send', event)}
        className={`${gapClass}flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-full bg-accent text-accent-foreground outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface active:cursor-grabbing`}
      >
        {buttonIcon('send', 'size-4', buttonMap)}
      </button>
    );
  };

  const menuItems = menu ? buildMenuItems(layout, menu.button) : [];

  return (
    <div className="overflow-hidden rounded-2xl border border-separator bg-surface">
      <div className="px-5 pt-4 pb-3.5">
        {/* Fixed min-height so showing or hiding "恢复默认" never shifts layout. */}
        <div className="flex min-h-9 items-center justify-between gap-4 md:min-h-8">
          <span className="font-semibold text-sm">输入框按钮</span>
          {!isDefault && (
            <Button variant="ghost" size="sm" onPress={() => resetComposerToolbarLayout(descriptors)}>
              恢复默认
            </Button>
          )}
        </div>
        <p className="mt-0.5 text-muted text-xs">拖动调整顺序，拖到下方隐藏</p>
      </div>

      <div className="flex flex-col gap-3 border-separator border-t bg-background p-4">
        {/* Mini floating composer preview acting as the live drop surface. */}
        <div
          ref={composerRef}
          className={`flex flex-col rounded-3xl border bg-surface shadow-xs transition-colors ${
            draggingOverComposer ? 'border-accent/60' : 'border-separator'
          }`}
        >
          <div className="flex min-h-9 items-center px-4 pt-2.5 pb-1">
            <span className="truncate text-muted/60 text-xs">输入消息…</span>
          </div>

          <div ref={toolbarRef} className="flex min-h-11.5 items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
            {allToolbarEmpty ? (
              <span className="w-full text-center text-muted/70 text-xs">工具栏已隐藏，拖入按钮以恢复</span>
            ) : (
              <>
                <div className="flex min-h-8 items-center gap-1">
                  {previewLayout.left.map(renderToolbarToolItem)}
                  {draggingTool && previewLayout.left.length === 0 && (
                    <span className="flex h-8 items-center rounded-full border border-separator border-dashed px-2.5 text-[11px] text-muted/70">
                      靠左
                    </span>
                  )}
                </div>
                <div className="flex min-h-8 items-center gap-1">
                  {draggingTool && previewLayout.right.length === 0 && (
                    <span className="flex h-8 items-center rounded-full border border-separator border-dashed px-2.5 text-[11px] text-muted/70">
                      靠右
                    </span>
                  )}
                  {previewLayout.right.map(renderToolbarToolItem)}
                  {previewLayout.showSend && renderSendItem()}
                </div>
              </>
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
            hiddenButtons.map((button) => {
              const label = buttonLabel(button, buttonMap);
              const isPlaceholder = dragActive && drag?.button === button;
              if (isPlaceholder) {
                return (
                  <span
                    key={button}
                    aria-hidden="true"
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border-2 border-accent border-dashed bg-accent-soft/60 px-2.5 text-accent-soft-foreground text-xs"
                  >
                    {buttonIcon(button, 'size-3.5 opacity-75', buttonMap)}
                    <span>{label}</span>
                  </span>
                );
              }
              return (
                <button
                  key={button}
                  type="button"
                  draggable={false}
                  title={`点击或拖动以显示${label}`}
                  aria-label={`显示${label}，也可拖动至上方工具栏`}
                  onPointerDown={(event) => startPointerDrag(button, event)}
                  onClick={() => onHiddenButtonClick(button)}
                  onContextMenu={(event) => openMenuAtPointer(button, event)}
                  className="inline-flex h-8 cursor-grab touch-none items-center gap-1.5 rounded-full border border-separator bg-surface px-2.5 text-foreground text-xs shadow-2xs outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus active:cursor-grabbing"
                >
                  {button === 'send' ? (
                    <span className="flex size-4.5 items-center justify-center rounded-full bg-accent text-accent-foreground">
                      {buttonIcon('send', 'size-3', buttonMap)}
                    </span>
                  ) : (
                    <span className="text-muted">{buttonIcon(button, 'size-3.5', buttonMap)}</span>
                  )}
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
            aria-label={`${buttonLabel(menu.button, buttonMap)}位置操作`}
            autoFocus="first"
            className="gap-0.5"
            onAction={(key) => {
              const target = menu.button;
              setMenu(undefined);
              if (key === 'hide') {
                setComposerToolbarLayout(removeButton(layout, target));
              } else if (key === 'show-send') {
                setComposerToolbarLayout(restoreButton(layout, 'send', buttonMap));
              } else if (target !== 'send') {
                if (key === 'add-left') setComposerToolbarLayout(restoreButton(layout, target, buttonMap, 'left'));
                else if (key === 'add-right')
                  setComposerToolbarLayout(restoreButton(layout, target, buttonMap, 'right'));
                else if (key === 'move-left') setComposerToolbarLayout(moveToolButtonBy(layout, target, -1));
                else if (key === 'move-right') setComposerToolbarLayout(moveToolButtonBy(layout, target, 1));
                else if (key === 'to-left') setComposerToolbarLayout(moveToolButtonToSide(layout, target, 'left'));
                else if (key === 'to-right') setComposerToolbarLayout(moveToolButtonToSide(layout, target, 'right'));
              }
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
            className={`pointer-events-none fixed top-0 left-0 z-50 flex size-8 items-center justify-center rounded-full shadow-overlay ${
              drag.button === 'send'
                ? 'bg-accent text-accent-foreground'
                : 'border border-separator bg-overlay text-overlay-foreground'
            }`}
            style={{ transform: `translate3d(${drag.x}px, ${drag.y}px, 0) translate(-50%, -50%)` }}
          >
            {buttonIcon(drag.button, 'size-4', buttonMap)}
          </div>,
          document.body,
        )}
    </div>
  );
}
