export type LogoSize = 'sm' | 'md' | 'lg' | 'xl';

const sizeClasses = {
  sm: 'size-8 rounded-lg',
  md: 'size-12 rounded-2xl',
  lg: 'size-16 rounded-2xl',
  xl: 'size-20 rounded-[22px]',
} satisfies Record<LogoSize, string>;

interface Props {
  size?: LogoSize;
  /** Accessible name when the logo stands alone without adjacent "Cecilia" text. */
  label?: string;
  className?: string;
}

/** Cecilia's primary brand mark, served from `public/logo.svg` (synced from root `logo.svg`). */
export default function AppLogo({ size = 'md', label = '', className = '' }: Props) {
  return (
    <img
      src="/logo.svg"
      alt={label}
      draggable={false}
      className={`shrink-0 select-none object-cover ring-1 ring-separator/60 ${sizeClasses[size]} ${className}`.trim()}
    />
  );
}
