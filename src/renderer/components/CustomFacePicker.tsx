import type { CustomFaceAsset, MarketFace, MarketFacePackage } from '@acidify/cecilia-core/model/face';
import { extractMarketFaceEmojiId } from '@acidify/cecilia-core/model/segment';
import { Button, Dropdown, Popover, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Heart, ImageOff, RefreshCw, Sparkles, Sticker } from 'lucide-react';
import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useAddCustomFace } from '@/components/useAddCustomFace';
import { useMediaQuery } from '@/lib/media';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';

const customColumns = 5;
const marketColumns = 4;

type CategoryKey = 'custom' | 'magic' | number;
type ObserveVisibility = (element: Element, onVisible: () => void) => () => void;

function marketFacePreviewUrl(url: string): string {
  return url.endsWith('/raw300.gif') ? `${url.slice(0, -'/raw300.gif'.length)}/200x200.png` : url;
}

function packageTitle(pkg: Pick<MarketFacePackage, 'emojiPackageId' | 'name'>): string {
  return pkg.name.trim() || `表情包 ${pkg.emojiPackageId}`;
}

function useVisibilityObserver(open: boolean, scrollRoot: HTMLDivElement | null): ObserveVisibility {
  const callbacksRef = useRef(new Map<Element, () => void>());
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (!open || !scrollRoot) return;
    const callbacks = callbacksRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const notify = callbacks.get(entry.target);
          if (notify) {
            callbacks.delete(entry.target);
            observer.unobserve(entry.target);
            notify();
          }
        }
      },
      { root: scrollRoot, rootMargin: '96px' },
    );
    observerRef.current = observer;
    for (const element of callbacks.keys()) observer.observe(element);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [open, scrollRoot]);

  return useCallback<ObserveVisibility>((element, onVisible) => {
    callbacksRef.current.set(element, onVisible);
    observerRef.current?.observe(element);
    return () => {
      callbacksRef.current.delete(element);
      observerRef.current?.unobserve(element);
    };
  }, []);
}

export interface PickedCustomFace {
  url: string;
  asset?: CustomFaceAsset;
}

function CustomFaceCell({
  accountId,
  url,
  index,
  refreshGeneration,
  observe,
  onPick,
}: {
  accountId: string | null;
  url: string;
  index: number;
  refreshGeneration: number;
  observe: ObserveVisibility;
  onPick: (picked: PickedCustomFace) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(
    () =>
      accountId !== null && queryClient.getQueryData(shell.media.customFace.queryKey({ accountId, url })) !== undefined,
  );
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (visible) return;
    const element = buttonRef.current;
    if (!element) return;
    return observe(element, () => setVisible(true));
  }, [visible, observe]);

  const assetQuery = useQuery(
    shell.media.customFace.queryOptions(
      { accountId: accountId ?? '', url },
      { enabled: visible && accountId !== null },
    ),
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
  const loading = !broken && (reloading || !visible || accountId === null || assetQuery.isPending);

  const onRefresh = useEffectEvent(() => {
    if (accountId && (brokenSrc !== undefined || reload.isError) && !reload.isPending) {
      reload.mutate({ accountId, url });
    }
  });

  useEffect(() => {
    if (refreshGeneration === 0) return;
    onRefresh();
  }, [refreshGeneration]);

  const onClick = () => {
    if (reloading) return;
    if (broken) {
      if (accountId) reload.mutate({ accountId, url });
      return;
    }
    onPick({ url, asset });
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      data-sticker-cell
      aria-label={broken ? '重新加载表情' : `发送收藏表情 ${index + 1}`}
      onClick={onClick}
      className="flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg p-1 outline-none face-pop hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
    >
      {broken ? (
        <ImageOff aria-hidden="true" className="size-5 text-muted/60" />
      ) : loading ? (
        <span aria-hidden="true" className="size-full rounded-lg bg-default" />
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

function MarketFaceCell({
  face,
  observe,
  reducedMotion,
  menuActive = false,
  onPick,
  onOpenMenu,
}: {
  face: MarketFace;
  observe: ObserveVisibility;
  reducedMotion: boolean;
  menuActive?: boolean;
  onPick: (face: MarketFace) => void;
  onOpenMenu?: (face: MarketFace, at: MenuPosition) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [brokenUrls, setBrokenUrls] = useState<readonly string[]>([]);

  useEffect(() => {
    if (visible) return;
    const element = buttonRef.current;
    if (!element) return;
    return observe(element, () => setVisible(true));
  }, [visible, observe]);

  const staticUrl = marketFacePreviewUrl(face.url);
  const candidates =
    hovered && !reducedMotion && face.url ? [face.url, staticUrl] : staticUrl ? [staticUrl, face.url] : [face.url];
  const imgSrc =
    visible && face.url
      ? candidates.find((candidate) => Boolean(candidate) && !brokenUrls.includes(candidate))
      : undefined;
  const broken = visible && !imgSrc;
  const label = face.name.trim();
  const canSend = Boolean(face.key);

  const markBroken = (url: string) =>
    setBrokenUrls((previous) => (previous.includes(url) ? previous : [...previous, url]));

  const onClick = () => {
    if (!canSend) {
      toast.danger('该表情暂时无法发送');
      return;
    }
    onPick(face);
  };

  const onContextMenu = onOpenMenu
    ? (event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.focus();
        onOpenMenu(face, { x: event.clientX, y: event.clientY });
      }
    : undefined;

  return (
    <button
      ref={buttonRef}
      type="button"
      data-sticker-cell
      title={label || undefined}
      aria-label={label ? `发送 ${label}` : '发送市场表情'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={`flex w-full min-w-0 cursor-pointer flex-col items-center gap-0.5 rounded-lg p-1 outline-none face-pop hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus ${
        menuActive ? 'ring-2 ring-focus' : ''
      } ${canSend ? '' : 'opacity-50'}`}
    >
      <span className="flex size-12 items-center justify-center">
        {broken ? (
          <ImageOff aria-hidden="true" className="size-5 text-muted/60" />
        ) : !visible ? (
          <span aria-hidden="true" className="size-11 rounded-lg bg-default" />
        ) : imgSrc ? (
          <img
            src={imgSrc}
            alt=""
            draggable={false}
            decoding="async"
            onError={() => markBroken(imgSrc)}
            className="size-full object-contain"
          />
        ) : null}
      </span>
      {label && <span className="max-w-full truncate text-[10px] text-muted leading-3.5">{label}</span>}
    </button>
  );
}

function MagicPackageCells({
  pkg,
  observe,
  reducedMotion,
  activeMenuEmojiId,
  onPick,
  onOpenMenu,
}: {
  pkg: MarketFacePackage;
  observe: ObserveVisibility;
  reducedMotion: boolean;
  activeMenuEmojiId?: string;
  onPick: (face: MarketFace) => void;
  onOpenMenu?: (face: MarketFace, at: MenuPosition) => void;
}) {
  // Each magic sticker has its own package. Only request details for packages near the viewport.
  const [visible, setVisible] = useState(false);
  const placeholder = useRef<HTMLDivElement>(null);
  const query = useQuery(
    core.faces.marketFaces.queryOptions({ emojiPackageId: pkg.emojiPackageId }, { enabled: visible }),
  );
  useEffect(() => {
    if (!visible && placeholder.current) return observe(placeholder.current, () => setVisible(true));
    return undefined;
  }, [visible, observe]);

  if (!visible || query.isPending) return <div ref={placeholder} className="h-[4.5rem] rounded-lg bg-default" />;
  if (query.isError) {
    return (
      <div className="flex min-w-0 flex-col items-center justify-center gap-1">
        <span className="max-w-full truncate text-danger text-xs" title={errorMessage(query.error)}>
          {packageTitle(pkg)}
        </span>
        <Button size="sm" variant="secondary" isPending={query.isFetching} onPress={() => void query.refetch()}>
          重试
        </Button>
      </div>
    );
  }
  if (!query.data.length) {
    return (
      <div className="flex h-[4.5rem] min-w-0 flex-col justify-center text-center text-muted text-xs">
        <span className="truncate">{packageTitle(pkg)}</span>
        暂无表情
      </div>
    );
  }
  return query.data.map((face) => (
    <MarketFaceCell
      key={face.emojiId}
      face={face}
      observe={observe}
      reducedMotion={reducedMotion}
      menuActive={activeMenuEmojiId === face.emojiId}
      onPick={onPick}
      onOpenMenu={onOpenMenu}
    />
  ));
}

function CategoryTab({
  pkg,
  selected,
  tabRef,
  onSelect,
}: {
  pkg: MarketFacePackage | 'custom' | 'magic';
  selected: boolean;
  tabRef: (element: HTMLButtonElement | null) => void;
  onSelect: () => void;
}) {
  const [brokenUrl, setBrokenUrl] = useState<string>();
  const label = pkg === 'custom' ? '收藏表情' : pkg === 'magic' ? '魔法表情' : packageTitle(pkg);

  return (
    <button
      ref={tabRef}
      type="button"
      role="tab"
      aria-selected={selected}
      aria-label={label}
      title={label}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      className={`flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus ${
        selected
          ? 'bg-accent-soft text-accent-soft-foreground'
          : 'text-muted hover:bg-default-hover hover:text-foreground'
      }`}
    >
      {pkg === 'custom' ? (
        <Heart aria-hidden="true" className={`size-4 ${selected ? 'fill-current' : ''}`} />
      ) : pkg === 'magic' ? (
        <Sparkles aria-hidden="true" className="size-4" />
      ) : pkg.coverUrl && brokenUrl !== pkg.coverUrl ? (
        <img
          src={pkg.coverUrl}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setBrokenUrl(pkg.coverUrl)}
          className="size-6 rounded-sm object-contain"
        />
      ) : (
        <Sticker aria-hidden="true" className="size-4" />
      )}
    </button>
  );
}

function moveGridFocus(event: KeyboardEvent<HTMLDivElement>, container: HTMLDivElement, columns: number) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
    return;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLButtonElement) || !active.hasAttribute('data-sticker-cell')) return;
  const cells = [...container.querySelectorAll<HTMLButtonElement>('[data-sticker-cell]')];
  const index = cells.indexOf(active);
  if (index === -1) return;

  event.preventDefault();
  if (event.key === 'ArrowRight') cells[index + 1]?.focus();
  else if (event.key === 'ArrowLeft') cells[index - 1]?.focus();
  else if (event.key === 'ArrowDown') cells[index + columns]?.focus();
  else if (event.key === 'ArrowUp' && index >= columns) cells[index - columns]?.focus();
}

interface Props {
  disabled: boolean;
  placement?: 'top start' | 'top end';
  onSelectCustom: (picked: PickedCustomFace) => void;
  onSelectMarket: (face: MarketFace) => void;
}

/**
 * Toolbar trigger and popover combining the account's favorited custom faces (heart tab) and owned QQ market face
 * packages in a single category bar. Clicking a sticker sends it immediately.
 */
export default function CustomFacePicker({ disabled, placement = 'top end', onSelectCustom, onSelectMarket }: Props) {
  const [open, setOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<CategoryKey>('custom');
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const [tabList, setTabList] = useState<HTMLDivElement | null>(null);
  const [refreshGeneration, setRefreshGeneration] = useState(0);
  const [marketMenu, setMarketMenu] = useState<{ emojiId: string; at: MenuPosition }>();
  const tabRefs = useRef(new Map<CategoryKey, HTMLButtonElement>());
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  useEffect(() => {
    if (disabled && open) {
      setMarketMenu(undefined);
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open || !tabList) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      if (
        tabList.scrollWidth <= tabList.clientWidth ||
        event.deltaY === 0 ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ) {
        return;
      }
      event.preventDefault();
      tabList.scrollLeft += event.deltaY;
    };
    tabList.addEventListener('wheel', onWheel, { passive: false });
    return () => tabList.removeEventListener('wheel', onWheel);
  }, [open, tabList]);

  const observe = useVisibilityObserver(open, scrollRoot);
  const loginState = useQuery(core.login.state.queryOptions());
  const online = loginState.data?.kind === 'online';
  const accountsQuery = useQuery(shell.accounts.state.queryOptions());
  const accountId = accountsQuery.data?.activeId ?? null;
  const customListQuery = useQuery(core.faces.customList.queryOptions(undefined, { enabled: open }));
  const marketPackagesQuery = useQuery(core.faces.marketPackages.queryOptions(undefined, { enabled: open }));
  const marketFavoriteSource = marketMenu ? ({ type: 'market-face', emojiId: marketMenu.emojiId } as const) : undefined;
  const addCustomFace = useAddCustomFace(marketFavoriteSource);
  const { packages, magic } = useMemo(() => {
    const packages: MarketFacePackage[] = [];
    const magic: MarketFacePackage[] = [];
    for (const pkg of marketPackagesQuery.data ?? []) {
      if (pkg.tabType === 'magic' || pkg.tabType === 'h5-magic') magic.push(pkg);
      else packages.push(pkg);
    }
    return { packages: packages.reverse(), magic };
  }, [marketPackagesQuery.data]);
  const activePackage = packages.find((pkg) => pkg.emojiPackageId === selectedCategory);
  const activeCategory: CategoryKey =
    selectedCategory === 'magic' && magic.length ? 'magic' : (activePackage?.emojiPackageId ?? 'custom');

  useEffect(() => {
    if (!open || !tabList) return;
    tabRefs.current.get(activeCategory)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [open, tabList, activeCategory]);

  const marketFacesQuery = useQuery(
    core.faces.marketFaces.queryOptions(
      { emojiPackageId: activePackage?.emojiPackageId ?? 1 },
      { enabled: open && activePackage !== undefined },
    ),
  );

  const customRefresh = useMutation(
    core.faces.customRefresh.mutationOptions({
      onSuccess: () => setRefreshGeneration((count) => count + 1),
    }),
  );
  const marketPackagesRefresh = useMutation(core.faces.marketPackagesRefresh.mutationOptions());
  const marketFacesRefresh = useMutation(
    core.faces.marketFacesRefresh.mutationOptions({
      onSuccess: (next, variables) => {
        queryClient.setQueryData(core.faces.marketFaces.queryKey({ emojiPackageId: variables.emojiPackageId }), next);
      },
    }),
  );

  // The server lists older favorites first, so reverse to show newly added stickers at the top.
  const urls = useMemo(() => [...(customListQuery.data ?? [])].reverse(), [customListQuery.data]);
  const marketFaces = marketFacesQuery.data ?? [];
  const categoryKeys = useMemo<readonly CategoryKey[]>(() => {
    const keys: CategoryKey[] = ['custom', ...packages.map((pkg) => pkg.emojiPackageId)];
    if (magic.length) keys.push('magic');
    return keys;
  }, [packages, magic]);

  const selectCategory = (next: CategoryKey, focusTab = false) => {
    setMarketMenu(undefined);
    setSelectedCategory(next);
    if (scrollRoot) scrollRoot.scrollTop = 0;
    const button = tabRefs.current.get(next);
    if (button) {
      button.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      if (focusTab) button.focus();
    }
  };

  const onTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = categoryKeys.indexOf(activeCategory);
    if (index === -1) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const next = categoryKeys[(index + offset + categoryKeys.length) % categoryKeys.length];
      if (next !== undefined) selectCategory(next, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectCategory('custom', true);
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = categoryKeys.at(-1);
      if (last !== undefined) selectCategory(last, true);
    }
  };

  const setTabRef = (key: CategoryKey) => (element: HTMLButtonElement | null) => {
    if (element) tabRefs.current.set(key, element);
    else tabRefs.current.delete(key);
  };

  const refreshActive = () => {
    marketPackagesRefresh.mutate();
    if (activeCategory === 'custom') customRefresh.mutate();
    if (activePackage) marketFacesRefresh.mutate({ emojiPackageId: activePackage.emojiPackageId });
  };

  const refresh = activePackage ? marketFacesRefresh : activeCategory === 'custom' ? customRefresh : undefined;
  const isRefreshing = marketPackagesRefresh.isPending || refresh?.isPending;
  const refreshError = refresh?.error ?? marketPackagesRefresh.error;

  const pickCustom = (picked: PickedCustomFace) => {
    setMarketMenu(undefined);
    setOpen(false);
    onSelectCustom(picked);
  };

  const pickMarket = (face: MarketFace) => {
    setMarketMenu(undefined);
    setOpen(false);
    onSelectMarket(face);
  };

  const openMarketMenu = online
    ? (face: MarketFace, at: MenuPosition) => {
        const emojiId = extractMarketFaceEmojiId(face);
        if (!emojiId) return;
        setMarketMenu({ emojiId, at });
      }
    : undefined;

  const columns = activeCategory === 'custom' ? customColumns : marketColumns;
  const heading = activePackage ? packageTitle(activePackage) : activeCategory === 'magic' ? '魔法表情' : '收藏表情';

  return (
    <>
      <Popover
        isOpen={open}
        onOpenChange={(next) => {
          if (!next && marketMenu) return;
          if (!next) setMarketMenu(undefined);
          setOpen(next);
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          isDisabled={disabled}
          aria-label="表情包"
          className={`size-8 rounded-full ${open ? 'bg-default text-foreground' : 'text-muted hover:text-foreground'}`}
        >
          <Sticker className="size-4" />
        </Button>
        <Popover.Content placement={placement} offset={10} className="app-no-drag w-80">
          <Popover.Dialog aria-label="表情包" className="flex h-[min(20rem,calc(100vh-15rem))] flex-col p-0 text-sm">
            <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2 pb-1">
              <span title={heading} className="min-w-0 truncate font-medium text-muted text-xs">
                {heading}
              </span>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                isDisabled={isRefreshing}
                aria-label={`刷新${heading}`}
                onPress={refreshActive}
                className="size-6 shrink-0 rounded-md text-muted hover:text-foreground"
              >
                <RefreshCw className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              </Button>
            </div>
            {refreshError && <p className="shrink-0 px-3 pb-1 text-danger text-xs">{errorMessage(refreshError)}</p>}
            <div
              ref={setScrollRoot}
              role="tabpanel"
              aria-label={heading}
              onKeyDown={(event) => {
                if (scrollRoot) moveGridFocus(event, scrollRoot, columns);
              }}
              className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
            >
              <div key={String(activeCategory)} className="h-full motion-safe:animate-fade-in">
                {activeCategory === 'magic' ? (
                  <div className="grid grid-cols-4 gap-1">
                    {magic.map((pkg) => (
                      <MagicPackageCells
                        key={pkg.emojiPackageId}
                        pkg={pkg}
                        observe={observe}
                        reducedMotion={reducedMotion}
                        activeMenuEmojiId={marketMenu?.emojiId}
                        onPick={pickMarket}
                        onOpenMenu={openMarketMenu}
                      />
                    ))}
                  </div>
                ) : activePackage ? (
                  marketFacesQuery.isPending ? (
                    <div className="flex h-full items-center justify-center">
                      <Spinner size="sm" aria-label="正在加载表情包" />
                    </div>
                  ) : marketFacesQuery.isError ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                      <p className="text-danger text-xs">{errorMessage(marketFacesQuery.error)}</p>
                      <Button
                        variant="secondary"
                        size="sm"
                        onPress={() => void marketFacesQuery.refetch()}
                        isPending={marketFacesQuery.isFetching}
                      >
                        重试
                      </Button>
                    </div>
                  ) : marketFaces.length === 0 ? (
                    <div className="flex h-full items-center justify-center px-4 text-center text-muted text-xs">
                      该表情包暂无可用表情
                    </div>
                  ) : (
                    <div className="grid grid-cols-4 gap-1">
                      {marketFaces.map((face) => (
                        <MarketFaceCell
                          key={`${face.emojiPackageId}:${face.emojiId}`}
                          face={face}
                          observe={observe}
                          reducedMotion={reducedMotion}
                          menuActive={marketMenu?.emojiId === face.emojiId}
                          onPick={pickMarket}
                          onOpenMenu={openMarketMenu}
                        />
                      ))}
                    </div>
                  )
                ) : customListQuery.isPending ? (
                  <div className="flex h-full items-center justify-center">
                    <Spinner size="sm" aria-label="正在加载收藏表情" />
                  </div>
                ) : customListQuery.isError ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                    <p className="text-danger text-xs">{errorMessage(customListQuery.error)}</p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onPress={() => void customListQuery.refetch()}
                      isPending={customListQuery.isFetching}
                    >
                      重试
                    </Button>
                  </div>
                ) : urls.length === 0 ? (
                  <div className="flex h-full items-center justify-center px-4 text-center text-muted text-xs">
                    还没有收藏的表情包
                  </div>
                ) : (
                  <div className="grid grid-cols-5 gap-1">
                    {urls.map((url, index) => (
                      <CustomFaceCell
                        key={url}
                        accountId={accountId}
                        url={url}
                        index={index}
                        refreshGeneration={refreshGeneration}
                        observe={observe}
                        onPick={pickCustom}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="shrink-0 border-separator border-t px-2 py-1.5">
              <div
                ref={setTabList}
                role="tablist"
                aria-label="表情包分类"
                data-scrollbar="none"
                onKeyDown={onTabListKeyDown}
                className="flex items-center gap-1 overflow-x-auto"
              >
                <CategoryTab
                  pkg="custom"
                  selected={activeCategory === 'custom'}
                  tabRef={setTabRef('custom')}
                  onSelect={() => selectCategory('custom')}
                />
                {packages.map((pkg) => (
                  <CategoryTab
                    key={pkg.emojiPackageId}
                    pkg={pkg}
                    selected={activeCategory === pkg.emojiPackageId}
                    tabRef={setTabRef(pkg.emojiPackageId)}
                    onSelect={() => selectCategory(pkg.emojiPackageId)}
                  />
                ))}
                {magic.length > 0 && (
                  <CategoryTab
                    pkg="magic"
                    selected={activeCategory === 'magic'}
                    tabRef={setTabRef('magic')}
                    onSelect={() => selectCategory('magic')}
                  />
                )}
                {marketPackagesQuery.isPending && (
                  <span className="flex size-8 shrink-0 items-center justify-center">
                    <Spinner size="sm" aria-label="正在加载市场表情包" className="size-3.5" />
                  </span>
                )}
                {marketPackagesQuery.isError && (
                  <button
                    type="button"
                    title="加载市场表情包失败，点击重试"
                    aria-label="重新加载市场表情包"
                    onClick={() => void marketPackagesQuery.refetch()}
                    className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-danger outline-none transition-colors hover:bg-danger/10 focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <RefreshCw className={`size-3.5 ${marketPackagesQuery.isFetching ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
            </div>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      <ContextMenu at={open ? marketMenu?.at : undefined} reactions={false} onClose={() => setMarketMenu(undefined)}>
        <Dropdown.Menu
          aria-label="市场表情操作"
          autoFocus="first"
          className="gap-0.5"
          disabledKeys={addCustomFace.isPending ? ['favorite'] : undefined}
          onAction={(key) => {
            const target = marketMenu;
            setMarketMenu(undefined);
            if (key === 'favorite' && target) {
              addCustomFace.mutate({ type: 'market-face', emojiId: target.emojiId });
            }
          }}
        >
          <ContextMenuItem id="favorite" icon={<Heart className="size-3.5" />} label="存表情" />
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}
