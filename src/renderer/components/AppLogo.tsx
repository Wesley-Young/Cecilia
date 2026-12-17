import { useEffect, useId, useRef } from 'react';

import { useReducedMotion } from '@/lib/media';

export type LogoSize = 'sm' | 'md' | 'lg' | 'xl';

const sizeClasses = {
  sm: 'size-8 rounded-lg',
  md: 'size-12 rounded-2xl',
  lg: 'size-16 rounded-2xl',
  xl: 'size-20 rounded-[22px]',
} satisfies Record<LogoSize, string>;

const viewBoxSize = 1254;
/** Midpoint between the two eyes in `logo.svg` coordinates, used as the gaze origin. */
const eyeOrigin = { x: 536.25 / viewBoxSize, y: 874.5 / viewBoxSize };
/** Asymmetric travel limits in SVG units match her slight three-quarter turn so neither eye leaves the face. */
const eyeBounds = { left: 85, right: 65, up: 60, down: 50 };
/** Distance in CSS pixels at which the gaze reaches ~76% of its full travel. */
const gazeReach = 150;
const followSpeed = 14;
const settleThreshold = 0.1;

interface Props {
  size?: LogoSize;
  /** Accessible name when the logo stands alone without adjacent "Cecilia" text. */
  label?: string;
  /** Makes the eyes softly follow the pointer across the window. */
  trackPointer?: boolean;
  className?: string;
}

/**
 * Inline copy of `public/logo.svg` whose eyes can move independently under the bangs.
 * Layers stay in sync with root `logo.svg`.
 */
function InteractiveLogo({ size, label, className }: { size: LogoSize; label: string; className: string }) {
  const id = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const eyesRef = useRef<SVGGElement>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (reducedMotion) {
      eyesRef.current?.removeAttribute('transform');
      return;
    }

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let raf = 0;
    let lastTime = 0;

    const tick = (now: number) => {
      raf = 0;
      const eyes = eyesRef.current;
      if (!eyes) return;
      const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 1 / 60;
      lastTime = now;
      const factor = 1 - Math.exp(-dt * followSpeed);
      currentX += (targetX - currentX) * factor;
      currentY += (targetY - currentY) * factor;

      if (Math.hypot(targetX - currentX, targetY - currentY) < settleThreshold) {
        currentX = targetX;
        currentY = targetY;
        lastTime = 0;
      } else {
        raf = requestAnimationFrame(tick);
      }
      eyes.setAttribute('transform', `translate(${currentX.toFixed(2)} ${currentY.toFixed(2)})`);
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };

    const onPointerMove = (event: PointerEvent) => {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const vx = event.clientX - (rect.left + rect.width * eyeOrigin.x);
      const vy = event.clientY - (rect.top + rect.height * eyeOrigin.y);
      const dist = Math.hypot(vx, vy);
      if (dist < 0.001) {
        targetX = 0;
        targetY = 0;
      } else {
        const strength = Math.tanh(dist / gazeReach);
        const ux = vx / dist;
        const uy = vy / dist;
        targetX = ux * strength * (ux < 0 ? eyeBounds.left : eyeBounds.right);
        targetY = uy * strength * (uy < 0 ? eyeBounds.up : eyeBounds.down);
      }
      schedule();
    };

    const reset = () => {
      targetX = 0;
      targetY = 0;
      schedule();
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', reset);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      document.documentElement.removeEventListener('pointerleave', reset);
      window.removeEventListener('blur', reset);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [reducedMotion]);

  const hairId = `${id}-hair`;
  const skinId = `${id}-skin`;
  const shadeId = `${id}-shade`;
  const locksId = `${id}-locks`;
  const hairClipId = `${id}-hairClip`;
  const grainId = `${id}-grain`;

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 1254 1254"
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      className={`shrink-0 select-none overflow-hidden ring-1 ring-separator/60 ${sizeClasses[size]} ${className}`.trim()}
    >
      <defs>
        <radialGradient id={hairId} cx="49%" cy="57%" r="66%">
          <stop stopColor="#ebedc6" />
          <stop offset=".55" stopColor="#dfe2c1" />
          <stop offset="1" stopColor="#cdd2b8" />
        </radialGradient>
        <radialGradient id={skinId}>
          <stop stopColor="#fff4e7" />
          <stop offset="1" stopColor="#fbf1e5" />
        </radialGradient>
        <linearGradient id={shadeId} x2=".3" y2="1">
          <stop stopColor="#90937a" />
          <stop offset="1" stopColor="#b3b998" />
        </linearGradient>
        <path
          id={locksId}
          d="M-10 450 Q220 255 493 284 Q769 288 886 575 C930 668 951 794 942 896 C937 983 904 1063 821 1086 Q864 1036 872 951 Q855 969 835 969 C850 886 813 784 776 708 Q763 753 727 782 Q729 704 702 644 C687 728 636 787 579 837 Q510 781 468 681 Q466 733 478 775 C415 734 369 636 353 504 Q315 588 312 686 Q268 659 258 575 Q181 678 85 782 C99 907 174 1075 205 1261 L65 1261 Q73 1175 43 1094 L53 1166 L-10 1122Z"
        />
        <clipPath id={hairClipId}>
          <use href={`#${locksId}`} />
        </clipPath>
        <filter id={grainId} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency=".43" numOctaves="3" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </defs>
      <rect width="1254" height="1254" fill="#303032" />
      <path
        fill="#45465f"
        d="M0 240 Q430 50 680 320 Q910 570 1058 822 Q1074 921 991 941 L992 965 Q1087 1165 1113 1254 H0Z"
      />
      <path
        fill="#4c4e6c"
        d="M854 543 Q946 650 1058 822 C1072 879 1044 938 990 939 C1001 1027 969 1110 913 1112 L901 1112 Q895 1207 840 1254 H661 L711 871Z"
      />
      <path
        fill="#f9efe2"
        d="M993 965 Q1084 1155 1111 1243 Q1062 1226 1041 1187 C989 1212 931 1177 914 1112 C975 1108 995 1029 993 965Z"
      />
      <path fill="#dcc5b3" d="M0 488 L349 313 L832 567 C952 813 925 1122 679 1254 H260 Q101 1212 0 1129Z" />
      <path
        fill={`url(#${skinId})`}
        d="M16 567 L355 373 L811 574 C886 734 887 855 865 970 C860 1090 807 1193 663 1254 H263 C155 1228 97 1167 55 1081Z"
      />
      <g fill="#fbd7d3">
        <ellipse cx="175" cy="938" rx="97" ry="56" transform="rotate(23 175 938)" />
        <ellipse cx="749" cy="1093" rx="79" ry="52" transform="rotate(5 749 1093)" />
      </g>
      <g ref={eyesRef} fill="#292929">
        <rect x="297" y="718" width="73" height="194" rx="36.5" transform="rotate(17 333.5 815)" />
        <rect x="707" y="847" width="64" height="174" rx="32" transform="rotate(17 739 934)" />
      </g>
      <use href={`#${locksId}`} fill={`url(#${hairId})`} />
      <g clipPath={`url(#${hairClipId})`}>
        <path
          fill="#fae3e0"
          d="M-10 574 Q53 571 85 545 L102 482 L128 458 C222 498 327 437 413 388 C499 469 585 531 675 511 Q701 507 722 488 C783 516 846 617 889 610 L926 654 L929 709 Q901 662 887 674 C821 681 751 524 720 536 C604 632 499 542 402 443 C362 440 250 552 150 538 Q130 537 112 526 Q96 538 86 551 L76 621 Q31 656 -10 654Z"
        />
        <g fill={`url(#${shadeId})`}>
          <path d="M153 373 C87 456 85 638 99 729 L291 506 Q273 537 258 577 L83 790 C65 658 69 467 153 373Z" />
          <path d="M398 402 Q356 471 320 600 Q332 465 398 402Z" />
          <path d="M457 594 Q471 693 534 789 L480 773 L469 712 Q468 748 478 775 L435 743 L464 754 Q446 688 457 594Z" />
          <path d="M667 439 C721 548 728 614 721 709 L701 642 Q678 749 591 827 Q631 763 649 695 L645 755 C706 667 701 553 667 439Z" />
          <path d="M778 642 Q831 747 837 907 Q808 780 775 708Z M893 774 Q895 902 844 964 Q871 917 862 874 Q886 832 893 774Z M895 930 Q894 1009 823 1084 Q868 1028 871 951Z" />
          <path d="M5 849 C51 976 113 1111 137 1261 H99 Q100 1177 73 1087 Q77 1190 65 1261 H52 C74 1134 30 979 5 849Z" />
        </g>
      </g>
      <path
        fill="#92957c"
        d="M0 395 L102 282 L308 206 L519 190 L696 220 L812 345 L879 575 C786 409 667 313 526 296 C349 275 147 344 0 461Z"
      />
      <path
        fill="#f9efe2"
        d="M0 111 C119 32 266 6 400 25 C579 49 746 172 868 307 C1002 456 1038 646 1052 777 C1054 795 1056 811 1058 823 C1001 802 972 710 951 618 C925 625 897 599 877 569 C839 508 821 428 801 360 C773 375 719 331 680 243 C667 299 570 263 504 207 C493 283 387 287 294 228 C279 311 183 353 103 296 Q60 367 0 402Z"
      />
      <rect width="1254" height="1254" filter={`url(#${grainId})`} opacity=".036" pointerEvents="none" />
    </svg>
  );
}

/** Cecilia's primary brand mark, served from `public/logo.svg` (synced from root `logo.svg`). */
export default function AppLogo({ size = 'md', label = '', trackPointer = false, className = '' }: Props) {
  if (trackPointer) return <InteractiveLogo size={size} label={label} className={className} />;
  return (
    <img
      src="/logo.svg"
      alt={label}
      draggable={false}
      className={`shrink-0 select-none object-cover ring-1 ring-separator/60 ${sizeClasses[size]} ${className}`.trim()}
    />
  );
}
