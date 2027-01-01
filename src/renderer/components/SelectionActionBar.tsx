import type { Conversation } from '@acidify/cecilia-core/model/contact';
import { maxForwardMessages } from '@acidify/cecilia-core/model/segment';
import { Button, Chip, Popover, Spinner, Tooltip } from '@heroui/react';
import { Ellipsis, Forward, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { filterSlotEntries, useMenuItems, useSlotEntries } from '@/lib/extensions/registry';
import type { ResolvedMenuItem, SlotContribution, SlotPropsMap } from '@/lib/extensions/types';

const defaultBarGap = 8;
const defaultActionsGap = 4;
const defaultOverflowTriggerWidth = 32;

type SelectionActionEntry =
  | { kind: 'menu'; key: string; item: ResolvedMenuItem }
  | { kind: 'slot'; key: string; entry: SlotContribution<'chat.selection.actions'> };

function sameKeySet(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  if (a.size !== b.size) return false;
  for (const key of a) {
    if (!b.has(key)) return false;
  }
  return true;
}

function computeOverflowKeys(
  items: readonly { key: string; width: number }[],
  budget: number,
  gap: number,
  overflowTriggerWidth: number,
) {
  const overflow = new Set<string>();
  if (items.length === 0) return overflow;

  let totalWidth = 0;
  for (let i = 0; i < items.length; i++) {
    if (i > 0) totalWidth += gap;
    totalWidth += items[i].width;
  }
  if (totalWidth <= budget) return overflow;

  // Avoid replacing a single compact icon button with an equally wide overflow trigger.
  if (items.length === 1 && items[0].width <= overflowTriggerWidth) return overflow;

  const inlineBudget = budget - overflowTriggerWidth;
  let used = 0;
  let visibleCount = 0;
  for (let i = 0; i < items.length; i++) {
    const nextWidth = used + (visibleCount > 0 ? gap : 0) + items[i].width;
    if (nextWidth + gap <= inlineBudget) {
      used = nextWidth;
      visibleCount++;
    } else {
      break;
    }
  }

  for (let i = visibleCount; i < items.length; i++) {
    overflow.add(items[i].key);
  }
  return overflow;
}

function SelectionInlineActionButton({
  item,
  pending,
  onRun,
}: {
  item: ResolvedMenuItem;
  pending: boolean;
  onRun: () => void;
}) {
  const danger = item.variant === 'danger';
  const colorClass = danger ? 'text-muted hover:text-danger' : 'text-muted hover:text-foreground';
  if (item.icon !== undefined) {
    return (
      <Tooltip delay={300}>
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          isDisabled={item.disabled || pending}
          isPending={pending}
          aria-label={item.label}
          onPress={onRun}
          className={`size-8 shrink-0 rounded-full ${colorClass}`}
        >
          {pending ? (
            <Spinner size="sm" />
          ) : (
            <span className="inline-flex shrink-0 [&_svg]:size-4" aria-hidden="true">
              {item.icon}
            </span>
          )}
        </Button>
        <Tooltip.Content placement="top" className="text-xs">
          {item.label}
        </Tooltip.Content>
      </Tooltip>
    );
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      isDisabled={item.disabled || pending}
      isPending={pending}
      onPress={onRun}
      className={`shrink-0 px-2.5 ${colorClass}`}
    >
      {item.label}
    </Button>
  );
}

function SelectionOverflowMenuRow({
  item,
  pending,
  onRun,
}: {
  item: ResolvedMenuItem;
  pending: boolean;
  onRun: () => void;
}) {
  const danger = item.variant === 'danger';
  const disabled = Boolean(item.disabled || pending);
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onRun}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
        disabled
          ? 'cursor-not-allowed opacity-50'
          : danger
            ? 'cursor-pointer text-danger hover:bg-danger-soft'
            : 'cursor-pointer text-foreground hover:bg-default-hover'
      }`}
    >
      {pending ? (
        <Spinner size="sm" className="shrink-0" />
      ) : item.icon !== undefined ? (
        <span
          className={`inline-flex shrink-0 [&_svg]:size-4 ${danger ? 'text-danger' : 'text-muted'}`}
          aria-hidden="true"
        >
          {item.icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
    </button>
  );
}

export interface SelectionActionBarProps {
  conversation: Conversation;
  selectedIds: readonly number[];
  online: boolean;
  onClear: () => void;
  onCancel: () => void;
  onForward: () => void;
}

/**
 * Floating multi-select dock bar rendered at the bottom of the chat pane.
 * Declarative `menu.selection` actions render as compact ghost icon buttons with tooltips and automatically collapse
 * into an upward overflow popover when space runs tight (alongside legacy `chat.selection.actions` slots).
 */
export default function SelectionActionBar({
  conversation,
  selectedIds,
  online,
  onClear,
  onCancel,
  onForward,
}: SelectionActionBarProps) {
  const selectionContext = useMemo<SlotPropsMap['chat.selection.actions']>(
    () => ({
      conversation,
      selectedIds,
      online,
      exitSelection: onCancel,
    }),
    [conversation, selectedIds, online, onCancel],
  );

  const menuItems = useMenuItems('menu.selection', selectionContext);
  const registeredSlots = useSlotEntries('chat.selection.actions');
  const legacySlots = useMemo(
    () => filterSlotEntries(registeredSlots, selectionContext),
    [registeredSlots, selectionContext],
  );

  const entries = useMemo<readonly SelectionActionEntry[]>(
    () => [
      ...menuItems.map((item) => ({ kind: 'menu' as const, key: `menu:${item.key}`, item })),
      ...legacySlots.map((entry) => ({
        kind: 'slot' as const,
        key: `slot:${entry.extensionId}:${entry.id}`,
        entry,
      })),
    ],
    [menuItems, legacySlots],
  );
  const entryKeySignature = useMemo(() => entries.map((entry) => entry.key).join('\0'), [entries]);

  const barRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLDivElement>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement>(null);
  const overflowTriggerWidthRef = useRef<number>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const measuredWidthsRef = useRef(new Map<string, number>());
  const observerRef = useRef<ResizeObserver>(null);

  const [overflowKeys, setOverflowKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());

  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const runMenuAction = useCallback((item: ResolvedMenuItem, closePopover: boolean) => {
    if (item.disabled) return;
    if (closePopover) setOverflowOpen(false);
    const result = item.run();
    if (result && typeof (result as PromiseLike<void>).then === 'function') {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.add(item.key);
        return next;
      });
      void Promise.resolve(result).finally(() => {
        setPendingKeys((prev) => {
          if (!prev.has(item.key)) return prev;
          const next = new Set(prev);
          next.delete(item.key);
          return next;
        });
      });
    }
  }, []);

  const recompute = useCallback(() => {
    const barEl = barRef.current;
    if (!barEl) return;

    const currentEntries = entriesRef.current;
    const activeKeys = new Set<string>();
    for (const entry of currentEntries) {
      activeKeys.add(entry.key);
      const wrapper = itemRefs.current.get(entry.key);
      if (wrapper) {
        const width = wrapper.childElementCount === 0 ? 0 : Math.ceil(wrapper.getBoundingClientRect().width);
        measuredWidthsRef.current.set(entry.key, width);
      }
    }
    for (const cachedKey of measuredWidthsRef.current.keys()) {
      if (!activeKeys.has(cachedKey)) measuredWidthsRef.current.delete(cachedKey);
    }

    if (overflowTriggerRef.current) {
      const triggerWidth = Math.ceil(overflowTriggerRef.current.getBoundingClientRect().width);
      if (triggerWidth > 0) overflowTriggerWidthRef.current = triggerWidth;
    }

    const barStyle = getComputedStyle(barEl);
    const paddingLeft = Number.parseFloat(barStyle.paddingLeft) || 12;
    const paddingRight = Number.parseFloat(barStyle.paddingRight) || 12;
    const barGap = Number.parseFloat(barStyle.columnGap) || defaultBarGap;
    const usableWidth = Math.max(0, barEl.clientWidth - paddingLeft - paddingRight);

    const leftWidth = leftRef.current ? Math.ceil(leftRef.current.getBoundingClientRect().width) : 0;
    const primaryWidth = primaryRef.current ? Math.ceil(primaryRef.current.getBoundingClientRect().width) : 0;
    const rightGroupGap = 6;
    const actionBudget = Math.max(0, usableWidth - leftWidth - primaryWidth - barGap - rightGroupGap);

    const actionsEl = actionsRef.current;
    const actionsGap = actionsEl
      ? Number.parseFloat(getComputedStyle(actionsEl).columnGap) || defaultActionsGap
      : defaultActionsGap;
    const triggerWidth = overflowTriggerWidthRef.current ?? defaultOverflowTriggerWidth;

    const nonEmptyItems: { key: string; width: number }[] = [];
    for (const entry of currentEntries) {
      const width = measuredWidthsRef.current.get(entry.key) ?? 0;
      if (width > 0) nonEmptyItems.push({ key: entry.key, width });
    }

    const nextOverflow = computeOverflowKeys(nonEmptyItems, actionBudget, actionsGap, triggerWidth);
    setOverflowKeys((prev) => (sameKeySet(prev, nextOverflow) ? prev : nextOverflow));
  }, []);

  const inlineEntries: SelectionActionEntry[] = [];
  const overflowEntries: SelectionActionEntry[] = [];
  for (const entry of entries) {
    if (overflowKeys.has(entry.key)) overflowEntries.push(entry);
    else inlineEntries.push(entry);
  }
  const inlineKeySignature = inlineEntries.map((entry) => entry.key).join('\0');

  useLayoutEffect(() => {
    void entryKeySignature;
    void inlineKeySignature;
    void selectedIds.length;
    recompute();
  }, [entryKeySignature, inlineKeySignature, selectedIds.length, recompute]);

  useEffect(() => {
    const barEl = barRef.current;
    if (!barEl) return;
    const observer = new ResizeObserver(() => recompute());
    observerRef.current = observer;
    observer.observe(barEl);
    if (leftRef.current) observer.observe(leftRef.current);
    if (primaryRef.current) observer.observe(primaryRef.current);
    if (actionsRef.current) observer.observe(actionsRef.current);
    for (const wrapper of itemRefs.current.values()) observer.observe(wrapper);
    return () => {
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
    };
  }, [recompute]);

  const setActionsNode = useCallback((node: HTMLDivElement | null) => {
    const prev = actionsRef.current;
    if (prev && prev !== node) observerRef.current?.unobserve(prev);
    actionsRef.current = node;
    if (node) observerRef.current?.observe(node);
  }, []);

  useEffect(() => {
    if (overflowEntries.length === 0) setOverflowOpen(false);
  }, [overflowEntries.length]);

  const overflowMenuEntries = overflowEntries.filter(
    (entry): entry is Extract<SelectionActionEntry, { kind: 'menu' }> => entry.kind === 'menu',
  );
  const overflowSlotEntries = overflowEntries.filter(
    (entry): entry is Extract<SelectionActionEntry, { kind: 'slot' }> => entry.kind === 'slot',
  );
  const selectedCount = selectedIds.length;

  return (
    <div
      ref={barRef}
      className="pointer-events-auto flex min-h-13.5 items-center justify-between gap-2 rounded-2xl border border-separator bg-surface px-3 py-2 text-surface-foreground shadow-overlay"
    >
      <div ref={leftRef} className="flex min-w-0 shrink-0 items-center gap-1.5">
        <Tooltip delay={300}>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="退出多选"
            onPress={onCancel}
            className="size-8 shrink-0 rounded-full text-muted hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
          <Tooltip.Content placement="top" className="text-xs">
            退出多选
          </Tooltip.Content>
        </Tooltip>
        <span className="truncate font-medium text-sm tabular-nums">已选 {selectedCount} 条</span>
        {selectedCount >= maxForwardMessages && (
          <Chip variant="soft" color="accent" size="sm" className="shrink-0">
            已达上限
          </Chip>
        )}
        {selectedCount > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onPress={onClear}
            className="shrink-0 px-2 text-muted hover:text-foreground"
          >
            清空
          </Button>
        )}
      </div>

      <div className="flex min-w-0 items-center justify-end gap-1.5">
        {entries.length > 0 && (
          <div ref={setActionsNode} className="flex shrink-0 items-center gap-1">
            {inlineEntries.map((entry) => (
              <div
                key={entry.key}
                ref={(node) => {
                  const prev = itemRefs.current.get(entry.key);
                  if (prev && prev !== node) observerRef.current?.unobserve(prev);
                  if (node) {
                    itemRefs.current.set(entry.key, node);
                    observerRef.current?.observe(node);
                  } else {
                    itemRefs.current.delete(entry.key);
                  }
                }}
                className="shrink-0 empty:hidden"
              >
                {entry.kind === 'menu' ? (
                  <SelectionInlineActionButton
                    item={entry.item}
                    pending={pendingKeys.has(entry.item.key)}
                    onRun={() => runMenuAction(entry.item, false)}
                  />
                ) : (
                  <ExtensionErrorBoundary extensionId={entry.entry.extensionId}>
                    {entry.entry.render(selectionContext)}
                  </ExtensionErrorBoundary>
                )}
              </div>
            ))}

            {overflowEntries.length > 0 && (
              <Popover isOpen={overflowOpen} onOpenChange={setOverflowOpen}>
                <Button
                  ref={overflowTriggerRef}
                  isIconOnly
                  size="sm"
                  variant={overflowOpen ? 'secondary' : 'ghost'}
                  aria-label="更多操作"
                  className={`size-8 shrink-0 rounded-full ${
                    overflowOpen ? 'bg-default-hover text-foreground' : 'text-muted hover:text-foreground'
                  }`}
                >
                  <Ellipsis className="size-4" aria-hidden="true" />
                </Button>
                <Popover.Content
                  placement="top end"
                  offset={8}
                  className="app-no-drag min-w-36 max-w-56 rounded-xl p-1 shadow-overlay"
                >
                  <Popover.Dialog aria-label="更多操作" className="p-0 outline-none">
                    <div className="flex flex-col gap-0.5">
                      {overflowMenuEntries.map((entry) => (
                        <SelectionOverflowMenuRow
                          key={entry.key}
                          item={entry.item}
                          pending={pendingKeys.has(entry.item.key)}
                          onRun={() => runMenuAction(entry.item, true)}
                        />
                      ))}
                      {overflowMenuEntries.length > 0 && overflowSlotEntries.length > 0 && (
                        <div className="my-1 h-px bg-separator" role="separator" />
                      )}
                      {overflowSlotEntries.map((entry) => (
                        <div
                          key={entry.key}
                          className="flex flex-col empty:hidden [&>*]:w-full [&>*]:justify-start"
                          onClick={() => setOverflowOpen(false)}
                        >
                          <ExtensionErrorBoundary extensionId={entry.entry.extensionId}>
                            {entry.entry.render(selectionContext)}
                          </ExtensionErrorBoundary>
                        </div>
                      ))}
                    </div>
                  </Popover.Dialog>
                </Popover.Content>
              </Popover>
            )}
          </div>
        )}

        <div ref={primaryRef} className="shrink-0">
          <Button
            variant="primary"
            size="sm"
            isDisabled={!online || selectedCount === 0}
            onPress={onForward}
            className="shrink-0"
          >
            <Forward className="size-4" aria-hidden="true" />
            合并转发
          </Button>
        </div>
      </div>
    </div>
  );
}
