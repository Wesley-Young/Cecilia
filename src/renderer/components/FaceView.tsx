import { useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';

import { type Segment, summarize } from '#core/model/segment.ts';
import { useMediaQuery } from '@/lib/media';
import { core } from '@/lib/rpc';

const inlineSizeClass = {
  sm: 'mx-0.5 inline-block size-4 align-[-3px]',
  md: 'mx-0.5 inline-block size-[22px] align-[-5px]',
} satisfies Record<'sm' | 'md', string>;

export interface FaceViewProps {
  faceId: number;
  summary: string;
  /** Super face flag from the protocol (`serviceType = 37`). */
  isLarge?: boolean;
  /** `animated` renders APNG with PNG preview while loading; `preview` only loads the static PNG. */
  mode?: 'animated' | 'preview';
  size?: 'sm' | 'md';
}

/**
 * Renders a QQ system face. Normal faces in message bubbles load the lightweight static PNG preview first and
 * upgrade to APNG once cached; compact previews and reduced-motion mode stay on the static PNG.
 */
export function FaceView({ faceId, summary, isLarge = false, mode = 'animated', size = 'md' }: FaceViewProps) {
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const animate = mode === 'animated' && !reducedMotion;
  const largePreview = isLarge && mode === 'animated';

  const baseQuery = useQuery(core.faces.base.queryOptions({ faceId }));
  // Level 1 uses the dedicated `_0.png` preview for super faces; only fall back to `adv` if it is absent.
  const needAdv = animate && (!largePreview || (baseQuery.isSuccess && !baseQuery.data?.largePng));
  const advQuery = useQuery(core.faces.adv.queryOptions({ faceId }, { enabled: needAdv }));

  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);
  const isBroken = (src: string | null | undefined): src is string =>
    typeof src === 'string' && brokenSrcs.includes(src);
  const markBroken = (src: string) => {
    setBrokenSrcs((previous) => (previous.includes(src) ? previous : [...previous, src]));
  };

  const basePng = baseQuery.data?.png ?? null;
  const baseLargePng = baseQuery.data?.largePng ?? null;
  const advApng = needAdv ? (advQuery.data?.apng ?? null) : null;

  const candidates = largePreview
    ? [baseLargePng, advApng, basePng]
    : animate
      ? [advApng, basePng, baseLargePng]
      : [basePng, baseLargePng];

  const src = candidates.find((candidate): candidate is string => Boolean(candidate) && !isBroken(candidate)) ?? null;
  const loading = !src && (baseQuery.isPending || (needAdv && advQuery.isPending));

  if (largePreview) {
    if (loading) {
      return <span className="my-0.5 block size-20 rounded-xl bg-current/10" role="img" aria-label={summary} />;
    }
    if (!src) return <span>{summary}</span>;
    return (
      <img
        src={src}
        alt={summary}
        title={summary}
        draggable={false}
        decoding="async"
        onError={() => markBroken(src)}
        className="my-0.5 block h-20 w-auto max-w-44 object-contain"
      />
    );
  }

  const boxClass = inlineSizeClass[size];
  if (loading) {
    return <span className={`${boxClass} rounded-full bg-current/10`} role="img" aria-label={summary} />;
  }
  if (!src) return <span>{summary}</span>;
  return (
    <img
      src={src}
      alt={summary}
      title={summary}
      draggable={false}
      decoding="async"
      onError={() => markBroken(src)}
      className={`${boxClass} object-contain`}
    />
  );
}

/** One-line summary of message segments with inline static PNG previews for system faces. */
export function InlineSummary({ segments, fallback = '[消息]' }: { segments: readonly Segment[]; fallback?: string }) {
  const plain = summarize(segments);
  if (!plain) return <>{fallback}</>;
  if (!segments.some((segment) => segment.type === 'face')) return <>{plain}</>;

  return (
    <>
      {segments.map((segment, index) => {
        if (segment.type === 'reply') return null;
        if (segment.type === 'face') {
          return (
            <FaceView
              // biome-ignore lint/suspicious/noArrayIndexKey: segments do not reorder within a message
              key={index}
              faceId={segment.faceId}
              summary={segment.summary}
              mode="preview"
              size="sm"
            />
          );
        }
        const text = summarize([segment]);
        if (!text) return null;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments do not reorder within a message
          <Fragment key={index}>{text}</Fragment>
        );
      })}
    </>
  );
}
