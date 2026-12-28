import { faceLabel, faceSummary, isOnDemandFaceId } from '@acidify/cecilia-core/model/face';
import {
  emojiFromReactionCode,
  isEmojiReactionCode,
  reactionKey,
  reactionTypeEmoji,
  reactionTypeFace,
  singleEmojiCodeFromInput,
} from '@acidify/cecilia-core/model/reaction';
import { Button, Popover, SearchField, Spinner, Tabs } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable } from 'react-aria-components';
import { createPortal } from 'react-dom';

import {
  FaceSectionHeader,
  moveGridFocus,
  type ObserveVisibility,
  useLazyFacePreview,
  useVisibilityObserver,
} from '@/components/FacePicker';
import {
  defaultQuickReactions,
  type EmojiReactionItem,
  emojiReactionCatalog,
  emojiReactionLabel,
  type RecentReaction,
  recordRecentReaction,
  useRecentReactions,
} from '@/lib/emoji-reactions';
import { type FaceItem, flattenFaceSections, toNormalFaceSections, useFaceDetail } from '@/lib/faces';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

type PickerTab = 'face' | 'emoji';

const columns = 8;
const gridClass = 'grid grid-cols-8 gap-0.5';

function FaceReactionCell({
  item,
  added,
  observe,
  onPick,
}: {
  item: FaceItem;
  added: boolean;
  observe: ObserveVisibility;
  onPick: (code: string, type: number) => void;
}) {
  const { elementRef, src, loading, markBroken } = useLazyFacePreview(item.faceId, false, observe, item.detail);
  return (
    <button
      ref={elementRef}
      type="button"
      data-face-cell
      title={item.label}
      aria-label={item.label}
      aria-pressed={added}
      onClick={() => onPick(String(item.faceId), reactionTypeFace)}
      className={`flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg outline-none face-pop focus-visible:ring-2 focus-visible:ring-focus ${
        added ? 'bg-accent-soft ring-1 ring-inset ring-accent/35 hover:bg-accent-soft-hover' : 'hover:bg-default-hover'
      }`}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => markBroken(src)}
          className="size-6 object-contain"
        />
      ) : loading ? (
        <span aria-hidden="true" className="size-6 rounded-full bg-default" />
      ) : (
        <span className="max-w-full truncate px-0.5 text-[10px] text-muted">{item.label}</span>
      )}
    </button>
  );
}

function EmojiReactionCell({
  item,
  added,
  onPick,
}: {
  item: EmojiReactionItem;
  added: boolean;
  onPick: (code: string, type: number) => void;
}) {
  return (
    <button
      type="button"
      data-face-cell
      title={item.label}
      aria-label={item.label}
      aria-pressed={added}
      onClick={() => onPick(item.code, reactionTypeEmoji)}
      className={`flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg text-[19px] leading-none outline-none face-pop focus-visible:ring-2 focus-visible:ring-focus ${
        added ? 'bg-accent-soft ring-1 ring-inset ring-accent/35 hover:bg-accent-soft-hover' : 'hover:bg-default-hover'
      }`}
    >
      <span aria-hidden="true">{item.emoji}</span>
    </button>
  );
}

function QuickOnDemandFaceReactionCell({
  faceId,
  added,
  observe,
  onPick,
}: {
  faceId: number;
  added: boolean;
  observe: ObserveVisibility;
  onPick: (code: string, type: number) => void;
}) {
  const { detail, isPending } = useFaceDetail(faceId);
  if (!detail && !isPending) return null;
  const label = detail ? faceLabel(detail) : `表情 ${faceId}`;
  const item: FaceItem = {
    faceId,
    label,
    summary: detail ? faceSummary(detail) : '[表情]',
    searchNames: [label],
  };
  return <FaceReactionCell item={item} added={added} observe={observe} onPick={onPick} />;
}

function QuickReactionCell({
  reaction,
  faceById,
  added,
  observe,
  onPick,
}: {
  reaction: RecentReaction;
  faceById: ReadonlyMap<number, FaceItem>;
  added: boolean;
  observe: ObserveVisibility;
  onPick: (code: string, type: number) => void;
}) {
  if (reaction.type === reactionTypeFace) {
    const faceId = Number(reaction.code);
    if (!Number.isInteger(faceId)) return null;
    const face = faceById.get(faceId);
    if (face) return <FaceReactionCell item={face} added={added} observe={observe} onPick={onPick} />;
    if (isOnDemandFaceId(faceId)) {
      return <QuickOnDemandFaceReactionCell faceId={faceId} added={added} observe={observe} onPick={onPick} />;
    }
    return null;
  }
  if (reaction.type === reactionTypeEmoji) {
    const emoji = emojiFromReactionCode(reaction.code);
    if (!emoji) return null;
    const label = emojiReactionLabel(reaction.code) ?? emoji;
    return (
      <EmojiReactionCell
        item={{ code: reaction.code, emoji, label, searchNames: [label] }}
        added={added}
        onPick={onPick}
      />
    );
  }
  return null;
}

export interface ReactionPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Element anchor (used by `ReactionBar`'s permanent add button). */
  triggerRef?: RefObject<HTMLElement | null>;
  /** Viewport point anchor (used when opened from the context menu's "更多" button). */
  at?: { x: number; y: number };
  placement?: 'top' | 'bottom' | 'top start' | 'top end' | 'bottom start' | 'bottom end';
  /** Keys (`reactionKey(code, type)`) already added by this account on the target message. */
  addedKeys: ReadonlySet<string>;
  onSelect: (code: string, type: number) => void;
}

/**
 * Popover picker for adding or toggling group message reactions. Supports both QQ system faces (`type = 1`) and
 * single-codepoint Unicode emojis (`type = 2`), with recent history, pinyin search, and keyboard grid navigation.
 */
export default function ReactionPicker({
  open,
  onOpenChange,
  triggerRef,
  at,
  placement = 'top start',
  addedKeys,
  onSelect,
}: ReactionPickerProps) {
  const [tab, setTab] = useState<PickerTab>('face');
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [query, setQuery] = useState('');
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setNowSec(Math.floor(Date.now() / 1000));
      setQuery('');
    }
  }, [open]);

  const observe = useVisibilityObserver(open, scrollRoot);
  const catalogQuery = useQuery(core.faces.catalog.queryOptions(undefined, { enabled: open }));
  const faceSections = useMemo(() => toNormalFaceSections(catalogQuery.data, { nowSec }), [catalogQuery.data, nowSec]);
  const faceItems = useMemo(() => flattenFaceSections(faceSections), [faceSections]);
  const faceById = useMemo(() => new Map(faceItems.map((item) => [item.faceId, item] as const)), [faceItems]);
  const recent = useRecentReactions();

  // Show up to 16 recent reactions when the user has history, or the 8 default quick picks on first use.
  const quickItems = useMemo(() => {
    const source = recent.length > 0 ? recent : defaultQuickReactions;
    const result: RecentReaction[] = [];
    const seen = new Set<string>();
    for (const item of source) {
      const key = reactionKey(item.code, item.type);
      if (seen.has(key)) continue;
      if (item.type === reactionTypeFace) {
        const id = Number(item.code);
        if (!Number.isInteger(id) || (faceItems.length > 0 && !faceById.has(id) && !isOnDemandFaceId(id))) continue;
      } else if (item.type === reactionTypeEmoji) {
        if (!isEmojiReactionCode(item.code)) continue;
      } else {
        continue;
      }
      seen.add(key);
      result.push(item);
    }
    return result;
  }, [recent, faceItems.length, faceById]);

  const searching = query.trim() !== '';
  const faceSearchIndex = useMemo(
    () =>
      searching && tab === 'face' ? new SearchIndex(faceItems, (item) => ({ names: item.searchNames })) : undefined,
    [searching, tab, faceItems],
  );
  const emojiSearchIndex = useMemo(
    () =>
      searching && tab === 'emoji'
        ? new SearchIndex(emojiReactionCatalog, (item) => ({ names: item.searchNames }))
        : undefined,
    [searching, tab],
  );
  const filteredFaces = useMemo(
    () => (faceSearchIndex ? faceSearchIndex.search(query) : faceItems),
    [faceSearchIndex, query, faceItems],
  );
  const customEmojiItem = useMemo<EmojiReactionItem | null>(() => {
    if (!searching) return null;
    const code = singleEmojiCodeFromInput(query);
    if (!code) return null;
    const emoji = emojiFromReactionCode(code);
    if (!emoji) return null;
    const label = emojiReactionLabel(code) ?? emoji;
    return { code, emoji, label, searchNames: [label, emoji] };
  }, [searching, query]);
  const filteredEmojis = useMemo(() => {
    const matched = emojiSearchIndex ? emojiSearchIndex.search(query) : emojiReactionCatalog;
    if (!customEmojiItem || matched.some((item) => item.code === customEmojiItem.code)) return matched;
    return [customEmojiItem, ...matched];
  }, [emojiSearchIndex, query, customEmojiItem]);

  const pick = (code: string, type: number) => {
    recordRecentReaction(code, type);
    onOpenChange(false);
    onSelect(code, type);
  };

  const handleTabChange = (next: PickerTab) => {
    setTab(next);
    if (scrollRoot && scrollRoot.scrollTop > 0) scrollRoot.scrollTop = 0;
  };

  const handleQueryChange = (next: string) => {
    setQuery(next);
    if (scrollRoot && scrollRoot.scrollTop > 0) scrollRoot.scrollTop = 0;
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown') return;
    const firstCell = scrollRoot?.querySelector<HTMLButtonElement>('[data-face-cell]');
    if (!firstCell) return;
    event.preventDefault();
    firstCell.focus();
  };

  const onSubmitSearch = () => {
    if (tab === 'face') {
      const first = filteredFaces[0];
      if (first) {
        pick(String(first.faceId), reactionTypeFace);
      } else if (customEmojiItem) {
        pick(customEmojiItem.code, reactionTypeEmoji);
      }
    } else {
      const first = filteredEmojis[0];
      if (first) pick(first.code, reactionTypeEmoji);
    }
  };

  const popover = (
    <Popover isOpen={open} onOpenChange={onOpenChange}>
      <Pressable>
        {at ? (
          <span
            tabIndex={-1}
            aria-hidden="true"
            className="pointer-events-none fixed size-0"
            style={{ left: at.x, top: at.y }}
          />
        ) : (
          <span tabIndex={-1} aria-hidden="true" className="hidden" />
        )}
      </Pressable>
      <Popover.Content
        {...(at ? {} : { triggerRef })}
        placement={at ? 'bottom start' : placement}
        offset={6}
        className="app-no-drag w-80"
      >
        <Popover.Dialog
          aria-label="选择表情回应"
          className="flex h-[min(20rem,calc(100vh-14rem))] flex-col p-0 text-sm"
        >
          <div className="shrink-0 space-y-1.5 p-2 pb-1.5">
            <SearchField
              variant="secondary"
              aria-label={tab === 'face' ? '搜索 QQ 表情' : '搜索 Emoji'}
              value={query}
              onChange={handleQueryChange}
              onSubmit={onSubmitSearch}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input
                  ref={searchRef}
                  autoFocus
                  placeholder={tab === 'face' ? '搜索 QQ 表情' : '搜索 Emoji'}
                  onKeyDown={onSearchKeyDown}
                />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
            <Tabs selectedKey={tab} onSelectionChange={(key) => handleTabChange(key as PickerTab)} className="gap-0">
              <Tabs.ListContainer>
                <Tabs.List aria-label="表情分类" className="w-full">
                  <Tabs.Tab id="face" className="h-7 px-2 text-xs">
                    QQ 表情
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="emoji" className="h-7 px-2 text-xs">
                    Emoji
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          </div>

          <div
            ref={setScrollRoot}
            onKeyDown={(event) => {
              if (scrollRoot) moveGridFocus(event, scrollRoot, searchRef.current, columns);
            }}
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
          >
            {!searching && quickItems.length > 0 && (
              <>
                <FaceSectionHeader label={recent.length > 0 ? '最近使用' : '常用回应'} first />
                <div data-face-grid className={gridClass}>
                  {quickItems.map((item) => {
                    const key = reactionKey(item.code, item.type);
                    return (
                      <QuickReactionCell
                        key={key}
                        reaction={item}
                        faceById={faceById}
                        added={addedKeys.has(key)}
                        observe={observe}
                        onPick={pick}
                      />
                    );
                  })}
                </div>
                {tab === 'emoji' && <FaceSectionHeader label="全部 Emoji" />}
              </>
            )}

            {tab === 'face' ? (
              catalogQuery.isPending ? (
                <div className="flex h-32 items-center justify-center">
                  <Spinner size="sm" aria-label="正在加载表情" />
                </div>
              ) : catalogQuery.isError ? (
                <div className="flex h-32 flex-col items-center justify-center gap-2 px-4 text-center">
                  <p className="text-danger text-xs">{errorMessage(catalogQuery.error)}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={() => void catalogQuery.refetch()}
                    isPending={catalogQuery.isFetching}
                  >
                    重试
                  </Button>
                </div>
              ) : faceItems.length === 0 ? (
                <div className="flex h-32 items-center justify-center px-4 text-center text-muted text-xs">
                  暂无可用表情
                </div>
              ) : searching ? (
                filteredFaces.length === 0 ? (
                  customEmojiItem ? (
                    <div data-face-grid className={gridClass}>
                      <EmojiReactionCell
                        item={customEmojiItem}
                        added={addedKeys.has(reactionKey(customEmojiItem.code, reactionTypeEmoji))}
                        onPick={pick}
                      />
                    </div>
                  ) : (
                    <div className="flex h-32 items-center justify-center px-4 text-center text-muted text-xs">
                      没有找到表情
                    </div>
                  )
                ) : (
                  <div data-face-grid className={gridClass}>
                    {filteredFaces.map((item) => (
                      <FaceReactionCell
                        key={item.faceId}
                        item={item}
                        added={addedKeys.has(reactionKey(String(item.faceId), reactionTypeFace))}
                        observe={observe}
                        onPick={pick}
                      />
                    ))}
                  </div>
                )
              ) : (
                faceSections.map((section, index) => {
                  const isFirst = quickItems.length === 0 && index === 0;
                  const showHeader =
                    faceSections.length > 1 ||
                    quickItems.length > 0 ||
                    section.name.length > 0 ||
                    section.isLimited ||
                    section.endTime > 0;
                  return (
                    <section key={section.id}>
                      {showHeader && (
                        <FaceSectionHeader
                          label={section.name || (faceSections.length > 1 ? '默认 QQ 表情' : '全部 QQ 表情')}
                          isLimited={section.isLimited}
                          endTime={section.endTime}
                          nowSec={nowSec}
                          first={isFirst}
                        />
                      )}
                      <div data-face-grid className={gridClass}>
                        {section.items.map((item) => (
                          <FaceReactionCell
                            key={`${section.id}:${item.faceId}`}
                            item={item}
                            added={addedKeys.has(reactionKey(String(item.faceId), reactionTypeFace))}
                            observe={observe}
                            onPick={pick}
                          />
                        ))}
                      </div>
                    </section>
                  );
                })
              )
            ) : filteredEmojis.length === 0 ? (
              <div className="flex h-32 items-center justify-center px-4 text-center text-muted text-xs">
                没有找到 Emoji
              </div>
            ) : (
              <div data-face-grid className={gridClass}>
                {filteredEmojis.map((item) => (
                  <EmojiReactionCell
                    key={item.code}
                    item={item}
                    added={addedKeys.has(reactionKey(item.code, reactionTypeEmoji))}
                    onPick={pick}
                  />
                ))}
              </div>
            )}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );

  return at ? createPortal(popover, document.body) : popover;
}
