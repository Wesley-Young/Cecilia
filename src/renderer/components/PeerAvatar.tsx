import { Avatar } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';

import type { Peer } from '#core/model/peer.ts';
import { avatarUrl, initial } from '@/lib/format';
import { shell } from '@/lib/rpc';

export default function PeerAvatar({
  peer,
  name,
  size = 'md',
  className = '',
}: {
  peer: Peer;
  name: string;
  /** `2xs` fits inside reaction pills; `xs` shrinks for dense lists; `xl` enlarges for detail headers. */
  size?: '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}) {
  // The mock's made-up uins belong to real accounts, whose avatars it should not show.
  const info = useQuery(shell.system.info.queryOptions());
  const remote = info.data !== undefined && !info.data.mock;
  const heroSize = size === '2xs' || size === 'xs' ? 'sm' : size === 'xl' ? 'lg' : size;
  const extraClass =
    size === '2xs'
      ? 'size-4 text-[9px] leading-none'
      : size === 'xs'
        ? 'size-6 text-[11px]'
        : size === 'xl'
          ? 'size-16 text-xl'
          : '';
  return (
    <Avatar size={heroSize} color="accent" variant="soft" className={`shrink-0 ${extraClass} ${className}`}>
      {remote && <Avatar.Image src={avatarUrl(peer)} alt="" loading="lazy" />}
      <Avatar.Fallback>{initial(name)}</Avatar.Fallback>
    </Avatar>
  );
}
