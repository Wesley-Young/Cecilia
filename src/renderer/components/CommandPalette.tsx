import { chordLabel, chordOf, normalizeCommandShortcut } from '@acidify/cecilia-core/model/keybinding';
import { CloseButton, Kbd, Modal, toast } from '@heroui/react';
import { Command, Search } from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { compareNames } from '@/lib/collate';
import { type RegisteredCommand, runRegisteredCommand, useCommands } from '@/lib/extensions/registry';
import { commandKeybindingActions, useKeybindings } from '@/lib/keybindings';
import { isMac } from '@/lib/preferences';
import { errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

const categoryOrder: Readonly<Record<string, number>> = {
  当前会话: 0,
  导航: 1,
  收藏: 2,
};

const uncategorizedLabel = '其他';
const recentSectionLabel = '最近使用';
const recentCommandsStorageKey = 'cecilia:recent-commands';
/** Retain extra IDs so commands temporarily hidden by `when` predicates do not crowd out visible ones. */
const maxStoredRecentCommands = 20;
const maxRecentCommands = 5;

function readRecentCommandIds(): readonly string[] {
  try {
    const raw = localStorage.getItem(recentCommandsStorageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim().length > 0 && !ids.includes(item)) {
        ids.push(item);
        if (ids.length >= maxStoredRecentCommands) break;
      }
    }
    return ids;
  } catch {
    return [];
  }
}

let recentCommandIds: readonly string[] = readRecentCommandIds();

function recordRecentCommand(commandId: string): void {
  if (!commandId.trim()) return;
  const next = [commandId, ...recentCommandIds.filter((id) => id !== commandId)].slice(0, maxStoredRecentCommands);
  recentCommandIds = next;
  try {
    localStorage.setItem(recentCommandsStorageKey, JSON.stringify(next));
  } catch {
    // Keep the in-memory list when storage is unavailable.
  }
}

function categoryOf(entry: RegisteredCommand): string {
  return entry.command.category?.trim() ?? '';
}

function compareCategories(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const orderA = categoryOrder[a];
  const orderB = categoryOrder[b];
  if (orderA !== undefined && orderB !== undefined) return orderA - orderB;
  if (orderA !== undefined) return -1;
  if (orderB !== undefined) return 1;
  return compareNames(a, b);
}

function evaluateVisibleCommands(allCommands: readonly RegisteredCommand[]): RegisteredCommand[] {
  const visible = allCommands.filter((entry) => {
    if (!entry.command.when) return true;
    try {
      return entry.command.when();
    } catch {
      return false;
    }
  });
  return visible.sort((a, b) => compareCategories(categoryOf(a), categoryOf(b)));
}

/** Searchable command palette listing core and extension commands (toggled with `nav.commands`, default Cmd/Ctrl+K). */
export function CommandPalette({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const allCommands = useCommands();
  const bindings = useKeybindings();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const pointerRef = useRef({ x: Number.NaN, y: Number.NaN });
  const shouldScrollActiveRef = useRef(false);

  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  const [prevAllCommands, setPrevAllCommands] = useState(allCommands);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  // Keep the last visible command snapshot intact while the modal plays its exit animation so it never flashes empty.
  const [visibleCommands, setVisibleCommands] = useState<readonly RegisteredCommand[]>(() =>
    isOpen ? evaluateVisibleCommands(allCommands) : [],
  );
  const [recentIds, setRecentIds] = useState<readonly string[]>(() => (isOpen ? recentCommandIds : []));

  if (isOpen !== prevIsOpen || (isOpen && allCommands !== prevAllCommands)) {
    setPrevIsOpen(isOpen);
    setPrevAllCommands(allCommands);
    if (isOpen) {
      if (!prevIsOpen) {
        setQuery('');
        setSelectedIndex(0);
        setRecentIds(recentCommandIds);
      }
      setVisibleCommands(evaluateVisibleCommands(allCommands));
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    pointerRef.current = { x: Number.NaN, y: Number.NaN };
    inputRef.current?.focus();
  }, [isOpen]);

  const { browsingItems, recentCount } = useMemo(() => {
    if (recentIds.length === 0 || visibleCommands.length === 0) {
      return { browsingItems: visibleCommands, recentCount: 0 };
    }
    const byId = new Map(visibleCommands.map((entry) => [entry.command.id, entry] as const));
    const recent: RegisteredCommand[] = [];
    const recentIdSet = new Set<string>();
    for (const id of recentIds) {
      const entry = byId.get(id);
      if (!entry) continue;
      recent.push(entry);
      recentIdSet.add(id);
      if (recent.length >= maxRecentCommands) break;
    }
    if (recent.length === 0) {
      return { browsingItems: visibleCommands, recentCount: 0 };
    }
    const rest = visibleCommands.filter((entry) => !recentIdSet.has(entry.command.id));
    return { browsingItems: [...recent, ...rest], recentCount: recent.length };
  }, [recentIds, visibleCommands]);

  const searchIndex = useMemo(
    () =>
      new SearchIndex(browsingItems, (entry) => ({
        names: [
          entry.command.title,
          ...(entry.command.keywords ?? []),
          categoryOf(entry),
          entry.command.description ?? '',
          entry.command.id,
        ],
      })),
    [browsingItems],
  );

  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;
  const items = useMemo(
    () => (searching ? searchIndex.search(trimmedQuery) : browsingItems),
    [searching, searchIndex, trimmedQuery, browsingItems],
  );

  const showSections = useMemo(
    () => recentCount > 0 || visibleCommands.some((entry) => categoryOf(entry).length > 0),
    [recentCount, visibleCommands],
  );

  const activeIndex = items.length === 0 ? -1 : Math.min(selectedIndex, items.length - 1);
  const activeEntry = activeIndex >= 0 ? items[activeIndex] : undefined;
  const activeOptionId = activeEntry ? `${listboxId}-opt-${activeEntry.command.id}` : undefined;

  useLayoutEffect(() => {
    if (!shouldScrollActiveRef.current || !activeEntry) return;
    shouldScrollActiveRef.current = false;
    const container = listboxRef.current;
    const option = optionRefs.current.get(activeEntry.command.id);
    if (!container || !option) return;

    if (activeIndex === 0) {
      container.scrollTop = 0;
      return;
    }

    // Match the listbox's `p-1.5` (6px) inset so the revealed row never clips against the scrollport edge.
    const inset = 6;
    const containerRect = container.getBoundingClientRect();
    const topTarget = option.previousElementSibling ?? option;
    const topRect = topTarget.getBoundingClientRect();
    const optionRect = option.getBoundingClientRect();
    const topEdge = containerRect.top + inset;
    const bottomEdge = containerRect.bottom - inset;

    if (topRect.top < topEdge) {
      container.scrollTop -= topEdge - topRect.top;
    } else if (optionRect.bottom > bottomEdge) {
      container.scrollTop += optionRect.bottom - bottomEdge;
    }
  }, [activeEntry, activeIndex]);

  const resolveShortcutLabel = useCallback(
    (entry: RegisteredCommand): string | undefined => {
      const action = commandKeybindingActions[entry.command.id];
      const configuredChord = action ? bindings[action][0] : undefined;
      if (configuredChord) return chordLabel(configuredChord, isMac);
      const raw = entry.command.defaultShortcut;
      if (!raw) return undefined;
      const normalized = normalizeCommandShortcut(raw, isMac);
      return normalized ? chordLabel(normalized, isMac) : undefined;
    },
    [bindings],
  );

  const runSelected = (index: number) => {
    const picked = items[index];
    if (!picked) return;
    recordRecentCommand(picked.command.id);
    onClose();
    requestAnimationFrame(() => {
      void runRegisteredCommand(picked.command.id).catch((error: unknown) => {
        console.error(`[extension:${picked.extensionId}] command "${picked.command.id}" failed`, error);
        toast.danger(errorMessage(error));
      });
    });
  };

  const clearQuery = () => {
    setQuery('');
    setSelectedIndex(0);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const chord = chordOf(event.nativeEvent);
    if (chord && bindings['nav.commands'].includes(chord)) {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (items.length > 0) {
        shouldScrollActiveRef.current = true;
        setSelectedIndex((prev) => (prev + 1) % items.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length > 0) {
        shouldScrollActiveRef.current = true;
        setSelectedIndex((prev) => (prev - 1 + items.length) % items.length);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0) runSelected(activeIndex);
    }
  };

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container
        placement="top"
        scroll="inside"
        className="px-4 pt-12 pb-6 sm:px-6 sm:pt-[min(14vh,5.5rem)] sm:pb-8"
      >
        <Modal.Dialog
          aria-label="命令面板"
          className="flex max-h-[min(28rem,calc(100vh-5rem))] w-[min(32rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-separator bg-overlay p-0 shadow-overlay"
        >
          <div onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-12 shrink-0 items-center gap-2.5 border-separator border-b px-4">
              <Search className="size-4 shrink-0 text-muted" aria-hidden="true" />
              <input
                ref={inputRef}
                autoFocus
                type="text"
                role="combobox"
                aria-label="搜索命令"
                aria-expanded={true}
                aria-autocomplete="list"
                aria-controls={listboxId}
                aria-activedescendant={activeOptionId}
                spellCheck={false}
                autoComplete="off"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelectedIndex(0);
                  shouldScrollActiveRef.current = true;
                }}
                placeholder="搜索命令…"
                className="min-w-0 flex-1 bg-transparent text-foreground text-sm outline-none placeholder:text-muted"
              />
              {query.length > 0 && (
                <CloseButton aria-label="清空搜索" onPress={clearQuery} className="size-6 shrink-0" />
              )}
            </div>

            <div
              ref={listboxRef}
              id={listboxId}
              role="listbox"
              aria-label="可用命令"
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
            >
              {items.length === 0 ? (
                <div className="px-4 py-10 text-center text-muted text-sm">
                  {searching ? '未找到匹配的命令' : '暂无可用命令'}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {items.map((entry, index) => {
                    const selected = index === activeIndex;
                    const category = categoryOf(entry);
                    const isRecent = !searching && index < recentCount;
                    const prevItem = index > 0 ? items[index - 1] : undefined;
                    const prevCategory = prevItem ? categoryOf(prevItem) : undefined;
                    const prevIsRecent = !searching && index > 0 && index - 1 < recentCount;
                    const showSection =
                      !searching &&
                      showSections &&
                      (index === 0 || isRecent !== prevIsRecent || (!isRecent && prevCategory !== category));
                    const sectionLabel = isRecent ? recentSectionLabel : category || uncategorizedLabel;
                    const shortcut = resolveShortcutLabel(entry);
                    const optionId = `${listboxId}-opt-${entry.command.id}`;

                    return (
                      <div key={entry.command.id}>
                        {showSection && (
                          <div
                            className={`px-2.5 pb-1 font-medium text-[11px] text-muted ${index > 0 ? 'pt-2.5' : 'pt-1'}`}
                          >
                            {sectionLabel}
                          </div>
                        )}
                        <button
                          ref={(element) => {
                            if (element) optionRefs.current.set(entry.command.id, element);
                            else optionRefs.current.delete(entry.command.id);
                          }}
                          id={optionId}
                          type="button"
                          role="option"
                          tabIndex={-1}
                          aria-selected={selected}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseMove={(event) => {
                            if (event.clientX === pointerRef.current.x && event.clientY === pointerRef.current.y) {
                              return;
                            }
                            pointerRef.current = { x: event.clientX, y: event.clientY };
                            if (activeIndex !== index) setSelectedIndex(index);
                          }}
                          onClick={() => runSelected(index)}
                          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm outline-none ${
                            selected ? 'bg-accent-soft text-accent-soft-foreground' : 'text-foreground'
                          }`}
                        >
                          <span
                            className={`flex size-5 shrink-0 items-center justify-center [&_svg]:size-4 ${
                              selected ? 'text-accent-soft-foreground' : 'text-muted'
                            }`}
                          >
                            {entry.command.icon ?? <Command className="size-4" aria-hidden="true" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{entry.command.title}</span>
                            {entry.command.description && (
                              <span
                                className={`mt-0.5 block truncate text-xs ${
                                  selected ? 'text-accent-soft-foreground/75' : 'text-muted'
                                }`}
                              >
                                {entry.command.description}
                              </span>
                            )}
                          </span>
                          {(searching || isRecent) && category && (
                            <span
                              className={`shrink-0 text-xs ${
                                selected ? 'text-accent-soft-foreground/75' : 'text-muted'
                              }`}
                            >
                              {category}
                            </span>
                          )}
                          {shortcut && <Kbd className="shrink-0 font-mono text-[11px]">{shortcut}</Kbd>}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
