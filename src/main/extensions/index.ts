import { builtinExtensionDefaults, builtinExtensionIds, findBuiltinManifest } from '#core/model/extension.ts';
import type { MainExtensionDefinition } from '#main/plugins/extensions/types.ts';
import { githubPreviewMainExtension } from './github-preview/index.ts';
import { qmPreviewMainExtension } from './qm-preview/index.ts';

/** Pure renderer-side built-in extensions registered in main so enablement & config stay centrally persisted. */
const autoPanguMainExtension: MainExtensionDefinition = {
  manifest: findBuiltinManifest(builtinExtensionIds.autoPangu),
  defaultConfig: builtinExtensionDefaults[builtinExtensionIds.autoPangu],
};

const imageSummaryMainExtension: MainExtensionDefinition = {
  manifest: findBuiltinManifest(builtinExtensionIds.imageSummary),
  defaultConfig: builtinExtensionDefaults[builtinExtensionIds.imageSummary],
};

export const builtinMainExtensions: readonly MainExtensionDefinition[] = [
  githubPreviewMainExtension,
  autoPanguMainExtension,
  imageSummaryMainExtension,
  qmPreviewMainExtension,
];
