import { type ReactNode, useMemo } from 'react';
import { encode, type QrCodeGenerateOptions } from 'uqr';

export type QrCodeModuleStyle = 'rounded' | 'dots' | 'square';
export type QrCodeFinderStyle = 'rounded' | 'square';

export interface QrCodeProps {
  /** Payload encoded into the QR code matrix. */
  value: string;
  /** Visual style for data and alignment modules. Defaults to `'rounded'`. */
  moduleStyle?: QrCodeModuleStyle;
  /** Visual style for the three 7×7 finder eyes. Defaults to `'square'` when `moduleStyle` is `'square'`, else `'rounded'`. */
  finderStyle?: QrCodeFinderStyle;
  /** Error correction level. Defaults to `'Q'` when `center` is set, otherwise `'M'`. */
  ecc?: QrCodeGenerateOptions['ecc'];
  /** Extra quiet-zone modules added inside the SVG `viewBox`. Defaults to `0`. */
  quietZone?: number;
  /** Optional centered badge (e.g., an avatar or logo); automatically excavates the center modules. */
  center?: ReactNode;
  /** Accessible label for the rendered QR code SVG. */
  label?: string;
  /** Additional classes for the root element (e.g., size and opacity transitions). */
  className?: string;
}

const moduleRadius = 0.44;
const dotRadius = 0.42;
const seamOverlap = 0.02;

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(3)).toString();
}

function isInFinder(x: number, y: number, size: number): boolean {
  return (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
}

interface CutoutBounds {
  start: number;
  end: number;
  span: number;
}

function computeCutout(size: number, hasCenter: boolean): CutoutBounds | null {
  if (!hasCenter) return null;
  // Keep an odd module span centered on the odd-sized matrix, safely inside the finder separators.
  const maxSpan = size - 16;
  if (maxSpan < 5) return null;
  const span = Math.max(5, Math.min(maxSpan, Math.floor((size * 0.22) / 2) * 2 + 1));
  const start = (size - span) / 2;
  return { start, end: start + span, span };
}

function buildModulePath(
  data: boolean[][],
  size: number,
  style: QrCodeModuleStyle,
  cutout: CutoutBounds | null,
): string {
  const isDark = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= size || y >= size) return false;
    if (isInFinder(x, y, size)) return false;
    if (cutout && x >= cutout.start && x < cutout.end && y >= cutout.start && y < cutout.end) return false;
    return data[y]?.[x] === true;
  };

  const parts: string[] = [];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isDark(x, y)) continue;

      if (style === 'dots') {
        const cx = x + 0.5;
        const cy = y + 0.5;
        parts.push(
          `M${fmt(cx - dotRadius)} ${fmt(cy)}a${dotRadius} ${dotRadius} 0 1 0 ${fmt(dotRadius * 2)} 0a${dotRadius} ${dotRadius} 0 1 0 ${fmt(-dotRadius * 2)} 0`,
        );
        continue;
      }

      if (style === 'square') {
        const w = isDark(x + 1, y) ? 1 + seamOverlap : 1;
        const h = isDark(x, y + 1) ? 1 + seamOverlap : 1;
        parts.push(`M${x} ${y}h${fmt(w)}v${fmt(h)}h${fmt(-w)}Z`);
        continue;
      }

      // Connected rounded modules: fuse adjacent orthogonal cells seamlessly and round exposed outer corners.
      const top = isDark(x, y - 1);
      const right = isDark(x + 1, y);
      const bottom = isDark(x, y + 1);
      const left = isDark(x - 1, y);

      const x0 = left ? x - seamOverlap : x;
      const x1 = right ? x + 1 + seamOverlap : x + 1;
      const y0 = top ? y - seamOverlap : y;
      const y1 = bottom ? y + 1 + seamOverlap : y + 1;

      const tl = !top && !left ? moduleRadius : 0;
      const tr = !top && !right ? moduleRadius : 0;
      const br = !bottom && !right ? moduleRadius : 0;
      const bl = !bottom && !left ? moduleRadius : 0;

      let cell = `M${fmt(x0 + tl)} ${fmt(y0)}H${fmt(x1 - tr)}`;
      if (tr) cell += `A${tr} ${tr} 0 0 1 ${fmt(x1)} ${fmt(y0 + tr)}`;
      cell += `V${fmt(y1 - br)}`;
      if (br) cell += `A${br} ${br} 0 0 1 ${fmt(x1 - br)} ${fmt(y1)}`;
      cell += `H${fmt(x0 + bl)}`;
      if (bl) cell += `A${bl} ${bl} 0 0 1 ${fmt(x0)} ${fmt(y1 - bl)}`;
      cell += `V${fmt(y0 + tl)}`;
      if (tl) cell += `A${tl} ${tl} 0 0 1 ${fmt(x0 + tl)} ${fmt(y0)}`;
      cell += 'Z';
      parts.push(cell);
    }
  }

  return parts.join('');
}

/**
 * Declarative styled SVG QR code rendered locally via `uqr`.
 * Uses dark modules (`text-neutral-900`) by default so it stays high-contrast on a white quiet-zone container
 * across light and dark themes.
 */
export default function QrCode({
  value,
  moduleStyle = 'rounded',
  finderStyle,
  ecc,
  quietZone = 0,
  center,
  label = '二维码',
  className,
}: QrCodeProps) {
  const hasCenter = center != null;
  const resolvedEcc = ecc ?? (hasCenter ? 'Q' : 'M');
  const resolvedFinderStyle = finderStyle ?? (moduleStyle === 'square' ? 'square' : 'rounded');

  const { size, path, cutout } = useMemo(() => {
    const result = encode(value, { ecc: resolvedEcc, border: 0 });
    const nextCutout = computeCutout(result.size, hasCenter);
    return {
      size: result.size,
      path: buildModulePath(result.data, result.size, moduleStyle, nextCutout),
      cutout: nextCutout,
    };
  }, [value, resolvedEcc, moduleStyle, hasCenter]);

  const totalSize = size + quietZone * 2;
  const finders: readonly [number, number][] = [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ];
  const outerRx = resolvedFinderStyle === 'rounded' ? 1.65 : 0;
  const innerRx = resolvedFinderStyle === 'rounded' ? 0.9 : 0;

  const svg = (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${-quietZone} ${-quietZone} ${totalSize} ${totalSize}`}
      className={hasCenter ? 'size-full text-neutral-900' : `text-neutral-900 ${className ?? ''}`}
    >
      <path d={path} fill="currentColor" />
      {finders.map(([fx, fy]) => (
        <g key={`${fx}-${fy}`}>
          <rect
            x={fx + 0.5}
            y={fy + 0.5}
            width={6}
            height={6}
            rx={outerRx}
            fill="none"
            stroke="currentColor"
            strokeWidth={1}
          />
          <rect x={fx + 2} y={fy + 2} width={3} height={3} rx={innerRx} fill="currentColor" />
        </g>
      ))}
    </svg>
  );

  if (!hasCenter || !cutout) return svg;

  const centerPercent = `${((cutout.span - 0.8) / totalSize) * 100}%`;

  return (
    <div className={`relative ${className ?? ''}`}>
      {svg}
      <div
        className="pointer-events-none absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center overflow-hidden rounded-lg bg-white"
        style={{ width: centerPercent, height: centerPercent }}
      >
        {center}
      </div>
    </div>
  );
}
