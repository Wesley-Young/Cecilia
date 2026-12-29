import {
  bundledExtensionDefaults,
  bundledExtensionIds,
  essentialExtensionManifests,
  findBundledManifest,
} from '@acidify/cecilia-core/model/extension';
import { githubPreviewMainPlugin } from '@acidify/cecilia-github-preview/main';
import { qmPreviewMainPlugin } from '@acidify/cecilia-qm-preview/main';

import type { BundledMainExtensionDefinition } from '#main/plugins/extensions/types.ts';
import { mailMainExtension } from './mail/index.ts';
import { quickLoginMainExtension } from './quick-login/index.ts';

/** Pure renderer-side bundled extensions registered in main so enablement & config stay centrally persisted. */
const plusOneMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.plusOne),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.plusOne],
};

const slashFaceMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.slashFace),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.slashFace],
};

const customFaceSuggestMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.customFaceSuggest),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.customFaceSuggest],
};

const githubPreviewMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.githubPreview),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.githubPreview],
  ...githubPreviewMainPlugin,
};

const autoPanguMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.autoPangu),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.autoPangu],
};

const imageSummaryMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.imageSummary),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.imageSummary],
};

const windowTitleMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.windowTitle),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.windowTitle],
};

const qmPreviewMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.qmPreview),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.qmPreview],
  ...qmPreviewMainPlugin,
};

const qrScanMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.qrScan),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.qrScan],
};

const messagePbMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.messagePb),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.messagePb],
};

/** Essential renderer-side extensions exposed in main state so the Plugins page has one authoritative registry. */
const essentialMainExtensions: readonly BundledMainExtensionDefinition[] = essentialExtensionManifests.map(
  (manifest) => ({
    manifest,
  }),
);

export const bundledMainExtensions: readonly BundledMainExtensionDefinition[] = [
  plusOneMainExtension,
  slashFaceMainExtension,
  customFaceSuggestMainExtension,
  githubPreviewMainExtension,
  autoPanguMainExtension,
  imageSummaryMainExtension,
  windowTitleMainExtension,
  qmPreviewMainExtension,
  qrScanMainExtension,
  mailMainExtension,
  quickLoginMainExtension,
  messagePbMainExtension,
  ...essentialMainExtensions,
];
