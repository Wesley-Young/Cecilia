import { type NativeImage, nativeImage } from 'electron';

import macNormal2x from '../../../../build/tray-template@2x.png?asset';
import macNormal1x from '../../../../build/tray-template.png?asset';
import macOffline2x from '../../../../build/tray-template-offline@2x.png?asset';
import macOffline1x from '../../../../build/tray-template-offline.png?asset';
import macUnread2x from '../../../../build/tray-template-unread@2x.png?asset';
import macUnread1x from '../../../../build/tray-template-unread.png?asset';
import winNormal15x from '../../../../build/tray-win@1.5x.png?asset';
import winNormal2x from '../../../../build/tray-win@2x.png?asset';
import winNormal1x from '../../../../build/tray-win.png?asset';
import winOffline15x from '../../../../build/tray-win-offline@1.5x.png?asset';
import winOffline2x from '../../../../build/tray-win-offline@2x.png?asset';
import winOffline1x from '../../../../build/tray-win-offline.png?asset';
import winUnread15x from '../../../../build/tray-win-unread@1.5x.png?asset';
import winUnread2x from '../../../../build/tray-win-unread@2x.png?asset';
import winUnread1x from '../../../../build/tray-win-unread.png?asset';

import { readFileSync } from 'node:fs';

export type TrayIconState = 'normal' | 'unread' | 'offline';

interface RepresentationSpec {
  path: string;
  scaleFactor: number;
  size: number;
}

const macSpecs: Record<TrayIconState, readonly RepresentationSpec[]> = {
  normal: [
    { path: macNormal1x, scaleFactor: 1, size: 18 },
    { path: macNormal2x, scaleFactor: 2, size: 36 },
  ],
  unread: [
    { path: macUnread1x, scaleFactor: 1, size: 18 },
    { path: macUnread2x, scaleFactor: 2, size: 36 },
  ],
  offline: [
    { path: macOffline1x, scaleFactor: 1, size: 18 },
    { path: macOffline2x, scaleFactor: 2, size: 36 },
  ],
};

const winSpecs: Record<TrayIconState, readonly RepresentationSpec[]> = {
  normal: [
    { path: winNormal1x, scaleFactor: 1, size: 16 },
    { path: winNormal15x, scaleFactor: 1.5, size: 24 },
    { path: winNormal2x, scaleFactor: 2, size: 32 },
  ],
  unread: [
    { path: winUnread1x, scaleFactor: 1, size: 16 },
    { path: winUnread15x, scaleFactor: 1.5, size: 24 },
    { path: winUnread2x, scaleFactor: 2, size: 32 },
  ],
  offline: [
    { path: winOffline1x, scaleFactor: 1, size: 16 },
    { path: winOffline15x, scaleFactor: 1.5, size: 24 },
    { path: winOffline2x, scaleFactor: 2, size: 32 },
  ],
};

const cache = new Map<TrayIconState, NativeImage>();

/**
 * Builds a multi-DPI NativeImage in memory so Vite's hashed asset filenames and ASAR packaging never interfere
 * with macOS's `@2x` / `Template` filename conventions or Windows HICON loading.
 */
export function getTrayIcon(state: TrayIconState): NativeImage {
  const cached = cache.get(state);
  if (cached) return cached;

  const mac = process.platform === 'darwin';
  const specs = mac ? macSpecs[state] : winSpecs[state];
  const image = nativeImage.createEmpty();
  for (const spec of specs) {
    image.addRepresentation({
      scaleFactor: spec.scaleFactor,
      width: spec.size,
      height: spec.size,
      buffer: readFileSync(spec.path),
    });
  }
  if (mac) image.setTemplateImage(true);
  cache.set(state, image);
  return image;
}
