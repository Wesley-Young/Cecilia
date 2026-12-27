import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';

import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { autoPanguRendererPlugin } from './auto-pangu';
import { chatSearchEssentialExtension } from './chat-search';
import { collectionsRendererExtension } from './collections';
import { composerCustomFaceEssentialExtension } from './composer-custom-face';
import { composerFaceEssentialExtension } from './composer-face';
import { composerFileEssentialExtension } from './composer-file';
import { composerSuperFaceEssentialExtension } from './composer-super-face';
import { customFaceSuggestRendererPlugin } from './custom-face-suggest';
import { fileMessagesEssentialExtension } from './file-messages';
import { forwardMessagesEssentialExtension } from './forward-messages';
import { githubPreviewRendererPlugin } from './github-preview';
import { groupAlbumsEssentialExtension } from './group-albums';
import { groupAnnouncementsEssentialExtension } from './group-announcements';
import { groupEssenceEssentialExtension } from './group-essence';
import { groupFilesEssentialExtension } from './group-files';
import { groupMembersEssentialExtension } from './group-members';
import { imageSummaryRendererPlugin } from './image-summary';
import { lightAppEssentialExtension } from './light-app';
import { markdownEssentialExtension } from './markdown';
import { mediaMessagesEssentialExtension } from './media-messages';
import { messagePbRendererPlugin } from './message-pb';
import { noticesEssentialExtension } from './notices';
import { plusOneRendererPlugin } from './plus-one';
import { qmPreviewRendererPlugin } from './qm-preview';
import { quickLoginRendererPlugin } from './quick-login';
import { qzoneRendererExtension } from './qzone';
import { reactionsEssentialExtension } from './reactions';
import { slashFaceRendererPlugin } from './slash-face';
import { windowTitleRendererPlugin } from './window-title';

/** Always-on essential extensions running on the standard RendererExtensionContext API. */
export const essentialRendererExtensions: readonly RendererExtensionDefinition[] = [
  chatSearchEssentialExtension,
  groupMembersEssentialExtension,
  groupAnnouncementsEssentialExtension,
  groupEssenceEssentialExtension,
  groupFilesEssentialExtension,
  groupAlbumsEssentialExtension,
  composerFileEssentialExtension,
  composerFaceEssentialExtension,
  composerSuperFaceEssentialExtension,
  composerCustomFaceEssentialExtension,
  noticesEssentialExtension,
  lightAppEssentialExtension,
  markdownEssentialExtension,
  reactionsEssentialExtension,
  mediaMessagesEssentialExtension,
  forwardMessagesEssentialExtension,
  fileMessagesEssentialExtension,
];

/** User-toggleable bundled extensions synchronized with Main's ExtensionHostService. */
export const bundledRendererExtensions: readonly RendererExtensionDefinition[] = [
  qzoneRendererExtension,
  collectionsRendererExtension,
  { id: bundledExtensionIds.plusOne, ...plusOneRendererPlugin },
  { id: bundledExtensionIds.slashFace, ...slashFaceRendererPlugin },
  { id: bundledExtensionIds.customFaceSuggest, ...customFaceSuggestRendererPlugin },
  { id: bundledExtensionIds.githubPreview, ...githubPreviewRendererPlugin },
  { id: bundledExtensionIds.autoPangu, ...autoPanguRendererPlugin },
  { id: bundledExtensionIds.imageSummary, ...imageSummaryRendererPlugin },
  { id: bundledExtensionIds.windowTitle, ...windowTitleRendererPlugin },
  { id: bundledExtensionIds.qmPreview, ...qmPreviewRendererPlugin },
  { id: bundledExtensionIds.quickLogin, ...quickLoginRendererPlugin },
  { id: bundledExtensionIds.messagePb, ...messagePbRendererPlugin },
];
