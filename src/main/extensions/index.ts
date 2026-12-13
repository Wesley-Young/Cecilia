import {
  bundledExtensionDefaults,
  bundledExtensionIds,
  essentialExtensionManifests,
  findBundledManifest,
} from '#core/model/extension.ts';
import type { MainExtensionDefinition } from '#main/plugins/extensions/types.ts';
import { githubPreviewMainExtension } from './github-preview/index.ts';
import { qmPreviewMainExtension } from './qm-preview/index.ts';

/** Pure renderer-side bundled extensions registered in main so enablement & config stay centrally persisted. */
const autoPanguMainExtension: MainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.autoPangu),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.autoPangu],
};

const imageSummaryMainExtension: MainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.imageSummary),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.imageSummary],
};

/** Essential renderer-side extensions exposed in main state so the Plugins page has one authoritative registry. */
const essentialMainExtensions: readonly MainExtensionDefinition[] = essentialExtensionManifests.map((manifest) => ({
  manifest,
}));

export const bundledMainExtensions: readonly MainExtensionDefinition[] = [
  githubPreviewMainExtension,
  autoPanguMainExtension,
  imageSummaryMainExtension,
  qmPreviewMainExtension,
  ...essentialMainExtensions,
];
