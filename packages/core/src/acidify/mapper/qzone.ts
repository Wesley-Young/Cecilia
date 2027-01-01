import type {
  QzoneComment as AcidifyQzoneComment,
  QzoneCommentPage as AcidifyQzoneCommentPage,
  QzoneFeed as AcidifyQzoneFeed,
  QzoneFeedDetail as AcidifyQzoneFeedDetail,
  QzoneFeedRef as AcidifyQzoneFeedRef,
  QzoneReplyPage as AcidifyQzoneReplyPage,
  QzoneCommentRefInput,
  QzoneContentPart,
  QzoneFeedMedia,
  QzoneFeedRefInput,
  QzoneUser,
} from '@acidify/core';

import {
  hasQzoneFeedRef,
  normalizeQzoneNickname,
  type QzoneComment,
  type QzoneCommentPage,
  type QzoneCommentRef,
  type QzoneFeed,
  type QzoneFeedDetail,
  type QzoneFeedRef,
  type QzoneInlineNode,
  type QzoneMediaItem,
  type QzoneReplyPage,
  qzoneSpaceUrl,
} from '#core/model/qzone.ts';
import { parseInlineNodes } from '#core/qzone/inline.ts';
import { normalizeRemoteImageUrl } from './common.ts';

import { createHash } from 'node:crypto';

export interface QzoneIdentityHooks {
  resolveUin?: ((uid: string) => number | undefined) | undefined;
  recordIdentity?: ((uin: number, uid: string) => void) | undefined;
}

function qzoneUser(user: QzoneUser, identities?: QzoneIdentityHooks) {
  const uid = user.uid.trim();
  let uin = Number(user.uin);
  if (uin > 0 && uid) {
    identities?.recordIdentity?.(uin, uid);
  } else if (uin <= 0 && uid) {
    uin = identities?.resolveUin?.(uid) ?? 0;
  }
  const name = normalizeQzoneNickname(user.nickname);
  return { uin, ...(uid ? { uid } : {}), name };
}

function qzoneContent(parts: QzoneContentPart[]): QzoneInlineNode[] {
  return parts.flatMap<QzoneInlineNode>((part) => {
    const name = part.name || part.content;
    if (part.uin > 0n && name) {
      return [{ type: 'mention', uin: Number(part.uin), name: name.replace(/^@/, '') }];
    }
    const url = normalizeRemoteImageUrl(part.url);
    if (url) return [{ type: 'link', url, label: part.content || name || url }];
    return parseInlineNodes(part.content || name);
  });
}

/** Converts Qzone `StVideo.duration` (milliseconds) to whole seconds for display and player metadata. */
function qzoneVideoDurationSeconds(raw: bigint): number | undefined {
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.max(1, Math.round(ms / 1000));
}

function qzoneMedia(items: QzoneFeedMedia[]): QzoneMediaItem[] {
  return items.flatMap<QzoneMediaItem>((item) => {
    const images = item.images
      .map((image) => ({ url: normalizeRemoteImageUrl(image.url), width: image.width, height: image.height }))
      .filter((image) => image.url)
      .sort((a, b) => a.width * a.height - b.width * b.height);
    const full = images.at(-1);
    if (!full) return [];
    if (item.isVideo) {
      const duration = qzoneVideoDurationSeconds(item.duration);
      return [
        {
          type: 'video',
          coverUrl: full.url,
          url: normalizeRemoteImageUrl(item.videoUrl),
          ...(duration !== undefined ? { duration } : {}),
          ...(full.width > 0 ? { width: full.width } : {}),
          ...(full.height > 0 ? { height: full.height } : {}),
        },
      ];
    }
    const thumb = images.find((image) => image.width >= 320) ?? full;
    return [{ type: 'image', ...full, thumbUrl: thumb.url }];
  });
}

function toQzoneFeedRef(ref: AcidifyQzoneFeedRef): QzoneFeedRef | undefined {
  const mapped: QzoneFeedRef = {
    feedId: ref.feedId,
    ugcId: ref.ugcId,
    ufKey: ref.ufKey,
    rawUnionId: ref.rawUnionId ?? null,
    cellFeedTransfer: ref.cellFeedTransfer ?? null,
  };
  return hasQzoneFeedRef(mapped) ? mapped : undefined;
}

export function fromQzoneFeedRef(ref: QzoneFeedRef): QzoneFeedRefInput {
  return {
    feedId: ref.feedId || null,
    ugcId: ref.ugcId || null,
    ufKey: ref.ufKey || null,
    rawUnionId: ref.rawUnionId,
    cellFeedTransfer: ref.cellFeedTransfer,
  };
}

export function fromQzoneCommentRef(ref: QzoneCommentRef): QzoneCommentRefInput {
  return {
    id: ref.id,
    author: ref.author
      ? {
          uin: BigInt(ref.author.uin),
          uid: ref.author.uid,
          nickname: ref.author.name,
        }
      : null,
    time: ref.time != null ? BigInt(ref.time) : null,
    clientKey: ref.clientKey ?? null,
  };
}

function toQzoneComment(
  comment: AcidifyQzoneComment,
  index: number,
  isReply = false,
  identities?: QzoneIdentityHooks,
): QzoneComment {
  const author = qzoneUser(comment.author, identities);
  const time = Number(comment.time);
  const replyTo = comment.replyTo ? qzoneUser(comment.replyTo, identities) : undefined;
  const replyToUin = replyTo && replyTo.uin > 0 ? replyTo.uin : undefined;
  const replyToUid = replyTo?.uid;
  const replyToName = replyTo ? replyTo.name : undefined;
  const replies = isReply ? [] : comment.replies.map((reply, i) => toQzoneComment(reply, i, true, identities));
  const replyCount = isReply ? 0 : Math.max(comment.replyCount, replies.length);
  const ref: QzoneCommentRef | undefined =
    !isReply && comment.id
      ? {
          id: comment.id,
          author: {
            uin: author.uin,
            uid: comment.author.uid,
            name: comment.author.nickname,
          },
          ...(time > 0 ? { time } : {}),
          ...(comment.clientKey ? { clientKey: comment.clientKey } : {}),
        }
      : undefined;
  return {
    id: comment.id || `${isReply ? 'reply' : 'comment'}:${index}:${time}:${author.uin}`,
    authorUin: author.uin,
    ...(author.uid ? { authorUid: author.uid } : {}),
    authorName: author.name,
    ...(replyToUin != null ? { replyToUin } : {}),
    ...(replyToUid ? { replyToUid } : {}),
    ...(replyToName !== undefined ? { replyToName } : {}),
    time,
    content: qzoneContent(comment.content),
    replies,
    replyCount,
    ...(ref ? { ref } : {}),
  };
}

function qzoneBody(feed: AcidifyQzoneFeed, identities?: QzoneIdentityHooks) {
  const { uin: authorUin, uid: authorUid, name: authorName } = qzoneUser(feed.author, identities);
  const time = Number(feed.time);
  const ref = toQzoneFeedRef(feed.ref);
  return {
    authorUin,
    ...(authorUid ? { authorUid } : {}),
    authorName,
    ...(time > 0 ? { time } : {}),
    content: qzoneContent(feed.summary.length ? feed.summary : feed.title),
    media: qzoneMedia(feed.media),
    ...(ref ? { ref } : {}),
  };
}

export function toQzoneFeed(feed: AcidifyQzoneFeed, identities?: QzoneIdentityHooks): QzoneFeed {
  const { authorUin: uin, authorUid: uid, authorName: name, content, media, ref } = qzoneBody(feed, identities);
  const quote = feed.origin ? qzoneBody(feed.origin, identities) : undefined;
  const tid = feed.ugcId || feed.feedId;
  const time = Number(feed.time);
  const key =
    feed.feedId ||
    feed.ufKey ||
    tid ||
    createHash('sha256')
      .update(JSON.stringify([time, content, media, quote]))
      .digest('hex');
  const comments = feed.comments.map((comment, index) => toQzoneComment(comment, index, false, identities));
  return {
    id: `${uin}_${key}`,
    tid,
    appid: feed.appId,
    author: { uin, ...(uid ? { uid } : {}), name },
    time,
    content,
    media,
    quote,
    liked: feed.liked,
    likeCount: feed.likeCount,
    likePreview: feed.likes.map((user) => qzoneUser(user, identities)),
    commentCount: feed.commentCount,
    comments,
    webUrl: uin ? qzoneSpaceUrl(uin, feed.appId === 311 ? tid : undefined) : 'https://user.qzone.qq.com/',
    unsupportedSummary: !content.length && !media.length && !quote ? '请在浏览器中查看这条动态' : undefined,
    ...(ref ? { ref } : {}),
  };
}

export function toQzoneFeedDetail(detail: AcidifyQzoneFeedDetail, identities?: QzoneIdentityHooks): QzoneFeedDetail {
  return {
    feed: detail.feed ? toQzoneFeed(detail.feed, identities) : null,
    nextAttachInfo: detail.nextAttachInfo ?? null,
  };
}

export function toQzoneCommentPage(page: AcidifyQzoneCommentPage, identities?: QzoneIdentityHooks): QzoneCommentPage {
  const comments = page.comments.map((comment, index) => toQzoneComment(comment, index, false, identities));
  return {
    totalCount: Math.max(page.totalCount, comments.length),
    comments,
    nextAttachInfo: page.nextAttachInfo ?? null,
  };
}

export function toQzoneReplyPage(page: AcidifyQzoneReplyPage, identities?: QzoneIdentityHooks): QzoneReplyPage {
  const replies = page.replies.map((reply, index) => toQzoneComment(reply, index, true, identities));
  return {
    totalCount: Math.max(page.totalCount, replies.length),
    replies,
    nextAttachInfo: page.nextAttachInfo ?? null,
  };
}
