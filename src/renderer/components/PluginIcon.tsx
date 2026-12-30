import { bundledExtensionIds, type ExtensionManifest } from '@acidify/cecilia-core/model/extension';
import {
  AppWindow,
  Binary,
  Captions,
  FolderGit2,
  KeyRound,
  type LucideIcon,
  MessageCirclePlus,
  Puzzle,
  QrCode,
  ScanQrCode,
  SeparatorVertical,
  Smile,
  Sparkles,
} from 'lucide-react';

import { buildExternalPluginIconUrl } from '@/lib/extensions/host';

const bundledExtensionIcons: Partial<Record<string, LucideIcon>> = {
  [bundledExtensionIds.plusOne]: MessageCirclePlus,
  [bundledExtensionIds.slashFace]: Smile,
  [bundledExtensionIds.customFaceSuggest]: Sparkles,
  [bundledExtensionIds.githubPreview]: FolderGit2,
  [bundledExtensionIds.autoPangu]: SeparatorVertical,
  [bundledExtensionIds.imageSummary]: Captions,
  [bundledExtensionIds.windowTitle]: AppWindow,
  [bundledExtensionIds.qmPreview]: QrCode,
  [bundledExtensionIds.qrScan]: ScanQrCode,
  [bundledExtensionIds.quickLogin]: KeyRound,
  [bundledExtensionIds.messagePb]: Binary,
};

interface PluginIconProps {
  manifest: Pick<ExtensionManifest, 'id' | 'source' | 'hasIcon' | 'revision'>;
  /** Optional pre-install SVG data URL (used before an external plugin is mounted under `/ext-plugins/`). */
  iconDataUrl?: string;
  className?: string;
}

/**
 * Renders an extension's monochrome icon inheriting `currentColor`.
 * External plugins with a root `icon.svg` are rendered as a CSS alpha mask so they always stay monochrome and
 * automatically adapt to light, dark, and accent foreground colors.
 */
export function PluginIcon({ manifest, iconDataUrl, className = 'size-4' }: PluginIconProps) {
  const maskUrl =
    iconDataUrl ??
    (manifest.source === 'external' && manifest.hasIcon
      ? buildExternalPluginIconUrl(manifest.id, manifest.revision ?? 0)
      : undefined);

  if (maskUrl) {
    return (
      <span
        aria-hidden="true"
        className={`inline-block shrink-0 bg-current ${className}`}
        style={{
          maskImage: `url("${maskUrl}")`,
          WebkitMaskImage: `url("${maskUrl}")`,
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
          maskPosition: 'center',
          WebkitMaskPosition: 'center',
          maskSize: 'contain',
          WebkitMaskSize: 'contain',
        }}
      />
    );
  }

  const FallbackIcon = bundledExtensionIcons[manifest.id] ?? Puzzle;
  return <FallbackIcon className={`shrink-0 ${className}`} aria-hidden="true" />;
}

interface PluginIconBadgeProps {
  manifest: Pick<ExtensionManifest, 'id' | 'source' | 'hasIcon' | 'revision'>;
  iconDataUrl?: string;
  devLink?: boolean;
  watching?: boolean;
  showTitle?: boolean;
}

/** Framed plugin icon tile with optional dev-link live-watch status indicator. */
export function PluginIconBadge({ manifest, iconDataUrl, devLink, watching, showTitle = false }: PluginIconBadgeProps) {
  return (
    <span
      title={showTitle && devLink ? (watching ? '开发链接 · 自动热重载中' : '开发链接') : undefined}
      className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-default text-muted"
    >
      <PluginIcon manifest={manifest} iconDataUrl={iconDataUrl} className="size-4" />
      {devLink && (
        <span
          aria-hidden="true"
          className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-surface ${
            watching ? 'bg-success' : 'bg-muted/60'
          }`}
        />
      )}
    </span>
  );
}
