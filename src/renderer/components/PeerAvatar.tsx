import { type DatalineDevice, datalineDeviceOf, type Peer } from '@acidify/cecilia-core/model/peer';
import { Avatar } from '@heroui/react';
import { Laptop, Monitor, Smartphone, Tablet } from 'lucide-react';
import { createContext, memo, type ReactNode, useContext, useMemo, useSyncExternalStore } from 'react';

import { useImageViewer } from '@/components/ImageViewer';
import { avatarUrl, initial } from '@/lib/format';
import { mockAvatarUrl } from '@/lib/mock-avatar';

type AvatarMode = 'pending' | 'mock' | 'remote';

interface AvatarContextValue {
  mode: AvatarMode;
  version: number;
}

const AvatarModeContext = createContext<AvatarContextValue>({ mode: 'pending', version: 0 });

let avatarCacheVersion = 0;
const avatarCacheListeners = new Set<() => void>();

function subscribeAvatarCache(listener: () => void) {
  avatarCacheListeners.add(listener);
  return () => {
    avatarCacheListeners.delete(listener);
  };
}

function getAvatarCacheVersion() {
  return avatarCacheVersion;
}

/** Forces mounted peer avatars to re-fetch from the main-process cache after clearing local avatar storage. */
export function invalidateAvatarCache() {
  avatarCacheVersion += 1;
  for (const listener of avatarCacheListeners) listener();
}

/** Shares whether the app runs against the mock client so individual avatars do not each subscribe to `useQuery`. */
export function PeerAvatarModeProvider({ mock, children }: { mock: boolean | undefined; children: ReactNode }) {
  const mode: AvatarMode = mock === undefined ? 'pending' : mock ? 'mock' : 'remote';
  const version = useSyncExternalStore(subscribeAvatarCache, getAvatarCacheVersion);
  const value = useMemo(() => ({ mode, version }), [mode, version]);
  return <AvatarModeContext value={value}>{children}</AvatarModeContext>;
}

interface PeerAvatarProps {
  peer: Peer;
  name: string;
  /** `2xs` fits inside reaction pills; `xs` shrinks for dense lists; `xl` enlarges for detail headers. */
  size?: '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  /** Clicking opens the high-resolution avatar in the image viewer (skipped in mock mode). */
  previewable?: boolean;
  /** Adapts fallback/icon colors when rendered on top of a solid `bg-accent` surface (e.g. a selected sidebar row). */
  onAccent?: boolean;
  className?: string;
}

const datalineIcons = {
  phone: Smartphone,
  pad: Tablet,
  pc: Monitor,
  unknown: Laptop,
} as const satisfies Record<DatalineDevice, typeof Smartphone>;

const datalineIconSizes = {
  '2xs': 'size-2.5',
  xs: 'size-3.5',
  sm: 'size-4',
  md: 'size-5',
  lg: 'size-5',
  xl: 'size-7',
} as const satisfies Record<NonNullable<PeerAvatarProps['size']>, string>;

const PeerAvatar = memo(
  function PeerAvatar({
    peer,
    name,
    size = 'md',
    previewable = false,
    onAccent = false,
    className = '',
  }: PeerAvatarProps) {
    // The mock's made-up uins belong to real accounts, whose avatars it should not show.
    const { mode, version } = useContext(AvatarModeContext);
    const openViewer = useImageViewer();
    const isDataline = peer.scene === 'dataline';
    const isMock = mode === 'mock';
    const remote = mode === 'remote';
    const canPreview = previewable && remote && !isDataline && openViewer !== undefined;
    const src = isDataline
      ? undefined
      : remote
        ? avatarUrl(peer, 100, version)
        : isMock
          ? mockAvatarUrl(peer, name)
          : undefined;
    const heroSize = size === '2xs' || size === 'xs' ? 'sm' : size === 'xl' ? 'lg' : size;
    const extraClass =
      size === '2xs'
        ? 'size-4 text-[9px] leading-none'
        : size === 'xs'
          ? 'size-6 text-[11px]'
          : size === 'xl'
            ? 'size-16 text-xl'
            : '';
    const DatalineIcon = isDataline ? datalineIcons[datalineDeviceOf(peer.uin)] : undefined;
    const avatar = (
      <Avatar
        size={heroSize}
        color="accent"
        variant="soft"
        className={`shrink-0 ${extraClass} ${canPreview ? '' : className}`}
      >
        {src && <Avatar.Image src={src} alt="" loading="lazy" />}
        <Avatar.Fallback className={onAccent ? 'bg-accent-foreground/20 text-accent-foreground' : undefined}>
          {DatalineIcon ? <DatalineIcon className={datalineIconSizes[size]} aria-hidden="true" /> : initial(name)}
        </Avatar.Fallback>
      </Avatar>
    );
    if (!canPreview) return avatar;
    const label = `${name || peer.uin} 的头像`;
    return (
      <button
        type="button"
        aria-label={`查看 ${label}`}
        onClick={(event) => {
          event.stopPropagation();
          openViewer({
            id: `avatar:${peer.scene}:${peer.uin}`,
            segment: { type: 'url', url: avatarUrl(peer, 640, version), summary: label },
          });
        }}
        className={`app-no-drag flex shrink-0 cursor-zoom-in rounded-full outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-focus ${className}`}
      >
        {avatar}
      </button>
    );
  },
  (prev, next) =>
    prev.peer.scene === next.peer.scene &&
    prev.peer.uin === next.peer.uin &&
    prev.name === next.name &&
    prev.size === next.size &&
    prev.previewable === next.previewable &&
    prev.onAccent === next.onAccent &&
    prev.className === next.className,
);

export default PeerAvatar;
