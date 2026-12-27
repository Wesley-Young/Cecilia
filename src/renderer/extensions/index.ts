import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { autoPanguRendererExtension } from './auto-pangu';
import { chatSearchEssentialExtension } from './chat-search';
import { collectionsRendererExtension } from './collections';
import { composerCustomFaceEssentialExtension } from './composer-custom-face';
import { composerFaceEssentialExtension } from './composer-face';
import { composerFileEssentialExtension } from './composer-file';
import { composerSuperFaceEssentialExtension } from './composer-super-face';
import { customFaceSuggestRendererExtension } from './custom-face-suggest';
import { fileMessagesEssentialExtension } from './file-messages';
import { forwardMessagesEssentialExtension } from './forward-messages';
import { githubPreviewRendererExtension } from './github-preview';
import { groupAlbumsEssentialExtension } from './group-albums';
import { groupAnnouncementsEssentialExtension } from './group-announcements';
import { groupEssenceEssentialExtension } from './group-essence';
import { groupFilesEssentialExtension } from './group-files';
import { groupMembersEssentialExtension } from './group-members';
import { imageSummaryRendererExtension } from './image-summary';
import { lightAppEssentialExtension } from './light-app';
import { markdownEssentialExtension } from './markdown';
import { mediaMessagesEssentialExtension } from './media-messages';
import { messagePbRendererExtension } from './message-pb';
import { noticesEssentialExtension } from './notices';
import { plusOneRendererExtension } from './plus-one';
import { qmPreviewRendererExtension } from './qm-preview';
import { quickLoginRendererExtension } from './quick-login';
import { qzoneRendererExtension } from './qzone';
import { reactionsEssentialExtension } from './reactions';
import { slashFaceRendererExtension } from './slash-face';
import { windowTitleRendererExtension } from './window-title';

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
  plusOneRendererExtension,
  slashFaceRendererExtension,
  customFaceSuggestRendererExtension,
  githubPreviewRendererExtension,
  autoPanguRendererExtension,
  imageSummaryRendererExtension,
  windowTitleRendererExtension,
  qmPreviewRendererExtension,
  quickLoginRendererExtension,
  messagePbRendererExtension,
];
