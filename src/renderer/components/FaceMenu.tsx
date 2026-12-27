import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { LexicalTypeaheadMenuPlugin, MenuOption, type TriggerFn } from '@lexical/react/LexicalTypeaheadMenuPlugin';
import { useQuery } from '@tanstack/react-query';
import { $insertNodes, type TextNode } from 'lexical';
import { type RefObject, useCallback, useEffect, useMemo, useState } from 'react';

import { $createFaceNode } from '@/components/FaceNode';
import {
  type FaceItem,
  recordRecentNormalFace,
  toNormalFaceItems,
  useRecentNormalFaces,
} from '@/components/FacePicker';
import { FaceView } from '@/components/FaceView';
import { core } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

/** The menu lists at most this many faces; typing more of the name or pinyin narrows it down. */
const maxOptions = 30;

/**
 * A `/` starts a face search at the start of text or after non-path characters (spaces, punctuation, CJK), avoiding
 * false triggers inside URLs, dates, or file paths, and handing off cleanly if `@` is typed.
 */
const faceTrigger: TriggerFn = (text) => {
  const match = /(?:^|([^\w:/.-]))(\/([^\s/@]{0,32}))$/.exec(text);
  if (!match) return null;
  const prefix = match[1] ?? '';
  const replaceableString = match[2] ?? '';
  const matchingString = match[3] ?? '';
  return { leadOffset: match.index + prefix.length, matchingString, replaceableString };
};

class FaceOption extends MenuOption {
  readonly item: FaceItem;

  constructor(item: FaceItem) {
    super(String(item.faceId));
    this.item = item;
  }
}

interface ListProps {
  options: FaceOption[];
  selectedIndex: number | null;
  onSelect: (option: FaceOption) => void;
  onHighlight: (index: number) => void;
}

/** Matching faces to pick from, anchored above the composer like the @ mention list. */
function FaceList({ options, selectedIndex, onSelect, onHighlight }: ListProps) {
  // The plugin scrolls only lists inside its own anchor, which is at the caret; this one is anchored above the
  // composer, so it scrolls itself to keep the highlighted face in view.
  useEffect(() => {
    if (selectedIndex !== null) options[selectedIndex]?.ref?.current?.scrollIntoView({ block: 'nearest' });
  }, [options, selectedIndex]);

  return (
    <div
      role="listbox"
      aria-label="插入表情"
      className="app-no-drag absolute bottom-full left-3 z-20 mb-2 max-h-72 w-56 origin-bottom-left motion-safe:animate-rise-in overflow-y-auto rounded-xl bg-overlay p-1 text-overlay-foreground shadow-overlay"
    >
      {options.map((option, index) => (
        // The editor keeps focus and handles the keys; the pointer only highlights and picks.
        <div
          key={option.key}
          ref={(element) => option.setRefElement(element)}
          role="option"
          tabIndex={-1}
          aria-selected={selectedIndex === index}
          onMouseEnter={() => onHighlight(index)}
          // Keeps the caret in the editor.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(option)}
          className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] transition-colors duration-100 ${
            selectedIndex === index ? 'bg-default' : ''
          }`}
        >
          <span className="flex size-5 shrink-0 items-center justify-center">
            <FaceView faceId={option.item.faceId} summary={option.item.summary} mode="preview" size="md" />
          </span>
          <span className="min-w-0 flex-1 truncate">{option.item.label}</span>
        </div>
      ))}
    </div>
  );
}

interface Props {
  /** Set while the menu shows faces, when Enter picks one instead of sending and Esc closes it. */
  active: RefObject<boolean>;
  /** Upper bound on selectable face IDs (e.g. `255` for Dataline's 1-byte classic face escape). */
  maxFaceId?: number;
}

/**
 * Typing `/` in the composer lists system faces, searchable by name, alias, or pinyin (initials or full); picking one
 * replaces the typed token with an inline small face node.
 */
export default function FaceMenu({ active, maxFaceId }: Props) {
  const [editor] = useLexicalComposerContext();
  const [query, setQuery] = useState<string | null>(null);
  // Closing the menu (e.g. with Esc) does not invoke onQueryChange, so clear the query to drop `active`.
  const clearQuery = useCallback(() => setQuery(null), []);

  const open = query !== null;
  const catalogQuery = useQuery(core.faces.catalog.queryOptions(undefined, { enabled: open }));
  const recentIds = useRecentNormalFaces();

  const ordered = useMemo(() => {
    if (!open) return [];
    const items = toNormalFaceItems(catalogQuery.data ?? [], maxFaceId);
    if (recentIds.length === 0) return items;
    const byId = new Map(items.map((item) => [item.faceId, item]));
    const recents = recentIds.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
    const recentSet = new Set(recents.map((item) => item.faceId));
    return [...recents, ...items.filter((item) => !recentSet.has(item.faceId))];
  }, [open, catalogQuery.data, maxFaceId, recentIds]);

  const index = useMemo(() => {
    if (!open || ordered.length === 0) return undefined;
    return new SearchIndex(ordered, (item) => ({ names: item.searchNames }));
  }, [open, ordered]);

  const options = useMemo(
    () =>
      query === null || !index
        ? []
        : index
            .search(query)
            .slice(0, maxOptions)
            .map((item) => new FaceOption(item)),
    [index, query],
  );

  useEffect(() => {
    active.current = options.length > 0;
    return () => {
      active.current = false;
    };
  }, [active, options]);

  const select = (option: FaceOption, typed: TextNode | null, close: () => void) => {
    recordRecentNormalFace(option.item.faceId);
    editor.update(() => {
      const face = $createFaceNode(option.item.faceId, option.item.summary);
      if (typed) typed.replace(face);
      else $insertNodes([face]);
      face.selectEnd();
    });
    close();
  };

  return (
    <LexicalTypeaheadMenuPlugin<FaceOption>
      triggerFn={faceTrigger}
      onQueryChange={setQuery}
      onClose={clearQuery}
      onSelectOption={select}
      options={options}
      // Shown above the composer, which sits at the bottom of the window, rather than at the caret.
      menuRenderFn={(_anchor, { options: shown, selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }) =>
        shown.length === 0 ? null : (
          <FaceList
            options={shown}
            selectedIndex={selectedIndex}
            onSelect={selectOptionAndCleanUp}
            onHighlight={setHighlightedIndex}
          />
        )
      }
    />
  );
}
