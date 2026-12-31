import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Button, Popover, Tooltip } from '@heroui/react';
import { Ellipsis } from 'lucide-react';
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { filterSlotEntries, useSlotEntries } from '@/lib/extensions/registry';
import type { SlotContribution, SlotPropsMap } from '@/lib/extensions/types';
import { hasCustomWindowControls, resolveChatHeaderButtonsLayout, useChatHeaderButtonsLayout } from '@/lib/preferences';

/**
 * Right edge space reserved in the chat header:
 * - Windows/Linux (`hasCustomWindowControls`): 152px (3 × 46px caption buttons + 14px clearance).
 * - macOS: 20px (`pr-5`), since native traffic lights sit on the top-left of the sidebar.
 */
export const chatHeaderRightInset = hasCustomWindowControls ? 152 : 20;

/** Tailwind right-padding class matching `chatHeaderRightInset`. */
export const chatHeaderRightPaddingClass = hasCustomWindowControls ? 'pr-[152px]' : 'pr-5';

/** Minimum readable width protected for long chat titles before header actions overflow into the menu. */
const minProtectedTitleWidth = 160;
const defaultHeaderLeftInset = 20;
const defaultHeaderGap = 8;
const defaultActionsGap = 4;
const mdMediaQuery = '(min-width: 768px)';

export interface ChatHeaderActionContextValue {
  readonly inOverflow: boolean;
  readonly closeOverflow: () => void;
}

const inlineActionContext: ChatHeaderActionContextValue = {
  inOverflow: false,
  closeOverflow: () => {},
};

const ChatHeaderActionContext = createContext<ChatHeaderActionContextValue>(inlineActionContext);

/** Returns whether the current `chat.header.actions` entry is rendering inside the overflow popover. */
export function useChatHeaderActionContext(): ChatHeaderActionContextValue {
  return useContext(ChatHeaderActionContext);
}

/** Shared button for built-in `chat.header.actions` entries; renders an icon button inline and a menu row in overflow. */
export function ChatHeaderActionButton({
  icon,
  label,
  ariaLabel,
  active = false,
  ariaExpanded,
  trailing,
  onPress,
}: {
  icon: ReactNode;
  label: string;
  ariaLabel?: string;
  active?: boolean;
  ariaExpanded?: boolean;
  /** Optional compact metadata rendered on the trailing edge when displayed inside the overflow menu. */
  trailing?: ReactNode;
  onPress: () => void;
}) {
  const { inOverflow, closeOverflow } = useChatHeaderActionContext();
  if (inOverflow) {
    return (
      <button
        type="button"
        aria-label={ariaLabel ?? label}
        aria-expanded={ariaExpanded}
        onClick={() => {
          closeOverflow();
          onPress();
        }}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
          active ? 'bg-accent-soft text-accent-soft-foreground' : 'text-foreground hover:bg-default-hover'
        }`}
      >
        <span className={`inline-flex shrink-0 [&_svg]:size-4 ${active ? '' : 'text-muted'}`} aria-hidden="true">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
        {trailing !== undefined && (
          <span className={`shrink-0 text-xs tabular-nums ${active ? '' : 'text-muted'}`}>{trailing}</span>
        )}
      </button>
    );
  }
  return (
    <Tooltip delay={300}>
      <Button
        isIconOnly
        size="sm"
        variant={active ? 'secondary' : 'ghost'}
        aria-label={ariaLabel ?? label}
        aria-expanded={ariaExpanded}
        onPress={onPress}
        className={`app-no-drag size-9 shrink-0 rounded-full md:size-8 ${
          active ? 'bg-accent-soft text-accent-soft-foreground' : 'text-muted hover:text-foreground'
        }`}
      >
        <span className="inline-flex shrink-0 [&_svg]:size-3.5" aria-hidden="true">
          {icon}
        </span>
      </Button>
      <Tooltip.Content placement="bottom" className="text-xs">
        {label}
      </Tooltip.Content>
    </Tooltip>
  );
}

/** Stable key identifying a `chat.header.actions` slot entry across layout persistence and rendering. */
export function chatHeaderActionKey(
  entry: Pick<SlotContribution<'chat.header.actions'>, 'extensionId' | 'id'>,
): string {
  return `${entry.extensionId}:${entry.id}`;
}

/** Whether a `chat.header.actions` entry is excluded from user layout configuration and always shown. */
export function isFixedChatHeaderAction(
  entry: Pick<SlotContribution<'chat.header.actions'>, 'extensionId' | 'id'>,
): boolean {
  return entry.extensionId === essentialExtensionIds.groupMembers && entry.id === 'member-toggle';
}

function sameKeySet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) {
    if (!b.has(key)) return false;
  }
  return true;
}

/** Measures the title heading's natural (untruncated) footprint inside the header flex row. */
function measureNaturalTitleFootprint(titleEl: HTMLElement | null): number {
  if (!titleEl) return 0;
  const marginLeft = Number.parseFloat(getComputedStyle(titleEl).marginLeft) || 0;
  const truncated = titleEl.querySelector<HTMLElement>('.truncate');
  const clipped = truncated ? Math.max(0, truncated.scrollWidth - truncated.clientWidth) : 0;
  return Math.max(0, titleEl.offsetWidth + clipped + marginLeft);
}

function defaultOverflowTriggerWidth(): number {
  if (typeof window === 'undefined') return 32;
  return window.matchMedia(mdMediaQuery).matches ? 32 : 36;
}

function computeOverflowKeys(
  items: readonly { key: string; width: number }[],
  budget: number,
  gap: number,
  overflowTriggerWidth: number,
): Set<string> {
  const overflow = new Set<string>();
  if (items.length === 0) return overflow;

  let totalWidth = 0;
  for (let i = 0; i < items.length; i++) {
    if (i > 0) totalWidth += gap;
    totalWidth += items[i].width;
  }
  if (totalWidth <= budget) return overflow;

  // Avoid replacing a single compact button with an equally wide overflow trigger.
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

/**
 * Renders `chat.header.actions` contributions with platform-aware priority-plus overflow handling.
 * Measures the chat header's usable width (accounting for Windows/Linux top-right window controls) and
 * collapses lower-priority actions into an overflow popover before crowding the title or caption buttons.
 */
export default function ChatHeaderActions({
  headerRef,
  titleRef,
  titleText,
  slotProps,
  className = '',
}: {
  headerRef: RefObject<HTMLElement | null>;
  titleRef: RefObject<HTMLElement | null>;
  titleText: string;
  slotProps: SlotPropsMap['chat.header.actions'];
  className?: string;
}) {
  const registered = useSlotEntries('chat.header.actions');
  const savedLayout = useChatHeaderButtonsLayout();
  const orderedEntries = useMemo(() => {
    const fixed: SlotContribution<'chat.header.actions'>[] = [];
    const configurable: SlotContribution<'chat.header.actions'>[] = [];
    for (const entry of registered) {
      if (isFixedChatHeaderAction(entry)) fixed.push(entry);
      else configurable.push(entry);
    }
    const configurableKeys = configurable.map(chatHeaderActionKey);
    const resolved = resolveChatHeaderButtonsLayout(savedLayout, configurableKeys);
    const entryByKey = new Map(configurable.map((entry) => [chatHeaderActionKey(entry), entry]));
    const orderedConfigurable: SlotContribution<'chat.header.actions'>[] = [];
    for (const key of resolved.visible) {
      const entry = entryByKey.get(key);
      if (entry) orderedConfigurable.push(entry);
    }
    return [...fixed, ...orderedConfigurable];
  }, [registered, savedLayout]);
  const entries = useMemo(() => filterSlotEntries(orderedEntries, slotProps), [orderedEntries, slotProps]);
  const entryKeySignature = useMemo(() => entries.map(chatHeaderActionKey).join('\0'), [entries]);

  const actionsRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const observerRef = useRef<ResizeObserver | null>(null);
  const measuredWidthsRef = useRef(new Map<string, number>());
  const overflowTriggerRef = useRef<HTMLButtonElement>(null);
  const overflowTriggerWidthRef = useRef<number | null>(null);

  const [overflowKeys, setOverflowKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [overflowOpen, setOverflowOpen] = useState(false);
  const hasOverflowRef = useRef(false);
  hasOverflowRef.current = overflowKeys.size > 0;

  const closeOverflow = useCallback(() => setOverflowOpen(false), []);
  const overflowContext = useMemo<ChatHeaderActionContextValue>(
    () => ({ inOverflow: true, closeOverflow }),
    [closeOverflow],
  );

  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const recompute = useCallback(() => {
    const headerEl = headerRef.current;
    if (!headerEl) return;

    const currentEntries = entriesRef.current;
    const activeKeys = new Set<string>();
    for (const entry of currentEntries) {
      const key = chatHeaderActionKey(entry);
      activeKeys.add(key);
      const wrapper = itemRefs.current.get(key);
      if (wrapper) {
        const width = wrapper.childElementCount === 0 ? 0 : Math.ceil(wrapper.getBoundingClientRect().width);
        measuredWidthsRef.current.set(key, width);
      }
    }
    for (const cachedKey of measuredWidthsRef.current.keys()) {
      if (!activeKeys.has(cachedKey)) measuredWidthsRef.current.delete(cachedKey);
    }

    if (overflowTriggerRef.current) {
      const triggerWidth = Math.ceil(overflowTriggerRef.current.getBoundingClientRect().width);
      if (triggerWidth > 0) overflowTriggerWidthRef.current = triggerWidth;
    }

    const headerStyle = getComputedStyle(headerEl);
    const paddingLeft = Number.parseFloat(headerStyle.paddingLeft) || defaultHeaderLeftInset;
    const paddingRight = Math.max(Number.parseFloat(headerStyle.paddingRight) || 0, chatHeaderRightInset);
    const headerGap = Number.parseFloat(headerStyle.columnGap) || defaultHeaderGap;
    const usableWidth = Math.max(0, headerEl.clientWidth - paddingLeft - paddingRight);

    const naturalTitleWidth = measureNaturalTitleFootprint(titleRef.current);
    const reservedTitleWidth = Math.min(naturalTitleWidth, minProtectedTitleWidth);
    const actionBudget = Math.max(0, usableWidth - reservedTitleWidth - headerGap);

    const actionsEl = actionsRef.current;
    const actionsGap = actionsEl
      ? Number.parseFloat(getComputedStyle(actionsEl).columnGap) || defaultActionsGap
      : defaultActionsGap;
    const triggerWidth = overflowTriggerWidthRef.current ?? defaultOverflowTriggerWidth();

    const nonEmptyItems: { key: string; width: number }[] = [];
    for (const entry of currentEntries) {
      const key = chatHeaderActionKey(entry);
      const width = measuredWidthsRef.current.get(key) ?? 0;
      if (width > 0) nonEmptyItems.push({ key, width });
    }

    const nextOverflow = computeOverflowKeys(nonEmptyItems, actionBudget, actionsGap, triggerWidth);
    setOverflowKeys((prev) => (sameKeySet(prev, nextOverflow) ? prev : nextOverflow));
  }, [headerRef, titleRef]);

  const inlineEntries: SlotContribution<'chat.header.actions'>[] = [];
  const overflowEntries: SlotContribution<'chat.header.actions'>[] = [];
  for (const entry of entries) {
    if (overflowKeys.has(chatHeaderActionKey(entry))) overflowEntries.push(entry);
    else inlineEntries.push(entry);
  }
  const inlineKeySignature = inlineEntries.map(chatHeaderActionKey).join('\0');

  // Synchronous pre-paint measurement whenever slot entries, title text, or inline set changes.
  useLayoutEffect(() => {
    void entryKeySignature;
    void inlineKeySignature;
    void titleText;
    recompute();
  }, [entryKeySignature, inlineKeySignature, titleText, recompute]);

  // Re-measure when the header, title, or inline action buttons resize (window drag, async member count, etc.).
  useEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl) return;
    const observer = new ResizeObserver(() => recompute());
    observerRef.current = observer;
    observer.observe(headerEl);
    if (titleRef.current) observer.observe(titleRef.current);
    if (actionsRef.current) observer.observe(actionsRef.current);
    for (const wrapper of itemRefs.current.values()) observer.observe(wrapper);
    return () => {
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
    };
  }, [headerRef, titleRef, recompute]);

  // Button heights/widths switch at the `md` breakpoint (`size-9` -> `size-8`), so clear cached widths on crossing.
  useEffect(() => {
    const media = window.matchMedia(mdMediaQuery);
    const onChange = () => {
      measuredWidthsRef.current.clear();
      overflowTriggerWidthRef.current = null;
      if (hasOverflowRef.current) setOverflowKeys(new Set());
      else recompute();
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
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

  if (entries.length === 0) return null;

  return (
    <div ref={setActionsNode} className={`app-no-drag flex shrink-0 items-center gap-1 ${className}`}>
      <ChatHeaderActionContext value={inlineActionContext}>
        {inlineEntries.map((entry) => {
          const key = chatHeaderActionKey(entry);
          return (
            <div
              key={key}
              ref={(node) => {
                const prev = itemRefs.current.get(key);
                if (prev && prev !== node) observerRef.current?.unobserve(prev);
                if (node) {
                  itemRefs.current.set(key, node);
                  observerRef.current?.observe(node);
                } else {
                  itemRefs.current.delete(key);
                }
              }}
              className="shrink-0 empty:hidden"
            >
              <ExtensionErrorBoundary extensionId={entry.extensionId}>{entry.render(slotProps)}</ExtensionErrorBoundary>
            </div>
          );
        })}
      </ChatHeaderActionContext>

      {overflowEntries.length > 0 && (
        <Popover isOpen={overflowOpen} onOpenChange={setOverflowOpen}>
          <Button
            ref={overflowTriggerRef}
            isIconOnly
            size="sm"
            variant={overflowOpen ? 'secondary' : 'ghost'}
            aria-label="更多操作"
            className={`app-no-drag size-9 shrink-0 rounded-full md:size-8 ${
              overflowOpen ? 'bg-default-hover text-foreground' : 'text-muted hover:text-foreground'
            }`}
          >
            <Ellipsis className="size-4" aria-hidden="true" />
          </Button>
          <Popover.Content
            placement="bottom end"
            offset={6}
            className="app-no-drag min-w-36 max-w-56 rounded-xl p-1 shadow-overlay"
          >
            <Popover.Dialog aria-label="更多操作" className="p-0 outline-none">
              <ChatHeaderActionContext value={overflowContext}>
                <div className="flex flex-col gap-0.5">
                  {overflowEntries.map((entry) => (
                    <div key={chatHeaderActionKey(entry)} className="flex empty:hidden">
                      <ExtensionErrorBoundary extensionId={entry.extensionId}>
                        {entry.render(slotProps)}
                      </ExtensionErrorBoundary>
                    </div>
                  ))}
                </div>
              </ChatHeaderActionContext>
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
      )}
    </div>
  );
}
