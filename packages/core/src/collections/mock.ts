import {
  buildCollectionRawHtml,
  type CollectionAuthor,
  type CollectionContent,
  type CollectionCreateResult,
  type CollectionCustomGroup,
  type CollectionCustomGroupList,
  type CollectionDeleteResult,
  type CollectionEditResult,
  type CollectionFileDownloadInfo,
  type CollectionFileInfo,
  type CollectionFullItem,
  type CollectionGroupMappingPage,
  type CollectionItem,
  type CollectionListOptions,
  type CollectionPage,
  type CollectionPicInfo,
  type CollectionUserInfo,
  type CreateTextCollectionInput,
  collectionKindToRawType,
} from '#core/model/collection.ts';

function svgDataUri(bgStart: string, bgEnd: string, title: string, subtitle: string): string {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600">',
    '<defs>',
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bgStart}"/><stop offset="100%" stop-color="${bgEnd}"/></linearGradient>`,
    '</defs>',
    '<rect width="960" height="600" fill="url(#g)"/>',
    '<circle cx="780" cy="140" r="170" fill="rgba(255,255,255,0.12)"/>',
    '<circle cx="190" cy="480" r="210" fill="rgba(255,255,255,0.08)"/>',
    `<text x="64" y="290" fill="#ffffff" font-family="system-ui, -apple-system, sans-serif" font-size="44" font-weight="700">${title}</text>`,
    `<text x="64" y="346" fill="rgba(255,255,255,0.85)" font-family="system-ui, -apple-system, sans-serif" font-size="24">${subtitle}</text>`,
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function emptySummary() {
  return {
    text: null,
    link: null,
    gallery: null,
    audio: null,
    video: null,
    file: null,
    location: null,
    richMedia: null,
  };
}

function makeAuthor(numId: number, strId: string, groupId = 0, groupName = ''): CollectionAuthor {
  return {
    type: groupId > 0 ? 2 : 1,
    numId,
    strId,
    groupId,
    groupName,
    uid: `u_mock_${numId}`,
  };
}

function makePic(id: string, uri: string, name: string, width = 960, height = 600): CollectionPicInfo {
  return {
    uri,
    md5: `mockmd5${id}`,
    sha1: `mocksha1${id}`,
    name,
    note: '',
    width,
    height,
    size: 184_320,
    type: 1,
    owner: null,
    picId: id,
  };
}

interface MockEntry {
  item: CollectionItem;
  content: CollectionContent;
}

export class MockCollectionStore {
  private readonly selfUin: number;
  private readonly groups: CollectionCustomGroup[];
  private entries: MockEntry[];
  private nextId = 100;

  constructor(selfUin: number) {
    this.selfUin = selfUin;
    const now = Date.now();
    const hour = 3_600_000;
    const day = 24 * hour;

    this.groups = [
      { groupId: 101, name: '技术资料', createTime: now - 30 * day, modifyTime: now - 2 * day, totalCount: 3 },
      { groupId: 102, name: '日常灵感', createTime: now - 20 * day, modifyTime: now - 4 * day, totalCount: 2 },
      { groupId: 103, name: '旅行清单', createTime: now - 10 * day, modifyTime: now - 6 * day, totalCount: 2 },
    ];

    const sunsetPic = makePic('pic-1', svgDataUri('#2563eb', '#7c3aed', '日落海湾', 'Mock 收藏图片 1'), 'sunset.svg');
    const studioPic = makePic('pic-2', svgDataUri('#0f766e', '#14b8a6', '工作台布置', 'Mock 收藏图片 2'), 'desk.svg');
    const coverPic = makePic('pic-3', svgDataUri('#ea580c', '#f59e0b', '架构笔记配图', 'Mock 封面图'), 'cover.svg');

    const pdfFile: CollectionFileInfo = {
      src: 1,
      uid: selfUin,
      bid: 1,
      fid: 'mock-file-cecilia-architecture-pdf',
      name: 'Cecilia-架构设计说明.txt',
      size: 2_458_624,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      sha1: 'da39a3ee5e6b4b0d3255bfef95601890afd80709',
      category: 1,
      ntUid: `u_mock_${selfUin}`,
    };

    const videoFile: CollectionFileInfo = {
      src: 1,
      uid: selfUin,
      bid: 1,
      fid: 'mock-video-demo-mp4',
      name: '桌面客户端动效演示.mp4',
      size: 18_420_000,
      md5: '11112222333344445555666677778888',
      sha1: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
      category: 2,
      ntUid: `u_mock_${selfUin}`,
    };

    const noteBody =
      '1. 底部导航保持核心视图固定（会话、联系人、设置），其余模块按需钉选。\n2. 收藏列表支持按类型、自定义分组和关键词快速过滤。\n3. 在聊天中可直接通过右键菜单或多选工具栏把文字消息存入收藏。';

    this.entries = [
      {
        item: {
          cid: 'mock-cid-1',
          type: 'rich_media',
          rawType: collectionKindToRawType.rich_media,
          status: 1,
          author: makeAuthor(selfUin, '我自己'),
          bid: 1,
          category: 2,
          createTime: now - 2 * hour,
          collectTime: now - 2 * hour,
          modifyTime: now - 2 * hour,
          sequence: '10008',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            richMedia: {
              title: 'Cecilia 交互整理笔记',
              subTitle: '',
              brief: noteBody,
              picList: [coverPic],
              contentType: 1,
              originalUri: '',
              publisher: '',
              richMediaVersion: 1,
            },
          },
          shareUrl: '',
          customGroupId: 101,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: {
          text: null,
          audio: null,
          richMedia: {
            sections: [
              {
                items: [
                  { type: 1, paragraph: { text: noteBody, style: null }, anchor: null, picInfo: null },
                  { type: 2, paragraph: null, anchor: null, picInfo: coverPic },
                ],
              },
            ],
            rawData: buildCollectionRawHtml(noteBody),
            bizDataList: [],
            picList: [coverPic],
            fileList: [],
          },
        },
      },
      {
        item: {
          cid: 'mock-cid-2',
          type: 'text',
          rawType: collectionKindToRawType.text,
          status: 1,
          author: makeAuthor(10001, '林清', 800001, 'Cecilia 开发群'),
          bid: 1,
          category: 1,
          createTime: now - 5 * hour,
          collectTime: now - 5 * hour,
          modifyTime: now - 5 * hour,
          sequence: '10007',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            text: {
              brief: '记住：改表结构时只新增迁移，不要直接改已有迁移；本地调试时把 CECILIA_HOME 指到临时目录。',
              hasEmoji: false,
            },
          },
          shareUrl: '',
          customGroupId: 101,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: {
          text: {
            data: '记住：改表结构时只新增迁移，不要直接改已有迁移；本地调试时把 CECILIA_HOME 指到临时目录。\n验证前顺手跑一遍 pnpm typecheck && pnpm lint && pnpm build。',
            hasEmoji: false,
          },
          audio: null,
          richMedia: null,
        },
      },
      {
        item: {
          cid: 'mock-cid-3',
          type: 'link',
          rawType: collectionKindToRawType.link,
          status: 1,
          author: makeAuthor(10002, '苏安'),
          bid: 1,
          category: 1,
          createTime: now - day,
          collectTime: now - day,
          modifyTime: now - day,
          sequence: '10006',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            link: {
              url: 'https://github.com/LagrangeDev/acidify',
              title: 'LagrangeDev/acidify — 跨平台 QQ 协议核心库',
              publisher: 'GitHub',
              brief: '基于 Kotlin Multiplatform 实现的现代协议核心，支持 JS/JVM 目标。',
              picList: [studioPic],
              type: 1,
              resourceUrl: '',
            },
          },
          shareUrl: 'https://github.com/LagrangeDev/acidify',
          customGroupId: 101,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: { text: null, audio: null, richMedia: null },
      },
      {
        item: {
          cid: 'mock-cid-4',
          type: 'gallery',
          rawType: collectionKindToRawType.gallery,
          status: 1,
          author: makeAuthor(10003, '周明', 800002, '摄影交流'),
          bid: 1,
          category: 1,
          createTime: now - 2 * day,
          collectTime: now - 2 * day,
          modifyTime: now - 2 * day,
          sequence: '10005',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            gallery: {
              picList: [sunsetPic, studioPic],
              notes: '周末傍晚的光线和桌面配色参考',
            },
          },
          shareUrl: '',
          customGroupId: 102,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: { text: null, audio: null, richMedia: null },
      },
      {
        item: {
          cid: 'mock-cid-5',
          type: 'file',
          rawType: collectionKindToRawType.file,
          status: 1,
          author: makeAuthor(10001, '林清', 800001, 'Cecilia 开发群'),
          bid: 1,
          category: 1,
          createTime: now - 3 * day,
          collectTime: now - 3 * day,
          modifyTime: now - 3 * day,
          sequence: '10004',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            file: {
              fileInfo: pdfFile,
              srcFileInfo: null,
            },
          },
          shareUrl: '',
          customGroupId: 101,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: { text: null, audio: null, richMedia: null },
      },
      {
        item: {
          cid: 'mock-cid-6',
          type: 'video',
          rawType: collectionKindToRawType.video,
          status: 1,
          author: makeAuthor(10004, '陈默'),
          bid: 1,
          category: 1,
          createTime: now - 4 * day,
          collectTime: now - 4 * day,
          modifyTime: now - 4 * day,
          sequence: '10003',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            video: {
              title: '桌面客户端动效演示',
              duration: 42,
              format: 1,
              category: 0,
              previewType: 1,
              previewPicInfo: coverPic,
              storeType: 1,
              storeFileInfo: videoFile,
            },
          },
          shareUrl: '',
          customGroupId: 102,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: { text: null, audio: null, richMedia: null },
      },
      {
        item: {
          cid: 'mock-cid-7',
          type: 'audio',
          rawType: collectionKindToRawType.audio,
          status: 1,
          author: makeAuthor(10002, '苏安'),
          bid: 1,
          category: 1,
          createTime: now - 5 * day,
          collectTime: now - 5 * day,
          modifyTime: now - 5 * day,
          sequence: '10002',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            audio: {
              duration: 18_000,
              stt: '下周三下午三点记得把行程单和酒店订单都核对一遍，别漏了接驳车时间。',
              note: '出行提醒语音',
            },
          },
          shareUrl: '',
          customGroupId: 103,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: { text: null, audio: null, richMedia: null },
      },
      {
        item: {
          cid: 'mock-cid-8',
          type: 'location',
          rawType: collectionKindToRawType.location,
          status: 1,
          author: makeAuthor(10003, '周明'),
          bid: 1,
          category: 1,
          createTime: now - 6 * day,
          collectTime: now - 6 * day,
          modifyTime: now - 6 * day,
          sequence: '10001',
          bizKey: '',
          bizDataList: [],
          summary: {
            ...emptySummary(),
            location: {
              name: '滨海图书馆',
              latitude: 39.0124,
              longitude: 117.6852,
              altitude: 12,
              address: '滨海新区旭升路 347 号',
              note: '周末去拍建筑中庭，早上九点开门人最少',
            },
          },
          shareUrl: '',
          customGroupId: 103,
          securityBeat: false,
          qzoneUgcKey: '',
        },
        content: { text: null, audio: null, richMedia: null },
      },
    ];
  }

  userInfo(): CollectionUserInfo {
    return {
      usedSpace: 142 * 1024 * 1024,
      totalSpace: 1024 * 1024 * 1024,
    };
  }

  customGroups(): CollectionCustomGroupList {
    const counts = new Map<number, number>();
    for (const entry of this.entries) {
      if (entry.item.customGroupId > 0) {
        counts.set(entry.item.customGroupId, (counts.get(entry.item.customGroupId) ?? 0) + 1);
      }
    }
    return {
      groups: this.groups.map((group) => ({ ...group, totalCount: counts.get(group.groupId) ?? 0 })),
      modifyGroupTime: Date.now(),
      modifyGroupIdTime: Date.now(),
    };
  }

  groupMappings(): CollectionGroupMappingPage {
    return {
      items: this.entries
        .filter((entry) => entry.item.customGroupId > 0)
        .map((entry) => ({
          cid: entry.item.cid,
          groupId: entry.item.customGroupId,
          modifyTime: entry.item.modifyTime,
        })),
      nextTime: 0,
      hasMore: false,
    };
  }

  list(options?: CollectionListOptions): CollectionPage {
    const order = options?.order ?? 'desc';
    const count = Math.max(1, options?.count ?? 30);
    let filtered = this.entries.map((entry) => entry.item);
    if (options?.type && options.type !== 'unknown') {
      filtered = filtered.filter((item) => item.type === options.type);
    }
    if (options?.category && options.category > 0) {
      filtered = filtered.filter((item) => item.category === options.category);
    }
    filtered.sort((a, b) => (order === 'desc' ? b.modifyTime - a.modifyTime : a.modifyTime - b.modifyTime));
    const totalCount = filtered.length;
    if (options?.startTime !== undefined) {
      filtered = filtered.filter((item) =>
        order === 'desc'
          ? item.modifyTime < (options.startTime as number)
          : item.modifyTime > (options.startTime as number),
      );
    }
    const pageItems = filtered.slice(0, count);
    const hasMore = filtered.length > count;
    const last = pageItems.at(-1);
    return {
      items: pageItems,
      totalCount,
      hasMore,
      nextStartTime: hasMore && last ? last.modifyTime : null,
    };
  }

  fullItems(cids: string[]): CollectionFullItem[] {
    const byCid = new Map(this.entries.map((entry) => [entry.item.cid, entry] as const));
    return cids.map((cid) => {
      const found = byCid.get(cid);
      return found ? { item: found.item, content: found.content } : { item: null, content: null };
    });
  }

  contents(cids: string[]): CollectionContent[] {
    const byCid = new Map(this.entries.map((entry) => [entry.item.cid, entry] as const));
    return cids
      .map((cid) => byCid.get(cid)?.content)
      .filter((content): content is CollectionContent => content !== undefined);
  }

  applyFileDownload(_cid: string, fileInfo: CollectionFileInfo): CollectionFileDownloadInfo {
    const sample = `Mock QQ Collection file: ${fileInfo.name}\nFile ID: ${fileInfo.fid}\nSize: ${fileInfo.size} bytes\n`;
    const url = `data:text/plain;base64,${Buffer.from(sample, 'utf8').toString('base64')}`;
    return {
      url,
      cookie: '',
      cookieName: '',
      cookieValue: '',
      downloadHost: '',
      downloadPort: 0,
      isHttps: false,
    };
  }

  createText(input: CreateTextCollectionInput): CollectionCreateResult {
    const now = Date.now();
    const cid = `mock-cid-${++this.nextId}`;
    const title = input.title?.trim() ?? '';
    const text = input.text.trim();
    const brief = text || title;
    const item: CollectionItem = {
      cid,
      type: 'rich_media',
      rawType: collectionKindToRawType.rich_media,
      status: 1,
      author: makeAuthor(this.selfUin, '我自己'),
      bid: 1,
      category: 2,
      createTime: now,
      collectTime: now,
      modifyTime: now,
      sequence: String(10_000 + this.nextId),
      bizKey: '',
      bizDataList: [],
      summary: {
        ...emptySummary(),
        richMedia: {
          title,
          subTitle: '',
          brief,
          picList: [],
          contentType: 1,
          originalUri: '',
          publisher: '',
          richMediaVersion: 1,
        },
      },
      shareUrl: '',
      customGroupId: input.customGroupId ?? 0,
      securityBeat: false,
      qzoneUgcKey: '',
    };
    const content: CollectionContent = {
      text: null,
      audio: null,
      richMedia: {
        sections: [
          {
            items: [{ type: 1, paragraph: { text: brief, style: null }, anchor: null, picInfo: null }],
          },
        ],
        rawData: buildCollectionRawHtml(brief),
        bizDataList: [],
        picList: [],
        fileList: [],
      },
    };
    this.entries.unshift({ item, content });
    return { cid, modifyTime: now, shareUrl: '' };
  }

  editItem(item: CollectionItem, content: CollectionContent): CollectionEditResult {
    const now = Date.now();
    const index = this.entries.findIndex((entry) => entry.item.cid === item.cid);
    if (index !== -1) {
      this.entries[index] = {
        item: { ...item, modifyTime: now },
        content,
      };
    }
    return { modifyTime: now };
  }

  deleteItems(cids: string[]): CollectionDeleteResult {
    const toRemove = new Set(cids);
    const results = cids.map((cid) => (this.entries.some((entry) => entry.item.cid === cid) ? 0 : 1));
    this.entries = this.entries.filter((entry) => !toRemove.has(entry.item.cid));
    return { results };
  }
}
