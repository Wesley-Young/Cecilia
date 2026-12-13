import { type BundledAppInfo, BundledAppInfos } from '@acidify/core';

import type { AppInfoOption } from '#core/model/settings.ts';

/** The AppInfo presented when none is chosen: acidify's default bundled Linux PC profile. */
export const defaultAppInfo: string = BundledAppInfos.defaultPcId();

/**
 * Every PC AppInfo bundled with this version of `@acidify/core`, read at runtime so an upgrade brings its new versions.
 * Entries are grouped by platform in bundle order and sorted by build number descending within each platform.
 */
export function bundledAppInfoOptions(): AppInfoOption[] {
  const byOs = new Map<string, Array<{ build: number; option: AppInfoOption }>>();
  for (const info of BundledAppInfos.pc()) {
    const match = /_(\d+)$/.exec(info.id);
    const build = match ? Number(match[1]) : 0;
    const group = byOs.get(info.os) ?? [];
    group.push({ build, option: { id: info.id, label: `${info.os} ${info.currentVersion}` } });
    byOs.set(info.os, group);
  }
  return [...byOs.values()].flatMap((group) => group.sort((a, b) => b.build - a.build).map((entry) => entry.option));
}

export function bundledAppInfo(id: string): BundledAppInfo | undefined {
  return BundledAppInfos.pcById(id) ?? undefined;
}
