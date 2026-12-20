import type { CustomFace } from '@acidify/cecilia-core/model/face';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  $getRoot,
  $isElementNode,
  $isTextNode,
  COMMAND_PRIORITY_LOW,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
} from 'lexical';
import { ImageOff } from 'lucide-react';
import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { PickedCustomFace } from '@/components/CustomFacePicker';
import { useComposerTriggers } from '@/lib/extensions/registry';
import { customFaceSearchNames, useRecentCustomFaces } from '@/lib/faces';
import { core, queryClient, shell } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

/** Maximum character length of a pure-text draft eligible for sticker remark suggestions. */
const maxQueryLength = 12;
/** Maximum number of sticker thumbnails displayed in the horizontal suggestion strip. */
const maxSuggestions = 8;
/** Brief debounce while typing so suggestions settle smoothly without flashing on every keystroke. */
const suggestDebounceMs = 120;

function $readShortPlainText(triggerPrefixes: readonly string[]): string | null {
  const root = $getRoot();
  const children = root.getChildren();
  if (children.length !== 1) return null;
  const paragraph = children[0];
  if (!$isElementNode(paragraph)) return null;
  let raw = '';
  for (const child of paragraph.getChildren()) {
    if (!$isTextNode(child)) return null;
    raw += child.getTextContent();
  }
  if (raw.includes('\n')) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (Array.from(trimmed).length > maxQueryLength) return null;
  if (trimmed.startsWith('@') || trimmed.startsWith('/')) return null;
  for (const prefix of triggerPrefixes) {
    if (prefix && trimmed.startsWith(prefix)) return null;
  }
  return trimmed;
}

function readShortPlainText(editor: LexicalEditor, triggerPrefixes: readonly string[]): string | null {
  return editor.getEditorState().read(() => $readShortPlainText(triggerPrefixes));
}

function SuggestTile({
  accountId,
  face,
  busy,
  onSend,
  onInsert,
}: {
  accountId: string | null;
  face: CustomFace;
  busy: boolean;
  onSend: (picked: PickedCustomFace) => void;
  onInsert: (picked: PickedCustomFace) => void;
}) {
  const { url } = face;
  const label = face.desc.trim() || (face.isMarketFace ? (face.marketName?.trim() ?? '') : '');
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  const assetQuery = useQuery(
    shell.media.customFace.queryOptions({ accountId: accountId ?? '', url }, { enabled: accountId !== null }),
  );
  const reload = useMutation(
    shell.media.reloadCustomFace.mutationOptions({
      onSuccess: (next, variables) => {
        queryClient.setQueryData(shell.media.customFace.queryKey({ accountId: variables.accountId, url }), next);
        setBrokenSrc(undefined);
        setAttempt((count) => count + 1);
      },
    }),
  );

  const asset = assetQuery.data;
  const imgSrc = asset ? (attempt > 0 ? `${asset.src}?r=${attempt}` : asset.src) : undefined;
  const imgBroken = imgSrc !== undefined && brokenSrc === imgSrc;
  const reloading = reload.isPending || (assetQuery.isFetching && (!asset || imgBroken));
  const broken = !reloading && (reload.isError || assetQuery.isError || imgBroken);
  const loading = !broken && (reloading || accountId === null || assetQuery.isPending);

  const trigger = (insert: boolean) => {
    if (busy || reloading) return;
    if (broken) {
      if (accountId) reload.mutate({ accountId, url });
      return;
    }
    const picked: PickedCustomFace = { face, asset };
    if (insert) onInsert(picked);
    else onSend(picked);
  };

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    trigger(event.shiftKey);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault();
      trigger(true);
    }
  };

  return (
    <button
      type="button"
      data-suggest-tile
      title={label || undefined}
      aria-label={broken ? '重新加载表情' : label ? `发送收藏表情：${label}` : '发送收藏表情'}
      // Keeps focus in the editor on pointer click so focus tracking does not hide the strip prematurely.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-lg p-1 outline-none face-pop hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
    >
      {broken ? (
        <ImageOff aria-hidden="true" className="size-4 text-muted/60" />
      ) : loading ? (
        <span aria-hidden="true" className="size-full rounded-md bg-default" />
      ) : imgSrc ? (
        <img
          key={imgSrc}
          src={imgSrc}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setBrokenSrc(imgSrc)}
          className="size-full object-contain"
        />
      ) : null}
    </button>
  );
}

interface Props {
  /** Whether any other composer typeahead menu (`@`, `/`, or extension trigger) is currently open. */
  suppressedRefs: readonly RefObject<boolean>[];
  /** Whether the composer currently has an active reply target (so bare Esc still cancels reply first). */
  hasReply: boolean;
  /** Sends the picked sticker immediately, clearing the short query text from the draft. */
  onSend: (picked: PickedCustomFace) => Promise<void>;
  /** Replaces the short query text with an inline sticker node so the user can keep editing. */
  onInsert: (picked: PickedCustomFace) => Promise<void>;
}

/**
 * Non-intrusive horizontal suggestion strip above the composer that matches favorited custom faces by remark (and
 * pinyin) when the draft is a short plain-text phrase. Never hijacks Enter: click to send immediately, Shift+click
 * to insert inline, or press Tab from the editor to navigate suggestions by keyboard.
 */
export default function CustomFaceSuggestStrip({ suppressedRefs, hasReply, onSend, onInsert }: Props) {
  const [editor] = useLexicalComposerContext();
  const triggers = useComposerTriggers();
  const triggerPrefixes = useMemo(() => triggers.map((entry) => entry.trigger.trigger).filter(Boolean), [triggers]);
  const triggerPrefixesRef = useRef(triggerPrefixes);
  triggerPrefixesRef.current = triggerPrefixes;

  const [rawQuery, setRawQuery] = useState<string | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null);
  const [rowEl, setRowEl] = useState<HTMLDivElement | null>(null);
  const stripElRef = useRef<HTMLDivElement | null>(null);
  stripElRef.current = stripEl;
  const composingRef = useRef(false);
  const busyRef = useRef(false);

  const loginState = useQuery(core.login.state.queryOptions());
  const online = loginState.data?.kind === 'online';
  const accountsQuery = useQuery(shell.accounts.state.queryOptions());
  const accountId = accountsQuery.data?.activeId ?? null;
  const customListQuery = useQuery(core.faces.customList.queryOptions(undefined, { enabled: online }));
  const recentIds = useRecentCustomFaces();

  // Order recently used stickers first, then newest favorites.
  // User remarks rank in tier 0; official market face names rank lower in tier 1.
  const index = useMemo(() => {
    const raw = customListQuery.data;
    if (!raw || raw.length === 0) return undefined;
    const candidates = [...raw]
      .reverse()
      .filter((face) => face.desc.trim().length > 0 || (face.isMarketFace && Boolean(face.marketName?.trim())));
    if (candidates.length === 0) return undefined;
    let ordered = candidates;
    if (recentIds.length > 0) {
      const byResId = new Map(candidates.map((face) => [face.resId, face]));
      const recents: CustomFace[] = [];
      const seen = new Set<string>();
      for (const id of recentIds) {
        const face = byResId.get(id);
        if (face) {
          recents.push(face);
          seen.add(face.resId);
        }
      }
      ordered = [...recents, ...candidates.filter((face) => !seen.has(face.resId))];
    }
    const entries: Array<{ face: CustomFace; names: readonly string[]; tier: number }> = [];
    for (const face of ordered) {
      const descNames = customFaceSearchNames(face.desc);
      if (descNames.length > 0) entries.push({ face, names: descNames, tier: 0 });
      if (face.isMarketFace && face.marketName) {
        const marketNames = customFaceSearchNames(face.marketName);
        if (marketNames.length > 0) entries.push({ face, names: marketNames, tier: 1 });
      }
    }
    if (entries.length === 0) return undefined;
    return new SearchIndex(entries, (entry) => ({ names: entry.names, tier: entry.tier }));
  }, [customListQuery.data, recentIds]);

  const syncRawQuery = useCallback(() => {
    if (composingRef.current || editor.isComposing()) return;
    setRawQuery(readShortPlainText(editor, triggerPrefixesRef.current));
  }, [editor]);

  // Track editor text changes while pausing during IME composition.
  useEffect(() => {
    syncRawQuery();
    return editor.registerUpdateListener(({ editorState }) => {
      if (composingRef.current || editor.isComposing()) return;
      const next = editorState.read(() => $readShortPlainText(triggerPrefixesRef.current));
      setRawQuery(next);
    });
  }, [editor, syncRawQuery]);

  // Track IME composition and focus on the editor root so the strip only shows while actively typing or focused in it.
  useEffect(() => {
    const checkFocus = () => {
      const active = document.activeElement;
      const root = editor.getRootElement();
      const inEditor = root !== null && (active === root || root.contains(active));
      const inStrip = stripElRef.current?.contains(active) ?? false;
      setFocused(inEditor || inStrip);
    };
    const onCompositionStart = () => {
      composingRef.current = true;
    };
    const onCompositionEnd = () => {
      composingRef.current = false;
      syncRawQuery();
    };
    const onFocusIn = () => setFocused(true);
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      const root = editor.getRootElement();
      if (next instanceof Node) {
        if ((root !== null && (next === root || root.contains(next))) || stripElRef.current?.contains(next)) {
          return;
        }
      }
      requestAnimationFrame(checkFocus);
    };

    return editor.registerRootListener((rootElement, prevRootElement) => {
      if (prevRootElement) {
        prevRootElement.removeEventListener('compositionstart', onCompositionStart);
        prevRootElement.removeEventListener('compositionend', onCompositionEnd);
        prevRootElement.removeEventListener('focusin', onFocusIn);
        prevRootElement.removeEventListener('focusout', onFocusOut);
      }
      if (rootElement) {
        rootElement.addEventListener('compositionstart', onCompositionStart);
        rootElement.addEventListener('compositionend', onCompositionEnd);
        rootElement.addEventListener('focusin', onFocusIn);
        rootElement.addEventListener('focusout', onFocusOut);
        checkFocus();
      } else {
        setFocused(false);
      }
    });
  }, [editor, syncRawQuery]);

  // Also track focus leaving the strip itself (e.g. Tab out or clicking elsewhere while focused on a tile).
  useEffect(() => {
    if (!stripEl) return;
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      const root = editor.getRootElement();
      if (next instanceof Node) {
        if ((root !== null && (next === root || root.contains(next))) || stripEl.contains(next)) {
          return;
        }
      }
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const currentRoot = editor.getRootElement();
        const inEditor = currentRoot !== null && (active === currentRoot || currentRoot.contains(active));
        const inStrip = stripEl.contains(active);
        setFocused(inEditor || inStrip);
      });
    };
    stripEl.addEventListener('focusout', onFocusOut);
    return () => stripEl.removeEventListener('focusout', onFocusOut);
  }, [editor, stripEl]);

  // Clear immediately when the draft is emptied or invalidated; debounce briefly while typing.
  useEffect(() => {
    if (rawQuery === null) {
      setQuery(null);
      setDismissedQuery(null);
      return;
    }
    const timer = setTimeout(() => setQuery(rawQuery), suggestDebounceMs);
    return () => clearTimeout(timer);
  }, [rawQuery]);

  // Clear dismissal whenever the user edits the query to something else.
  useEffect(() => {
    if (dismissedQuery !== null && query !== dismissedQuery) {
      setDismissedQuery(null);
    }
  }, [query, dismissedQuery]);

  const suppressed = suppressedRefs.some((ref) => ref.current);
  const suggestions = useMemo(() => {
    if (!focused || !query || query === dismissedQuery || suppressed || !index) return [];
    const seen = new Set<string>();
    const results: CustomFace[] = [];
    for (const entry of index.search(query)) {
      const key = entry.face.resId || entry.face.url;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(entry.face);
      if (results.length >= maxSuggestions) break;
    }
    return results;
  }, [dismissedQuery, focused, index, query, suppressed]);

  const visible = suggestions.length > 0;

  // Support vertical mouse-wheel scrolling over the horizontal strip on narrow windows.
  useEffect(() => {
    if (!visible || !rowEl) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      if (
        rowEl.scrollWidth <= rowEl.clientWidth ||
        event.deltaY === 0 ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ) {
        return;
      }
      event.preventDefault();
      rowEl.scrollLeft += event.deltaY;
    };
    rowEl.addEventListener('wheel', onWheel, { passive: false });
    return () => rowEl.removeEventListener('wheel', onWheel);
  }, [rowEl, visible]);

  // Non-intrusive keyboard entry from the editor: Tab moves focus into the strip; bare Esc dismisses when no reply is active.
  const onEditorKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!visible || event.isComposing || event.key === 'Process') return false;
    if (suppressedRefs.some((ref) => ref.current)) return false;
    if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const firstTile = stripElRef.current?.querySelector<HTMLButtonElement>('[data-suggest-tile]');
      if (!firstTile) return false;
      event.preventDefault();
      firstTile.focus();
      return true;
    }
    if (event.key === 'Escape' && !hasReply && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      setDismissedQuery(query);
      return true;
    }
    return false;
  });

  useEffect(
    () => editor.registerCommand(KEY_DOWN_COMMAND, (event) => onEditorKeyDown(event), COMMAND_PRIORITY_LOW),
    [editor],
  );

  const onStripKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const container = stripElRef.current;
    if (!container) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissedQuery(query);
      editor.focus();
      return;
    }
    if (event.key === 'Tab' && event.shiftKey) {
      event.preventDefault();
      editor.focus();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    const active = document.activeElement;
    if (!(active instanceof HTMLButtonElement) || !active.hasAttribute('data-suggest-tile')) return;
    const tiles = [...container.querySelectorAll<HTMLButtonElement>('[data-suggest-tile]')];
    const currentIndex = tiles.indexOf(active);
    if (currentIndex === -1) return;
    event.preventDefault();
    if (event.key === 'ArrowRight') tiles[currentIndex + 1]?.focus();
    else if (event.key === 'ArrowLeft') tiles[currentIndex - 1]?.focus();
    else if (event.key === 'Home') tiles[0]?.focus();
    else if (event.key === 'End') tiles.at(-1)?.focus();
  };

  const runAction = async (picked: PickedCustomFace, action: (picked: PickedCustomFace) => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action(picked);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (!visible) return null;

  return (
    <div
      ref={setStripEl}
      role="toolbar"
      aria-label="收藏表情联想"
      onKeyDown={onStripKeyDown}
      className="app-no-drag absolute bottom-full left-3 z-20 mb-2 max-w-[calc(100%-1.5rem)] origin-bottom-left motion-safe:animate-rise-in rounded-xl bg-overlay text-overlay-foreground shadow-overlay"
    >
      <div
        ref={setRowEl}
        data-scrollbar="none"
        className="flex scroll-px-1.5 items-center gap-1 overflow-x-auto rounded-xl p-1.5"
      >
        {suggestions.map((face) => (
          <SuggestTile
            key={face.resId || face.url}
            accountId={accountId}
            face={face}
            busy={busy}
            onSend={(picked) => void runAction(picked, onSend)}
            onInsert={(picked) => void runAction(picked, onInsert)}
          />
        ))}
      </div>
    </div>
  );
}
