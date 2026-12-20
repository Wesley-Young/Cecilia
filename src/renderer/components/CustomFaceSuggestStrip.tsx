import type { CustomFace, MarketFace } from '@acidify/cecilia-core/model/face';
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
import {
  customFaceSearchNames,
  marketFaceIdentityKey,
  marketFacePreviewUrl,
  marketFaceRecentKey,
  useRecentCustomFaces,
} from '@/lib/faces';
import { useReducedMotion } from '@/lib/media';
import { core, queryClient, shell } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

export type SuggestedFace = { kind: 'custom'; picked: PickedCustomFace } | { kind: 'market'; face: MarketFace };

type SuggestCandidate = { kind: 'custom'; face: CustomFace } | { kind: 'market'; face: MarketFace };

function candidateKey(candidate: SuggestCandidate): string {
  if (candidate.kind === 'custom') {
    const { face } = candidate;
    if (face.isMarketFace && face.emojiPackageId && face.emojiId) {
      return `market:${marketFaceIdentityKey(face.emojiPackageId, face.emojiId)}`;
    }
    return `custom:${face.resId || face.url}`;
  }
  return `market:${marketFaceIdentityKey(candidate.face.emojiPackageId, candidate.face.emojiId)}`;
}

function orderByRecent<T>(
  items: readonly T[],
  recentRank: ReadonlyMap<string, number>,
  rankOf: (item: T) => number,
): T[] {
  if (recentRank.size === 0 || items.length <= 1) return [...items];
  const recents: Array<{ item: T; rank: number }> = [];
  const rest: T[] = [];
  for (const item of items) {
    const rank = rankOf(item);
    if (rank !== Number.POSITIVE_INFINITY) recents.push({ item, rank });
    else rest.push(item);
  }
  if (recents.length === 0) return [...items];
  recents.sort((a, b) => a.rank - b.rank);
  return [...recents.map((entry) => entry.item), ...rest];
}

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

function CustomSuggestTile({
  accountId,
  face,
  busy,
  onSend,
  onInsert,
}: {
  accountId: string | null;
  face: CustomFace;
  busy: boolean;
  onSend: (item: SuggestedFace) => void;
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
    else onSend({ kind: 'custom', picked });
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

function MarketSuggestTile({
  face,
  busy,
  reducedMotion,
  onSend,
}: {
  face: MarketFace;
  busy: boolean;
  reducedMotion: boolean;
  onSend: (item: SuggestedFace) => void;
}) {
  const label = face.name.trim();
  const [hovered, setHovered] = useState(false);
  const [brokenUrls, setBrokenUrls] = useState<readonly string[]>([]);

  const staticUrl = marketFacePreviewUrl(face.url);
  const candidates =
    hovered && !reducedMotion && face.url ? [face.url, staticUrl] : staticUrl ? [staticUrl, face.url] : [face.url];
  const imgSrc = face.url
    ? candidates.find((candidate) => Boolean(candidate) && !brokenUrls.includes(candidate))
    : undefined;
  const broken = !imgSrc;

  const markBroken = (url: string) =>
    setBrokenUrls((previous) => (previous.includes(url) ? previous : [...previous, url]));

  const onClick = () => {
    if (busy) return;
    if (broken) {
      setBrokenUrls([]);
      return;
    }
    onSend({ kind: 'market', face });
  };

  return (
    <button
      type="button"
      data-suggest-tile
      title={label || undefined}
      aria-label={broken ? '重新加载表情' : label ? `发送市场表情：${label}` : '发送市场表情'}
      // Keeps focus in the editor on pointer click so focus tracking does not hide the strip prematurely.
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onClick}
      className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-lg p-1 outline-none face-pop hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
    >
      {broken ? (
        <ImageOff aria-hidden="true" className="size-4 text-muted/60" />
      ) : (
        <img
          src={imgSrc}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => markBroken(imgSrc)}
          className="size-full object-contain"
        />
      )}
    </button>
  );
}

interface Props {
  /** Whether any other composer typeahead menu (`@`, `/`, or extension trigger) is currently open. */
  suppressedRefs: readonly RefObject<boolean>[];
  /** Whether the composer currently has an active reply target (so bare Esc still cancels reply first). */
  hasReply: boolean;
  /** Sends the picked sticker immediately, clearing the short query text from the draft. */
  onSend: (item: SuggestedFace) => Promise<void>;
  /** Replaces the short query text with an inline sticker node so the user can keep editing. */
  onInsert: (picked: PickedCustomFace) => Promise<void>;
}

/**
 * Non-intrusive horizontal suggestion strip above the composer that matches favorited custom faces (by remark or
 * official name) and owned market faces (by name, including pinyin) when the draft is a short plain-text phrase.
 * Never hijacks Enter: click to send immediately, Shift+click to insert favorited stickers inline, or press Tab
 * from the editor to navigate suggestions by keyboard.
 */
export default function CustomFaceSuggestStrip({ suppressedRefs, hasReply, onSend, onInsert }: Props) {
  const [editor] = useLexicalComposerContext();
  const reducedMotion = useReducedMotion();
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
  const marketCatalogQuery = useQuery(core.faces.marketCatalog.queryOptions(undefined, { enabled: online }));
  const recentIds = useRecentCustomFaces();

  // Order recently used stickers first within each source, then newest favorites / packages.
  // User remarks rank in tier 0, favorited market face names in tier 1, and owned market face names in tier 2.
  const index = useMemo(() => {
    const rawCustom = customListQuery.data ?? [];
    const rawMarket = marketCatalogQuery.data ?? [];
    if (rawCustom.length === 0 && rawMarket.length === 0) return undefined;

    const recentRank = new Map<string, number>();
    for (let i = 0; i < recentIds.length; i++) {
      const id = recentIds[i];
      if (id && !recentRank.has(id)) recentRank.set(id, i);
    }

    const entries: Array<{ candidate: SuggestCandidate; names: readonly string[]; tier: number }> = [];
    const indexedMarketKeys = new Set<string>();

    const customCandidates = [...rawCustom]
      .reverse()
      .filter((face) => face.desc.trim().length > 0 || (face.isMarketFace && Boolean(face.marketName?.trim())));
    const orderedCustom = orderByRecent(customCandidates, recentRank, (face) => {
      const resRank = face.resId ? recentRank.get(face.resId) : undefined;
      const marketRank =
        face.isMarketFace && face.emojiPackageId && face.emojiId
          ? recentRank.get(marketFaceRecentKey({ emojiPackageId: face.emojiPackageId, emojiId: face.emojiId }))
          : undefined;
      if (resRank !== undefined && marketRank !== undefined) return Math.min(resRank, marketRank);
      return resRank ?? marketRank ?? Number.POSITIVE_INFINITY;
    });

    for (const face of orderedCustom) {
      const candidate: SuggestCandidate = { kind: 'custom', face };
      let added = false;
      const descNames = customFaceSearchNames(face.desc);
      if (descNames.length > 0) {
        entries.push({ candidate, names: descNames, tier: 0 });
        added = true;
      }
      if (face.isMarketFace && face.marketName) {
        const marketNames = customFaceSearchNames(face.marketName);
        if (marketNames.length > 0) {
          entries.push({ candidate, names: marketNames, tier: 1 });
          added = true;
        }
      }
      if (added && face.isMarketFace && face.emojiPackageId && face.emojiId) {
        indexedMarketKeys.add(marketFaceIdentityKey(face.emojiPackageId, face.emojiId));
      }
    }

    const marketCandidates: MarketFace[] = [];
    for (const face of rawMarket) {
      if (!face.name.trim()) continue;
      const key = marketFaceIdentityKey(face.emojiPackageId, face.emojiId);
      if (indexedMarketKeys.has(key)) continue;
      indexedMarketKeys.add(key);
      marketCandidates.push(face);
    }
    const orderedMarket = orderByRecent(
      marketCandidates,
      recentRank,
      (face) => recentRank.get(marketFaceRecentKey(face)) ?? Number.POSITIVE_INFINITY,
    );
    for (const face of orderedMarket) {
      const names = customFaceSearchNames(face.name);
      if (names.length > 0) {
        entries.push({ candidate: { kind: 'market', face }, names, tier: 2 });
      }
    }

    if (entries.length === 0) return undefined;
    return new SearchIndex(entries, (entry) => ({ names: entry.names, tier: entry.tier }));
  }, [customListQuery.data, marketCatalogQuery.data, recentIds]);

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
    const results: SuggestCandidate[] = [];
    for (const entry of index.search(query)) {
      const key = candidateKey(entry.candidate);
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(entry.candidate);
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

  const runAction = async <T,>(payload: T, action: (value: T) => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action(payload);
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
      aria-label="表情联想"
      onKeyDown={onStripKeyDown}
      className="app-no-drag absolute bottom-full left-3 z-20 mb-2 max-w-[calc(100%-1.5rem)] origin-bottom-left motion-safe:animate-rise-in rounded-xl bg-overlay text-overlay-foreground shadow-overlay"
    >
      <div
        ref={setRowEl}
        data-scrollbar="none"
        className="flex scroll-px-1.5 items-center gap-1 overflow-x-auto rounded-xl p-1.5"
      >
        {suggestions.map((candidate) => {
          const key = candidateKey(candidate);
          return candidate.kind === 'custom' ? (
            <CustomSuggestTile
              key={key}
              accountId={accountId}
              face={candidate.face}
              busy={busy}
              onSend={(item) => void runAction(item, onSend)}
              onInsert={(picked) => void runAction(picked, onInsert)}
            />
          ) : (
            <MarketSuggestTile
              key={key}
              face={candidate.face}
              busy={busy}
              reducedMotion={reducedMotion}
              onSend={(item) => void runAction(item, onSend)}
            />
          );
        })}
      </div>
    </div>
  );
}
