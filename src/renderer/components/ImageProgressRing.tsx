import { useEffect, useState } from 'react';

import { fileSize } from '@/lib/format';
import type { ChatImageProgress } from '@/lib/image-cache';

const ringRadius = 9.5;
const ringCircumference = 2 * Math.PI * ringRadius;
const indeterminateArc = ringCircumference * 0.28;
const minDeterminateFraction = 0.05;

const sizeClasses = {
  sm: 'size-4',
  md: 'size-5',
  lg: 'size-10',
} as const;

const strokeWidths = {
  sm: 2.5,
  md: 2.4,
  lg: 2,
} as const;

/**
 * Delays showing a loading indicator by `delayMs` so disk-cache hits and fast loads stay completely silent,
 * while hiding immediately as soon as `active` turns false.
 */
export function useDelayedVisible(active: boolean, delayMs = 160): boolean {
  const [elapsed, setElapsed] = useState(false);

  useEffect(() => {
    if (!active) {
      setElapsed(false);
      return;
    }
    const timer = setTimeout(() => setElapsed(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);

  return active && elapsed;
}

/** Integer download percentage (0–100) when total byte length is known, or undefined otherwise. */
export function imageProgressPercent(progress: ChatImageProgress | undefined): number | undefined {
  if (progress?.phase !== 'downloading' || progress.total <= 0) return undefined;
  return Math.min(100, Math.round((progress.received / progress.total) * 100));
}

/** Accessible status label describing the current download phase and progress. */
export function imageProgressLabel(progress: ChatImageProgress | undefined): string {
  if (progress?.phase === 'queued') return '图片等待下载';
  const percent = imageProgressPercent(progress);
  if (percent !== undefined) return `图片下载中 ${percent}%`;
  if (progress && progress.received > 0) return `图片下载中（已接收 ${fileSize(progress.received)}）`;
  return '图片加载中';
}

/**
 * Compact SVG progress ring that spins while queued or awaiting size headers and transitions smoothly to a
 * determinate circular arc once total bytes are known.
 */
export function ImageProgressRing({
  progress,
  complete = false,
  size = 'md',
}: {
  progress: ChatImageProgress | undefined;
  /** Keeps the ring at 100% during the brief local `<img>` decode window after caching finishes. */
  complete?: boolean;
  size?: keyof typeof sizeClasses;
}) {
  const determinate = complete || (progress?.phase === 'downloading' && progress.total > 0);
  const fraction = complete
    ? 1
    : progress?.phase === 'downloading' && progress.total > 0
      ? Math.max(minDeterminateFraction, Math.min(1, progress.received / progress.total))
      : undefined;
  const strokeWidth = strokeWidths[size];

  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`${sizeClasses[size]} shrink-0 ${determinate ? '-rotate-90' : 'motion-safe:animate-spin'}`}
      style={determinate ? undefined : { animationDuration: progress?.phase === 'queued' ? '1200ms' : '850ms' }}
    >
      <circle
        cx="12"
        cy="12"
        r={ringRadius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className="opacity-22"
      />
      <circle
        cx="12"
        cy="12"
        r={ringRadius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={
          determinate ? ringCircumference : `${indeterminateArc} ${ringCircumference - indeterminateArc}`
        }
        strokeDashoffset={fraction !== undefined ? ringCircumference * (1 - fraction) : 0}
        className={determinate ? 'transition-[stroke-dashoffset] duration-150 ease-out' : undefined}
      />
    </svg>
  );
}
