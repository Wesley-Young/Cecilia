import type { Peer } from './peer.ts';

/** Normalized QQ Collection item kind corresponding to protocol `CollectionType`. */
export type CollectionKind =
  | 'unknown'
  | 'text'
  | 'link'
  | 'gallery'
  | 'audio'
  | 'video'
  | 'file'
  | 'location'
  | 'rich_media';

export const collectionKinds = ['text', 'rich_media', 'gallery', 'link', 'file', 'video', 'audio', 'location'] as const;

export type CollectionOrder = 'desc' | 'asc';

export const collectionKindToRawType = {
  unknown: 0,
  text: 1,
  link: 2,
  gallery: 3,
  audio: 4,
  video: 5,
  file: 6,
  location: 7,
  rich_media: 8,
} satisfies Record<CollectionKind, number>;

export function collectionRawTypeToKind(rawType: number): CollectionKind {
  switch (rawType) {
    case 1:
      return 'text';
    case 2:
      return 'link';
    case 3:
      return 'gallery';
    case 4:
      return 'audio';
    case 5:
      return 'video';
    case 6:
      return 'file';
    case 7:
      return 'location';
    case 8:
      return 'rich_media';
    default:
      return 'unknown';
  }
}

export interface CollectionAuthor {
  type: number;
  numId: number;
  strId: string;
  groupId: number;
  groupName: string;
  uid: string;
}

export interface CollectionPicInfo {
  uri: string;
  md5: string;
  sha1: string;
  name: string;
  note: string;
  width: number;
  height: number;
  size: number;
  type: number;
  owner: CollectionAuthor | null;
  picId: string;
}

export interface CollectionFileInfo {
  src: number;
  uid: number;
  bid: number;
  fid: string;
  name: string;
  size: number;
  md5: string;
  sha1: string;
  category: number;
  ntUid: string;
}

export interface CollectionTextSummary {
  brief: string;
  hasEmoji: boolean;
}

export interface CollectionLinkSummary {
  url: string;
  title: string;
  publisher: string;
  brief: string;
  picList: CollectionPicInfo[];
  type: number;
  resourceUrl: string;
}

export interface CollectionGallerySummary {
  picList: CollectionPicInfo[];
  notes: string;
}

export interface CollectionAudioSummary {
  duration: number;
  stt: string;
  note: string;
}

export interface CollectionVideoSummary {
  title: string;
  duration: number;
  format: number;
  category: number;
  previewType: number;
  previewPicInfo: CollectionPicInfo | null;
  storeType: number;
  storeFileInfo: CollectionFileInfo | null;
}

export interface CollectionFileSummary {
  fileInfo: CollectionFileInfo | null;
  srcFileInfo: CollectionFileInfo | null;
}

export interface CollectionLocationSummary {
  name: string;
  latitude: number;
  longitude: number;
  altitude: number;
  address: string;
  note: string;
}

export interface CollectionRichMediaSummary {
  title: string;
  subTitle: string;
  brief: string;
  picList: CollectionPicInfo[];
  contentType: number;
  originalUri: string;
  publisher: string;
  richMediaVersion: number;
}

export interface CollectionSummary {
  text: CollectionTextSummary | null;
  link: CollectionLinkSummary | null;
  gallery: CollectionGallerySummary | null;
  audio: CollectionAudioSummary | null;
  video: CollectionVideoSummary | null;
  file: CollectionFileSummary | null;
  location: CollectionLocationSummary | null;
  richMedia: CollectionRichMediaSummary | null;
}

export interface CollectionItem {
  cid: string;
  type: CollectionKind;
  rawType: number;
  status: number;
  author: CollectionAuthor;
  bid: number;
  category: number;
  /** Epoch milliseconds. */
  createTime: number;
  /** Epoch milliseconds. */
  collectTime: number;
  /** Epoch milliseconds. */
  modifyTime: number;
  /** Stringified 64-bit sequence number. */
  sequence: string;
  bizKey: string;
  bizDataList: string[];
  summary: CollectionSummary | null;
  shareUrl: string;
  customGroupId: number;
  securityBeat: boolean;
  qzoneUgcKey: string;
}

export interface CollectionRichMediaStyle {
  style1: string;
  style2: string;
  style3: string;
  style4: string;
}

export interface CollectionParagraph {
  text: string;
  style: CollectionRichMediaStyle | null;
}

export interface CollectionAnchor {
  text: string;
  url: string;
}

export interface CollectionRichMediaItem {
  type: number;
  paragraph: CollectionParagraph | null;
  anchor: CollectionAnchor | null;
  picInfo: CollectionPicInfo | null;
}

export interface CollectionRichMediaSection {
  items: CollectionRichMediaItem[];
}

export interface CollectionRichMediaContent {
  sections: CollectionRichMediaSection[];
  rawData: string;
  bizDataList: string[];
  picList: CollectionPicInfo[];
  fileList: CollectionFileInfo[];
}

export interface CollectionTextContent {
  data: string;
  hasEmoji: boolean;
}

export interface CollectionAudioContent {
  /** Base64-encoded audio payload when present. */
  dataBase64: string;
}

export interface CollectionContent {
  text: CollectionTextContent | null;
  audio: CollectionAudioContent | null;
  richMedia: CollectionRichMediaContent | null;
}

export interface CollectionFullItem {
  item: CollectionItem | null;
  content: CollectionContent | null;
}

export interface CollectionPage {
  items: CollectionItem[];
  totalCount: number;
  hasMore: boolean;
  /** Epoch milliseconds cursor for fetching the next page. */
  nextStartTime: number | null;
}

export interface CollectionCustomGroup {
  groupId: number;
  name: string;
  createTime: number;
  modifyTime: number;
  totalCount: number;
}

export interface CollectionCustomGroupList {
  groups: CollectionCustomGroup[];
  modifyGroupTime: number;
  modifyGroupIdTime: number;
}

export interface CollectionGroupMapping {
  cid: string;
  groupId: number;
  modifyTime: number;
}

export interface CollectionGroupMappingPage {
  items: CollectionGroupMapping[];
  nextTime: number;
  hasMore: boolean;
}

export interface CollectionUserInfo {
  totalSpace: number;
  usedSpace: number;
}

export interface CollectionFileDownloadInfo {
  url: string;
  cookie: string;
  cookieName: string;
  cookieValue: string;
  downloadHost: string;
  downloadPort: number;
  isHttps: boolean;
}

export interface CollectionCreateResult {
  cid: string;
  modifyTime: number;
  shareUrl: string;
}

export interface CollectionDeleteResult {
  results: number[];
}

export interface CollectionEditResult {
  modifyTime: number;
}

export interface CollectionStatus {
  available: boolean;
  selfUin: number | null;
  mode: 'live' | 'mock';
}

export interface CollectionListOptions {
  /** Epoch milliseconds cursor (`undefined` starts from the beginning in `order`). */
  startTime?: number | undefined;
  count?: number | undefined;
  order?: CollectionOrder | undefined;
  /** Filter by collection kind (`undefined` fetches all types). */
  type?: CollectionKind | undefined;
  category?: number | undefined;
}

/** Maximum byte size for a single direct RPC media upload (stays under the 64 MiB HTTP/2 CBOR frame cap). */
export const maxCollectionRpcMediaBytes = 50 * 1024 * 1024;
/** Maximum byte size when collecting a chat file attachment directly inside the account process. */
export const maxCollectionFileBytes = 100 * 1024 * 1024;
/** Maximum number of embedded attachments in a single rich-media collection create/edit call. */
export const maxCollectionEmbeddedUploads = 20;
/** Maximum number of chat messages collected in one batch. */
export const maxCollectMessages = 100;

/** Binary media attachment uploaded into a standalone media collection or embedded in a rich-media note. */
export type CollectionMediaUpload =
  | {
      type: 'image';
      data: Uint8Array;
      width: number;
      height: number;
      fileName?: string | undefined;
      note?: string | undefined;
    }
  | {
      type: 'file';
      data: Uint8Array;
      fileName: string;
    }
  | {
      type: 'video';
      data: Uint8Array;
      fileName: string;
      /** Video duration in seconds. */
      duration: number;
      cover?: Uint8Array | undefined;
      coverWidth?: number | undefined;
      coverHeight?: number | undefined;
      format?: number | undefined;
      title?: string | undefined;
    }
  | {
      type: 'audio';
      data: Uint8Array;
      /** Audio duration in milliseconds. */
      duration: number;
      fileName?: string | undefined;
      note?: string | undefined;
      stt?: string | undefined;
    };

/** Embedded attachments accepted by rich-media collections (`createTextItem` / `editItem`). */
export type CollectionEmbeddedMediaUpload = Extract<CollectionMediaUpload, { type: 'image' | 'file' }>;

export interface CreateTextCollectionInput {
  text: string;
  title?: string | undefined;
  customGroupId?: number | undefined;
  needShareUrl?: boolean | undefined;
  mediaUploads?: readonly CollectionEmbeddedMediaUpload[] | undefined;
}

export interface CreateMediaCollectionInput {
  media: CollectionMediaUpload;
  customGroupId?: number | undefined;
}

export interface UpdateTextCollectionInput {
  cid: string;
  title?: string | undefined;
  text: string;
  customGroupId?: number | undefined;
  /** Existing picture identifiers (`picId || uri`) to keep; when omitted, all existing pictures are kept. */
  keepPicIds?: readonly string[] | undefined;
  /** Existing file IDs (`fid`) to keep; when omitted, all existing files are kept. */
  keepFileIds?: readonly string[] | undefined;
  /** New images or files to upload and append to this rich-media collection. */
  mediaUploads?: readonly CollectionEmbeddedMediaUpload[] | undefined;
}

export interface CollectMessagesInput {
  peer: Peer;
  messageIds: readonly number[];
  /** Optional partial plain-text selection from a single message. */
  selectedText?: string | undefined;
  /** Display name of the conversation, used in the title when collecting multiple messages. */
  conversationName?: string | undefined;
  customGroupId?: number | undefined;
}

export type CollectImageInput =
  | {
      type: 'image';
      fileId: string;
      width?: number | undefined;
      height?: number | undefined;
      fileName?: string | undefined;
      note?: string | undefined;
      customGroupId?: number | undefined;
    }
  | {
      type: 'market-face';
      emojiId: string;
      note?: string | undefined;
      customGroupId?: number | undefined;
    };

function escapeCollectionHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\r\n/g, '<br/>')
    .replace(/\n/g, '<br/>');
}

function escapeCollectionHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCollectionPicUriForHtml(uri: string): string {
  if (!uri) return '';
  if (uri.startsWith('data:')) return uri;
  if (uri.endsWith('/0')) return uri;
  return uri.endsWith('/') ? `${uri}0` : `${uri}/0`;
}

function wrapCollectionSections(fragments: readonly string[]): string {
  if (fragments.length === 0) return '';
  return fragments
    .map((fragment, index) =>
      index === fragments.length - 1
        ? `<div class="section last">${fragment}</div>`
        : `<div class="section">${fragment}</div>`,
    )
    .join('');
}

/** Escapes plain text into QQ Collection rich-media section HTML matching acidify's createTextItem format. */
export function buildCollectionRawHtml(text: string): string {
  return wrapCollectionSections([escapeCollectionHtmlText(text)]);
}

/** Rebuilds QQ Collection rich-media HTML from plain text plus existing kept pictures and files. */
export function buildCollectionRichMediaHtml(
  text: string,
  pics: readonly CollectionPicInfo[] = [],
  files: readonly CollectionFileInfo[] = [],
): string {
  const fragments: string[] = [];
  if (text.length > 0) fragments.push(escapeCollectionHtmlText(text));
  for (const pic of pics) {
    const src = escapeCollectionHtmlAttr(formatCollectionPicUriForHtml(pic.uri));
    fragments.push(`<img src="${src}" style="max-width:100%" />`);
  }
  for (const file of files) {
    const fid = escapeCollectionHtmlAttr(file.fid);
    const name = escapeCollectionHtmlAttr(file.name);
    const md5 = escapeCollectionHtmlAttr(file.md5.toLowerCase());
    const sha1 = escapeCollectionHtmlAttr(file.sha1.toLowerCase());
    fragments.push(
      `<object fid="${fid}" name="${name}" customtype="file" class='file-wrapper' src="${file.src}" uid="${file.uid}" bid="${file.bid}" size="${file.size}" md5="${md5}" sha1="${sha1}" category="${file.category}" path="" duration='0' type="QQ/GFCtrlWrapper"><span>${name}</span></object>`,
    );
  }
  return wrapCollectionSections(fragments);
}

/** Extracts readable plain text from QQ Collection raw HTML (e.g. `<div class="section">...<br/>...</div>`). */
export function stripCollectionRawHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  return rawHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|li|section|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extracts the editable plain text body of a collection item from its full content and summary. */
export function extractCollectionPlainText(item: CollectionItem, content?: CollectionContent | null): string {
  if (content?.text?.data) return content.text.data;
  if (content?.richMedia) {
    const sectionText = content.richMedia.sections
      .map((section) =>
        section.items
          .map((entry) => entry.paragraph?.text ?? entry.anchor?.text ?? '')
          .filter(Boolean)
          .join(''),
      )
      .filter(Boolean)
      .join('\n');
    if (sectionText) return sectionText;
    const stripped = stripCollectionRawHtml(content.richMedia.rawData);
    if (stripped) return stripped;
  }
  const summary = item.summary;
  if (!summary) return '';
  if (summary.text?.brief) return summary.text.brief;
  if (summary.richMedia?.brief) return summary.richMedia.brief;
  if (summary.link) return [summary.link.title, summary.link.brief, summary.link.url].filter(Boolean).join('\n');
  if (summary.gallery?.notes) return summary.gallery.notes;
  if (summary.audio) return summary.audio.stt || summary.audio.note;
  if (summary.video?.title) return summary.video.title;
  if (summary.file?.fileInfo?.name) return summary.file.fileInfo.name;
  if (summary.location)
    return [summary.location.name, summary.location.address, summary.location.note].filter(Boolean).join('\n');
  return '';
}

/** Primary display title of a collection item, falling back to a concise type label when untitled. */
export function collectionItemTitle(item: CollectionItem): string {
  const summary = item.summary;
  if (summary?.richMedia?.title.trim()) return summary.richMedia.title.trim();
  if (summary?.link?.title.trim()) return summary.link.title.trim();
  if (summary?.file?.fileInfo?.name.trim()) return summary.file.fileInfo.name.trim();
  if (summary?.file?.srcFileInfo?.name.trim()) return summary.file.srcFileInfo.name.trim();
  if (summary?.video?.title.trim()) return summary.video.title.trim();
  if (summary?.location?.name.trim()) return summary.location.name.trim();
  if (summary?.text?.brief.trim()) {
    const firstLine = summary.text.brief.trim().split(/\r?\n/, 1)[0] ?? '';
    return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
  }
  if (summary?.richMedia?.brief.trim()) {
    const firstLine = summary.richMedia.brief.trim().split(/\r?\n/, 1)[0] ?? '';
    return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
  }
  if (summary?.gallery?.notes.trim()) return summary.gallery.notes.trim();
  if (summary?.gallery && summary.gallery.picList.length > 0) {
    return `${summary.gallery.picList.length} 张图片`;
  }
  if (summary?.audio) {
    return summary.audio.stt.trim() || summary.audio.note.trim() || '语音收藏';
  }
  return '收藏条目';
}

/** Returns whether an item's text/title can be edited via `updateText`. */
export function isEditableCollection(item: CollectionItem): boolean {
  return item.type === 'text' || item.type === 'rich_media';
}

/** Formats epoch milliseconds (or seconds if small) into Unix seconds for Cecilia's time formatters. */
export function collectionTimeSeconds(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > 10_000_000_000 ? Math.floor(value / 1000) : Math.floor(value);
}
