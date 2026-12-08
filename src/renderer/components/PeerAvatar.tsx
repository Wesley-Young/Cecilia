import { Avatar } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';

import type { Peer } from '#core/model/peer.ts';
import { useImageViewer } from '@/components/ImageViewer';
import { avatarUrl, initial } from '@/lib/format';
import { mockAvatarUrl } from '@/lib/mock-avatar';
import { shell } from '@/lib/rpc';

export default function PeerAvatar({
  peer,
  name,
  size = 'md',
  previewable = false,
  className = '',
}: {
  peer: Peer;
  name: string;
  /** `2xs` fits inside reaction pills; `xs` shrinks for dense lists; `xl` enlarges for detail headers. */
  size?: '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  /** Clicking opens the high-resolution avatar in the image viewer (skipped in mock mode). */
  previewable?: boolean;
  className?: string;
}) {
  // The mock's made-up uins belong to real accounts, whose avatars it should not show.
  const info = useQuery(shell.system.info.queryOptions());
  const openViewer = useImageViewer();
  const isMock = info.data?.mock === true;
  const remote = info.data !== undefined && !isMock;
  const canPreview = previewable && remote && openViewer !== undefined;
  const src = remote ? avatarUrl(peer) : isMock ? mockAvatarUrl(peer, name) : undefined;
  const heroSize = size === '2xs' || size === 'xs' ? 'sm' : size === 'xl' ? 'lg' : size;
  const extraClass =
    size === '2xs'
      ? 'size-4 text-[9px] leading-none'
      : size === 'xs'
        ? 'size-6 text-[11px]'
        : size === 'xl'
          ? 'size-16 text-xl'
          : '';
  const avatar = (
    <Avatar
      size={heroSize}
      color="accent"
      variant="soft"
      className={`shrink-0 ${extraClass} ${canPreview ? '' : className}`}
    >
      {src && <Avatar.Image src={src} alt="" loading="lazy" />}
      <Avatar.Fallback>{initial(name)}</Avatar.Fallback>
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
          segment: { type: 'url', url: avatarUrl(peer, 640), summary: label },
        });
      }}
      className={`app-no-drag flex shrink-0 cursor-zoom-in rounded-full outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-focus ${className}`}
    >
      {avatar}
    </button>
  );
}
