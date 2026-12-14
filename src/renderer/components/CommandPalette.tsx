import { chordLabel, platformChord } from '@acidify/cecilia-core/model/keybinding';
import { Input, Modal, TextField } from '@heroui/react';
import { Search, Terminal } from 'lucide-react';
import { type KeyboardEvent, useEffect, useMemo, useState } from 'react';

import { executeCommand, useCommands } from '@/lib/extensions/registry';
import { isMac } from '@/lib/preferences';

/** Searchable command palette listing all available extension commands (opened with Cmd/Ctrl+K). */
export function CommandPalette({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const allCommands = useCommands();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isOpen]);

  const available = useMemo(() => {
    if (!isOpen) return [];
    const visible = allCommands.filter((entry) => {
      if (!entry.command.when) return true;
      try {
        return entry.command.when();
      } catch {
        return false;
      }
    });
    const needle = query.trim().toLowerCase();
    if (!needle) return visible;
    return visible.filter((entry) => {
      const hay = [entry.command.title, entry.command.category, entry.command.description, entry.command.id]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [allCommands, isOpen, query]);

  const activeIndex = available.length === 0 ? -1 : Math.min(selectedIndex, available.length - 1);

  const runSelected = (index: number) => {
    const picked = available[index];
    if (!picked) return;
    onClose();
    void executeCommand(picked.command.id);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (available.length > 0) setSelectedIndex((prev) => (prev + 1) % available.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (available.length > 0) setSelectedIndex((prev) => (prev - 1 + available.length) % available.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0) runSelected(activeIndex);
    }
  };

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container placement="top">
        <Modal.Dialog aria-label="命令面板" className="mt-16 w-[30rem] max-w-[calc(100vw-2rem)] overflow-hidden p-0">
          <div onKeyDown={onKeyDown}>
            <div className="flex items-center gap-2 border-separator border-b px-3.5 py-2.5">
              <Search className="size-4 shrink-0 text-muted" aria-hidden="true" />
              <TextField
                aria-label="搜索命令"
                value={query}
                onChange={(next) => {
                  setQuery(next);
                  setSelectedIndex(0);
                }}
                className="flex-1"
              >
                <Input
                  autoFocus
                  placeholder="输入命令名称…"
                  className="border-0 bg-transparent px-0 py-0 text-sm shadow-none outline-none ring-0 focus:ring-0"
                />
              </TextField>
            </div>
            <div role="listbox" aria-label="可用命令" className="max-h-72 overflow-y-auto p-1.5">
              {available.length === 0 ? (
                <p className="px-3 py-6 text-center text-muted text-xs">
                  {query.trim() ? '未找到匹配的命令' : '暂无可用命令'}
                </p>
              ) : (
                available.map((entry, index) => {
                  const selected = index === activeIndex;
                  const shortcut = entry.command.defaultShortcut
                    ? chordLabel(platformChord(entry.command.defaultShortcut, isMac), isMac)
                    : undefined;
                  return (
                    <button
                      key={entry.command.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setSelectedIndex(index)}
                      onClick={() => runSelected(index)}
                      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                        selected ? 'bg-accent-soft text-accent-soft-foreground' : 'hover:bg-default-hover'
                      }`}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center text-muted">
                        {entry.command.icon ?? <Terminal className="size-3.5" aria-hidden="true" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          {entry.command.category && (
                            <span className="shrink-0 text-muted text-xs">{entry.command.category}</span>
                          )}
                          <span className="truncate font-medium">{entry.command.title}</span>
                        </span>
                        {entry.command.description && (
                          <span className="mt-0.5 block truncate text-muted text-xs">{entry.command.description}</span>
                        )}
                      </span>
                      {shortcut && (
                        <kbd className="shrink-0 rounded-md bg-default px-1.5 py-0.5 font-mono text-[11px] text-muted">
                          {shortcut}
                        </kbd>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
