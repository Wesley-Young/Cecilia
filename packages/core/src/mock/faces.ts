import type { CustomFace, FaceDetail, MarketFace, MarketFacePackage, SystemFaceCatalog } from '#core/model/face.ts';
import type { Segment } from '#core/model/segment.ts';
import { self } from './contacts.ts';
import { placeholderImage, synthesizeMockMarketFacePng, synthesizeMockStickerPng } from './media.ts';

import { createHash } from 'node:crypto';

export function mockMarketFaceUrl(emojiId: string): string {
  const seed = Number.parseInt(emojiId.slice(-8), 16);
  const hue = Number.isNaN(seed) ? 0 : (seed * 83) % 360;
  return placeholderImage({ width: 300, height: 300, sticker: true, hue });
}

export function mockMarketFace(at: number): Segment {
  const emojiId = Math.max(1, at).toString(16).padStart(32, '0');
  return {
    type: 'market-face',
    url: mockMarketFaceUrl(emojiId),
    summary: '[好耶]',
    emojiId,
    emojiPackageId: 10000 + (at % 10),
    key: `mock-market-face-key-${at}`,
  };
}

const mockCustomFacePalette: readonly (readonly [number, number, number])[] = [
  [255, 214, 102],
  [255, 168, 168],
  [163, 218, 255],
  [178, 242, 187],
  [218, 190, 255],
  [255, 200, 148],
  [150, 242, 215],
  [255, 184, 217],
  [186, 200, 255],
  [233, 242, 150],
  [255, 192, 178],
  [165, 232, 243],
];

const mockCustomFaceDescs: readonly string[] = [
  '收到',
  '猫猫叹气',
  '',
  '好的',
  '加油',
  '',
  '哈哈',
  '',
  '摸鱼',
  '谢谢老板',
  '',
  '晚安',
];

const mockMarketFacePackageSpecs: readonly {
  emojiPackageId: number;
  name: string;
  tabType: MarketFacePackage['tabType'];
  coverSeed: number;
  items: readonly string[];
}[] = [
  {
    emojiPackageId: 10001,
    name: '好耶猫猫',
    tabType: 'normal',
    coverSeed: 101,
    items: ['好耶', '贴贴', '震惊', '摸鱼', '点赞', '加油', '睡觉', '思考', '偷笑', '流泪', '比心', '收到'],
  },
  {
    emojiPackageId: 10002,
    name: '日常打工人',
    tabType: 'normal',
    coverSeed: 202,
    items: ['开工', '下班', '好的', '在改了', '马上', '喝茶', '躺平', '辛苦了'],
  },
  {
    emojiPackageId: 10003,
    name: '官方小黄脸',
    tabType: 'official',
    coverSeed: 303,
    items: ['开心', '疑惑', '害羞', '生气', '晚安', '鼓掌'],
  },
  {
    emojiPackageId: 10004,
    name: '烟花',
    tabType: 'magic',
    coverSeed: 404,
    items: ['烟花'],
  },
  {
    emojiPackageId: 10005,
    name: '吹吹爱心',
    tabType: 'magic',
    coverSeed: 505,
    items: ['吹吹爱心'],
  },
];

export function buildMockMarketFacePackages(): MarketFacePackage[] {
  return mockMarketFacePackageSpecs.map((spec) => {
    const coverEmojiId = spec.coverSeed.toString(16).padStart(32, '0');
    return {
      emojiPackageId: spec.emojiPackageId,
      name: spec.name,
      expireTime: 0,
      flags: 0,
      wordingId: 0,
      tabType: spec.tabType,
      isHide: false,
      coverUrl: mockMarketFaceUrl(coverEmojiId),
    };
  });
}

export function buildMockMarketFaces(emojiPackageId: number, fetchKeys: boolean): MarketFace[] {
  const spec = mockMarketFacePackageSpecs.find((candidate) => candidate.emojiPackageId === emojiPackageId);
  if (!spec) return [];
  return spec.items.map((name, index) => {
    const seed = emojiPackageId * 100 + index + 1;
    const emojiId = seed.toString(16).padStart(32, '0');
    return {
      emojiPackageId,
      emojiId,
      name,
      key: fetchKeys ? `mock-market-face-key-${emojiPackageId}-${index + 1}` : '',
      width: 300,
      height: 300,
      isApng: false,
      url: mockMarketFaceUrl(emojiId),
    };
  });
}

let cachedMockCustomFaces: CustomFace[] | undefined;
export function getMockCustomFaces(): CustomFace[] {
  if (!cachedMockCustomFaces) {
    const normalFaces: CustomFace[] = mockCustomFacePalette.map((color, index) => {
      const url = synthesizeMockStickerPng(color, index);
      const md5 = createHash('md5').update(url).digest('hex');
      return {
        url,
        resId: `mock_custom_${index + 1}_${md5}`,
        md5,
        desc: mockCustomFaceDescs[index] ?? '',
        isMarketFace: false,
        emojiPackageId: null,
        emojiId: null,
      };
    });
    const marketSpecs: readonly { emojiPackageId: number; itemIndex: number; desc: string }[] = [
      { emojiPackageId: 10001, itemIndex: 0, desc: '' },
      { emojiPackageId: 10001, itemIndex: 1, desc: '猫猫贴贴' },
      { emojiPackageId: 10002, itemIndex: 3, desc: '' },
    ];
    const marketFaces: CustomFace[] = marketSpecs.flatMap(({ emojiPackageId, itemIndex, desc }) => {
      const face = buildMockMarketFaces(emojiPackageId, false)[itemIndex];
      if (!face) return [];
      const url = synthesizeMockMarketFacePng(face.emojiId);
      const md5 = createHash('md5').update(url).digest('hex');
      return [
        {
          url,
          resId: `${self.uin}_0_0_1_${md5}_${emojiPackageId}_${face.emojiId}`,
          md5,
          desc,
          isMarketFace: true,
          emojiPackageId,
          emojiId: face.emojiId,
        },
      ];
    });
    cachedMockCustomFaces = [...normalFaces, ...marketFaces];
  }
  return cachedMockCustomFaces.map((face) => ({ ...face }));
}

function mockFace(
  face: Omit<FaceDetail, 'isHide' | 'startTime' | 'endTime' | 'interactStickerPackId' | 'interactStickerId'> &
    Partial<Pick<FaceDetail, 'isHide' | 'startTime' | 'endTime' | 'interactStickerPackId' | 'interactStickerId'>>,
): FaceDetail {
  return {
    isHide: false,
    startTime: 0,
    endTime: 0,
    interactStickerPackId: 0,
    interactStickerId: 0,
    ...face,
  };
}

export const mockFaceDetails: FaceDetail[] = [
  mockFace({
    qSid: '0',
    qDes: '/惊讶',
    emCode: '114',
    qCid: 0,
    aniStickerType: 0,
    aniStickerPackId: 0,
    aniStickerId: 0,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/0_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/0_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '1',
    qDes: '/撇嘴',
    emCode: '101',
    qCid: 0,
    aniStickerType: 0,
    aniStickerPackId: 0,
    aniStickerId: 0,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/1_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/1_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '5',
    qDes: '/流泪',
    emCode: '105',
    qCid: 0,
    aniStickerType: 1,
    aniStickerPackId: 1,
    aniStickerId: 16,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/5_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/5_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '14',
    qDes: '/微笑',
    emCode: '100',
    qCid: 0,
    aniStickerType: 0,
    aniStickerPackId: 0,
    aniStickerId: 0,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/14_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/14_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '21',
    qDes: '/可爱',
    emCode: '121',
    qCid: 0,
    aniStickerType: 0,
    aniStickerPackId: 0,
    aniStickerId: 0,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/21_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/21_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '66',
    qDes: '/爱心',
    emCode: '166',
    qCid: 0,
    aniStickerType: 0,
    aniStickerPackId: 0,
    aniStickerId: 0,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/66_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/66_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '178',
    qDes: '/斜眼笑',
    emCode: '248',
    qCid: 0,
    aniStickerType: 0,
    aniStickerPackId: 0,
    aniStickerId: 0,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/178_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/178_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '277',
    qDes: '/汪汪',
    emCode: '10277',
    qCid: 0,
    aniStickerType: 0,
    aniStickerPackId: 0,
    aniStickerId: 0,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/277_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/277_adv_1712825561.zip',
    emojiNameAlias: [],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '358',
    qDes: '/骰子',
    emCode: '10358',
    qCid: 0,
    aniStickerType: 2,
    aniStickerPackId: 1,
    aniStickerId: 33,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/358_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/358_adv_1712825561.zip',
    emojiNameAlias: ['骰子'],
    aniStickerWidth: 0,
    aniStickerHeight: 0,
  }),
  mockFace({
    qSid: '392',
    qDes: '/龙年快乐',
    emCode: '10392',
    qCid: 0,
    aniStickerType: 3,
    aniStickerPackId: 1,
    aniStickerId: 38,
    baseUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/392_base_1712825561.zip',
    advUrl: 'https://wa.qq.com/qgif-web-permanent/sysemoji/v1/singleres/392_adv_1712825561.zip',
    emojiNameAlias: ['龙年', '龙年平安', '龙年大吉', '龙年快乐', '龙年好运', '龙年吉祥', '龙年行大运', '龙华富贵'],
    aniStickerWidth: 129,
    aniStickerHeight: 57,
  }),
];

function mockFaceById(id: string): FaceDetail {
  const found = mockFaceDetails.find((detail) => detail.qSid === id);
  if (!found) throw new Error(`Missing mock face ${id}`);
  return found;
}

/** Builds a structured mock `SystemFaceCatalog` showcasing normal/super panels, named groups, limited windows, hidden entries, and cross-panel faces. */
export function buildMockSystemFaceCatalog(nowSec = Math.floor(Date.now() / 1000)): SystemFaceCatalog {
  const hiddenFace = mockFace({
    ...mockFaceById('1'),
    qSid: '99',
    qDes: '/隐藏旧表情',
    isHide: true,
  });
  const expiredLimitedFace = mockFace({
    ...mockFaceById('277'),
    qSid: '278',
    qDes: '/往期限定表情',
  });
  const redHeartFace = mockFace({
    ...mockFaceById('66'),
    qSid: '67',
    qDes: '/红心表情',
  });
  return {
    normalPanel: {
      category: 'normal',
      baseUrl: '',
      advUrl: '',
      groups: [
        {
          groupName: '经典小黄脸',
          emojis: [
            mockFaceById('14'),
            mockFaceById('178'),
            mockFaceById('0'),
            mockFaceById('1'),
            mockFaceById('5'),
            mockFaceById('21'),
            mockFaceById('66'),
            hiddenFace,
          ],
          extButton: null,
          startTime: 0,
          endTime: 0,
          groupType: 'unspecified',
        },
        {
          groupName: '限定表情',
          emojis: [mockFaceById('277')],
          extButton: null,
          startTime: nowSec - 86_400,
          endTime: nowSec + 14 * 86_400,
          groupType: 'limited-emoji',
        },
        {
          groupName: '往期限定',
          emojis: [mockFaceById('66'), expiredLimitedFace],
          extButton: null,
          startTime: 1700000000,
          endTime: 1704067200,
          groupType: 'limited-emoji',
        },
      ],
    },
    superPanel: {
      category: 'super',
      baseUrl: '',
      advUrl: '',
      groups: [
        {
          groupName: '超级表情',
          emojis: [mockFaceById('5'), mockFaceById('392')],
          extButton: null,
          startTime: 0,
          endTime: 0,
          groupType: 'unspecified',
        },
        {
          groupName: '随机表情',
          emojis: [mockFaceById('358')],
          extButton: null,
          startTime: 0,
          endTime: 0,
          groupType: 'unspecified',
        },
      ],
    },
    redHeartPanel: {
      category: 'red-heart',
      baseUrl: '',
      advUrl: '',
      groups: [
        {
          groupName: '红心表情',
          emojis: [redHeartFace],
          extButton: null,
          startTime: 0,
          endTime: 0,
          groupType: 'unspecified',
        },
      ],
    },
  };
}

const mockNormalFaces = [
  { faceId: 14, summary: '[微笑]' },
  { faceId: 178, summary: '[斜眼笑]' },
  { faceId: 277, summary: '[汪汪]' },
  { faceId: 0, summary: '[惊讶]' },
  { faceId: 21, summary: '[可爱]' },
  { faceId: 66, summary: '[爱心]' },
  { faceId: 5, summary: '[流泪]' },
  { faceId: 1, summary: '[撇嘴]' },
] as const;

const mockSuperFaces = [
  { faceId: 5, summary: '[流泪]' },
  { faceId: 358, summary: '[骰子]' },
  { faceId: 392, summary: '[龙年快乐]' },
] as const;

export function mockFaceMessage(at: number, lines: readonly string[]): Segment[] {
  const first = mockNormalFaces[Math.abs(at) % mockNormalFaces.length] ?? mockNormalFaces[0];
  const second = mockNormalFaces[(Math.abs(at) + 2) % mockNormalFaces.length] ?? mockNormalFaces[1];
  if (at % 30 === 2) {
    return [
      { type: 'text', text: lines[at % lines.length] ?? '哈哈哈哈' },
      { type: 'face', faceId: first.faceId, summary: first.summary, isLarge: false },
      { type: 'face', faceId: second.faceId, summary: second.summary, isLarge: false },
    ];
  }
  if (at % 30 === 12) {
    return [
      { type: 'face', faceId: first.faceId, summary: first.summary, isLarge: false },
      { type: 'text', text: ' 等等，这个表情太真实了 ' },
      { type: 'face', faceId: second.faceId, summary: second.summary, isLarge: false },
    ];
  }
  const large = mockSuperFaces[Math.floor(Math.abs(at) / 30) % mockSuperFaces.length] ?? mockSuperFaces[0];
  return [{ type: 'face', faceId: large.faceId, summary: large.summary, isLarge: true }];
}
