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
      duration?: number | undefined;
    };

/** Comment or nested reply attached to a Qzone feed. */
export interface QzoneComment {
  id: string;
  authorUin: number;
  authorName: string;
  replyToUin?: number | undefined;
  replyToName?: string | undefined;
  time: number;
  content: QzoneInlineNode[];
}

/** Original feed embedded when a post is a repost/forward. */
export interface QzoneQuotedFeed {
  authorUin: number;
  authorName: string;
  content: QzoneInlineNode[];
  media: QzoneMediaItem[];
}

/** A normalized Qzone timeline entry. */
export interface QzoneFeed {
  /** Stable deduplication key within the timeline (e.g. `<uin>_<tid>`). */
  id: string;
  tid: string;
  appid: number;
  author: {
    uin: number;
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
  likePreview: { uin: number; name: string }[];
  commentCount: number;
  comments: QzoneComment[];
  /** Direct web URL for opening this feed or space in the system browser. */
  webUrl: string;
  /** Fallback description shown when a complex or unrecognized Qzone card cannot be fully rendered natively. */
  unsupportedSummary?: string | undefined;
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
