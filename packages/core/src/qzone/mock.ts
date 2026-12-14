import { AppError } from '#core/errors.ts';
import { type QzoneFeed, type QzoneFeedPage, qzoneSpaceUrl } from '#core/model/qzone.ts';
import { decodeCursor, encodeCursor, parseInlineNodes } from './parser.ts';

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

function buildMockFeeds(now: number): QzoneFeed[] {
  const hour = 3600;
  const day = 86_400;
  const photo1 = svgCardDataUrl('晚霞与电车', '2026 · 胶片试拍 #01', '#f97316', '#7c3aed');
  const photo2 = svgCardDataUrl('雨后的路口', '35mm · f/2.0', '#0ea5e9', '#312e81');
  const photo3 = svgCardDataUrl('咖啡馆窗边', '手冲耶加雪菲', '#d97706', '#78350f');
  const photo4 = svgCardDataUrl('夜色天桥', 'ISO 1600', '#334155', '#0f172a');
  const photo5 = svgCardDataUrl('Cecilia Qzone', '原生浏览视图预览', '#6366f1', '#ec4899');
  const videoCover = svgCardDataUrl('街机厅手元录像', '01:42 · 点击浏览器查看原视频', '#10b981', '#0f766e');

  return [
    {
      id: '10006_mock_01',
      tid: 'mock_01',
      appid: 311,
      author: { uin: 10006, name: 'しゃま' },
      time: now - 18 * 60,
      device: 'Fujifilm X100VI',
      content: parseInlineNodes(
        '周末扫街冲出来的一卷胶片，色调意外很讨喜 #胶片日记# @{uin:10003,nick:Hazelita} 下次一起去拍夜景！',
      ),
      media: [
        { type: 'image', url: photo1, thumbUrl: photo1, width: 960, height: 640 },
        { type: 'image', url: photo2, thumbUrl: photo2, width: 960, height: 640 },
        { type: 'image', url: photo3, thumbUrl: photo3, width: 960, height: 640 },
        { type: 'image', url: photo4, thumbUrl: photo4, width: 960, height: 640 },
      ],
      likeCount: 14,
      liked: true,
      likePreview: [
        { uin: 10000, name: 'Cecilia' },
        { uin: 10001, name: '劳伦斯' },
        { uin: 10003, name: 'Hazelita' },
        { uin: 10008, name: 'シフォン' },
      ],
      commentCount: 3,
      comments: [
        {
          id: 'mc-1',
          authorUin: 10003,
          authorName: 'Hazelita',
          time: now - 12 * 60,
          content: parseInlineNodes('第一张电车的紫橙过渡太绝了！'),
        },
        {
          id: 'mc-2',
          authorUin: 10006,
          authorName: 'しゃま',
          replyToUin: 10003,
          replyToName: 'Hazelita',
          time: now - 8 * 60,
          content: parseInlineNodes('太阳刚好落下去那一分钟抢拍到的'),
        },
        {
          id: 'mc-3',
          authorUin: 10001,
          authorName: '劳伦斯',
          time: now - 5 * 60,
          content: parseInlineNodes('咖啡馆那张的构图也很舒服。'),
        },
      ],
      interaction: {
        unikey: qzoneSpaceUrl(10006, 'mock_01'),
        curkey: qzoneSpaceUrl(10006, 'mock_01'),
        topicId: '10006_mock_01__1',
        appid: 311,
        abstime: now - 18 * 60,
      },
      webUrl: qzoneSpaceUrl(10006, 'mock_01'),
    },
    {
      id: '10001_mock_02',
      tid: 'mock_02',
      appid: 311,
      author: { uin: 10001, name: '劳伦斯' },
      time: now - 2 * hour,
      device: 'Cecilia Desktop',
      content: parseInlineNodes(
        '把连接池和缓存修干净之后内存直接掉了一半，顺便整理了一份排查笔记：https://github.com/Wesley-Young/Cecilia',
      ),
      media: [{ type: 'image', url: photo5, thumbUrl: photo5, width: 960, height: 640 }],
      likeCount: 9,
      liked: false,
      likePreview: [
        { uin: 10004, name: 'Ras' },
        { uin: 10008, name: 'シフォン' },
      ],
      commentCount: 1,
      comments: [
        {
          id: 'mc-4',
          authorUin: 10004,
          authorName: 'Ras',
          time: now - 90 * 60,
          content: parseInlineNodes('终于不用重启续命了，好耶'),
        },
      ],
      interaction: {
        unikey: qzoneSpaceUrl(10001, 'mock_02'),
        curkey: qzoneSpaceUrl(10001, 'mock_02'),
        topicId: '10001_mock_02__1',
        appid: 311,
        abstime: now - 2 * hour,
      },
      webUrl: qzoneSpaceUrl(10001, 'mock_02'),
    },
    {
      id: '10007_mock_03',
      tid: 'mock_03',
      appid: 311,
      author: { uin: 10007, name: '乙姬' },
      time: now - 5 * hour,
      content: parseInlineNodes('今天终于收了这首 13+，手抖着录完了最后一段。'),
      media: [{ type: 'video', coverUrl: videoCover, duration: 102 }],
      likeCount: 21,
      liked: false,
      likePreview: [
        { uin: 10006, name: 'しゃま' },
        { uin: 10004, name: 'Ras' },
      ],
      commentCount: 0,
      comments: [],
      webUrl: qzoneSpaceUrl(10007, 'mock_03'),
    },
    {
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
        content: parseInlineNodes('浅底高亮统一用语义 soft token，避免高饱和主题色在浅色背景下对比度不足。'),
        media: [],
      },
      likeCount: 6,
      liked: true,
      likePreview: [{ uin: 10000, name: 'Cecilia' }],
      commentCount: 0,
      comments: [],
      webUrl: qzoneSpaceUrl(10008, 'mock_04'),
    },
    {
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
      commentCount: 1,
      comments: [
        {
          id: 'mc-5',
          authorUin: 10008,
          authorName: 'シフォン',
          time: now - day - 2 * hour,
          content: parseInlineNodes('最小窗口下的卡片边距我也顺便验一下！'),
        },
      ],
      webUrl: qzoneSpaceUrl(10000, 'mock_05'),
    },
    {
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
    },
  ];
}

const pageSize = 4;

/** Serves deterministic mock Qzone pages for `pnpm dev:mock` UI verification. */
export function getMockQzonePage(options: { targetUin?: number; cursor?: string }): QzoneFeedPage {
  // Simulate a permission-restricted friend space (Abel / 10002) for error-state UX verification.
  if (options.targetUin === 10002) {
    throw new AppError('precondition_failed', '对方空间设置了访问权限，无法查看');
  }
  const now = Math.floor(Date.now() / 1000);
  const all = buildMockFeeds(now);
  const filtered = options.targetUin !== undefined ? all.filter((item) => item.author.uin === options.targetUin) : all;
  const decoded = decodeCursor(options.cursor);
  const page = decoded?.k === 'mock' ? decoded.p : 0;
  const start = page * pageSize;
  const items = filtered.slice(start, start + pageSize);
  const hasMore = start + items.length < filtered.length;
  return {
    items,
    nextCursor: hasMore ? encodeCursor({ k: 'mock', p: page + 1 }) : null,
    hasMore,
    source: 'mock',
  };
}
