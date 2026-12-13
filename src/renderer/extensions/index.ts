import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { autoPanguRendererExtension } from './auto-pangu';
import { githubPreviewRendererExtension } from './github-preview';
import { imageSummaryRendererExtension } from './image-summary';
import { qmPreviewRendererExtension } from './qm-preview';

export const builtinRendererExtensions: readonly RendererExtensionDefinition[] = [
  githubPreviewRendererExtension,
  autoPanguRendererExtension,
  imageSummaryRendererExtension,
  qmPreviewRendererExtension,
];
