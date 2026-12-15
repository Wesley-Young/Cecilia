import { normalizeQzoneNickname } from '@acidify/cecilia-core/model/qzone';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useRef, useState } from 'react';

import { core } from '@/lib/rpc';

const profileStaleTimeMs = 10 * 60_000;

interface QzoneDirectoryValue {
  friendNameMap: ReadonlyMap<number, string>;
  online: boolean;
}

const emptyFriendMap: ReadonlyMap<number, string> = new Map();

const QzoneDirectoryContext = createContext<QzoneDirectoryValue>({
  friendNameMap: emptyFriendMap,
  online: false,
});

export function QzoneDirectoryProvider({
  friendNameMap,
  online,
  children,
}: {
  friendNameMap: ReadonlyMap<number, string>;
  online: boolean;
  children: ReactNode;
}) {
  return <QzoneDirectoryContext.Provider value={{ friendNameMap, online }}>{children}</QzoneDirectoryContext.Provider>;
}

const visibilityCallbacks = new WeakMap<Element, () => void>();
let sharedObserver: IntersectionObserver | undefined;

function getVisibilityObserver(): IntersectionObserver | undefined {
  if (typeof IntersectionObserver === 'undefined') return undefined;
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = visibilityCallbacks.get(entry.target);
          visibilityCallbacks.delete(entry.target);
          sharedObserver?.unobserve(entry.target);
          callback?.();
        }
      },
      { rootMargin: '200px 0px' },
    );
  }
  return sharedObserver;
}

function useVisibleOnce(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    if (!enabled || seen) return;
    const element = ref.current;
    if (!element) return;
    const observer = getVisibilityObserver();
    if (!observer) {
      setSeen(true);
      return;
    }
    visibilityCallbacks.set(element, () => setSeen(true));
    observer.observe(element);
    return () => {
      visibilityCallbacks.delete(element);
      observer.unobserve(element);
    };
  }, [enabled, ref, seen]);

  return seen;
}

/**
 * Resolves a Qzone user's display name from friends/self first, then server-supplied nickname,
 * and lazily fetches their profile via `contacts.profile` / `contacts.profileByUid` once visible in the viewport.
 */
export function useQzoneUserDisplay({
  uin,
  uid,
  fallbackName,
  observeRef,
}: {
  uin: number;
  uid?: string | undefined;
  fallbackName: string;
  observeRef: RefObject<Element | null>;
}): { name: string; resolvedUin: number } {
  const { friendNameMap, online } = useContext(QzoneDirectoryContext);
  const friendLabel = uin > 0 ? friendNameMap.get(uin) : undefined;
  const normalizedFallback = normalizeQzoneNickname(fallbackName);
  const hasRealServerName = Boolean(normalizedFallback) && (uin <= 0 || normalizedFallback !== String(uin));
  const canLookupByUin = uin > 0;
  const canLookupByUid = !canLookupByUin && Boolean(uid);
  const needsFetch = online && !friendLabel && !hasRealServerName && (canLookupByUin || canLookupByUid);

  const visible = useVisibleOnce(observeRef, needsFetch);

  const uinProfileQuery = useQuery({
    ...core.contacts.profile.queryOptions({ uin: canLookupByUin ? uin : 0 }),
    enabled: needsFetch && visible && canLookupByUin,
    staleTime: profileStaleTimeMs,
    retry: false,
  });

  const uidProfileQuery = useQuery({
    ...core.contacts.profileByUid.queryOptions({ uid: uid || '__placeholder__' }),
    enabled: needsFetch && visible && canLookupByUid,
    staleTime: profileStaleTimeMs,
    retry: false,
  });

  const fetchedProfile = canLookupByUin ? uinProfileQuery.data : uidProfileQuery.data;
  const resolvedUin = uin > 0 ? uin : (fetchedProfile?.uin ?? 0);
  const resolvedFriendLabel = friendLabel ?? (resolvedUin > 0 ? friendNameMap.get(resolvedUin) : undefined);
  const fetchedNickname = normalizeQzoneNickname(fetchedProfile?.nickname);

  const name =
    resolvedFriendLabel ||
    (hasRealServerName ? normalizedFallback : '') ||
    fetchedNickname ||
    normalizedFallback ||
    (resolvedUin > 0 ? String(resolvedUin) : '空间用户');

  return { name, resolvedUin };
}

/** Inline user name that lazily resolves missing nicknames when scrolled into view and links to the user's space. */
export function QzoneUserLink({
  uin,
  uid,
  fallbackName,
  onOpenUserSpace,
  buttonClassName,
  textClassName,
  prefix,
  onClickBeforeNavigate,
}: {
  uin: number;
  uid?: string | undefined;
  fallbackName: string;
  onOpenUserSpace: (uin: number, name: string) => void;
  buttonClassName: string;
  textClassName: string;
  prefix?: string | undefined;
  onClickBeforeNavigate?: (() => void) | undefined;
}) {
  const elementRef = useRef<HTMLElement>(null);
  const { name, resolvedUin } = useQzoneUserDisplay({
    uin,
    uid,
    fallbackName,
    observeRef: elementRef,
  });
  const label = prefix ? `${prefix}${name}` : name;

  if (resolvedUin > 0) {
    return (
      <button
        ref={elementRef as RefObject<HTMLButtonElement | null>}
        type="button"
        onClick={() => {
          onClickBeforeNavigate?.();
          onOpenUserSpace(resolvedUin, name);
        }}
        className={buttonClassName}
      >
        {label}
      </button>
    );
  }

  return (
    <span ref={elementRef as RefObject<HTMLSpanElement | null>} className={textClassName}>
      {label}
    </span>
  );
}
