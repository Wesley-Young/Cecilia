import { type BundledAppInfo, BundledAppInfos } from '@acidify/core';

import {
  type AppInfoOption,
  type AppInfoPlatform,
  type CustomAppInfo,
  customAppInfoId,
  isAppInfoPlatform,
  parseAppInfoBuild,
  parseCustomAppInfo,
} from '#core/model/settings.ts';

/** JSON shape consumed by `@acidify/core`'s `PcAppInfo.fromJson`. */
interface PcAppInfoPayload {
  Os: string;
  Kernel: string;
  VendorOs: string;
  CurrentVersion: string;
  MiscBitmap: number;
  PtVersion: string;
  SsoVersion: number;
  PackageName: string;
  WtLoginSdk: string;
  AppId: number;
  SubAppId: number;
  AppClientVersion: number;
  MainSigMap: number;
  SubSigMap: number;
  NTLoginType: number;
}

/** The AppInfo presented when none is chosen: acidify's default bundled Linux PC profile. */
export const defaultAppInfo: string = BundledAppInfos.defaultPcId();

let cachedTemplates: Map<AppInfoPlatform, PcAppInfoPayload> | undefined;

function buildNumberOf(id: string): number {
  const match = /_(\d+)$/.exec(id);
  return match ? Number(match[1]) : 0;
}

/** Picks the newest bundled PC AppInfo per platform as the base template for custom overrides. */
function platformTemplates(): Map<AppInfoPlatform, PcAppInfoPayload> {
  if (cachedTemplates) return cachedTemplates;
  const best = new Map<AppInfoPlatform, { build: number; info: BundledAppInfo }>();
  for (const info of BundledAppInfos.pc()) {
    if (!isAppInfoPlatform(info.os)) continue;
    const build = buildNumberOf(info.id);
    const current = best.get(info.os);
    if (!current || build > current.build) {
      best.set(info.os, { build, info });
    }
  }
  const templates = new Map<AppInfoPlatform, PcAppInfoPayload>();
  for (const [os, { info }] of best) {
    templates.set(os, JSON.parse(info.json) as PcAppInfoPayload);
  }
  cachedTemplates = templates;
  return templates;
}

/**
 * Every PC AppInfo bundled with this version of `@acidify/core`, read at runtime so an upgrade brings its new versions.
 * Entries are grouped by platform in bundle order and sorted by build number descending within each platform.
 */
export function bundledAppInfoOptions(): AppInfoOption[] {
  const byOs = new Map<string, Array<{ build: number; option: AppInfoOption }>>();
  for (const info of BundledAppInfos.pc()) {
    const build = buildNumberOf(info.id);
    const group = byOs.get(info.os) ?? [];
    group.push({ build, option: { id: info.id, label: `${info.os} ${info.currentVersion}` } });
    byOs.set(info.os, group);
  }
  return [...byOs.values()].flatMap((group) => group.sort((a, b) => b.build - a.build).map((entry) => entry.option));
}

export function bundledAppInfo(id: string): BundledAppInfo | undefined {
  return BundledAppInfos.pcById(id) ?? undefined;
}

/** Builds a `PcAppInfo` JSON string from user-supplied platform, version, and SubAppId. */
export function buildCustomAppInfoJson(input: CustomAppInfo): string | undefined {
  const parsed = parseCustomAppInfo(input);
  if (!parsed) return undefined;
  const build = parseAppInfoBuild(parsed.version);
  if (build === null) return undefined;
  const template = platformTemplates().get(parsed.platform);
  if (!template) return undefined;
  const payload: PcAppInfoPayload = {
    ...template,
    CurrentVersion: parsed.version,
    SubAppId: parsed.subAppId,
    AppClientVersion: build,
  };
  return JSON.stringify(payload);
}

/** Resolves either a bundled AppInfo id or `'custom'` + `customAppInfo` into `PcAppInfo` JSON. */
export function resolveAppInfoJson(appInfo: string, customAppInfo?: CustomAppInfo): string | undefined {
  if (appInfo === customAppInfoId) {
    return customAppInfo ? buildCustomAppInfoJson(customAppInfo) : undefined;
  }
  return bundledAppInfo(appInfo)?.json;
}

/** Normalized identity summary derived from a serialized `PcAppInfo` JSON string. */
export interface PcAppInfoSummary {
  qua: string;
  version: string;
  subAppId: number;
}

/** Non-sensitive protocol/client metadata derived from a serialized `PcAppInfo` JSON string. */
export interface PcAppInfoProtocolFields {
  os: string;
  vendorOs: string;
  kernel: string;
  currentVersion: string;
  buildVersion: number;
  appId: number;
  subAppId: number;
  packageName: string;
  qua: string;
  ssoVersion: number;
}

function buildQua(os: string, currentVersion: string): string {
  let osTag: string;
  switch (os.toLowerCase()) {
    case 'windows':
      osTag = 'WIN';
      break;
    case 'mac':
    case 'macos':
      osTag = 'MAC';
      break;
    case 'linux':
      osTag = 'LNX';
      break;
    default:
      osTag = os.toUpperCase();
  }
  return `V1_${osTag}_NQ_${currentVersion.replaceAll('-', '_')}_GW_B`;
}

/** Extracts `qua`, `version` (`CurrentVersion`), and `subAppId` from a `PcAppInfo` JSON string. */
export function parsePcAppInfoSummary(appInfoJson: string): PcAppInfoSummary {
  const payload = JSON.parse(appInfoJson) as PcAppInfoPayload;
  return {
    qua: buildQua(payload.Os, payload.CurrentVersion),
    version: payload.CurrentVersion,
    subAppId: payload.SubAppId,
  };
}

/** Extracts non-sensitive client and protocol metadata from a `PcAppInfo` JSON string. */
export function parsePcAppInfoProtocolFields(appInfoJson: string): PcAppInfoProtocolFields {
  const payload = JSON.parse(appInfoJson) as PcAppInfoPayload;
  return {
    os: payload.Os,
    vendorOs: payload.VendorOs,
    kernel: payload.Kernel,
    currentVersion: payload.CurrentVersion,
    buildVersion: payload.AppClientVersion,
    appId: payload.AppId,
    subAppId: payload.SubAppId,
    packageName: payload.PackageName,
    qua: buildQua(payload.Os, payload.CurrentVersion),
    ssoVersion: payload.SsoVersion,
  };
}
