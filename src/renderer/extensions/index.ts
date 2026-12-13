import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { autoPanguRendererExtension } from './auto-pangu';
import { composerCustomFaceCoreExtension } from './composer-custom-face';
import { composerFaceCoreExtension } from './composer-face';
import { composerFileCoreExtension } from './composer-file';
import { composerSuperFaceCoreExtension } from './composer-super-face';
import { githubPreviewRendererExtension } from './github-preview';
import { groupAnnouncementsCoreExtension } from './group-announcements';
import { groupEssenceCoreExtension } from './group-essence';
import { groupFilesCoreExtension } from './group-files';
import { groupMembersCoreExtension } from './group-members';
import { imageSummaryRendererExtension } from './image-summary';
import { qmPreviewRendererExtension } from './qm-preview';

/** Always-on core built-in extensions running on the standard RendererExtensionContext API. */
export const coreRendererExtensions: readonly RendererExtensionDefinition[] = [
  groupMembersCoreExtension,
  groupAnnouncementsCoreExtension,
  groupEssenceCoreExtension,
  groupFilesCoreExtension,
  composerFileCoreExtension,
  composerFaceCoreExtension,
  composerSuperFaceCoreExtension,
  composerCustomFaceCoreExtension,
];

/** User-toggleable built-in extensions synchronized with Main's ExtensionHostService. */
export const builtinRendererExtensions: readonly RendererExtensionDefinition[] = [
  githubPreviewRendererExtension,
  autoPanguRendererExtension,
  imageSummaryRendererExtension,
  qmPreviewRendererExtension,
];
