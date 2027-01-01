import type {
  GroupAlbum,
  GroupAlbumBatch,
  GroupAlbumMedia,
  GroupAlbumMediaPage,
  GroupAlbumPage,
} from '#core/model/group-album.ts';
import { synthesizeMockWebm } from './media.ts';

const mockVideoDataUrls = new Map<number, string>();

function getMockAlbumVideoDataUrl(durationSec: number): string {
  const clamped = Math.max(2, Math.min(30, Math.round(durationSec)));
  let cached = mockVideoDataUrls.get(clamped);
  if (!cached) {
    const webm = synthesizeMockWebm(false, clamped);
    cached = `data:video/webm;base64,${Buffer.from(webm.buffer, webm.byteOffset, webm.byteLength).toString('base64')}`;
    mockVideoDataUrls.set(clamped, cached);
  }
  return cached;
}

function svgAlbumPhoto(title: string, subtitle: string, from: string, to: string, width = 1200, height = 900): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/></linearGradient></defs>`,
    '<rect width="100%" height="100%" fill="url(#g)"/>',
    `<circle cx="${Math.round(width * 0.78)}" cy="${Math.round(height * 0.24)}" r="${Math.round(height * 0.22)}" fill="rgba(255,255,255,0.14)"/>`,
    `<text x="64" y="${Math.round(height * 0.52)}" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="52" font-weight="600">${esc(title)}</text>`,
    `<text x="64" y="${Math.round(height * 0.62)}" fill="rgba(255,255,255,0.84)" font-family="system-ui,-apple-system,sans-serif" font-size="28">${esc(subtitle)}</text>`,
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function getMockGroupAlbums(group: number, attachInfo: string | undefined, now: number): GroupAlbumPage {
  const hour = 3600;
  const day = 86_400;

  const makeCover = (id: string, title: string, subtitle: string, from: string, to: string): GroupAlbumMedia => {
    const url = svgAlbumPhoto(title, subtitle, from, to);
    return {
      type: 'image',
      image: {
        name: `${id}.png`,
        sloc: id,
        lloc: id,
        urls: [{ spec: 'origin', url, width: 1200, height: 900 }],
        defaultUrl: { spec: 'current', url, width: 1200, height: 900 },
        isGif: false,
        hasRaw: true,
      },
      video: null,
      desc: '',
      lbs: null,
      uploader: '10001',
      uploadUser: { uin: 10001, nickname: '劳伦斯' },
      batchId: '1',
      uploadTime: now - 2 * hour,
      uploadOrder: 0,
      shootTime: now - 2 * hour,
      like: null,
      commentCount: 0,
      isLivePhoto: false,
      clientKey: id,
      fileSize: 420_000,
    };
  };

  if (group === 20001) {
    const allAlbums: GroupAlbum[] = [
      {
        albumId: 'album-releases',
        owner: String(group),
        name: '版本发布与桌面截图',
        desc: '每个里程碑版本的 UI 截图和设计定稿留档',
        createTime: now - 90 * day,
        modifyTime: now - 2 * hour,
        lastUploadTime: now - 2 * hour,
        uploadNumber: 8,
        cover: makeCover('cover-releases', 'Cecilia 桌面截图', 'Design & Releases', '#2563eb', '#1e40af'),
        creator: { uin: 10001, nickname: '劳伦斯' },
        topFlag: 1,
        allowShare: true,
        sortType: 0,
      },
      {
        albumId: 'album-meetup',
        owner: String(group),
        name: '线下聚会与活动合影',
        desc: '周末面基、咖啡馆 Hack Day 随手拍',
        createTime: now - 45 * day,
        modifyTime: now - 3 * day,
        lastUploadTime: now - 3 * day,
        uploadNumber: 3,
        cover: makeCover('cover-meetup', 'Weekend Hack Day', '杭州 · 西溪', '#f97316', '#c2410c'),
        creator: { uin: 10002, nickname: '赫萝' },
        topFlag: 0,
        allowShare: true,
        sortType: 0,
      },
      {
        albumId: 'album-memes',
        owner: String(group),
        name: '群友整活图库',
        desc: '',
        createTime: now - 20 * day,
        modifyTime: now - 9 * day,
        lastUploadTime: now - 9 * day,
        uploadNumber: 2,
        cover: makeCover('cover-memes', '整活现场', 'Memes & Clips', '#7c3aed', '#4c1d95'),
        creator: { uin: 10004, nickname: '拉兹' },
        topFlag: 0,
        allowShare: true,
        sortType: 0,
      },
      {
        albumId: 'album-empty',
        owner: String(group),
        name: '待整理素材',
        desc: '新建的空相册，用于测试空相册状态',
        createTime: now - 5 * day,
        modifyTime: now - 5 * day,
        lastUploadTime: 0,
        uploadNumber: 0,
        cover: null,
        creator: { uin: 10003, nickname: '诺拉' },
        topFlag: 0,
        allowShare: true,
        sortType: 0,
      },
    ];
    if (!attachInfo) {
      return { albums: allAlbums.slice(0, 3), nextAttachInfo: 'page-2' };
    }
    if (attachInfo === 'page-2') {
      return { albums: allAlbums.slice(3), nextAttachInfo: null };
    }
    return { albums: [], nextAttachInfo: null };
  }

  if (group === 20003) {
    return {
      albums: [
        {
          albumId: 'album-20003-main',
          owner: String(group),
          name: '日常随拍',
          desc: '群里的日常照片',
          createTime: now - 14 * day,
          modifyTime: now - day,
          lastUploadTime: now - day,
          uploadNumber: 2,
          cover: makeCover('cover-20003', '日常随拍', 'Daily Snapshots', '#0d9488', '#115e59'),
          creator: { uin: 10001, nickname: '劳伦斯' },
          topFlag: 0,
          allowShare: true,
          sortType: 0,
        },
      ],
      nextAttachInfo: null,
    };
  }

  return { albums: [], nextAttachInfo: null };
}

export function getMockGroupAlbumMedia(
  group: number,
  albumId: string,
  attachInfo: string | undefined,
  now: number,
): GroupAlbumMediaPage {
  const hour = 3600;
  const day = 86_400;

  const makeImageMedia = (opts: {
    id: string;
    title: string;
    subtitle: string;
    from: string;
    to: string;
    batchId: string;
    uin: number;
    nickname: string;
    time: number;
    order: number;
    desc?: string;
    width?: number;
    height?: number;
    isGif?: boolean;
    isLivePhoto?: boolean;
  }): GroupAlbumMedia => {
    const width = opts.width ?? 1200;
    const height = opts.height ?? 900;
    const url = svgAlbumPhoto(opts.title, opts.subtitle, opts.from, opts.to, width, height);
    return {
      type: 'image',
      image: {
        name: `${opts.id}.png`,
        sloc: opts.id,
        lloc: opts.id,
        urls: [{ spec: 'origin', url, width, height }],
        defaultUrl: { spec: 'current', url, width, height },
        isGif: opts.isGif ?? false,
        hasRaw: true,
      },
      video: null,
      desc: opts.desc ?? '',
      lbs: null,
      uploader: String(opts.uin),
      uploadUser: { uin: opts.uin, nickname: opts.nickname },
      batchId: opts.batchId,
      uploadTime: opts.time,
      uploadOrder: opts.order,
      shootTime: opts.time,
      like: { key: opts.id, count: opts.order + 2, liked: false },
      commentCount: opts.order % 3,
      isLivePhoto: opts.isLivePhoto ?? false,
      clientKey: opts.id,
      fileSize: 512_000,
    };
  };

  const makeVideoMedia = (opts: {
    id: string;
    title: string;
    subtitle: string;
    from: string;
    to: string;
    batchId: string;
    uin: number;
    nickname: string;
    time: number;
    order: number;
    duration: number;
    desc?: string;
  }): GroupAlbumMedia => {
    const coverUrl = svgAlbumPhoto(opts.title, opts.subtitle, opts.from, opts.to, 1280, 720);
    return {
      type: 'video',
      image: null,
      video: {
        id: opts.id,
        url: getMockAlbumVideoDataUrl(opts.duration),
        cover: {
          name: `${opts.id}-cover.jpg`,
          sloc: `${opts.id}-cover`,
          lloc: `${opts.id}-cover`,
          urls: [{ spec: 'big', url: coverUrl, width: 1280, height: 720 }],
          defaultUrl: { spec: 'current', url: coverUrl, width: 1280, height: 720 },
          isGif: false,
          hasRaw: false,
        },
        width: 1280,
        height: 720,
        duration: opts.duration,
        urls: [],
      },
      desc: opts.desc ?? '',
      lbs: null,
      uploader: String(opts.uin),
      uploadUser: { uin: opts.uin, nickname: opts.nickname },
      batchId: opts.batchId,
      uploadTime: opts.time,
      uploadOrder: opts.order,
      shootTime: opts.time,
      like: { key: opts.id, count: 5, liked: false },
      commentCount: 1,
      isLivePhoto: false,
      clientKey: opts.id,
      fileSize: 6_400_000,
    };
  };

  if (group === 20001 && albumId === 'album-releases') {
    const page1Batches: GroupAlbumBatch[] = [
      {
        batchId: '1001',
        desc: '新版本群相册与深色模式截图汇总',
        showTime: '今天',
        user: { uin: 10001, nickname: '劳伦斯' },
        lbs: { location: '上海 · 静安', address: '上海市静安区' },
        medias: [
          makeImageMedia({
            id: 'rel-1',
            title: '浅色主题主界面',
            subtitle: 'Cecilia v0.22 Light',
            from: '#3b82f6',
            to: '#1d4ed8',
            batchId: '1001',
            uin: 10001,
            nickname: '劳伦斯',
            time: now - 2 * hour,
            order: 0,
            desc: '主界面消息流与侧边栏',
          }),
          makeImageMedia({
            id: 'rel-2',
            title: '深色主题主界面',
            subtitle: 'Cecilia v0.22 Dark',
            from: '#334155',
            to: '#0f172a',
            batchId: '1001',
            uin: 10001,
            nickname: '劳伦斯',
            time: now - 2 * hour,
            order: 1,
            desc: '深色模式下的高对比度配色',
          }),
          makeImageMedia({
            id: 'rel-3',
            title: '动效演示',
            subtitle: 'Smooth Spring Transitions',
            from: '#0ea5e9',
            to: '#0369a1',
            batchId: '1001',
            uin: 10001,
            nickname: '劳伦斯',
            time: now - 2 * hour,
            order: 2,
            isGif: true,
          }),
          makeVideoMedia({
            id: 'rel-vid-1',
            title: '交互录屏演示',
            subtitle: '0:42 · 60fps',
            from: '#0f766e',
            to: '#134e4a',
            batchId: '1001',
            uin: 10001,
            nickname: '劳伦斯',
            time: now - 2 * hour,
            order: 3,
            duration: 42,
            desc: '完整流程录屏',
          }),
        ],
        originUploadNumber: 4,
        uploadNumber: 4,
        subTitle: '',
        dayTime: now - 2 * hour,
      },
      {
        batchId: '1002',
        desc: '竖屏长图排版检查',
        showTime: '3 天前',
        user: { uin: 10002, nickname: '赫萝' },
        lbs: null,
        medias: [
          makeImageMedia({
            id: 'rel-4',
            title: '长图预览测试',
            subtitle: 'Vertical Long Image',
            from: '#8b5cf6',
            to: '#5b21b6',
            batchId: '1002',
            uin: 10002,
            nickname: '赫萝',
            time: now - 3 * day,
            order: 0,
            width: 720,
            height: 2200,
          }),
          makeImageMedia({
            id: 'rel-5',
            title: '实况照片样本',
            subtitle: 'Live Photo Badge',
            from: '#ec4899',
            to: '#9d174d',
            batchId: '1002',
            uin: 10002,
            nickname: '赫萝',
            time: now - 3 * day,
            order: 1,
            isLivePhoto: true,
          }),
        ],
        originUploadNumber: 2,
        uploadNumber: 2,
        subTitle: '',
        dayTime: now - 3 * day,
      },
    ];

    const page2Batches: GroupAlbumBatch[] = [
      {
        batchId: '1003',
        desc: '早期架构草图与配色板',
        showTime: '两周前',
        user: { uin: 10004, nickname: '拉兹' },
        lbs: null,
        medias: [
          makeImageMedia({
            id: 'rel-6',
            title: '早期线框图',
            subtitle: 'Wireframe Archive',
            from: '#059669',
            to: '#065f46',
            batchId: '1003',
            uin: 10004,
            nickname: '拉兹',
            time: now - 14 * day,
            order: 0,
          }),
          makeImageMedia({
            id: 'rel-7',
            title: '主题色板对比',
            subtitle: 'Theme Palette Tokens',
            from: '#d97706',
            to: '#92400e',
            batchId: '1003',
            uin: 10004,
            nickname: '拉兹',
            time: now - 14 * day,
            order: 1,
          }),
        ],
        originUploadNumber: 2,
        uploadNumber: 2,
        subTitle: '',
        dayTime: now - 14 * day,
      },
    ];

    if (!attachInfo) {
      return {
        album: null,
        batches: page1Batches,
        medias: [],
        prevAttachInfo: null,
        nextAttachInfo: 'media-page-2',
        mediaIndex: 0,
        totalCount: 8,
      };
    }
    if (attachInfo === 'media-page-2') {
      return {
        album: null,
        batches: page2Batches,
        medias: [],
        prevAttachInfo: null,
        nextAttachInfo: null,
        mediaIndex: 6,
        totalCount: 8,
      };
    }
  }

  if (group === 20001 && albumId === 'album-meetup') {
    return {
      album: null,
      batches: [
        {
          batchId: '2001',
          desc: '周末面基大合照',
          showTime: '3 天前',
          user: { uin: 10002, nickname: '赫萝' },
          lbs: { location: '杭州 · 西溪湿地', address: '杭州市西湖区' },
          medias: [
            makeImageMedia({
              id: 'meet-1',
              title: '咖啡馆桌面',
              subtitle: 'Hack Day #1',
              from: '#f97316',
              to: '#c2410c',
              batchId: '2001',
              uin: 10002,
              nickname: '赫萝',
              time: now - 3 * day,
              order: 0,
            }),
            makeImageMedia({
              id: 'meet-2',
              title: '傍晚散步',
              subtitle: 'Sunset Walk',
              from: '#e11d48',
              to: '#881337',
              batchId: '2001',
              uin: 10002,
              nickname: '赫萝',
              time: now - 3 * day,
              order: 1,
            }),
            makeImageMedia({
              id: 'meet-3',
              title: '晚餐合照',
              subtitle: 'Dinner Time',
              from: '#6366f1',
              to: '#312e81',
              batchId: '2001',
              uin: 10002,
              nickname: '赫萝',
              time: now - 3 * day,
              order: 2,
            }),
          ],
          originUploadNumber: 3,
          uploadNumber: 3,
          subTitle: '',
          dayTime: now - 3 * day,
        },
      ],
      medias: [],
      prevAttachInfo: null,
      nextAttachInfo: null,
      mediaIndex: 0,
      totalCount: 3,
    };
  }

  if (group === 20001 && albumId === 'album-memes') {
    return {
      album: null,
      batches: [],
      medias: [
        makeImageMedia({
          id: 'meme-1',
          title: '编译通过！',
          subtitle: 'Zero Warnings',
          from: '#7c3aed',
          to: '#4c1d95',
          batchId: '3001',
          uin: 10004,
          nickname: '拉兹',
          time: now - 9 * day,
          order: 0,
        }),
        makeImageMedia({
          id: 'meme-2',
          title: '下班倒计时',
          subtitle: 'Friday 17:59',
          from: '#0284c7',
          to: '#0c4a6e',
          batchId: '3001',
          uin: 10004,
          nickname: '拉兹',
          time: now - 9 * day,
          order: 1,
        }),
      ],
      prevAttachInfo: null,
      nextAttachInfo: null,
      mediaIndex: 0,
      totalCount: 2,
    };
  }

  if (group === 20003 && albumId === 'album-20003-main') {
    return {
      album: null,
      batches: [
        {
          batchId: '4001',
          desc: '晴天窗外',
          showTime: '昨天',
          user: { uin: 10001, nickname: '劳伦斯' },
          lbs: null,
          medias: [
            makeImageMedia({
              id: 'g3-1',
              title: '晴天窗外',
              subtitle: 'Blue Sky',
              from: '#0d9488',
              to: '#115e59',
              batchId: '4001',
              uin: 10001,
              nickname: '劳伦斯',
              time: now - day,
              order: 0,
            }),
            makeImageMedia({
              id: 'g3-2',
              title: '桌面植物',
              subtitle: 'Desk Plant',
              from: '#16a34a',
              to: '#14532d',
              batchId: '4001',
              uin: 10001,
              nickname: '劳伦斯',
              time: now - day,
              order: 1,
            }),
          ],
          originUploadNumber: 2,
          uploadNumber: 2,
          subTitle: '',
          dayTime: now - day,
        },
      ],
      medias: [],
      prevAttachInfo: null,
      nextAttachInfo: null,
      mediaIndex: 0,
      totalCount: 2,
    };
  }

  return {
    album: null,
    batches: [],
    medias: [],
    prevAttachInfo: null,
    nextAttachInfo: null,
    mediaIndex: 0,
    totalCount: 0,
  };
}
