import { AppError } from '#core/errors.ts';
import { synthesizeMockWebm } from '#core/mock/media.ts';
import {
  type QzoneComment,
  type QzoneCommentPage,
  type QzoneCommentRef,
  type QzoneFeed,
  type QzoneFeedDetail,
  type QzoneFeedPage,
  type QzoneFeedRef,
  type QzoneFeedTarget,
  type QzoneReplyPage,
  qzoneSpaceUrl,
} from '#core/model/qzone.ts';
import { parseInlineNodes } from './inline.ts';

let cachedMockVideoDataUrl: string | undefined;

function getMockVideoDataUrl(): string {
  if (!cachedMockVideoDataUrl) {
    const webm = synthesizeMockWebm(false, 13);
    cachedMockVideoDataUrl = `data:video/webm;base64,${Buffer.from(webm.buffer, webm.byteOffset, webm.byteLength).toString('base64')}`;
  }
  return cachedMockVideoDataUrl;
}

function svgCardDataUrl(title: string, subtitle: string, from: string, to: string, width = 960, height = 640): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    '<defs>',
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/></linearGradient>`,
    '</defs>',
    `<rect width="100%" height="100%" fill="url(#g)"/>`,
    `<circle cx="${Math.round(width * 0.82)}" cy="${Math.round(height * 0.22)}" r="${Math.round(height * 0.24)}" fill="rgba(255,255,255,0.14)"/>`,
    `<circle cx="${Math.round(width * 0.16)}" cy="${Math.round(height * 0.82)}" r="${Math.round(height * 0.18)}" fill="rgba(255,255,255,0.1)"/>`,
    `<text x="64" y="${Math.round(height * 0.52)}" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="48" font-weight="600">${esc(title)}</text>`,
    `<text x="64" y="${Math.round(height * 0.63)}" fill="rgba(255,255,255,0.84)" font-family="system-ui,-apple-system,sans-serif" font-size="26">${esc(subtitle)}</text>`,
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function mockFeedRef(tid: string): QzoneFeedRef {
  return {
    feedId: tid,
    ugcId: tid,
    ufKey: `mock_uf_${tid}`,
    rawUnionId: null,
    cellFeedTransfer: null,
  };
}

interface MockReplySpec {
  id: string;
  authorUin: number;
  authorUid?: string | undefined;
  authorName: string;
  replyToUin?: number | undefined;
  replyToName?: string | undefined;
  time: number;
  text: string;
}

interface MockCommentSpec {
  id: string;
  authorUin: number;
  authorName: string;
  time: number;
  text: string;
  replies?: MockReplySpec[];
}

function toMockReply(spec: MockReplySpec): QzoneComment {
  return {
    id: spec.id,
    authorUin: spec.authorUin,
    ...(spec.authorUid ? { authorUid: spec.authorUid } : {}),
    authorName: spec.authorName,
    ...(spec.replyToUin != null ? { replyToUin: spec.replyToUin } : {}),
    ...(spec.replyToName ? { replyToName: spec.replyToName } : {}),
    time: spec.time,
    content: parseInlineNodes(spec.text),
    replies: [],
    replyCount: 0,
  };
}

function toMockComment(spec: MockCommentSpec, previewReplyLimit: number): QzoneComment {
  const allReplies = (spec.replies ?? []).map(toMockReply);
  return {
    id: spec.id,
    authorUin: spec.authorUin,
    authorName: spec.authorName,
    time: spec.time,
    content: parseInlineNodes(spec.text),
    replies: allReplies.slice(0, previewReplyLimit),
    replyCount: allReplies.length,
    ref: {
      id: spec.id,
      author: {
        uin: spec.authorUin,
        uid: `u_mock_${spec.authorUin}`,
        name: spec.authorName,
      },
      time: spec.time,
      clientKey: `mock_ck_${spec.id}`,
    },
  };
}

interface MockFeedDataset {
  timeline: QzoneFeed;
  detail: QzoneFeed;
  allComments: MockCommentSpec[];
}

const mockAnchorSeconds = Math.floor(Date.now() / 1000);

function buildMockDataset(): MockFeedDataset[] {
  const now = mockAnchorSeconds;
  const hour = 3600;
  const day = 86_400;
  const photo1 = svgCardDataUrl('晚霞与电车', '2026 · 胶片试拍 #01', '#f97316', '#7c3aed');
  const photo2 = svgCardDataUrl('雨后的路口', '35mm · f/2.0', '#0ea5e9', '#312e81');
  const photo3 = svgCardDataUrl('咖啡馆窗边', '手冲耶加雪菲', '#d97706', '#78350f');
  const photo4 = svgCardDataUrl('夜色天桥', 'ISO 1600', '#334155', '#0f172a');
  const photo5 = svgCardDataUrl('站台霓虹', '胶片补录 #05', '#ec4899', '#4f46e5');
  const photo6 = svgCardDataUrl('凌晨便利店', '胶片补录 #06', '#06b6d4', '#1e3a8a');
  const photo7 = svgCardDataUrl('Cecilia Qzone', '原生浏览视图预览', '#6366f1', '#ec4899');
  const videoCover = svgCardDataUrl('街机厅手元录像', '0:13 · 点击播放视频', '#10b981', '#0f766e');

  const feed1Comments: MockCommentSpec[] = [
    {
      id: 'mc-1',
      authorUin: 10003,
      authorName: 'Hazelita',
      time: now - 16 * 60,
      text: '第一张电车的紫橙过渡太绝了！',
      replies: [
        {
          id: 'mr-1-1',
          authorUin: 10006,
          authorName: 'しゃま',
          replyToUin: 10003,
          replyToName: 'Hazelita',
          time: now - 15 * 60,
          text: '太阳刚好落下去那一分钟抢拍到的，测光拉低了一档',
        },
        {
          id: 'mr-1-2',
          authorUin: 10003,
          authorName: 'Hazelita',
          replyToUin: 10006,
          replyToName: 'しゃま',
          time: now - 14 * 60,
          text: '用的是哪一卷胶片模拟呀？色温好干净',
        },
        {
          id: 'mr-1-3',
          authorUin: 10006,
          authorName: 'しゃま',
          replyToUin: 10003,
          replyToName: 'Hazelita',
          time: now - 13 * 60,
          text: 'Classic Negative 稍微加了一点暖偏移，高光减一档',
        },
        {
          id: 'mr-1-4',
          authorUin: 10008,
          authorName: 'シフォン',
          replyToUin: 10006,
          replyToName: 'しゃま',
          time: now - 11 * 60,
          text: '抄作业了，周末我也试一下这套配方',
        },
        {
          id: 'mr-1-5',
          authorUin: 30001,
          authorName: '',
          replyToUin: 10006,
          replyToName: 'しゃま',
          time: now - 9 * 60,
          text: '路过求同款滤镜参数，晚霞色彩太通透了',
        },
        {
          id: 'mr-1-6',
          authorUin: 0,
          authorUid: 'u_mock_30002',
          authorName: '',
          replyToUin: 10006,
          replyToName: 'しゃま',
          time: now - 7 * 60,
          text: '记下来周末也去天桥试试这个机位',
        },
      ],
    },
    {
      id: 'mc-2',
      authorUin: 10001,
      authorName: '劳伦斯',
      time: now - 12 * 60,
      text: '咖啡馆那张的构图也很舒服，窗边光影层次正好。',
      replies: [
        {
          id: 'mr-2-1',
          authorUin: 10006,
          authorName: 'しゃま',
          replyToUin: 10001,
          replyToName: '劳伦斯',
          time: now - 10 * 60,
          text: '那家店下午四点左右的斜射光最好看',
        },
      ],
    },
    {
      id: 'mc-3',
      authorUin: 10004,
      authorName: 'Ras',
      time: now - 10 * 60,
      text: '夜色天桥那张颗粒感很有味道，高感完全不脏。',
    },
    {
      id: 'mc-4',
      authorUin: 10007,
      authorName: '乙姬',
      time: now - 8 * 60,
      text: '最后两张便利店和站台的色调好日系！',
    },
    {
      id: 'mc-5',
      authorUin: 10008,
      authorName: 'シフォン',
      time: now - 6 * 60,
      text: '这条动态在详情页里终于能一次把六张图和全部评论都翻完了。',
    },
    {
      id: 'mc-6',
      authorUin: 10000,
      authorName: 'Cecilia',
      time: now - 4 * 60,
      text: '下次扫街记得叫上我，顺便带台小相机练手！',
    },
  ];

  const feed1Base: Omit<QzoneFeed, 'content' | 'media' | 'comments'> = {
    id: '10006_mock_01',
    tid: 'mock_01',
    appid: 311,
    author: { uin: 10006, name: 'しゃま' },
    time: now - 18 * 60,
    device: 'Fujifilm X100VI',
    likeCount: 7,
    liked: true,
    likePreview: [
      { uin: 10000, name: 'Cecilia' },
      { uin: 10001, name: '劳伦斯' },
      { uin: 10003, name: 'Hazelita' },
      { uin: 10008, name: 'シフォン' },
      { uin: 10002, name: 'Abel' },
      { uin: 10004, name: 'Ras' },
      { uin: 10007, name: '乙姬' },
    ],
    commentCount: feed1Comments.length,
    webUrl: qzoneSpaceUrl(10006, 'mock_01'),
    ref: mockFeedRef('mock_01'),
  };

  const feed2Comments: MockCommentSpec[] = [
    {
      id: 'mc-2-1',
      authorUin: 10004,
      authorName: 'Ras',
      time: now - 90 * 60,
      text: '终于不用重启续命了，好耶',
      replies: [
        {
          id: 'mr-2-1-1',
          authorUin: 10001,
          authorName: '劳伦斯',
          replyToUin: 10004,
          replyToName: 'Ras',
          time: now - 82 * 60,
          text: '顺手把图片解码缓存上限也重新测了一遍，长挂一周稳稳的',
        },
      ],
    },
  ];

  const feed2: QzoneFeed = {
    id: '10001_mock_02',
    tid: 'mock_02',
    appid: 311,
    author: { uin: 10001, name: '劳伦斯' },
    time: now - 2 * hour,
    device: 'Cecilia Desktop',
    content: parseInlineNodes(
      '把连接池和缓存修干净之后内存直接掉了一半，顺便整理了一份排查笔记：https://github.com/Wesley-Young/Cecilia',
    ),
    media: [{ type: 'image', url: photo7, thumbUrl: photo7, width: 960, height: 640 }],
    likeCount: 9,
    liked: false,
    likePreview: [
      { uin: 10004, name: 'Ras' },
      { uin: 10008, name: 'シフォン' },
    ],
    commentCount: feed2Comments.length,
    comments: feed2Comments.map((c) => toMockComment(c, 2)),
    webUrl: qzoneSpaceUrl(10001, 'mock_02'),
    ref: mockFeedRef('mock_02'),
  };

  const feed3: QzoneFeed = {
    id: '10007_mock_03',
    tid: 'mock_03',
    appid: 311,
    author: { uin: 10007, name: '乙姬' },
    time: now - 5 * hour,
    content: parseInlineNodes('今天终于收了这首 13+，手抖着录完了最后一段。'),
    media: [
      {
        type: 'video',
        coverUrl: videoCover,
        url: getMockVideoDataUrl(),
        duration: 13,
        width: 960,
        height: 640,
      },
    ],
    likeCount: 21,
    liked: false,
    likePreview: [
      { uin: 10006, name: 'しゃま' },
      { uin: 10004, name: 'Ras' },
    ],
    commentCount: 0,
    comments: [],
    webUrl: qzoneSpaceUrl(10007, 'mock_03'),
    ref: mockFeedRef('mock_03'),
  };

  const feed4: QzoneFeed = {
    id: '10008_mock_04',
    tid: 'mock_04',
    appid: 311,
    author: { uin: 10008, name: 'シフォン' },
    time: now - 9 * hour,
    content: parseInlineNodes('转发留存，这套深浅色对比度规范写得很清晰。'),
    media: [],
    quote: {
      authorUin: 10000,
      authorName: 'Cecilia',
      time: now - day - 3 * hour,
      content: parseInlineNodes('浅底高亮统一用语义 soft token，避免高饱和主题色在浅色背景下对比度不足。'),
      media: [],
      ref: mockFeedRef('mock_05'),
    },
    likeCount: 6,
    liked: true,
    likePreview: [{ uin: 10000, name: 'Cecilia' }],
    commentCount: 0,
    comments: [],
    webUrl: qzoneSpaceUrl(10008, 'mock_04'),
    ref: mockFeedRef('mock_04'),
  };

  const feed5Comments: MockCommentSpec[] = [
    {
      id: 'mc-5-1',
      authorUin: 10008,
      authorName: 'シフォン',
      time: now - day - 2 * hour,
      text: '最小窗口下的卡片边距我也顺便验一下！',
    },
  ];

  const feed5: QzoneFeed = {
    id: '10000_mock_05',
    tid: 'mock_05',
    appid: 311,
    author: { uin: 10000, name: 'Cecilia' },
    time: now - day - 3 * hour,
    device: 'macOS',
    content: parseInlineNodes('试着把 QQ 空间动态流接进原生视图里，滚动、看图、切好友空间都很顺手。'),
    media: [],
    likeCount: 12,
    liked: false,
    likePreview: [
      { uin: 10001, name: '劳伦斯' },
      { uin: 10003, name: 'Hazelita' },
    ],
    commentCount: feed5Comments.length,
    comments: feed5Comments.map((c) => toMockComment(c, 2)),
    webUrl: qzoneSpaceUrl(10000, 'mock_05'),
    ref: mockFeedRef('mock_05'),
  };

  const feed6: QzoneFeed = {
    id: '10003_mock_06',
    tid: 'mock_06',
    appid: 202,
    author: { uin: 10003, name: 'Hazelita' },
    time: now - 2 * day,
    content: [],
    media: [],
    likeCount: 3,
    liked: false,
    likePreview: [],
    commentCount: 0,
    comments: [],
    webUrl: qzoneSpaceUrl(10003),
    unsupportedSummary: '分享了一张歌单卡片（暂不支持在内置视图中直接播放）',
    ref: mockFeedRef('mock_06'),
  };

  return [
    {
      timeline: {
        ...feed1Base,
        content: parseInlineNodes(
          '周末扫街冲出来的一卷胶片，色调意外很讨喜 #胶片日记# @{uin:10003,nick:Hazelita} 下次一起去拍夜景！',
        ),
        media: [
          { type: 'image', url: photo1, thumbUrl: photo1, width: 960, height: 640 },
          { type: 'image', url: photo2, thumbUrl: photo2, width: 960, height: 640 },
          { type: 'image', url: photo3, thumbUrl: photo3, width: 960, height: 640 },
          { type: 'image', url: photo4, thumbUrl: photo4, width: 960, height: 640 },
        ],
        comments: feed1Comments.slice(0, 2).map((c) => toMockComment(c, 2)),
      },
      detail: {
        ...feed1Base,
        content: parseInlineNodes(
          '周末扫街冲出来的一卷胶片，色调意外很讨喜 #胶片日记# @{uin:10003,nick:Hazelita} 下次一起去拍夜景！\n\n从电车站一路走到海边天桥，赶在蓝调时刻结束前拍完了最后几张。详情页顺便把后两张站台和便利店的补录也放进来了。',
        ),
        media: [
          { type: 'image', url: photo1, thumbUrl: photo1, width: 960, height: 640 },
          { type: 'image', url: photo2, thumbUrl: photo2, width: 960, height: 640 },
          { type: 'image', url: photo3, thumbUrl: photo3, width: 960, height: 640 },
          { type: 'image', url: photo4, thumbUrl: photo4, width: 960, height: 640 },
          { type: 'image', url: photo5, thumbUrl: photo5, width: 960, height: 640 },
          { type: 'image', url: photo6, thumbUrl: photo6, width: 960, height: 640 },
        ],
        comments: feed1Comments.slice(0, commentPageSize).map((c) => toMockComment(c, 3)),
      },
      allComments: feed1Comments,
    },
    { timeline: feed2, detail: feed2, allComments: feed2Comments },
    { timeline: feed3, detail: feed3, allComments: [] },
    { timeline: feed4, detail: feed4, allComments: [] },
    { timeline: feed5, detail: feed5, allComments: feed5Comments },
    { timeline: feed6, detail: feed6, allComments: [] },
  ];
}

const feedPageSize = 4;
const commentPageSize = 4;
const replyPageSize = 3;

function findMockFeed(dataset: readonly MockFeedDataset[], ref: QzoneFeedRef): MockFeedDataset | undefined {
  const keys = [ref.feedId, ref.ugcId, ref.ufKey].filter(Boolean);
  return dataset.find((entry) => {
    const targetRef = entry.detail.ref;
    if (!targetRef) return false;
    return keys.some((key) => key === targetRef.feedId || key === targetRef.ugcId || key === targetRef.ufKey);
  });
}

function parseOffset(attachInfo?: string): number {
  const offset = Number(attachInfo ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new AppError('bad_request', '分页参数无效');
  return offset;
}

/** Serves deterministic mock Qzone pages for `pnpm dev:mock` UI verification. */
export function getMockQzonePage(target: QzoneFeedTarget, cursor?: string): QzoneFeedPage {
  // Simulate a permission-restricted friend space (Abel / 10002) for error-state UX verification.
  if (target === 10002) {
    throw new AppError('precondition_failed', '对方空间设置了访问权限，无法查看');
  }
  const all = buildMockDataset().map((entry) => entry.timeline);
  const filtered =
    typeof target === 'number'
      ? all.filter((item) => item.author.uin === target)
      : target === 'recommended'
        ? all.filter((item) => item.author.uin !== 10000).sort((a, b) => b.likeCount - a.likeCount)
        : all;
  const start = parseOffset(cursor);
  const items = filtered.slice(start, start + feedPageSize);
  const hasMore = start + items.length < filtered.length;
  return {
    items,
    nextCursor: hasMore ? { attachInfo: String(start + items.length), refreshId: null } : null,
  };
}

/** Serves deterministic mock full feed details for `pnpm dev:mock`. */
export function getMockQzoneFeedDetail(feed: QzoneFeedRef, attachInfo?: string): QzoneFeedDetail {
  const entry = findMockFeed(buildMockDataset(), feed);
  if (!entry) return { feed: null, nextAttachInfo: null };
  const start = parseOffset(attachInfo);
  const slice = entry.allComments.slice(start, start + commentPageSize).map((c) => toMockComment(c, 3));
  const hasMore = start + slice.length < entry.allComments.length;
  return {
    feed: {
      ...entry.detail,
      commentCount: entry.allComments.length,
      comments: slice,
    },
    nextAttachInfo: hasMore ? String(start + slice.length) : null,
  };
}

/** Serves paginated mock comments for a feed in `pnpm dev:mock`. */
export function getMockQzoneComments(feed: QzoneFeedRef, attachInfo?: string): QzoneCommentPage {
  const entry = findMockFeed(buildMockDataset(), feed);
  if (!entry) return { totalCount: 0, comments: [], nextAttachInfo: null };
  const start = parseOffset(attachInfo);
  const comments = entry.allComments.slice(start, start + commentPageSize).map((c) => toMockComment(c, 2));
  const hasMore = start + comments.length < entry.allComments.length;
  return {
    totalCount: entry.allComments.length,
    comments,
    nextAttachInfo: hasMore ? String(start + comments.length) : null,
  };
}

/** Serves paginated mock replies for a single comment in `pnpm dev:mock`. */
export function getMockQzoneReplies(feed: QzoneFeedRef, comment: QzoneCommentRef, attachInfo?: string): QzoneReplyPage {
  const entry = findMockFeed(buildMockDataset(), feed);
  const targetComment = entry?.allComments.find((item) => item.id === comment.id);
  const allReplies = (targetComment?.replies ?? []).map(toMockReply);
  const start = parseOffset(attachInfo);
  const replies = allReplies.slice(start, start + replyPageSize);
  const hasMore = start + replies.length < allReplies.length;
  return {
    totalCount: allReplies.length,
    replies,
    nextAttachInfo: hasMore ? String(start + replies.length) : null,
  };
}
