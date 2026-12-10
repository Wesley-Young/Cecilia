import { AppInfo } from '@acidify/core';

import type { AppInfoOption } from '#core/model/settings.ts';

type BundledAppInfo = Record<string, AppInfo | undefined>;

const bundled = AppInfo.Bundled as unknown as BundledAppInfo;

/** The AppInfo presented when none is chosen: what `AppInfo.Bundled.Linux` points to. */
export const defaultAppInfo = (() => {
  const linux = AppInfo.Bundled.Linux;
  return Object.keys(bundled).find((id) => id !== 'Linux' && bundled[id] === linux) ?? 'Linux_39038';
})();

/**
 * Every AppInfo bundled with this version of @acidify/core, read at runtime so an upgrade brings its new versions.
 * Platform aliases are left out because they repeat one of the versioned entries.
 * Entries are grouped by platform in bundle order and sorted by build number descending within each platform.
 */
export function bundledAppInfoOptions(): AppInfoOption[] {
  const byOs = new Map<string, Array<{ build: number; option: AppInfoOption }>>();
  for (const id of Object.keys(bundled)) {
    const match = /_(\d+)$/.exec(id);
    if (!match) continue;
    const info = bundled[id] as AppInfo;
    const group = byOs.get(info.os) ?? [];
    group.push({ build: Number(match[1]), option: { id, label: `${info.os} ${info.currentVersion}` } });
    byOs.set(info.os, group);
  }
  return [...byOs.values()].flatMap((group) => group.sort((a, b) => b.build - a.build).map((entry) => entry.option));
}

export function bundledAppInfo(id: string): AppInfo | undefined {
  return /_\d+$/.test(id) ? bundled[id] : undefined;
}
