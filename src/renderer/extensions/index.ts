import { autoPanguRendererPlugin } from '@acidify/cecilia-auto-pangu/renderer';
import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';
import { customFaceSuggestRendererPlugin } from '@acidify/cecilia-custom-face-suggest/renderer';
import { githubPreviewRendererPlugin } from '@acidify/cecilia-github-preview/renderer';
import { imageSummaryRendererPlugin } from '@acidify/cecilia-image-summary/renderer';
import { messagePbRendererPlugin } from '@acidify/cecilia-message-pb/renderer';
import { plusOneRendererPlugin } from '@acidify/cecilia-plus-one/renderer';
import { qmPreviewRendererPlugin } from '@acidify/cecilia-qm-preview/renderer';
import { qrScanRendererPlugin } from '@acidify/cecilia-qr-scan/renderer';
import { quickLoginRendererPlugin } from '@acidify/cecilia-quick-login/renderer';
import { slashFaceRendererPlugin } from '@acidify/cecilia-slash-face/renderer';
import { windowTitleRendererPlugin } from '@acidify/cecilia-window-title/renderer';

import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { chatSearchEssentialExtension } from './chat-search';
import { collectionsEssentialExtension } from './collections';
import { composerCustomFaceEssentialExtension } from './composer-custom-face';
import { composerFaceEssentialExtension } from './composer-face';
import { composerFileEssentialExtension } from './composer-file';
import { composerSuperFaceEssentialExtension } from './composer-super-face';
import { composerVoiceEssentialExtension } from './composer-voice';
import { fileMessagesEssentialExtension } from './file-messages';
import { forwardMessagesEssentialExtension } from './forward-messages';
import { groupAlbumsEssentialExtension } from './group-albums';
import { groupAnnouncementsEssentialExtension } from './group-announcements';
import { groupEssenceEssentialExtension } from './group-essence';
import { groupFilesEssentialExtension } from './group-files';
import { groupMembersEssentialExtension } from './group-members';
import { lightAppEssentialExtension } from './light-app';
import { markdownEssentialExtension } from './markdown';
import { mediaMessagesEssentialExtension } from './media-messages';
import { noticesEssentialExtension } from './notices';
import { qzoneEssentialExtension } from './qzone';
import { reactionsEssentialExtension } from './reactions';

/** Always-on essential extensions running on the standard RendererExtensionContext API. */
export const essentialRendererExtensions: readonly RendererExtensionDefinition[] = [
  chatSearchEssentialExtension,
  groupMembersEssentialExtension,
  groupAnnouncementsEssentialExtension,
  groupEssenceEssentialExtension,
  groupFilesEssentialExtension,
  groupAlbumsEssentialExtension,
  composerFileEssentialExtension,
  composerVoiceEssentialExtension,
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
  qzoneEssentialExtension,
  collectionsEssentialExtension,
];

/** User-toggleable bundled extensions synchronized with Main's ExtensionHostService. */
export const bundledRendererExtensions: readonly RendererExtensionDefinition[] = [
  { id: bundledExtensionIds.plusOne, ...plusOneRendererPlugin },
  { id: bundledExtensionIds.slashFace, ...slashFaceRendererPlugin },
  { id: bundledExtensionIds.customFaceSuggest, ...customFaceSuggestRendererPlugin },
  { id: bundledExtensionIds.githubPreview, ...githubPreviewRendererPlugin },
  { id: bundledExtensionIds.autoPangu, ...autoPanguRendererPlugin },
  { id: bundledExtensionIds.imageSummary, ...imageSummaryRendererPlugin },
  { id: bundledExtensionIds.windowTitle, ...windowTitleRendererPlugin },
  { id: bundledExtensionIds.qmPreview, ...qmPreviewRendererPlugin },
  { id: bundledExtensionIds.qrScan, ...qrScanRendererPlugin },
  { id: bundledExtensionIds.quickLogin, ...quickLoginRendererPlugin },
  { id: bundledExtensionIds.messagePb, ...messagePbRendererPlugin },
];
