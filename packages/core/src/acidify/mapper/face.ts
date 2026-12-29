import type {
  CustomFace as AcidifyCustomFace,
  FaceDetail as AcidifyFaceDetail,
  MarketFace as AcidifyMarketFace,
  MarketFacePackage as AcidifyMarketFacePackage,
  MarketFaceTabType as AcidifyMarketFaceTabType,
  SystemFaceCatalog as AcidifySystemFaceCatalog,
  SystemFaceDetailResult as AcidifySystemFaceDetailResult,
  SystemFaceExtButton as AcidifySystemFaceExtButton,
  SystemFaceGroup as AcidifySystemFaceGroup,
  SystemFaceGroupType as AcidifySystemFaceGroupType,
  SystemFacePanel as AcidifySystemFacePanel,
  SystemFacePanelCategory as AcidifySystemFacePanelCategory,
  FaceDetailInput,
} from '@acidify/core';

import {
  type CustomFace,
  type FaceDetail,
  type FaceDetailResult,
  type MarketFace,
  type MarketFacePackage,
  type MarketFaceTabType,
  marketFacePackageCoverUrl,
  type SystemFaceCatalog,
  type SystemFaceExtButton,
  type SystemFaceGroup,
  type SystemFaceGroupType,
  type SystemFacePanel,
  type SystemFacePanelCategory,
} from '#core/model/face.ts';
import { normalizeRemoteImageUrl } from './common.ts';

export function toCustomFace(face: AcidifyCustomFace): CustomFace {
  return {
    url: normalizeRemoteImageUrl(face.url),
    resId: face.resId,
    md5: face.md5,
    desc: face.desc,
    isMarketFace: face.isMarketFace,
    emojiPackageId: face.emojiPackageId ?? null,
    emojiId: face.emojiId ?? null,
  };
}

function toFaceDetail(detail: AcidifyFaceDetail): FaceDetail {
  return {
    qSid: detail.qSid,
    qDes: detail.qDes,
    emCode: detail.emCode,
    qCid: detail.qCid,
    aniStickerType: detail.aniStickerType,
    aniStickerPackId: detail.aniStickerPackId,
    aniStickerId: detail.aniStickerId,
    baseUrl: detail.baseUrl,
    advUrl: detail.advUrl,
    emojiNameAlias: [...detail.emojiNameAlias],
    aniStickerWidth: detail.aniStickerWidth,
    aniStickerHeight: detail.aniStickerHeight,
    isHide: detail.isHide,
    startTime: Number(detail.startTime),
    endTime: Number(detail.endTime),
    interactStickerPackId: detail.interactStickerPackId,
    interactStickerId: detail.interactStickerId,
  };
}

export function fromFaceDetail(detail: FaceDetail): FaceDetailInput {
  return {
    qSid: detail.qSid,
    qDes: detail.qDes,
    emCode: detail.emCode,
    qCid: detail.qCid,
    aniStickerType: detail.aniStickerType,
    aniStickerPackId: detail.aniStickerPackId,
    aniStickerId: detail.aniStickerId,
    baseUrl: detail.baseUrl,
    advUrl: detail.advUrl,
    emojiNameAlias: [...detail.emojiNameAlias],
    aniStickerWidth: detail.aniStickerWidth,
    aniStickerHeight: detail.aniStickerHeight,
    isHide: detail.isHide,
    startTime: BigInt(detail.startTime),
    endTime: BigInt(detail.endTime),
    interactStickerPackId: detail.interactStickerPackId,
    interactStickerId: detail.interactStickerId,
  };
}

const systemFacePanelCategories = {
  OTHER: 'other',
  NORMAL: 'normal',
  SUPER: 'super',
  RED_HEART: 'red-heart',
  UNKNOWN: 'unknown',
} satisfies Record<AcidifySystemFacePanelCategory['name'], SystemFacePanelCategory>;

const systemFaceGroupTypes = {
  UNSPECIFIED: 'unspecified',
  LIMITED_EMOJI: 'limited-emoji',
  UNKNOWN: 'unknown',
} satisfies Record<AcidifySystemFaceGroupType['name'], SystemFaceGroupType>;

function toSystemFaceExtButton(button: AcidifySystemFaceExtButton): SystemFaceExtButton {
  return {
    enableButton: button.enableButton,
    iconUrl: button.iconUrl,
    iconScheme: button.iconScheme,
    maxLineLength: button.maxLineLength,
  };
}

function toSystemFaceGroup(group: AcidifySystemFaceGroup): SystemFaceGroup {
  return {
    groupName: group.groupName,
    emojis: group.emojis.map(toFaceDetail),
    extButton: group.extButton ? toSystemFaceExtButton(group.extButton) : null,
    startTime: Number(group.startTime),
    endTime: Number(group.endTime),
    groupType: systemFaceGroupTypes[group.groupType.name],
  };
}

function toSystemFacePanel(panel: AcidifySystemFacePanel): SystemFacePanel {
  return {
    category: systemFacePanelCategories[panel.category.name],
    groups: panel.groups.map(toSystemFaceGroup),
    baseUrl: panel.baseUrl,
    advUrl: panel.advUrl,
  };
}

export function toSystemFaceCatalog(catalog: AcidifySystemFaceCatalog): SystemFaceCatalog {
  return {
    normalPanel: toSystemFacePanel(catalog.normalPanel),
    superPanel: toSystemFacePanel(catalog.superPanel),
    redHeartPanel: toSystemFacePanel(catalog.redHeartPanel),
  };
}

export function toFaceDetailResult(result: AcidifySystemFaceDetailResult): FaceDetailResult {
  return {
    detail: result.face ? toFaceDetail(result.face) : null,
    needRefreshPanel: result.needRefreshPanel,
  };
}

const marketFaceTabTypes = {
  NORMAL: 'normal',
  MAGIC: 'magic',
  SMALL: 'small',
  H5_MAGIC: 'h5-magic',
  OFFICIAL: 'official',
  UNKNOWN: 'unknown',
} satisfies Record<AcidifyMarketFaceTabType['name'], MarketFaceTabType>;

export function toMarketFacePackage(pkg: AcidifyMarketFacePackage): MarketFacePackage {
  return {
    emojiPackageId: pkg.emojiPackageId,
    name: pkg.name,
    expireTime: Number(pkg.expireTime),
    flags: pkg.flags,
    wordingId: pkg.wordingId,
    tabType: marketFaceTabTypes[pkg.tabType.name],
    isHide: pkg.isHide,
    coverUrl: marketFacePackageCoverUrl(pkg.emojiPackageId),
  };
}

export function toMarketFace(face: AcidifyMarketFace): MarketFace {
  return {
    emojiPackageId: face.emojiPackageId,
    emojiId: face.emojiId,
    name: face.name,
    key: face.key,
    width: face.width,
    height: face.height,
    isApng: face.isApng,
    url: normalizeRemoteImageUrl(face.url),
  };
}
