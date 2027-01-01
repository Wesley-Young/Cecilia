/** Inline rich-text token inside a Qzone feed body, quoted post, or comment. */
export type QzoneInlineNode =
  | { type: 'text'; text: string }
  | { type: 'face'; code: string; label?: string | undefined; url?: string | undefined }
  | { type: 'mention'; uin: number; name: string }
  | { type: 'link'; url: string; label: string }
  | { type: 'topic'; label: string };

/** Image or video attachment inside a Qzone feed or quoted post. */
export type QzoneMediaItem =
  | {
      type: 'image';
      url: string;
      thumbUrl: string;
      width?: number | undefined;
      height?: number | undefined;
    }
  | {
      type: 'video';
      coverUrl: string;
      url?: string | undefined;
      /** Video duration in seconds. */
      duration?: number | undefined;
      width?: number | undefined;
      height?: number | undefined;
    };

/** Opaque protocol reference identifying a Qzone feed for detail, comment, and reply lookups. */
export interface QzoneFeedRef {
  feedId: string;
  ugcId: string;
  ufKey: string;
  rawUnionId: string | null;
  cellFeedTransfer: string | null;
}

/** Opaque protocol reference identifying a top-level comment for fetching its replies. */
export interface QzoneCommentRef {
  id: string;
  author?: {
    uin: number;
    uid: string;
    name: string;
  };
  time?: number | undefined;
  clientKey?: string | undefined;
}

/** Comment or nested reply attached to a Qzone feed. */
export interface QzoneComment {
  id: string;
  authorUin: number;
  authorUid?: string | undefined;
  authorName: string;
  replyToUin?: number | undefined;
  replyToUid?: string | undefined;
  replyToName?: string | undefined;
  time: number;
  content: QzoneInlineNode[];
  /** Preview replies nested beneath a top-level comment (empty for replies themselves). */
  replies: QzoneComment[];
  /** Total number of replies under this comment (`>= replies.length`; `0` for replies). */
  replyCount: number;
  /** Protocol reference needed to load replies for this comment (present on top-level comments). */
  ref?: QzoneCommentRef | undefined;
}

/** Original feed embedded when a post is a repost/forward. */
export interface QzoneQuotedFeed {
  authorUin: number;
  authorUid?: string | undefined;
  authorName: string;
  time?: number | undefined;
  content: QzoneInlineNode[];
  media: QzoneMediaItem[];
  ref?: QzoneFeedRef | undefined;
}

/** A normalized Qzone timeline entry. */
export interface QzoneFeed {
  /** Stable deduplication key within the timeline (e.g. `<uin>_<tid>`). */
  id: string;
  tid: string;
  appid: number;
  author: {
    uin: number;
    uid?: string | undefined;
    name: string;
  };
  /** Unix timestamp in seconds (0 when unavailable). */
  time: number;
  /** Optional device tail string (e.g. `iPhone`). */
  device?: string | undefined;
  content: QzoneInlineNode[];
  media: QzoneMediaItem[];
  quote?: QzoneQuotedFeed | undefined;
  likeCount: number;
  liked: boolean;
  likePreview: { uin: number; uid?: string | undefined; name: string }[];
  commentCount: number;
  comments: QzoneComment[];
  /** Direct web URL for opening this feed or space in the system browser. */
  webUrl: string;
  /** Fallback description shown when a complex or unrecognized Qzone card cannot be fully rendered natively. */
  unsupportedSummary?: string | undefined;
  /** Protocol reference used to load the full feed detail, comments, and replies. */
  ref?: QzoneFeedRef | undefined;
}

/** A numeric target selects the corresponding user's space. */
export type QzoneFeedTarget = 'friends' | 'recommended' | number;

export interface QzoneFeedCursor {
  attachInfo: string;
  refreshId: string | null;
}

/** One page of Qzone feeds returned by `QzoneService`. */
export interface QzoneFeedPage {
  items: QzoneFeed[];
  nextCursor: QzoneFeedCursor | null;
}

/** Complete feed payload returned by `getQzoneFeedDetail`, plus the cursor for additional comments. */
export interface QzoneFeedDetail {
  feed: QzoneFeed | null;
  nextAttachInfo: string | null;
}

/** One page of top-level comments returned by `getQzoneComments`. */
export interface QzoneCommentPage {
  totalCount: number;
  comments: QzoneComment[];
  nextAttachInfo: string | null;
}

/** One page of replies under a single comment returned by `getQzoneReplies`. */
export interface QzoneReplyPage {
  totalCount: number;
  replies: QzoneComment[];
  nextAttachInfo: string | null;
}

const invisibleNicknameChars = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u3164\u115F\u1160\u2800]/g;

/** Returns a trimmed nickname, or `''` when the raw string is empty or consists only of whitespace/invisible fillers. */
export function normalizeQzoneNickname(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(invisibleNicknameChars, '').trim() ? trimmed : '';
}

/** Returns true when `ref` carries at least one protocol identifier usable with Qzone detail/comment APIs. */
export function hasQzoneFeedRef(ref?: QzoneFeedRef | null): ref is QzoneFeedRef {
  return Boolean(ref && (ref.rawUnionId || ref.feedId || ref.ugcId || ref.ufKey));
}

/** Availability snapshot for the Qzone module in the active account session. */
export interface QzoneStatus {
  available: boolean;
  selfUin: number | null;
  mode: 'live' | 'mock';
}

/** Standard Qzone web URL for a user's space homepage or a specific shuoshuo post. */
export function qzoneSpaceUrl(uin: number, tid?: string): string {
  return tid ? `https://user.qzone.qq.com/${uin}/mood/${encodeURIComponent(tid)}` : `https://user.qzone.qq.com/${uin}`;
}

/** Human-readable Chinese label for well-known Qzone `appid` values, or undefined for standard shuoshuo. */
export function qzoneAppLabel(appid: number): string | undefined {
  switch (appid) {
    case 4:
      return '相册';
    case 2:
      return '日志';
    case 334:
      return '留言板';
    default:
      return undefined;
  }
}
