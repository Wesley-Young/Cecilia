import { Button, Popover, Spinner } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ImageOff, RefreshCw, Sticker } from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import type { CustomFaceAsset } from '#core/model/face.ts';
import { core, errorMessage, queryClient } from '@/lib/rpc';

const columns = 5;

type ObserveVisibility = (element: Element, onVisible: () => void) => () => void;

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
  url,
  index,
  refreshGeneration,
  observe,
  onPick,
}: {
  url: string;
  index: number;
  refreshGeneration: number;
  observe: ObserveVisibility;
  onPick: (picked: PickedCustomFace) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(
    () => queryClient.getQueryData(core.faces.customAsset.queryKey({ url })) !== undefined,
  );
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (visible) return;
    const element = buttonRef.current;
    if (!element) return;
    return observe(element, () => setVisible(true));
  }, [visible, observe]);

  const assetQuery = useQuery(core.faces.customAsset.queryOptions({ url }, { enabled: visible }));
  const reload = useMutation(
    core.faces.customReload.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(core.faces.customAsset.queryKey({ url }), next);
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
  const loading = !broken && (reloading || !visible || assetQuery.isPending);

  const onRefresh = useEffectEvent(() => {
    if ((brokenSrc !== undefined || reload.isError) && !reload.isPending) {
      reload.mutate({ url });
    }
  });

  useEffect(() => {
    if (refreshGeneration === 0) return;
    onRefresh();
  }, [refreshGeneration]);

  const onClick = () => {
    if (reloading) return;
    if (broken) {
      reload.mutate({ url });
      return;
    }
    onPick({ url, asset });
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      data-custom-face-cell
      aria-label={broken ? '重新加载表情' : `发送收藏表情 ${index + 1}`}
      onClick={onClick}
      className="flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg p-1 outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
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

function moveGridFocus(event: KeyboardEvent<HTMLDivElement>, container: HTMLDivElement) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
    return;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLButtonElement) || !active.hasAttribute('data-custom-face-cell')) return;
  const cells = [...container.querySelectorAll<HTMLButtonElement>('[data-custom-face-cell]')];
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
  onSelect: (picked: PickedCustomFace) => void;
}

/**
 * Toolbar trigger and popover for the account's favorited custom faces (stickers). Loads cached images lazily from
 * disk and sends clicked stickers immediately as `subType = sticker` (`subType = 1`).
 */
export default function CustomFacePicker({ disabled, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const [refreshGeneration, setRefreshGeneration] = useState(0);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const observe = useVisibilityObserver(open, scrollRoot);
  const listQuery = useQuery(core.faces.customList.queryOptions(undefined, { enabled: open }));
  const refresh = useMutation(
    core.faces.customRefresh.mutationOptions({
      onSuccess: () => setRefreshGeneration((count) => count + 1),
    }),
  );
  // The server lists older favorites first, so reverse to show newly added stickers at the top.
  const urls = useMemo(() => [...(listQuery.data ?? [])].reverse(), [listQuery.data]);

  const pick = (picked: PickedCustomFace) => {
    setOpen(false);
    onSelect(picked);
  };

  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Button
        variant="ghost"
        size="sm"
        isIconOnly
        isDisabled={disabled}
        aria-label="收藏表情"
        className={`size-7 rounded-lg ${open ? 'bg-default text-foreground' : 'text-muted hover:text-foreground'}`}
      >
        <Sticker className="size-4" />
      </Button>
      <Popover.Content placement="top start" offset={8} className="app-no-drag w-80">
        <Popover.Dialog aria-label="收藏表情" className="flex h-[min(18rem,calc(100vh-15rem))] flex-col p-0 text-sm">
          <div className="flex shrink-0 items-center justify-between px-3 pt-2 pb-1">
            <span className="font-medium text-muted text-xs">收藏表情</span>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              isDisabled={refresh.isPending}
              aria-label="刷新收藏表情"
              onPress={() => refresh.mutate()}
              className="size-6 rounded-md text-muted hover:text-foreground"
            >
              <RefreshCw className={`size-3.5 ${refresh.isPending ? 'animate-spin' : ''}`} />
            </Button>
          </div>
          {refresh.isError && <p className="shrink-0 px-3 pb-1 text-danger text-xs">{errorMessage(refresh.error)}</p>}
          <div
            ref={setScrollRoot}
            onKeyDown={(event) => {
              if (scrollRoot) moveGridFocus(event, scrollRoot);
            }}
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
          >
            {listQuery.isPending ? (
              <div className="flex h-full items-center justify-center">
                <Spinner size="sm" aria-label="正在加载收藏表情" />
              </div>
            ) : listQuery.isError ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                <p className="text-danger text-xs">{errorMessage(listQuery.error)}</p>
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => void listQuery.refetch()}
                  isPending={listQuery.isFetching}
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
                    url={url}
                    index={index}
                    refreshGeneration={refreshGeneration}
                    observe={observe}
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
}
