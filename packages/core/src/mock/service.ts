import { encode as encodeSilk } from 'silk-wasm';

import {
  ChatClient,
  type FileDownloadTarget,
  type FileUploadTarget,
  type LogoutOptions,
  type PinnedPeers,
  type SendResult,
} from '#core/client/service.ts';
import { MockCollectionStore } from '#core/collections/mock.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type {
  CollectionContent,
  CollectionCreateResult,
  CollectionCustomGroupList,
  CollectionDeleteResult,
  CollectionEditResult,
  CollectionFileDownloadInfo,
  CollectionFileInfo,
  CollectionFullItem,
  CollectionGroupMappingPage,
  CollectionItem,
  CollectionListOptions,
  CollectionPage,
  CollectionUserInfo,
  CreateTextCollectionInput,
} from '#core/model/collection.ts';
import {
  canMuteMember,
  type Friend,
  type FriendCategory,
  type Group,
  type GroupAnnouncement,
  type GroupMember,
  type GroupMsgMask,
  isValidMuteDuration,
  maxMemberTitleBytes,
  memberName,
  type SelfInfo,
  sortFriendCategories,
  type UserProfile,
  utf8ByteLength,
} from '#core/model/contact.ts';
import type { EssenceSegment, GroupEssenceMessage, GroupEssencePage } from '#core/model/essence.ts';
import {
  type AddCustomFaceResult,
  type CustomFace,
  type FaceDetail,
  faceSummary,
  type MarketFace,
  type MarketFacePackage,
} from '#core/model/face.ts';
import type {
  GroupAlbum,
  GroupAlbumBatch,
  GroupAlbumMedia,
  GroupAlbumMediaPage,
  GroupAlbumPage,
} from '#core/model/group-album.ts';
import type { GroupFile, GroupFileList, GroupFolder } from '#core/model/group-file.ts';
import type { LoginState, QuickLoginCredentials } from '#core/model/login.ts';
import type {
  ForwardedMessage,
  RemoteDatalineMessage,
  RemoteMessage,
  Sender,
  SenderMemberInfo,
} from '#core/model/message.ts';
import type {
  FriendNotification,
  GroupNotification,
  GroupNotificationPage,
  GroupRequestType,
  RequestState,
} from '#core/model/notification.ts';
import { type Peer, peerKey } from '#core/model/peer.ts';
import type {
  QzoneCommentPage,
  QzoneCommentRef,
  QzoneFeedCursor,
  QzoneFeedDetail,
  QzoneFeedPage,
  QzoneFeedRef,
  QzoneFeedTarget,
  QzoneReplyPage,
} from '#core/model/qzone.ts';
import {
  type MessageReaction,
  type ReactionUser,
  reactionKey,
  reactionTypeEmoji,
  reactionTypeFace,
} from '#core/model/reaction.ts';
import {
  defaultImageSummary,
  type ImageFormat,
  type OutgoingSegment,
  type Segment,
  sniffImageFormat,
  summarize,
  toLocalSegments,
} from '#core/model/segment.ts';
import type {
  FriendSyncRange,
  GroupSyncRange,
  InfoSyncSnapshot,
  SyncCursor,
  SyncFriendMessages,
  SyncGroupMessages,
} from '#core/model/sync.ts';
import {
  getMockQzoneComments,
  getMockQzoneFeedDetail,
  getMockQzonePage,
  getMockQzoneReplies,
} from '#core/qzone/mock.ts';

import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const self: SelfInfo = { uin: 10000, nickname: 'Cecilia' };

const mockStrangers: ReadonlyMap<number, { nickname: string; bio: string }> = new Map([
  [30001, { nickname: 'メル', bio: '占卜、写代码，偶尔画插画。' }],
  [30002, { nickname: 'kurokawa', bio: 'Rust / Electron 爱好者' }],
  [30003, { nickname: '一只很长很长很长很长很长昵称的测试用户', bio: '测试长昵称与长验证消息的折行效果。' }],
  [30004, { nickname: 'みるく', bio: 'maimai 每日打卡中' }],
  [30005, { nickname: 'ソルト', bio: '周末去爬山' }],
  [30006, { nickname: 'nyaa_dev', bio: '全栈开发，常驻前端交流群' }],
  [30007, { nickname: '白桃乌龙', bio: '' }],
  [30008, { nickname: 'shiroha', bio: '在学日语中' }],
  [30009, { nickname: '半糖去冰', bio: '摄影 / 咖啡' }],
  [30010, { nickname: '广告推广号', bio: '' }],
  [30011, { nickname: '未知来客', bio: '' }],
  [30012, { nickname: '青柠苏打', bio: '安静看书' }],
]);

function createMockFriendNotifications(now: number): FriendNotification[] {
  const hour = 3600;
  const day = 86_400;
  return [
    {
      time: now - 12 * 60,
      initiatorUin: 30001,
      initiatorUid: 'u_mock_30001',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'pending',
      comment: '你好！在 Cecilia 开发组看到你的分享，想加个好友交流 Electron 插件架构。',
      via: '来自群聊 Cecilia 开发组',
      isFiltered: false,
    },
    {
      time: now - 2 * hour,
      initiatorUin: 30002,
      initiatorUid: 'u_mock_30002',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'pending',
      comment:
        '问题1：从哪里找到我的？\n回答：Cecilia GitHub 仓库\n问题2：平时主要写什么技术栈？\n回答：TypeScript / Electron',
      via: '通过 QQ 号搜索',
      isFiltered: false,
    },
    {
      time: now - 5 * hour,
      initiatorUin: self.uin,
      initiatorUid: 'u_mock_self',
      targetUin: 30004,
      targetUid: 'u_mock_30004',
      state: 'pending',
      comment: '你好，我是 Cecilia，方便加一下吗？',
      via: '来自群聊 前端交流群',
      isFiltered: false,
    },
    {
      time: now - day - 3 * hour,
      initiatorUin: 30003,
      initiatorUid: 'u_mock_30003',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'pending',
      comment:
        '这是一条非常非常长的验证消息，用来检查好友通知卡片在最小窗口宽度和深色模式下会不会正常换行、按钮会不会被挤出去，以及文本是否可选中。',
      via: '来自群聊 摸鱼小队',
      isFiltered: false,
    },
    {
      time: now - 2 * day,
      initiatorUin: 10001,
      initiatorUid: 'u_mock_10001',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'accepted',
      comment: '劳伦斯来加你啦',
      via: '来自群聊 Cecilia 开发组',
      isFiltered: false,
    },
    {
      time: now - 4 * day,
      initiatorUin: 30005,
      initiatorUid: 'u_mock_30005',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'rejected',
      comment: '交个朋友？',
      via: '通过 QQ 号搜索',
      isFiltered: false,
    },
    {
      time: now - 6 * day,
      initiatorUin: self.uin,
      initiatorUid: 'u_mock_self',
      targetUin: 10003,
      targetUid: 'u_mock_10003',
      state: 'accepted',
      comment: '同事你好，加一下方便沟通',
      via: '通过 QID 搜索',
      isFiltered: false,
    },
    {
      time: now - 9 * day,
      initiatorUin: 30006,
      initiatorUid: 'u_mock_30006',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'accepted',
      comment: '',
      via: '来自群聊 前端交流群',
      isFiltered: false,
    },
    {
      time: now - 15 * day,
      initiatorUin: 30007,
      initiatorUid: 'u_mock_30007',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'rejected',
      comment: '扩列吗',
      via: '来自群聊 摸鱼小队',
      isFiltered: false,
    },
    {
      time: now - 22 * day,
      initiatorUin: 30008,
      initiatorUid: 'u_mock_30008',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'accepted',
      comment: '请多关照',
      via: '来自群聊 Cecilia 开发组',
      isFiltered: false,
    },
    {
      time: now - 30 * day,
      initiatorUin: self.uin,
      initiatorUid: 'u_mock_self',
      targetUin: 30009,
      targetUid: 'u_mock_30009',
      state: 'rejected',
      comment: '看到你的摄影作品很喜欢',
      via: '通过 QQ 号搜索',
      isFiltered: false,
    },
    {
      time: now - 40 * day,
      initiatorUin: 30012,
      initiatorUid: 'u_mock_30012',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'default',
      comment: '很久以前的申请记录',
      via: '通过 QQ 号搜索',
      isFiltered: false,
    },
  ];
}

function createMockFilteredFriendNotifications(now: number): FriendNotification[] {
  const hour = 3600;
  return [
    {
      time: now - 3 * hour,
      initiatorUin: 30010,
      initiatorUid: 'u_mock_30010',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'pending',
      comment: '兼职日结高薪咨询',
      via: '通过 QQ 号搜索',
      isFiltered: true,
    },
    {
      time: now - 36 * hour,
      initiatorUin: 30011,
      initiatorUid: 'u_mock_30011',
      targetUin: self.uin,
      targetUid: 'u_mock_self',
      state: 'pending',
      comment: '加一下',
      via: '通过 QQ 号搜索',
      isFiltered: true,
    },
  ];
}

function createMockGroupNotifications(now: number): { normal: GroupNotification[]; filtered: GroupNotification[] } {
  const baseSeq = BigInt(now) * 1_000_000n;
  const states: readonly RequestState[] = ['pending', 'accepted', 'rejected'];
  const groupUins = [20001, 20002, 20003, 20004, 29999];
  const strangerUins = [30001, 30002, 30003, 30004, 30005, 30006, 30007, 30008, 30009, 30012];
  const comments = [
    '问题：在哪看见的这个群\n答案：Wesley-Young/Cecilia',
    '问题：常用开发语言\n答案：TypeScript',
    '',
    '朋友推荐进群交流前端和 Electron 开发经验，希望能一起学习！',
    '问题：加群目的\n答案：围观发版\n顺便学习一下插件架构',
  ];

  const normal: GroupNotification[] = [];
  for (let index = 0; index < 52; index++) {
    // Space mock events across minutes, hours, and days so list formatting shows clock, 昨天, and dates.
    const offsetSeconds = BigInt(index < 4 ? (index + 1) * 900 : index * 7200);
    const seq = (baseSeq - offsetSeconds * 1_000_000n - BigInt(index * 17)).toString();
    const groupUin = groupUins[index % groupUins.length] ?? 20001;
    const targetUin = strangerUins[index % strangerUins.length] ?? 30001;
    const initiatorUin = index % 3 === 0 ? 10001 : (strangerUins[(index + 3) % strangerUins.length] ?? 30002);
    const operatorUin = index % 2 === 0 ? 10001 : 10004;
    const state = index < 4 ? 'pending' : (states[index % states.length] ?? 'accepted');

    switch (index % 5) {
      case 0:
        normal.push({
          type: 'join-request',
          groupUin,
          seq,
          isFiltered: false,
          initiatorUin: targetUin,
          state,
          operatorUin: state === 'pending' ? null : operatorUin,
          comment: comments[index % comments.length] ?? '',
        });
        break;
      case 1:
        normal.push({
          type: 'invited-join-request',
          groupUin,
          seq,
          isFiltered: false,
          initiatorUin,
          targetUin,
          state,
          operatorUin: state === 'pending' ? null : operatorUin,
        });
        break;
      case 2:
        normal.push({
          type: 'admin-change',
          groupUin,
          seq,
          targetUin: index % 10 === 2 ? self.uin : 10004,
          isSet: index % 2 === 0,
          operatorUin: 10001,
        });
        break;
      case 3:
        normal.push({
          type: 'kick',
          groupUin,
          seq,
          targetUin,
          operatorUin,
        });
        break;
      default:
        normal.push({
          type: 'quit',
          groupUin,
          seq,
          targetUin,
        });
        break;
    }
  }

  const filtered: GroupNotification[] = Array.from({ length: 6 }, (_, index) => ({
    type: 'join-request',
    groupUin: groupUins[index % 3] ?? 20001,
    seq: (baseSeq - BigInt((index + 1) * 5400) * 1_000_000n - BigInt(index * 23)).toString(),
    isFiltered: true,
    initiatorUin: index % 2 === 0 ? 30010 : 30011,
    state: index < 3 ? 'pending' : 'rejected',
    operatorUin: index < 3 ? null : 10001,
    comment: index % 2 === 0 ? '批量加群验证信息' : '',
  }));

  return { normal, filtered };
}

const initialFriendCategories: readonly FriendCategory[] = [
  { id: 0, name: '我的好友', sortId: 0 },
  { id: 2, name: '同好', sortId: 1 },
  { id: 1, name: '教堂', sortId: 2 },
  { id: 3, name: '待整理', sortId: 3 },
];

const friends: Friend[] = [
  {
    uin: 10001,
    nickname: '劳伦斯',
    remark: '',
    bio: '今天也在帮塞西莉亚修内存泄漏。',
    qid: 'lawrence_dev',
    age: 22,
    gender: 'male',
    categoryId: 1,
    category: '教堂',
    doNotDisturb: false,
    specialCare: true,
  },
  {
    uin: 10002,
    nickname: 'Abel',
    remark: '阿贝尔',
    bio: '',
    qid: '',
    age: 0,
    gender: 'unknown',
    categoryId: 0,
    category: '我的好友',
    doNotDisturb: true,
    specialCare: false,
  },
  {
    uin: 10003,
    nickname: 'Hazelita',
    remark: '',
    bio: '在写一个很长很长的签名，用来看看悬浮窗里的签名会不会好好地换行，以及超过三行之后会不会被截断成省略号，再多写几个字凑够长度。',
    qid: 'hazelita',
    age: 20,
    gender: 'female',
    categoryId: 1,
    category: '教堂',
    doNotDisturb: false,
    specialCare: true,
  },
  {
    uin: 10004,
    nickname: 'Ras',
    remark: '拉兹',
    bio: '打完这把就去修样式细节。',
    qid: 'ras_dx',
    age: 21,
    gender: 'female',
    categoryId: 2,
    category: '同好',
    doNotDisturb: false,
    specialCare: false,
  },
  {
    uin: 10006,
    nickname: 'しゃま',
    remark: '',
    bio: '舞萌 DX、胶片与城市漫游。',
    qid: 'shama_dx',
    age: 19,
    gender: 'female',
    categoryId: 2,
    category: '同好',
    doNotDisturb: false,
    specialCare: false,
  },
  {
    uin: 10007,
    nickname: '乙姬',
    remark: '',
    bio: '循环歌单里全是音游收录曲。',
    qid: 'otohime_fm',
    age: 21,
    gender: 'female',
    categoryId: 2,
    category: '同好',
    doNotDisturb: false,
    specialCare: false,
  },
  {
    uin: 10008,
    nickname: 'シフォン',
    remark: '戚风',
    bio: '排版与交互强迫症。',
    qid: 'chiffon_ui',
    age: 20,
    gender: 'female',
    categoryId: 2,
    category: '同好',
    doNotDisturb: false,
    specialCare: false,
  },
];

const member = (uin: number, nickname: string, extra: Partial<GroupMember> = {}): GroupMember => ({
  uin,
  nickname,
  card: '',
  title: '',
  level: 1 + (uin % 80),
  role: 'member',
  joinedAt: 1_600_000_000 + (uin % 1000) * 86_400,
  lastSpokeAt: 0,
  mutedUntil: 0,
  specialConcerned: false,
  ...extra,
});

/** The first few speak in the mock's groups; the rest fill the member list. */
const speakers = 5;

const communityHandles: readonly { nickname: string; card?: string; title?: string }[] = [
  // Characters from Saint Cecilia and Pastor Lawrence
  { nickname: 'メル', card: 'メル | 测试', title: '占卜师' },
  { nickname: '丽贝卡' },
  { nickname: 'エリック' },
  { nickname: '吉赛尔伯特' },
  { nickname: 'フレデリカ', title: '初代圣女' },
  // Mascots and characters from maimai
  { nickname: 'みるく', card: 'みるく | 音游' },
  { nickname: 'ソルト' },
  { nickname: 'らいむ' },
  { nickname: 'れもん' },
  { nickname: 'でらっくま', title: 'DX' },
  { nickname: '黒姫' },
  { nickname: '理子' },
  // Realistic open-source / ACG community handles
  { nickname: 'kurokawa', card: 'kurokawa | Rust' },
  { nickname: 'nyaa_dev', card: 'nyaa_dev | 协议' },
  { nickname: 'しろは', card: 'しろは | 打包' },
  { nickname: 'かなで', title: '活跃' },
  { nickname: 'misaka0x' },
  { nickname: 'rin_chan' },
  { nickname: 'nanami' },
  { nickname: 'kurisu' },
  { nickname: 'tsukasa' },
  { nickname: 'hikari' },
  { nickname: 'aoi_rs' },
  { nickname: 'chiyo' },
  { nickname: 'kanna' },
  { nickname: 'こはる' },
  { nickname: 'minato' },
  { nickname: 'mayoi' },
  { nickname: 'しのぶ' },
  { nickname: 'yotsuba' },
  { nickname: 'みかん' },
  { nickname: 'akari' },
  { nickname: 'ゆめ' },
  { nickname: 'sora_io' },
  { nickname: 'kaze' },
  { nickname: 'frieren' },
  { nickname: '白桃乌龙', card: '白桃乌龙 | 摸鱼' },
  { nickname: '半糖去冰' },
  { nickname: '冰美式续命' },
  { nickname: '猫耳调试器', title: '活跃' },
  { nickname: '雪见大福' },
  { nickname: '红茶拿铁' },
  { nickname: '青柠苏打' },
  { nickname: '十六夜' },
  { nickname: '夜宵吃什么' },
  { nickname: '焦糖布丁' },
  { nickname: '海盐芝士' },
  { nickname: '深夜编译' },
  { nickname: '纸飞机' },
  { nickname: '云吞面' },
  { nickname: '薄荷糖' },
  { nickname: '抹茶拿铁' },
  { nickname: '星屑' },
  { nickname: '风铃草' },
  { nickname: '糯米团子' },
  { nickname: '摸鱼学家' },
  { nickname: '秋刀鱼' },
  { nickname: '铃兰' },
  { nickname: '银杏' },
  { nickname: '折纸' },
];

const members: GroupMember[] = [
  member(10001, '劳伦斯', { card: '劳伦斯 | 协议栈', role: 'owner', title: '黑牧师' }),
  member(10002, 'Abel'),
  member(10003, 'Hazelita', { title: '摸鱼' }),
  member(10004, 'ラス', { card: '拉兹 | UI', role: 'admin' }),
  member(3_889_000_001, '构建助手', { level: 0 }),
  member(self.uin, self.nickname, { role: 'admin' }),
  member(10006, 'しゃま'),
  member(10007, '乙姬', { title: '音游' }),
  member(10008, 'シフォン', { card: '戚风' }),
  member(10005, '一个名字特别特别特别长的群成员，长到要截断'),
  ...communityHandles.map((entry, index) =>
    member(10100 + index, entry.nickname, {
      ...(entry.card ? { card: entry.card } : {}),
      ...(entry.title ? { title: entry.title } : {}),
    }),
  ),
];

const groups: Group[] = [
  {
    uin: 20001,
    remark: '',
    name: 'Cecilia 开发组',
    memberCount: members.length,
    capacity: 200,
    createdAt: 1_616_000_000,
    description: '桌面 IM 客户端开发讨论，提 bug 请带上日志。',
    announcement: '本周五晚上八点发版，请大家提前合并分支，有问题在群里说。',
    msgMask: 'notify',
    wholeMuted: false,
  },
  {
    uin: 20005,
    remark: '',
    name: '设计评审',
    memberCount: 28,
    capacity: 200,
    createdAt: 1_696_000_000,
    description: '主题配色、图标规范与交互细节走查。',
    announcement: '',
    msgMask: 'notify',
    wholeMuted: false,
  },
  {
    uin: 20002,
    remark: '',
    name: '摸鱼小队',
    memberCount: members.length,
    capacity: 500,
    createdAt: 1_680_000_000,
    description: '',
    announcement: '',
    msgMask: 'receive',
    wholeMuted: false,
  },
  {
    uin: 20006,
    remark: '',
    name: '周末摄影小分队',
    memberCount: 42,
    capacity: 500,
    createdAt: 1_704_000_000,
    description: '周末扫街、日落机位分享与修图交流。',
    announcement: '',
    msgMask: 'notify',
    wholeMuted: false,
  },
  {
    uin: 20003,
    remark: '',
    name: '前端交流群',
    memberCount: members.length,
    capacity: 1000,
    createdAt: 1_690_000_000,
    description: '前端框架、构建工具和日常踩坑交流。',
    announcement: '',
    msgMask: 'assistant',
    wholeMuted: false,
  },
  {
    uin: 20004,
    remark: '',
    name: '闲置二手交易群',
    memberCount: members.length,
    capacity: 2000,
    createdAt: 1_700_000_000,
    description: '同城数码与外设闲置流转。',
    announcement: '',
    msgMask: 'assistant',
    wholeMuted: false,
  },
  {
    uin: 20007,
    remark: '',
    name: '往届校友通知群',
    memberCount: 318,
    capacity: 500,
    createdAt: 1_650_000_000,
    description: '校友会活动与周边通知。',
    announcement: '',
    msgMask: 'shield',
    wholeMuted: false,
  },
];

const lines = [
  '今天的构建又挂了',
  '我先看看日志',
  '周末有人一起吃火锅吗',
  '这个 bug 我能复现，稍等',
  '已经推上去了，看看这个仓库 https://github.com/Wesley-Young/Cecilia',
  '哈哈哈哈',
  '刚看了下最新版发布说明 https://github.com/electron/electron/releases/latest',
  '协议栈可以看看这个组织 https://github.com/LagrangeDev',
  '有人知道签名服务怎么配置吗？',
  '这个提交改了 JSON 兼容选项 https://github.com/LagrangeDev/acidify/commit/fcbf4e6c4df36a0350b50d01d3597e890fbd2ecc',
  '可以，晚上八点见',
];

/** History that exists before the mock starts, per conversation. */
const initialHistory = 300;

const svgUrl = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

const mockNudgeStarImg = svgUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#f59e0b" d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z"/></svg>',
);

const mockNudgeTemplates = [
  { action: '拍了拍', suffix: '的肩膀', actionImgUrl: '' },
  { action: '戳了戳', suffix: '的小脑袋', actionImgUrl: mockNudgeStarImg },
  { action: '', suffix: '的头', actionImgUrl: mockNudgeStarImg },
] as const;

const mockQrCodeUrl = 'https://xui.ptlogin2.qq.com/ssl/ptqrlogin?qrsig=cecilia-mock-session-preview-qrcode';

function placeholderQrCode(): string {
  const cells: string[] = [];
  for (let y = 0; y < 21; y++) {
    for (let x = 0; x < 21; x++) {
      if ((x * 7 + y * 13 + x * y) % 3 === 0) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 23 23"><rect x="-1" y="-1" width="23" height="23" fill="#fff"/><g fill="#111">${cells.join('')}</g></svg>`;
  return svgUrl(svg);
}

interface Picture {
  width: number;
  height: number;
  /** Animated: its dot spins. */
  sticker: boolean;
  hue: number;
  /** Optional rich SVG illustration preset for showcased conversations. */
  scene?: 'terminal' | 'sunset';
}

function terminalIllustration(width: number, height: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 560" width="${width}" height="${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e2230"/>
      <stop offset="100%" stop-color="#141722"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#60a5fa"/>
      <stop offset="100%" stop-color="#818cf8"/>
    </linearGradient>
  </defs>
  <rect width="960" height="560" fill="url(#bg)"/>
  <rect x="44" y="38" width="872" height="484" rx="20" fill="#181c28" stroke="#2c3347" stroke-width="2"/>
  <rect x="44" y="38" width="872" height="48" rx="20" fill="#202536"/>
  <rect x="44" y="66" width="872" height="20" fill="#202536"/>
  <circle cx="80" cy="62" r="7" fill="#f87171"/>
  <circle cx="104" cy="62" r="7" fill="#fbbf24"/>
  <circle cx="128" cy="62" r="7" fill="#4ade80"/>
  <text x="480" y="67" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="16">cecilia — pnpm typecheck &amp;&amp; pnpm build</text>
  <g font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="21">
    <text x="84" y="142" fill="#60a5fa">$</text>
    <text x="110" y="142" fill="#e2e8f0">pnpm typecheck &amp;&amp; pnpm lint &amp;&amp; pnpm build</text>
    <text x="84" y="192" fill="#4ade80">✓</text>
    <text x="112" y="192" fill="#cbd5e1">tsc --noEmit (node + web)</text>
    <text x="874" y="192" text-anchor="end" fill="#64748b">1.14s</text>
    <text x="84" y="236" fill="#4ade80">✓</text>
    <text x="112" y="236" fill="#cbd5e1">biome check — 0 errors, 0 warnings</text>
    <text x="874" y="236" text-anchor="end" fill="#64748b">0.28s</text>
    <text x="84" y="280" fill="#4ade80">✓</text>
    <text x="112" y="280" fill="#cbd5e1">electron-vite build (main / preload / renderer)</text>
    <text x="874" y="280" text-anchor="end" fill="#64748b">2.65s</text>
    <text x="84" y="324" fill="#4ade80">✓</text>
    <text x="112" y="324" fill="#cbd5e1">tsdown server bundle (out/server/index.mjs)</text>
    <text x="874" y="324" text-anchor="end" fill="#64748b">0.72s</text>
  </g>
  <rect x="84" y="370" width="792" height="110" rx="14" fill="#1e2436" stroke="#2c3550" stroke-width="1.5"/>
  <text x="116" y="410" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="16">常驻内存占用（空闲 7 天）</text>
  <text x="844" y="410" text-anchor="end" fill="#60a5fa" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="18" font-weight="600">88.4 MB</text>
  <rect x="116" y="432" width="728" height="14" rx="7" fill="#2a3249"/>
  <rect x="116" y="432" width="218" height="14" rx="7" fill="url(#accent)"/>
</svg>`;
  return svgUrl(svg);
}

function sunsetIllustration(width: number, height: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 600" width="${width}" height="${height}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#314174"/>
      <stop offset="48%" stop-color="#7c6c9c"/>
      <stop offset="78%" stop-color="#e59a7d"/>
      <stop offset="100%" stop-color="#f6c78e"/>
    </linearGradient>
    <radialGradient id="sun" cx="68%" cy="62%" r="28%">
      <stop offset="0%" stop-color="#fff4d6" stop-opacity="0.95"/>
      <stop offset="45%" stop-color="#ffd29d" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="#ffd29d" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#6b5c82"/>
      <stop offset="100%" stop-color="#222742"/>
    </linearGradient>
  </defs>
  <rect width="960" height="420" fill="url(#sky)"/>
  <rect width="960" height="420" fill="url(#sun)"/>
  <circle cx="652" cy="272" r="46" fill="#fff3d1" fill-opacity="0.92"/>
  <path d="M0 368 Q170 255 345 316 T720 296 T960 330 L960 420 L0 420 Z" fill="#595079" fill-opacity="0.72"/>
  <path d="M0 392 Q210 300 440 358 T840 326 T960 360 L960 420 L0 420 Z" fill="#3a375c" fill-opacity="0.88"/>
  <rect y="418" width="960" height="182" fill="url(#water)"/>
  <ellipse cx="652" cy="444" rx="112" ry="8" fill="#ffd9a8" fill-opacity="0.45"/>
  <ellipse cx="648" cy="472" rx="76" ry="5" fill="#ffd9a8" fill-opacity="0.32"/>
  <ellipse cx="654" cy="498" rx="44" ry="3.5" fill="#ffd9a8" fill-opacity="0.22"/>
  <path d="M0 418 Q240 432 480 416 T960 424 L960 434 L0 434 Z" fill="#252742" fill-opacity="0.55"/>
</svg>`;
  return svgUrl(svg);
}

/** A gradient picture; its file id is its JSON, so `getImageUrl` can draw it again. */
function placeholderImage({ width, height, sticker, hue, scene }: Picture): string {
  if (scene === 'terminal') return terminalIllustration(width, height);
  if (scene === 'sunset') return sunsetIllustration(width, height);
  const [x, y, r] = [width / 2, height / 3, Math.min(width, height) / 8];
  // Tall pictures get evenly spaced section markers so scrolling is easy to inspect in mock mode.
  const detail =
    height / width >= 2.5
      ? Array.from({ length: Math.floor(height / 400) }, (_, index) => {
          const top = index * 400;
          return `<rect x="48" y="${top + 48}" width="${width - 96}" height="304" rx="24" fill="#fff" fill-opacity=".18"/><text x="${width / 2}" y="${top + 220}" text-anchor="middle" fill="#fff" fill-opacity=".85" font-family="sans-serif" font-size="64">${index + 1}</text>`;
        }).join('')
      : sticker
        ? `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" fill-opacity=".8"><animateTransform attributeName="transform" type="rotate" from="0 ${x} ${height / 2}" to="360 ${x} ${height / 2}" dur="2s" repeatCount="indefinite"/></circle>`
        : `<circle cx="${width * 0.78}" cy="${height * 0.24}" r="${Math.min(width, height) * 0.32}" fill="#fff" fill-opacity=".14"/><path d="M0 ${height * 0.76} Q${width * 0.35} ${height * 0.54} ${width * 0.65} ${height * 0.7} T${width} ${height * 0.62} L${width} ${height} L0 ${height} Z" fill="#fff" fill-opacity=".16"/>`;
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 62% 62%)"/><stop offset="1" stop-color="hsl(${hue + 48} 60% 44%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>${detail}</svg>`,
  );
}

/** A landscape photo, a portrait one, a tall screenshot, or an animated sticker. */
function mockImage(at: number): Segment {
  const hue = (at * 47) % 360;
  const [width, height, sticker] = [
    [1200, 800, false],
    [900, 1600, false],
    [800, 3200, false],
    [240, 240, true],
  ][at % 4] as [number, number, boolean];
  const picture: Picture = { width, height, sticker, hue };
  return {
    type: 'image',
    fileId: JSON.stringify(picture),
    width,
    height,
    summary: sticker ? '[动画表情]' : '[图片]',
    subType: sticker ? 'sticker' : 'normal',
  };
}

function mockMarketFaceUrl(emojiId: string): string {
  const seed = Number.parseInt(emojiId.slice(-8), 16);
  const hue = Number.isNaN(seed) ? 0 : (seed * 83) % 360;
  return placeholderImage({ width: 300, height: 300, sticker: true, hue });
}

function mockMarketFace(at: number): Segment {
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

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.byteLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.byteLength, false);
  for (let index = 0; index < 4; index++) chunk[4 + index] = type.charCodeAt(index);
  chunk.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(chunk.subarray(4, 8 + data.byteLength)), false);
  return chunk;
}

/** Synthesizes a valid RGBA PNG sticker badge so mock custom faces exercise the real PNG caching and send pipeline. */
function synthesizeMockStickerPng(bg: readonly [number, number, number], variant: number): string {
  const size = 96;
  const raw = new Uint8Array(size * (1 + size * 4));
  const half = (size - 1) / 2;
  const radius = size * 0.44;
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - half;
      const dy = y - half;
      const dist = Math.hypot(dx, dy);
      const pixel = row + 1 + x * 4;
      if (dist > radius) continue;
      // Draw a simple cheerful face inside each colored sticker circle.
      const leftEye = Math.hypot(dx + 14, dy + 8) < 5;
      const rightEye = Math.hypot(dx - 14, dy + 8) < 5;
      const mouthDist = Math.hypot(dx, dy - 6);
      const smile =
        variant % 3 === 0
          ? dy > 8 && mouthDist > 12 && mouthDist < 17
          : variant % 3 === 1
            ? Math.abs(dy - 14) < 3 && Math.abs(dx) < 14
            : Math.hypot(dx, dy - 14) < 7;
      const dark = leftEye || rightEye || smile;
      raw[pixel] = dark ? 42 : bg[0];
      raw[pixel + 1] = dark ? 42 : bg[1];
      raw[pixel + 2] = dark ? 48 : bg[2];
      raw[pixel + 3] = dist > radius - 1.2 ? Math.round((radius - dist) * 210) : 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, size, false);
  view.setUint32(4, size, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = new Uint8Array(deflateSync(raw));
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const png = Buffer.concat(parts);
  return `data:image/png;base64,${png.toString('base64')}`;
}

function hslToRgb(h: number, s: number, l: number): readonly [number, number, number] {
  const hue = (((h % 360) + 360) % 360) / 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue * 6) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    hue < 1 / 6
      ? [c, x, 0]
      : hue < 2 / 6
        ? [x, c, 0]
        : hue < 3 / 6
          ? [0, c, x]
          : hue < 4 / 6
            ? [0, x, c]
            : hue < 5 / 6
              ? [x, 0, c]
              : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** Synthesizes a valid RGBA gradient PNG so mock SVG placeholders can flow through the real re-upload pipeline. */
function synthesizeMockPicturePng(picture: Partial<Picture>): string {
  const srcWidth = picture.width && picture.width > 0 ? picture.width : 120;
  const srcHeight = picture.height && picture.height > 0 ? picture.height : 90;
  const maxSide = 96;
  const scale = maxSide / Math.max(srcWidth, srcHeight);
  const width = Math.max(16, Math.round(srcWidth * scale));
  const height = Math.max(16, Math.round(srcHeight * scale));
  const hue = picture.hue ?? 205;
  const [r1, g1, b1] = hslToRgb(hue, 0.62, 0.62);
  const [r2, g2, b2] = hslToRgb(hue + 48, 0.6, 0.44);
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const t = (x / Math.max(1, width - 1) + y / Math.max(1, height - 1)) / 2;
      const pixel = row + 1 + x * 4;
      raw[pixel] = Math.round(r1 + (r2 - r1) * t);
      raw[pixel + 1] = Math.round(g1 + (g2 - g1) * t);
      raw[pixel + 2] = Math.round(b1 + (b2 - b1) * t);
      raw[pixel + 3] = 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = new Uint8Array(deflateSync(raw));
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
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

let cachedMockCustomFaces: CustomFace[] | undefined;
function getMockCustomFaces(): CustomFace[] {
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

const mockImageMimeTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
} satisfies Record<ImageFormat, string>;

function synthesizeMockMarketFacePng(emojiId: string): string {
  const seed = Number.parseInt(emojiId.slice(-8), 16);
  const index = Number.isNaN(seed) ? 0 : Math.abs(seed);
  const hue = (index * 83) % 360;
  return synthesizeMockStickerPng(hslToRgb(hue, 0.72, 0.72), index);
}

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

function buildMockMarketFacePackages(): MarketFacePackage[] {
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

function buildMockMarketFaces(emojiPackageId: number, fetchKeys: boolean): MarketFace[] {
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

const mockFaceDetails: FaceDetail[] = [
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
];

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

function mockFaceMessage(at: number): Segment[] {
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

const mockFiles: readonly { name: string; size: number }[] = [
  { name: 'Cecilia 架构设计与协议说明_v2.4.pdf', size: 4_620_288 },
  { name: '2026年第四季度产品研发规划与版本排期详细清单（最终修订版）.docx', size: 1_342_510 },
  { name: '性能基准测试数据.xlsx', size: 518_400 },
  { name: '桌面端设计评审汇报.pptx', size: 9_845_120 },
  { name: 'cecilia-logs-20261201.zip', size: 44_302_336 },
  { name: '交互动效录屏_高帧率.mp4', size: 134_217_728 },
  { name: '提示音采样_母带.flac', size: 31_457_280 },
  { name: 'SegmentView.tsx', size: 14_820 },
  { name: 'Cecilia-0.4.0-arm64.dmg', size: 162_529_280 },
  { name: '启动页设计稿.psd', size: 19_482_100 },
  { name: '更新日志.txt', size: 4_920 },
  { name: 'backup.dat', size: 782_336 },
];

function mockFile(at: number): Segment {
  const sample = mockFiles[Math.abs(at) % mockFiles.length] ?? { name: 'backup.dat', size: 782_336 };
  return {
    type: 'file',
    fileId: `mock-file-${at}`,
    name: sample.name,
    size: sample.size,
    hash: `mock-hash-${at}`,
  };
}

const mockRecordDurations = [3, 8, 18, 42] as const;

const mockVoiceTranscripts = [
  '刚看了一下，深浅色和主题色下表现都挺正常的。',
  '行，那我待会儿把打包好的版本传上去。',
  '收到，等会儿开会的时候顺便过一下这个细节。',
  '声音听着没问题，音量也刚好。',
] as const;

function mockRecord(at: number): Segment {
  const index = Math.floor(Math.abs(at) / 10) % mockRecordDurations.length;
  const duration = mockRecordDurations[index] ?? 8;
  return {
    type: 'record',
    fileId: `mock-record:${duration}:${index}`,
    duration,
  };
}

const mockVideoDurations = [14, 42, 75, 198] as const;

/** Pre-encoded VP8 keyframes (320x180 landscape and 180x320 portrait) for playable WebM mock clips. */
const mockVp8Frames = {
  landscape: [
    'cBsAnQEqQAG0AAYHCIWFiJmEiBgDu4MlCi6C/qyv9Bf4YvFoT8Vx7RVO/4sNgHbA+YHyQP2r1gH0AXJasVlCBCkfeQncyVWlByogBV41yEa5ObnQiNcon3vpFotfJMQK2whTK9kYVfOXaoL4PVEAPB0nXIAMkGaY/blpmp1NXGRlLsrNPY/mh2RtNumLssIUzpNdvGtz4OkLVf76ju8mZj55b3VaN4Hbtld2tkYtuEhF9XTF3SSlG82J3wEC1BS7K6ztzG6nXZ289cghF3H0gJTa7w9WjpDmrjSNB3SfebbhohsdoP6wuNXwFA3VNhMrTED1Tt0cCvnwgMQlA967fECHiHBL9G9+Ocf2h2jdIFcYHCFK20MaGNPdEAwM30sivx1OqyFptAum2BZionnyPAJjyZ3XiV0r0M9tVCXueRUUYEo6XLn3kcWhoqthNbDAQ0C1CB3USFYY14ZerrRcdC42sksdvfFKVQ5pRehMR0yzBp5DXGtodjZYQkw+K6o426A1JGo8Pu4i8iLFePT6wEFuCM+F7+uRv1zY7hOcFC3p8yasvd3UJgPW3KKNByaUcD4ASUT0Hig4SQuImq4sxUG0gleSZuHadJbk8XMQbi6q7G+wJKK1ne5qyzxX/24jWO5l3u5M+rDlf9daGXRVpw2pZmWZ/frofM+L5bZLSzQv92BEo0HQtMMr8B4XYx69Gx+PMnu0avXVrTyW9brZXWS4a0DLtZuWE/3u3ilxy451YjG5O7aPMaOcFQB1GvlB2ZB62TotbQgQDsMmJUKzh14WaGyI9JNhnUnWPJBwMXRWjt/XFABqJNT42HifUMExkLyzN4kA+XX/TtktZA/cpQUTmr3mTWNt9ylPt/IVGuZwWdLRKYtCsMdeQA==',
    'cBoAnQEqQAG0AAWHCIWFiJmEiBgDu4MlCd6CtUlBbuqr+aH4HFoYhBbkc2AdsldrfoAuPjYnKDV1o7NBW9BW9BW9CE5gK4zy5Jr69XLt0PfC7h29TRLdI23raQ1LUawKH9ofRcz9d9eqF0mciKkOuYLy5Q3K4k6yDMmI0+zpsf5Dvcu/VuZTIhUczd9YyNcLsoZLE9+o7z9QMemPKN/wMIS5TDHEEKL8fgjYrZ9D4IYWz+3SwN6Ui9TCfi4oNK2QG5DD6wRmVzEg/+6WW3pYz9d9e86e3AhDhVQ1QUD+q3tQi413WRZAEZgEXg88g4bQwmTUaxDGwugKUSf3qnyatRrFHTf0MRPyKCSyBJMADam2jW3Fkw1jhthhPLdUiy94IGUs0N1E+kFK4BIx+pg8vMAEUKImML5MDK8dYw6Y0bb1HBA/D72HAuXyBvx22tzrsbaeVNZ7xOT0mo5/QHiXs/Ae8yWqcxI3g99YMakVkAPGqov3p/uvyIbW4IcOBf+sNqtweIhq5RcCWAMhAf12dGCQ3LNmje0CzOmiUTylkaKEf3E7TpyRsIpN0QMi9pFugqI4vMN1mCSASRLbI8TaIfA6ImjfJjgO2ctt9zv81eBENEU3xjGEANnwWI/K6bodRVM30rMP1G2DGzxZBvL+35yVMCcqpfhXOMIB+kLW5E/UX5lYWLEVe4UXsCEWMd6G0KIX02zlIRU79Xfmy6c/Qs2T7NSlO/elMOCCHR7yNEoCTlP7RRaN89zxfFnXfjszVfJlQRTA5Ult8OverfxKwUTjq8LbBezfsoPTGazjlr4mg/BnjM+XeujFdYbwDISEHAxdFaOxDj3QOL7y/ght+bNgbZiZeTGaF8iP0Cv1kX9IARpi8VmMVuvkK4vuxmGLy+ovij/xsAGWI4gKNKXppvMJkpLRWvjt+iNMFTUkukTA',
    '0BgAnQEqQAG0AAWHCIWFiJmEiBgDu4MlCJuqTN2Ex/9O+2tD7KysVlBriOWNX8o6K8yC0n9+X+6SiCmpC0n55xDTLbV+cIxKOCwno4L4L+P48Je1AEFU5jDMHrVOxrDJqZuGyfp+S9YnSB8YGBsv1muNP4sCHSc+IvD+HXzUmmclXmRAFmp9gwUGMruv+DegmVmAa5uluz75/ITGoMumYCV7ubYwBSgmuZZe5dxlof4c3hROGPBOpvYs/mrQ1Ca3Ai/YYJgPSkqcRg5gQbwQAP6qX0JuwfiYs6Vz9BQfUVMHfrtjUCXHvvAQEkKKggTJcvDnUOTqI9m0zTCLG4Uf8p+KNVY9HemPdI3KFdrpQo0/+uGu/TcSgt+Uk3ZekR4l0gOjb7HP4PVzH+y6Nzt07c1rh1Dw2gixpPkCbDxEcLYyMb4oWYYjM5RPVJz2tvzPIqWzjjbH8Zb1fA13uXtNa/kUC6wVHqZy8WumqU/jjFF3OvGox3MrbWW+L7VNjBmcyCo8d4/GMRlUtJMXf8M0tvw6pRbH96/jb4bdPvBwlKa4+l4EdVpdWLb1pbwCfzs1ciZUppmFZMqlrCcSuFJ+W/a6fh1GjxFHpszBPijDzZmFkHPQ193g7lRs4bY792K1ynDhrS1TN2jHBz3utcZmbABdNcxe86e/u3VWkLq7tnhVks47L4nOrM4WlEsdS2iGLS9q7s4OvXdDPA24L9yX98KwW41n/lBkyy4Im0H9A/YL4ulDtUITLFzGCvY5ULpRBNnX6j6E0l/djbcM5NfzEm0LEwEWrB6sPI3I+syqgSTIZlv6roiBuCA=',
  ],
  portrait: [
    'kBsAnQEqtABAAQYHCIWFiJmEiBgDu4MlCT6C/pSx9Bf/4u+m/J/7X+A603o9Rz+cD+HN4D5gegD/zT8EWQ7JK1YXUcI7mbdpNZid7zGuiivg3yquqKi6zE73mNn3RwfqOEd0Z1BP6wLsQO95jXGgoM8aR3J16JzlS3AarUrWUClYLnBwQSlwGS36MmBgKcKhJ5uu444wSKIiRWjGs3XxI82V6J0Jjt8yoHFMx/yLFOtmKsMFuW+kxXb1Tah1GjrnjSO+OVpOd7zGuMa9QOsxO8gVgVAEwahzG4BQRdukzpjiEtlkbQD+sLiG0tJNRTUGyqN3tLMZkP6ysIXYu4MTC8LVC0B8pXM8Hv1cvXGQvuLKvkThMtphijjkyv0oUwq91Q6yzsbmp6SxeoV++czSizpkR726EwywZUr/rjZpsjF2HfZ+aymRKxxSs4JlvQ/rF/TgZEdUOcC2pTzHjHjV80OQcwJTzTA8SgkUVPnCwbEBxHVydBA6Tz/DHYSRwKA6XZR9cjbdzd/3t687+hH8WzFkeK7HZerX87uzU4WRWhS+ZEq5w43Hav5UrQJf9C0QE2cubunMMMPTHyEICe8S+4WBBg71sBMdJtCcGh0T9OC1G7YwvTSZz9WhEf4a6ljt78imsQfs0c/RvICEsdVBgTtT04m/c0tFBUSx1Zx1Safd2NOnoXiuahU05eoiNTm4/LaBKC1rWjtIZ4bYb/z6RojHtqP6pd4wnH1/wsBd6Gg8jEaH5XHExFj8Vk3KGrfeVmGRAlk7H6VHfVSo/pPxWLkZCUsjnQBFjIapSQtBSubbSWyN5LoUpDE/VYIFosWhZ9QvRMA=',
    'sBoAnQEqtABAAQQHCIWFiJmEiBgDu4MlCw7B2Ex8dP8vYQRK/IGA/IbsA7YHns1LTKCnRzFk34/TWSPFulOAuu22+zNMP4APjGg8psPSDI/YZFPUWmQAOFjWwrFAqmjglPTOU8kBrN+A+5pYd7wk7E58nhgISR/csMuOPhyiCxoeGcMtsIceGseSbw4nYLRcMkaya+CeWPAlB95SQwRfZ4CC3gS+wZ5rhwkedg38CAS6s8f45dHkYkkJeQMesSUCcG2ohlhQA5dE4bDB6VYeXrks7Kl3QLhtQJPbCDkMgP6re0k6A0PDDJ6zGFKInQ0hH7dpG/R16pxFYkDE2Uqj9y2pPAzNNcD5MYIc8OjBOEZIBkAdRgFKnawbZaT/u3NQ/NODsS6bhwY2MdwTOezLtFXZZx9PAyjchVEg3iSpdLLcdTf4BKlNg26hZ2SO5aVdDxKeDJgEh0/2QNPp4twkaMYyzS6fItpqH+fbqdf1LrVE8zA4yrH7wrGAQAVrod1p3mx8NlxC9uLwzLGLTnJyrk0E8XQpK268FJa5ODNLKQiHAJADJLDnUX70/3X+lK5l16YC+D8eDYlZmqfInaY37WPxqdV8G/VFZg5EK3bK/V0ozxXQY6QomBHc13bwSx+8es2Jey1Wta1nu0YIGLia0SZLSyoyEtfkpqCleMmdrz1wwbtxwPjlI/PN8ox9CYs/7TmVbeZGvIM96ljFhuKRpvpHA8RGbCfqoG7qzxzWD6wh2+IyuI5uZXZ58kf+WAFqIh++TCZJJiDKPFQPNsTDYsUQH9ahGqdog27jQRCqrqaRrGmsP6SxxOKha6CvbrTb0Ya2AZRcLGfg512Bn5ejgyPQ6HTdLlusQI3XIBnwrv0I0LbaOBdhkUtFBocM549cjKeKGM/MkkGzGB8rMS3tG9jZIeA=',
    '8BgAnQEqtABAAQWHCIWFiJmEiBgDu4MlCiulTHWE1///+n+eigDvC6ZjR8FuimnsNiOB2bFpClrb7FH2sT0pyP8irB7+wMAuyXfl+NJqlGIdF9YnpGWnFAMGrpr5qtXINifYQMNY0ZqRSSdc1ePfulZ9W0K81imbdAM4uMwnrfNSZXdbJfFIP5/+PPl27yx8cqVHjeRhe/uvLEoSkdJCnLWeRworfdzWi68Ih8iuRE2hZ2A0wte1jk1cMIycOjWt8xpHDKJLplePO3cgAkp3ikD+qmG2nogLGjYufOGI5xgWdKQy2srZKrlv3XRBSC1nL4co/WpXFNmjsczboIdpUQOqLBdw73EFXPHeunc80zvLbLyNcK6Ws7ysDKZiGQYiU9ay+g2/SW5VKKlFiLVj1///frJscxZQZppIpuaLaM5DZ0c+JIss+FDancc4eb2/v/pEqhY3jkfC5xoPAbyc89Q3dK0PM7kNBOd0hjegzXQ7yeQNluTlMmt/TkiOZsQmpeD/reN8LO/nFbYi/mRpvvD6Ip+L3yMCAPyTHRoH+vxTa2+VnGqSU7NKY1mG7Ga0gRD57/RLM9cJEL63DN1JF9gkxpOb4lGTka4UZNgFGY3LEWSebKQ7d+Ux54lAzl9SQeNXK0JNAI3RLNv4QpUQ8mLmg3Pp6GzBEXNhSN+baBM3YXQjpj58elGSlaCSVNaOwQz5CF8sx6GCqBAM3GK+pi5N6eZ3ItG2DgjpVaYjroLwkC1/iA0nEEj6fVDvHOVmjUttA45mRt5wCE664EWQnTHPB9IcAXJmvgH3HzDe+XHBISG/6tTTmlLfHN4A',
  ],
} as const;

function ebmlVint(value: number): Uint8Array {
  if (value < 0x7f) return Uint8Array.from([0x80 | value]);
  if (value < 0x3fff) return Uint8Array.from([0x40 | (value >> 8), value & 0xff]);
  if (value < 0x1fffff) return Uint8Array.from([0x20 | (value >> 16), (value >> 8) & 0xff, value & 0xff]);
  return Uint8Array.from([0x10 | (value >> 24), (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function ebmlEl(id: readonly number[], data: Uint8Array): Uint8Array {
  return concatBytes([Uint8Array.from(id), ebmlVint(data.byteLength), data]);
}

function ebmlUint(id: readonly number[], value: number): Uint8Array {
  const bytes: number[] = [];
  let remaining = value;
  do {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  } while (remaining > 0);
  return ebmlEl(id, Uint8Array.from(bytes));
}

function ebmlFloat64(id: readonly number[], value: number): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setFloat64(0, value, false);
  return ebmlEl(id, buf);
}

function ebmlAscii(id: readonly number[], text: string): Uint8Array {
  return ebmlEl(id, Uint8Array.from(Buffer.from(text, 'ascii')));
}

/** Muxes pre-encoded VP8 keyframes into a seekable WebM clip of `durationSec` seconds for mock video playback. */
function synthesizeMockWebm(portrait: boolean, durationSec: number): Uint8Array {
  const [width, height] = portrait ? [180, 320] : [320, 180];
  const frames = (portrait ? mockVp8Frames.portrait : mockVp8Frames.landscape).map((b64) =>
    Uint8Array.from(Buffer.from(b64, 'base64')),
  );
  const seconds = Math.max(2, Math.min(30, Math.round(durationSec)));
  const durationMs = seconds * 1000;

  const header = ebmlEl(
    [0x1a, 0x45, 0xdf, 0xa3],
    concatBytes([
      ebmlUint([0x42, 0x86], 1),
      ebmlUint([0x42, 0xf7], 1),
      ebmlUint([0x42, 0xf2], 4),
      ebmlUint([0x42, 0xf3], 8),
      ebmlAscii([0x42, 0x82], 'webm'),
      ebmlUint([0x42, 0x87], 4),
      ebmlUint([0x42, 0x85], 2),
    ]),
  );

  const info = ebmlEl(
    [0x15, 0x49, 0xa9, 0x66],
    concatBytes([
      ebmlUint([0x2a, 0xd7, 0xb1], 1_000_000),
      ebmlFloat64([0x44, 0x89], durationMs),
      ebmlAscii([0x4d, 0x80], 'Cecilia'),
      ebmlAscii([0x57, 0x41], 'Cecilia'),
    ]),
  );

  const videoTrack = ebmlEl([0xe0], concatBytes([ebmlUint([0xb0], width), ebmlUint([0xba], height)]));
  const tracks = ebmlEl(
    [0x16, 0x54, 0xae, 0x6b],
    ebmlEl(
      [0xae],
      concatBytes([
        ebmlUint([0xd7], 1),
        ebmlUint([0x73, 0xc5], 1),
        ebmlUint([0x83], 1),
        ebmlAscii([0x86], 'V_VP8'),
        videoTrack,
      ]),
    ),
  );

  const clusters: Uint8Array[] = [];
  const cuePoints: Uint8Array[] = [];
  let clusterOffset = info.byteLength + tracks.byteLength;
  for (let sec = 0; sec <= seconds; sec += 1) {
    const timecode = sec * 1000;
    const frame = frames[sec % frames.length] ?? frames[0];
    if (!frame) continue;
    const block = ebmlEl([0xa3], concatBytes([Uint8Array.from([0x81, 0x00, 0x00, 0x80]), frame]));
    const cluster = ebmlEl([0x1f, 0x43, 0xb6, 0x75], concatBytes([ebmlUint([0xe7], timecode), block]));
    cuePoints.push(
      ebmlEl(
        [0xbb],
        concatBytes([
          ebmlUint([0xb3], timecode),
          ebmlEl([0xb7], concatBytes([ebmlUint([0xf7], 1), ebmlUint([0xf1], clusterOffset)])),
        ]),
      ),
    );
    clusters.push(cluster);
    clusterOffset += cluster.byteLength;
  }

  const cues = ebmlEl([0x1c, 0x53, 0xbb, 0x6b], concatBytes(cuePoints));
  const segment = ebmlEl([0x18, 0x53, 0x80, 0x67], concatBytes([info, tracks, ...clusters, cues]));
  return concatBytes([header, segment]);
}

/** A landscape or portrait video whose `thumbFileId` encodes the mock cover artwork. */
function mockVideo(at: number): Segment {
  const index = Math.floor(Math.abs(at) / 10) % mockVideoDurations.length;
  const portrait = index % 2 === 1;
  const [width, height] = portrait ? [720, 1280] : [1280, 720];
  const hue = (at * 61 + 190) % 360;
  const thumb: Picture = { width, height, sticker: false, hue };
  return {
    type: 'video',
    fileId: `mock-video:${at}`,
    thumbFileId: JSON.stringify(thumb),
    duration: mockVideoDurations[index] ?? 18,
    width,
    height,
  };
}

/** Synthesizes a soft pentatonic chime in 24 kHz mono s16le PCM and encodes it as Tencent SILK V3. */
async function synthesizeMockSilk(durationSec: number, variant: number): Promise<Uint8Array> {
  const sampleRate = 24_000;
  const seconds = Math.max(1, Math.min(60, Math.round(durationSec)));
  const totalSamples = seconds * sampleRate;
  const pcm = new Int16Array(totalSamples);
  // C major pentatonic notes so seeking across the progress bar produces an audible progression.
  const notes = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25];
  const noteDuration = 0.5;
  for (let index = 0; index < totalSamples; index++) {
    const t = index / sampleRate;
    const step = Math.floor(t / noteDuration);
    const localT = t - step * noteDuration;
    const freq = notes[(step + variant) % notes.length] ?? 329.63;
    const attack = Math.min(1, localT / 0.02);
    const decay = Math.exp(-localT * 4.5);
    const sample =
      (Math.sin(2 * Math.PI * freq * t) * 0.7 + Math.sin(2 * Math.PI * freq * 2 * t) * 0.2) * attack * decay;
    pcm[index] = Math.round(sample * 11_000);
  }
  const encoded = await encodeSilk(pcm, sampleRate);
  return encoded.data;
}

function mockForward(at: number): Segment {
  if (at % 20 === 4) {
    return {
      type: 'forward',
      resId: 'mock-forward-main',
      title: '群聊的聊天记录',
      preview: [
        '劳伦斯: 构建总算过了',
        '劳伦斯: 刚刚还顺手把图片预览的缩放修了一下',
        'Hazelita: 效率这么高？截图发来看看',
        '拉兹: [图片]',
      ],
      summary: '查看5条转发消息',
    };
  }
  return {
    type: 'forward',
    resId: 'mock-forward-long',
    title: 'Cecilia 开发组的聊天记录',
    preview: [
      'Abel: 有人知道签名服务怎么配置吗？',
      '劳伦斯: 在设置里的账号页填地址就行',
      '一个名字特别特别特别长的群成员，长到要截断: 顺便记得把 Token 也填上，不然接口会返回 401',
      'Hazelita: [动画表情]',
    ],
    summary: '查看8条转发消息',
  };
}

function mockLightAppIcon(hue: number, label: string): string {
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="hsl(${hue} 70% 52%)"/><text x="16" y="21" text-anchor="middle" fill="#fff" font-size="16" font-family="sans-serif" font-weight="600">${label}</text></svg>`,
  );
}

function encodeBase64Utf8(value: string): string {
  return Buffer.from(value, 'utf-8').toString('base64');
}

function mockLightApp(at: number): Segment {
  const variant = Math.floor(Math.abs(at) / 10) % 7;
  if (variant === 0) {
    return {
      type: 'light-app',
      appName: 'com.tencent.tuwen.lua',
      payload: JSON.stringify({
        app: 'com.tencent.tuwen.lua',
        prompt: '[分享] Electron 45 发布说明',
        meta: {
          news: {
            title: 'Electron 45 发布：更快启动与全新安全沙箱改进',
            desc: '升级至 Chromium 146 与 Node 24，进一步收紧预加载脚本与跨进程通信边界。',
            preview: placeholderImage({ width: 640, height: 400, sticker: false, hue: 220 }),
            tag: 'GitHub',
            tagIcon: mockLightAppIcon(230, 'G'),
            jumpUrl: 'https://github.com/electron/electron/releases',
          },
        },
      }),
    };
  }
  if (variant === 1) {
    return {
      type: 'light-app',
      appName: 'com.tencent.miniapp_01',
      payload: JSON.stringify({
        app: 'com.tencent.miniapp_01',
        prompt: '[QQ小程序] 哔哩哔哩',
        meta: {
          detail_1: {
            title: '哔哩哔哩',
            desc: '【从零造一个桌面 QQ 客户端】Electron + Kysely 架构拆解与踩坑实录',
            icon: mockLightAppIcon(335, 'B'),
            preview: placeholderImage({ width: 640, height: 400, sticker: false, hue: 335 }),
            url: 'www.bilibili.com/video/BV1xx411c7mD',
          },
        },
      }),
    };
  }
  if (variant === 2) {
    return {
      type: 'light-app',
      appName: 'com.tencent.music.lua',
      payload: JSON.stringify({
        app: 'com.tencent.music.lua',
        prompt: '[音乐] 群青 - YOASOBI',
        meta: {
          music: {
            title: '群青',
            desc: 'YOASOBI',
            preview: placeholderImage({ width: 480, height: 480, sticker: false, hue: 205 }),
            tag: '网易云音乐',
            tagIcon: mockLightAppIcon(355, '♪'),
            jumpUrl: 'https://music.163.com/#/song?id=1472480890',
            musicUrl: '',
          },
        },
      }),
    };
  }
  if (variant === 3) {
    return {
      type: 'light-app',
      appName: 'com.tencent.contact.lua',
      payload: JSON.stringify({
        app: 'com.tencent.contact.lua',
        prompt: '[推荐群聊] Cecilia 开发组',
        meta: {
          contact: {
            nickname: 'Cecilia 开发组',
            contact: '桌面 IM 客户端开发讨论，提 bug 请带上日志',
            avatar: placeholderImage({ width: 400, height: 400, sticker: false, hue: 175 }),
            tag: '群名片',
            jumpUrl: 'mqqapi://card/show_pslcard?card_type=group&src_type=internal&source=sharecard&uin=20001',
          },
        },
      }),
    };
  }
  if (variant === 4) {
    const seq = `${Math.floor(Date.now() / 1000)}000123`;
    return {
      type: 'light-app',
      appName: 'com.tencent.tuwen.lua',
      payload: JSON.stringify({
        app: 'com.tencent.tuwen.lua',
        prompt: '[链接]邀请你加入群聊',
        bizsrc: 'qun.invite',
        meta: {
          news: {
            title: '邀请你加入群聊',
            desc: '邀请你加入群聊“Cecilia 体验群”，进入可查看详情。',
            preview: placeholderImage({ width: 400, height: 400, sticker: false, hue: 260 }),
            tag: '邀请加群',
            tagIcon: mockLightAppIcon(260, '群'),
            jumpUrl: `mqqapi://group/invite_join?src_type=internal&version=1&groupcode=20099&msgseq=${seq}&groupname=${encodeURIComponent('Cecilia 体验群')}&senderuin=10001&receiveruin=${self.uin}`,
          },
        },
      }),
    };
  }
  if (variant === 5) {
    const content =
      '本周五晚上八点发版，请大家提前合并分支，有问题在群里说。\n\n发版前请完成以下检查：\n1. 跑一遍 pnpm typecheck && pnpm lint && pnpm build\n2. 确认深色模式与最小窗口下无布局错位\n3. 更新日志已补充完毕';
    return {
      type: 'light-app',
      appName: 'com.tencent.mannounce',
      payload: JSON.stringify({
        app: 'com.tencent.mannounce',
        view: 'main',
        ver: '1.0.0.43',
        prompt: '[群公告]本周五晚上八点发版，请大家提前合并分支，有问题在群里说。…',
        config: {
          ctime: Math.floor(Date.now() / 1000) - 3 * 3600,
          forward: 0,
        },
        extra: {
          app_type: 1,
          appid: 1101236949,
          uin: 10001,
        },
        meta: {
          mannounce: {
            cr: 1,
            encode: 1,
            fid: 'mock-announce-1',
            gc: '20001',
            pic: [
              {
                url: placeholderImage({ width: 1200, height: 675, sticker: false, hue: 215 }),
                width: 1200,
                height: 675,
              },
            ],
            text: encodeBase64Utf8(content),
            title: encodeBase64Utf8('群公告'),
            tw: 1,
            uin: '10001',
          },
        },
      }),
    };
  }
  return {
    type: 'light-app',
    appName: 'com.tencent.plaintext.lua',
    payload: JSON.stringify({
      app: 'com.tencent.plaintext.lua',
      prompt: '[QQ空间] 周末一起吃火锅的同学记得勾一下时间',
      meta: {
        feed: {
          content: '周末一起吃火锅的同学记得在文档里勾一下时间，周六晚上六点老地方见。',
          tagName: 'QQ 空间',
          tagIcon: mockLightAppIcon(42, '★'),
          jumpUrl: 'https://user.qzone.qq.com/',
        },
      },
    }),
  };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Fixed local wall-clock timestamp relative to today, so mock screenshots show realistic, deterministic times. */
function showcaseClock(hour: number, minute: number, dayOffset = 0): number {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  if (dayOffset !== 0) date.setDate(date.getDate() + dayOffset);
  return Math.floor(date.getTime() / 1000);
}

interface ScriptedTailEntry {
  /** Offset back from `base` (`0` is the newest message). */
  offset: number;
  senderUin: number;
  /** Local wall-clock hour (0–23). */
  hour: number;
  /** Local wall-clock minute (0–59). */
  minute: number;
  /** Day offset relative to today (`-1` for yesterday). */
  dayOffset?: number;
  segments: Segment[];
  /** Optional `offset` of an earlier scripted entry in the same peer to quote. */
  replyOffset?: number;
}

const showcaseTerminalImage: Segment = {
  type: 'image',
  fileId: JSON.stringify({ width: 960, height: 560, sticker: false, hue: 220, scene: 'terminal' } satisfies Picture),
  width: 960,
  height: 560,
  summary: '[图片]',
  subType: 'normal',
};

const showcaseSunsetImage: Segment = {
  type: 'image',
  fileId: JSON.stringify({ width: 960, height: 600, sticker: false, hue: 28, scene: 'sunset' } satisfies Picture),
  width: 960,
  height: 600,
  summary: '[图片]',
  subType: 'normal',
};

const showcaseSunsetVideo: Segment = {
  type: 'video',
  fileId: 'mock-video:showcase-sunset',
  thumbFileId: JSON.stringify({ width: 1280, height: 720, sticker: false, hue: 24, scene: 'sunset' } satisfies Picture),
  duration: 24,
  width: 1280,
  height: 720,
};

/** Hand-crafted recent tails so the showcase group and conversation list read like real, natural chats. */
const scriptedTails: ReadonlyMap<string, readonly ScriptedTailEntry[]> = new Map([
  [
    'group:20001',
    [
      {
        offset: 8,
        senderUin: 10001,
        hour: 19,
        minute: 56,
        segments: [
          { type: 'text', text: '远程无头服务端刚在 NAS 上跑了一周，常驻内存一直稳在 90 MB 左右，省心太多了' },
        ],
      },
      {
        offset: 7,
        senderUin: 10004,
        hour: 20,
        minute: 1,
        segments: [
          {
            type: 'file',
            fileId: 'mock-file-arch-v24',
            name: 'Cecilia 架构设计与协议说明_v2.4.pdf',
            size: 4_620_288,
            hash: 'mock-hash-arch-v24',
          },
        ],
      },
      {
        offset: 6,
        senderUin: 10003,
        hour: 20,
        minute: 8,
        segments: [
          {
            type: 'text',
            text: '刚看了下最新提交，几个主题色的对比度都调顺了 https://github.com/Wesley-Young/Cecilia',
          },
        ],
      },
      {
        offset: 5,
        senderUin: self.uin,
        hour: 20,
        minute: 13,
        replyOffset: 6,
        segments: [{ type: 'text', text: '嗯，黄色主题的文字和焦点环也一起对齐了，深浅色下都能看清' }],
      },
      {
        offset: 4,
        senderUin: 10002,
        hour: 20,
        minute: 17,
        segments: [{ type: 'record', fileId: 'mock-record:8:1', duration: 8 }],
      },
      {
        offset: 3,
        senderUin: 10001,
        hour: 20,
        minute: 21,
        segments: [showcaseTerminalImage],
      },
      {
        offset: 2,
        senderUin: self.uin,
        hour: 20,
        minute: 25,
        segments: [{ type: 'text', text: '类型检查和构建全过了，等会儿把安装包传到 Releases' }],
      },
      {
        offset: 1,
        senderUin: 10004,
        hour: 20,
        minute: 27,
        segments: [{ type: 'text', text: '好耶，辛苦啦！这版打磨得真舒服' }],
      },
      {
        offset: 0,
        senderUin: 10001,
        hour: 20,
        minute: 28,
        segments: [{ type: 'text', text: '今晚发版前我再把深浅色模式和最小窗口过一遍' }],
      },
    ],
  ],
  [
    'friend:10001',
    [
      {
        offset: 1,
        senderUin: 10001,
        hour: 20,
        minute: 21,
        segments: [{ type: 'text', text: '对了，新的应用图标配色你觉得怎么样？' }],
      },
      {
        offset: 0,
        senderUin: 10001,
        hour: 20,
        minute: 22,
        segments: [{ type: 'text', text: '我把导出的 PNG 放共享目录里了' }],
      },
    ],
  ],
  [
    'group:20005',
    [
      {
        offset: 1,
        senderUin: 10004,
        hour: 19,
        minute: 59,
        segments: [{ type: 'text', text: '圆角和阴影层级统一之后，设置页看起来清爽很多' }],
      },
      {
        offset: 0,
        senderUin: 10003,
        hour: 20,
        minute: 6,
        segments: [{ type: 'text', text: '暗色模式的分割线透明度调成现在的刚好' }],
      },
    ],
  ],
  [
    'friend:10004',
    [
      {
        offset: 1,
        senderUin: 10004,
        hour: 19,
        minute: 38,
        segments: [{ type: 'text', text: '周末要不要去新开的那家手冲咖啡店坐坐？' }],
      },
      {
        offset: 0,
        senderUin: self.uin,
        hour: 19,
        minute: 43,
        segments: [{ type: 'text', text: '没问题，周六下午有空一起去' }],
      },
    ],
  ],
  [
    'group:20002',
    [
      {
        offset: 0,
        senderUin: 10001,
        hour: 18,
        minute: 45,
        segments: [{ type: 'text', text: '晚上吃什么，楼下新开了家拉面' }],
      },
    ],
  ],
  [
    'friend:10003',
    [
      {
        offset: 1,
        senderUin: 10003,
        hour: 17,
        minute: 40,
        segments: [{ type: 'text', text: '那个虚拟列表滚动跳动的 PR 我更新了一版' }],
      },
      {
        offset: 0,
        senderUin: self.uin,
        hour: 17,
        minute: 50,
        segments: [{ type: 'text', text: '收到，我看完 PR 给你留言' }],
      },
    ],
  ],
  [
    'group:20006',
    [
      {
        offset: 2,
        senderUin: 10006,
        hour: 15,
        minute: 10,
        segments: [showcaseSunsetImage],
      },
      {
        offset: 1,
        senderUin: 10006,
        hour: 15,
        minute: 12,
        segments: [showcaseSunsetVideo],
      },
      {
        offset: 0,
        senderUin: self.uin,
        hour: 15,
        minute: 20,
        replyOffset: 1,
        segments: [{ type: 'text', text: '这段延时拍得真稳，周日天气不错可以再去滨江拍一次' }],
      },
    ],
  ],
  [
    'friend:10002',
    [
      {
        offset: 0,
        senderUin: 10002,
        hour: 11,
        minute: 30,
        segments: [{ type: 'text', text: '明早的同步会改到十点半啦' }],
      },
    ],
  ],
  [
    'friend:10006',
    [
      {
        offset: 0,
        senderUin: self.uin,
        hour: 21,
        minute: 15,
        dayOffset: -1,
        segments: [{ type: 'text', text: '那卷柯达 200 洗出来色调很赞' }],
      },
    ],
  ],
  [
    'friend:10007',
    [
      {
        offset: 0,
        senderUin: self.uin,
        hour: 19,
        minute: 40,
        dayOffset: -1,
        segments: [{ type: 'text', text: '好嘞，回头把歌单链接发你' }],
      },
    ],
  ],
  [
    'group:20003',
    [
      {
        offset: 0,
        senderUin: 10002,
        hour: 20,
        minute: 12,
        segments: [{ type: 'text', text: 'Tailwind v4 的主题变量用起来顺手多了' }],
      },
    ],
  ],
  [
    'group:20004',
    [
      {
        offset: 0,
        senderUin: 10004,
        hour: 17,
        minute: 10,
        segments: [{ type: 'text', text: '出一条九五新雷电 4 数据线，同城自提' }],
      },
    ],
  ],
  [
    'group:20007',
    [
      {
        offset: 0,
        senderUin: 10003,
        hour: 21,
        minute: 30,
        segments: [{ type: 'text', text: '本周末校友会聚餐报名截止到周五晚' }],
      },
    ],
  ],
]);

/** Peers and tail offsets emitted once after login so a fresh mock profile opens with a populated conversation list. */
const initialConversationSeeds: readonly { peer: Peer; offsets: readonly number[] }[] = [
  { peer: { scene: 'group', uin: 20001 }, offsets: [0] },
  { peer: { scene: 'friend', uin: 10001 }, offsets: [1, 0] },
  { peer: { scene: 'group', uin: 20005 }, offsets: [0] },
  { peer: { scene: 'friend', uin: 10004 }, offsets: [0] },
  { peer: { scene: 'group', uin: 20002 }, offsets: [0] },
  { peer: { scene: 'friend', uin: 10003 }, offsets: [0] },
  { peer: { scene: 'group', uin: 20006 }, offsets: [0] },
  { peer: { scene: 'friend', uin: 10002 }, offsets: [0] },
  { peer: { scene: 'friend', uin: 10006 }, offsets: [0] },
  { peer: { scene: 'friend', uin: 10007 }, offsets: [0] },
  { peer: { scene: 'group', uin: 20003 }, offsets: [0] },
  { peer: { scene: 'group', uin: 20004 }, offsets: [0] },
  { peer: { scene: 'group', uin: 20007 }, offsets: [0] },
];

export interface MockOptions {
  /** Suppress periodic random group chatter (useful for capturing stable screenshots). */
  quiet?: boolean | undefined;
}

/** ChatClient with made-up contacts and replies, for developing the interface without an account. */
export class MockClient extends ChatClient {
  private state: LoginState = { kind: 'idle', withSession: true };
  private generation = 0;
  /** The newest seq per conversation. */
  private readonly latest = new Map<string, number>();
  /**
   * Where seqs start this run. It grows with the clock, so a restarted mock never reuses a seq an earlier run left
   * in the database (the store would take the new message for one it already has).
   */
  private readonly base = Math.floor(Date.now() / 1000) - 1_700_000_000;
  /** Fixed evening wall-clock anchor (20:30 today) so mock timelines are realistic and deterministic at any hour. */
  private readonly baseTime = showcaseClock(20, 30);
  private readonly quiet: boolean;
  private seeded = false;
  private readonly timers = new Set<NodeJS.Timeout>();
  /** Messages sent and received this run, by `peerKey:seq`; the others are made up from their seq. */
  private readonly recent = new Map<string, RemoteMessage>();
  /** Tracks `"失败一次"` messages that already failed once, so retrying them succeeds. */
  private readonly failedOnce = new Set<string>();
  private readonly pinnedFriends = new Set<number>();
  private readonly pinnedGroups = new Set<number>([20001]);
  /** Authoritative mock reaction user lists, keyed by `group:seq` -> `type:code` -> ordered UIN list. */
  private readonly reactionUsers = new Map<string, Map<string, { code: string; type: number; uins: number[] }>>();
  private loggedInBefore = true;
  private nudgeCounter = 0;
  private uploadCounter = 0;
  private forwardCounter = 0;
  /** Merged-forward bundles sent during this mock session, keyed by synthetic `resId`. */
  private readonly sentForwards = new Map<string, ForwardedMessage[]>();
  /** Group files uploaded during this mock session, keyed by `${group}:${folderId}`, newest first. */
  private readonly uploadedGroupFiles = new Map<string, GroupFile[]>();
  private readonly friendList: Friend[] = friends.map((friend) => ({ ...friend }));
  private readonly groupList: Group[] = groups.map((group) => ({ ...group }));
  private readonly handledGroupInvitations = new Set<string>();
  private friendCategories: FriendCategory[] = initialFriendCategories.map((category) => ({ ...category }));
  private nextCategoryId = 4;
  /** Per-group member lists; this account owns group 20002 so owner-only features can be exercised in mock mode. */
  private readonly membersByGroup = new Map<number, GroupMember[]>();
  private readonly friendNotificationsNormal: FriendNotification[];
  private readonly friendNotificationsFiltered: FriendNotification[];
  private readonly groupNotificationsNormal: GroupNotification[];
  private readonly groupNotificationsFiltered: GroupNotification[];
  private readonly customFaces: CustomFace[] = getMockCustomFaces();
  private readonly collectionStore = new MockCollectionStore(self.uin);
  private readonly ctx: ChatContext;

  constructor(ctx: ChatContext, options: MockOptions = {}) {
    super();
    this.ctx = ctx;
    this.quiet = options.quiet === true;
    const now = this.baseTime;
    this.friendNotificationsNormal = createMockFriendNotifications(now);
    this.friendNotificationsFiltered = createMockFilteredFriendNotifications(now);
    const groupNotifications = createMockGroupNotifications(now);
    this.groupNotificationsNormal = groupNotifications.normal;
    this.groupNotificationsFiltered = groupNotifications.filtered;
  }

  get loginState(): LoginState {
    return this.state;
  }

  async login() {
    if (this.state.kind === 'online' || this.state.kind === 'logging-in' || this.state.kind === 'qrcode') return;
    const generation = this.generation;
    if (this.loggedInBefore) {
      this.setState({ kind: 'logging-in', withSession: true });
      await delay(400);
    } else {
      this.setState({ kind: 'qrcode', image: placeholderQrCode(), url: mockQrCodeUrl, state: 'waiting' });
      await delay(1500);
      if (this.generation !== generation) return;
      this.setState({ kind: 'qrcode', image: placeholderQrCode(), url: mockQrCodeUrl, state: 'scanned' });
      await delay(1000);
    }
    if (this.generation !== generation) return;
    this.loggedInBefore = true;
    this.setState({ kind: 'online', self });
    if (!this.seeded) {
      this.later(250, () => {
        if (this.state.kind !== 'online' || this.seeded) return;
        this.seeded = true;
        this.seedInitialConversations();
      });
    }
  }

  async logout(options: LogoutOptions = {}) {
    this.generation += 1;
    if (options.clearCredentials) this.loggedInBefore = false;
    this.setState({ kind: 'idle', withSession: this.loggedInBefore });
  }

  async applySettings() {}

  async getFriends(): Promise<Friend[]> {
    return this.friendList.map((friend) => ({ ...friend }));
  }

  async getFriendCategories(): Promise<FriendCategory[]> {
    return sortFriendCategories(this.friendCategories).map((category) => ({ ...category }));
  }

  async createFriendCategory(name: string, sortId?: number): Promise<FriendCategory> {
    this.ensureOnline();
    await delay(180);
    const maxSort = this.friendCategories.reduce((max, item) => Math.max(max, item.sortId), -1);
    const created: FriendCategory = {
      id: this.nextCategoryId++,
      name,
      sortId: sortId ?? maxSort + 1,
    };
    this.friendCategories.push(created);
    return { ...created };
  }

  async renameFriendCategory(categoryId: number, name: string): Promise<void> {
    this.ensureOnline();
    await delay(180);
    const target = this.friendCategories.find((item) => item.id === categoryId);
    if (!target) throw new AppError('not_found', '好友分组不存在');
    target.name = name;
    for (const friend of this.friendList) {
      if (friend.categoryId === categoryId) friend.category = name;
    }
  }

  async deleteFriendCategory(categoryId: number): Promise<void> {
    this.ensureOnline();
    await delay(180);
    if (categoryId === 0) throw new AppError('bad_request', '默认分组不能删除');
    const index = this.friendCategories.findIndex((item) => item.id === categoryId);
    if (index === -1) throw new AppError('not_found', '好友分组不存在');
    this.friendCategories.splice(index, 1);
    const defaultName = this.friendCategories.find((item) => item.id === 0)?.name ?? '我的好友';
    for (const friend of this.friendList) {
      if (friend.categoryId === categoryId) {
        friend.categoryId = 0;
        friend.category = defaultName;
      }
    }
  }

  async reorderFriendCategories(categoryIds: number[]): Promise<void> {
    this.ensureOnline();
    await delay(180);
    const byId = new Map(this.friendCategories.map((item) => [item.id, item]));
    const ordered: FriendCategory[] = [];
    for (const id of categoryIds) {
      const category = byId.get(id);
      if (!category) continue;
      ordered.push(category);
      byId.delete(id);
    }
    for (const remaining of sortFriendCategories([...byId.values()])) {
      ordered.push(remaining);
    }
    this.friendCategories = ordered.map((category, index) => ({ ...category, sortId: index }));
  }

  async getGroups(): Promise<Group[]> {
    return this.groupList.map((group) => ({ ...group }));
  }

  async getGroupWholeMute(group: number): Promise<boolean> {
    this.ensureOnline();
    return this.groupList.find((candidate) => candidate.uin === group)?.wholeMuted ?? false;
  }

  private groupMembersOf(group: number): GroupMember[] {
    let list = this.membersByGroup.get(group);
    if (!list) {
      const initialMutedUntil = Math.floor(Date.now() / 1000) + 2 * 3600;
      list = members.map((entry) => {
        const specialConcerned = entry.uin === 10001 || entry.uin === 10003;
        const base =
          entry.uin === 10006
            ? { ...entry, mutedUntil: initialMutedUntil, specialConcerned }
            : { ...entry, specialConcerned };
        if (group === 20002) {
          if (base.uin === self.uin) return { ...base, role: 'owner', title: '群主大人' };
          if (base.uin === 10001) return { ...base, role: 'admin' };
          return base;
        }
        if (group !== 20001 && base.uin === self.uin) {
          return { ...base, role: 'member' };
        }
        return base;
      });
      this.membersByGroup.set(group, list);
    }
    return list;
  }

  async getGroupMembers(group: number): Promise<GroupMember[]> {
    await delay(300);
    return this.groupMembersOf(group).map((entry) => ({ ...entry }));
  }

  async getGroupAnnouncements(group: number): Promise<GroupAnnouncement[]> {
    this.ensureOnline();
    await delay(250);
    if (group !== 20001) return [];
    const now = Math.floor(Date.now() / 1000);
    const day = 86_400;
    return [
      {
        id: 'mock-announce-1',
        senderUin: 10001,
        time: now - 3 * 3600,
        content:
          '本周五晚上八点发版，请大家提前合并分支，有问题在群里说。\n\n发版前请完成以下检查：\n1. 跑一遍 pnpm typecheck && pnpm lint && pnpm build\n2. 确认深色模式与最小窗口下无布局错位\n3. 更新日志已补充完毕',
        imageUrl: placeholderImage({ width: 1200, height: 675, sticker: false, hue: 215 }),
        isPinned: true,
        confirmRequired: true,
        showToNewMember: true,
      },
      {
        id: 'mock-announce-2',
        senderUin: 10004,
        time: now - 2 * day,
        content:
          '开发文档和接口约定已整理到仓库（https://github.com/Wesley-Young/Cecilia），新加入的同学可以先浏览一遍。遇到协议层问题请先对照 https://github.com/LagrangeDev/acidify 对应版本源码确认行为。',
        imageUrl: null,
        isPinned: false,
        confirmRequired: false,
        showToNewMember: true,
      },
      {
        id: 'mock-announce-3',
        senderUin: 10005,
        time: now - 12 * day,
        content: '设计评审的配色方案和组件间距已经定稿，附图为最新视觉参考。',
        imageUrl: placeholderImage({ width: 800, height: 1100, sticker: false, hue: 310 }),
        isPinned: false,
        confirmRequired: false,
        showToNewMember: false,
      },
      {
        id: 'mock-announce-4',
        senderUin: 99999,
        time: 1_709_092_800,
        content: '欢迎来到 Cecilia 开发组！提问请尽量附上系统版本、复现步骤与相关日志。',
        imageUrl: null,
        isPinned: false,
        confirmRequired: false,
        showToNewMember: true,
      },
    ];
  }

  async getFriendRequests(isFiltered = false, limit = 80): Promise<FriendNotification[]> {
    this.ensureOnline();
    await delay(220);
    const source = isFiltered ? this.friendNotificationsFiltered : this.friendNotificationsNormal;
    return source.slice(0, limit).map((item) => ({ ...item }));
  }

  async setFriendRequest(initiatorUid: string, accept: boolean, isFiltered = false): Promise<void> {
    this.ensureOnline();
    if (isFiltered && !accept) {
      throw new AppError('bad_request', '已过滤的好友申请仅支持同意');
    }
    await delay(250);
    const source = isFiltered ? this.friendNotificationsFiltered : this.friendNotificationsNormal;
    const target = source.find((item) => item.initiatorUid === initiatorUid && item.state === 'pending');
    if (!target) throw new AppError('not_found', '好友申请不存在或已处理');
    target.state = accept ? 'accepted' : 'rejected';
    if (accept && !this.friendList.some((friend) => friend.uin === target.initiatorUin)) {
      const profile = mockStrangers.get(target.initiatorUin);
      this.friendList.push({
        uin: target.initiatorUin,
        nickname: profile?.nickname ?? String(target.initiatorUin),
        remark: '',
        bio: profile?.bio ?? '',
        qid: '',
        age: 18 + (target.initiatorUin % 15),
        gender: (['male', 'female', 'unknown'] as const)[target.initiatorUin % 3] ?? 'unknown',
        categoryId: 0,
        category: this.friendCategories.find((item) => item.id === 0)?.name ?? '我的好友',
        doNotDisturb: false,
        specialCare: false,
      });
    }
  }

  async setFriendRemark(uin: number, remark: string): Promise<void> {
    this.ensureOnline();
    await delay(200);
    const friend = this.friendList.find((item) => item.uin === uin);
    if (!friend) throw new AppError('not_found', '好友不存在');
    friend.remark = remark;
  }

  async setFriendCategory(uin: number, categoryId: number): Promise<void> {
    this.ensureOnline();
    await delay(200);
    const friend = this.friendList.find((item) => item.uin === uin);
    if (!friend) throw new AppError('not_found', '好友不存在');
    const existingName =
      this.friendCategories.find((item) => item.id === categoryId)?.name ??
      this.friendList.find((item) => item.categoryId === categoryId && item.category)?.category;
    friend.categoryId = categoryId;
    friend.category = existingName ?? (categoryId === 0 ? '我的好友' : `分组 ${categoryId}`);
  }

  async getGroupNotifications(startSequence?: string, isFiltered = false, count = 20): Promise<GroupNotificationPage> {
    this.ensureOnline();
    await delay(260);
    const source = isFiltered ? this.groupNotificationsFiltered : this.groupNotificationsNormal;
    const startIndex = startSequence ? source.findIndex((item) => BigInt(item.seq) < BigInt(startSequence)) : 0;
    if (startIndex === -1) return { notifications: [], nextSequence: null };
    const page = source.slice(startIndex, startIndex + count);
    const hasMore = startIndex + count < source.length;
    const last = page.at(-1);
    return {
      notifications: page.map((item) => ({ ...item })),
      nextSequence: hasMore && last ? last.seq : null,
    };
  }

  async setGroupRequest(
    group: number,
    seq: string,
    type: GroupRequestType,
    accept: boolean,
    isFiltered = false,
  ): Promise<void> {
    this.ensureOnline();
    await delay(250);
    const source = isFiltered ? this.groupNotificationsFiltered : this.groupNotificationsNormal;
    const target = source.find(
      (item): item is Extract<GroupNotification, { type: GroupRequestType }> =>
        item.type === type && item.groupUin === group && item.seq === seq && item.state === 'pending',
    );
    if (!target) throw new AppError('not_found', '入群申请不存在或已处理');
    target.state = accept ? 'accepted' : 'rejected';
    target.operatorUin = self.uin;
    if (accept) {
      const joiningUin = target.type === 'invited-join-request' ? target.targetUin : target.initiatorUin;
      const list = this.groupMembersOf(group);
      if (!list.some((candidate) => candidate.uin === joiningUin)) {
        const friend = this.friendList.find((candidate) => candidate.uin === joiningUin);
        const stranger = mockStrangers.get(joiningUin);
        list.push(
          member(joiningUin, friend?.nickname ?? stranger?.nickname ?? `用户 ${joiningUin}`, {
            joinedAt: this.mockNow(),
          }),
        );
      }
      this.ctx.emit('client/group-member-increase', {
        group,
        uin: joiningUin,
        ...(target.type === 'invited-join-request' ? { invitorUin: target.initiatorUin } : { operatorUin: self.uin }),
      });
    }
  }

  async setGroupInvitation(group: number, seq: string, accept: boolean): Promise<void> {
    this.ensureOnline();
    await delay(250);
    const key = `${group}:${seq}`;
    if (this.handledGroupInvitations.has(key)) {
      throw new AppError('not_found', '群邀请已失效或已处理');
    }
    this.handledGroupInvitations.add(key);
    if (accept && !this.groupList.some((item) => item.uin === group)) {
      this.groupList.push({
        uin: group,
        name: group === 20099 ? 'Cecilia 体验群' : `QQ 群 ${group}`,
        remark: '',
        memberCount: 42,
        capacity: 200,
        createdAt: this.mockNow() - 86_400 * 120,
        description: '通过群邀请加入的模拟群聊',
        announcement: '',
        msgMask: 'notify',
        wholeMuted: false,
      });
    }
  }

  async getUserProfile(uin: number): Promise<UserProfile> {
    this.ensureOnline();
    await delay(250);
    const friend = this.friendList.find((candidate) => candidate.uin === uin);
    const member = members.find((candidate) => candidate.uin === uin);
    const stranger = mockStrangers.get(uin);
    return {
      uin,
      nickname:
        friend?.nickname ??
        member?.nickname ??
        stranger?.nickname ??
        (uin === self.uin ? self.nickname : `用户 ${uin}`),
      bio: friend?.bio ?? stranger?.bio ?? (uin % 2 === 0 ? '这个人很懒，什么都没写。' : ''),
      gender: friend?.gender ?? (['male', 'female', 'unknown'] as const)[uin % 3] ?? 'unknown',
      age: friend?.age ?? 18 + (uin % 20),
      qid: friend?.qid ?? '',
      level: 1 + ((uin * 37) % 160),
      country: '中国',
      city: ['上海', '杭州', '成都'][uin % 3] ?? '',
    };
  }

  async getUserProfileByUid(uid: string): Promise<UserProfile> {
    const match = /^u_mock_(\d+)$/.exec(uid);
    const uin = match ? Number(match[1]) : 0;
    if (uin > 0) return this.getUserProfile(uin);
    this.ensureOnline();
    await delay(250);
    return {
      uin: 0,
      nickname: '',
      bio: '',
      gender: 'unknown',
      age: 0,
      qid: '',
      level: 0,
      country: '',
      city: '',
    };
  }

  async setMemberCard(group: number, uin: number, card: string) {
    this.ensureOnline();
    await delay(300);
    if (card.includes('失败')) throw new AppError('bad_gateway', '模拟的修改失败');
    const list = this.groupMembersOf(group);
    const index = list.findIndex((member) => member.uin === uin);
    const member = list[index];
    if (member) list[index] = { ...member, card };
  }

  async setMemberTitle(group: number, uin: number, title: string) {
    this.ensureOnline();
    await delay(300);
    if (utf8ByteLength(title) > maxMemberTitleBytes) {
      throw new AppError('bad_request', `群头衔不能超过 ${maxMemberTitleBytes} 个字节`);
    }
    if (title.includes('失败')) throw new AppError('bad_gateway', '模拟的设置失败');
    const list = this.groupMembersOf(group);
    const me = list.find((candidate) => candidate.uin === self.uin);
    if (me?.role !== 'owner') throw new AppError('precondition_failed', '只有群主才能授予群头衔');
    const index = list.findIndex((member) => member.uin === uin);
    const member = list[index];
    if (member) list[index] = { ...member, title };
  }

  async setMemberMute(group: number, uin: number, duration: number) {
    this.ensureOnline();
    await delay(300);
    if (!isValidMuteDuration(duration)) {
      throw new AppError('bad_request', '禁言时长须在 1 分钟至 30 天之间');
    }
    const list = this.groupMembersOf(group);
    const me = list.find((candidate) => candidate.uin === self.uin);
    const index = list.findIndex((candidate) => candidate.uin === uin);
    const target = list[index];
    if (!target) throw new AppError('not_found', '群成员不存在');
    if (!canMuteMember(me, target)) {
      throw new AppError('precondition_failed', '权限不足，无法调整该成员的禁言状态');
    }
    const mutedUntil = duration > 0 ? Math.floor(Date.now() / 1000) + duration : 0;
    list[index] = { ...target, mutedUntil };
    this.ctx.emit('client/group-mute', { group, userUin: uin, operatorUin: self.uin, duration });
  }

  async setGroupMsgMask(group: number, msgMask: GroupMsgMask): Promise<void> {
    this.ensureOnline();
    const index = groups.findIndex((candidate) => candidate.uin === group);
    const target = groups[index];
    if (!target) throw new AppError('not_found', '群不存在');
    groups[index] = { ...target, msgMask };
  }

  async getPinned(): Promise<PinnedPeers> {
    return { friends: [...this.pinnedFriends], groups: [...this.pinnedGroups] };
  }

  async setPinned(peer: Peer, pinned: boolean): Promise<void> {
    this.ensureOnline();
    if (peer.scene === 'dataline') return;
    const target = peer.scene === 'friend' ? this.pinnedFriends : this.pinnedGroups;
    if (pinned) target.add(peer.uin);
    else target.delete(peer.uin);
  }

  async syncInfo(cursor?: SyncCursor): Promise<InfoSyncSnapshot> {
    this.ensureOnline();
    const phonePeer: Peer = { scene: 'dataline', uin: 1 };
    const datalineMessages: RemoteDatalineMessage[] = [
      {
        peer: phonePeer,
        dedupKey: 'mock:phone:1',
        time: this.baseTime - 3600,
        outgoing: false,
        segments: [
          { type: 'text', text: '把刚才拍的白板照片和会议记录发到电脑了，记得整理一下' },
          { type: 'face', faceId: 14, summary: '[微笑]', isLarge: false },
        ],
      },
      {
        peer: phonePeer,
        dedupKey: 'mock:phone:2',
        time: this.baseTime - 3540,
        outgoing: false,
        segments: [
          {
            type: 'file',
            fileId: '/mock-dataline-whiteboard-2026.jpg',
            name: '白板草图_20261224.jpg',
            size: 2_845_120,
            hash: 'd41d8cd98f00b204e9800998ecf8427e',
          },
        ],
      },
      {
        peer: phonePeer,
        dedupKey: 'mock:phone:3',
        time: this.baseTime - 3480,
        outgoing: true,
        segments: [{ type: 'text', text: '收到，已同步到桌面端备查' }],
      },
    ];
    return {
      cursor: cursor ?? { c2cCookie: null, lastC2cCookie: null, c2cLastMsgTime: 0, groupLastMsgTime: 0 },
      groupNodes: [],
      groupMessages: [],
      friendSessions: [],
      datalineMessages,
      pinnedChats: await this.getPinned(),
      onlineDevices: [
        {
          instanceId: 1001,
          clientType: 1,
          newClientType: 1,
          platformId: 1,
          state: 1,
          lockStatus: 0,
          deviceName: 'iPhone 17 Pro',
          subInfo: 'Wi-Fi 在线',
        },
      ],
      suggestSyncInterval: 0,
      groupReplenishLimit: 0,
      friendListSmallSeq: 0,
      friendListBigSeq: 0,
      groupMsgStorageTime: 0,
    };
  }

  async batchSyncGroupMessages(_ranges: GroupSyncRange[]): Promise<SyncGroupMessages[]> {
    this.ensureOnline();
    return [];
  }

  async batchSyncFriendMessages(_ranges: FriendSyncRange[]): Promise<SyncFriendMessages[]> {
    this.ensureOnline();
    return [];
  }

  private materializeOutgoingSegments(
    peer: Peer,
    segments: readonly OutgoingSegment[],
    inForward: boolean,
  ): { segments: Segment[]; rootForwardResId?: string } {
    let rootForwardResId: string | undefined;
    const echoed = segments.flatMap((segment): Segment[] => {
      switch (segment.type) {
        case 'reply':
          if (inForward) {
            if (!segment.quote) return [];
            return [
              {
                type: 'reply',
                seq: Math.max(0, Math.trunc(segment.seq)),
                senderUin: segment.quote.senderUin ?? 0,
                senderName: segment.quote.senderName ?? null,
                time: segment.quote.timestamp ?? 0,
                segments: this.materializeOutgoingSegments(peer, segment.quote.segments ?? [], true).segments,
              },
            ];
          }
          return [this.quote(peer, segment.seq)];
        case 'mention':
          if (inForward) {
            const label = segment.name.startsWith('@') ? segment.name : `@${segment.name}`;
            return [{ type: 'text', text: label }];
          }
          return toLocalSegments([segment]);
        case 'face': {
          const detail = mockFaceDetails.find((candidate) => candidate.qSid === String(segment.faceId));
          return [
            {
              type: 'face',
              faceId: segment.faceId,
              summary: detail ? faceSummary(detail) : '[表情]',
              isLarge: segment.isLarge ?? false,
            },
          ];
        }
        case 'market-face':
          return [
            {
              type: 'market-face',
              url: mockMarketFaceUrl(segment.emojiId),
              summary: segment.summary?.trim() || '[商城表情]',
              emojiId: segment.emojiId,
              emojiPackageId: segment.emojiPackageId,
              key: segment.key,
            },
          ];
        case 'image': {
          // Where the server would store the image, the mock keeps it in the file id.
          const fileId = `data:image/${segment.format};base64,${Buffer.from(segment.data).toString('base64')}`;
          const subType = segment.subType ?? 'normal';
          return [
            {
              type: 'image',
              fileId,
              width: segment.width,
              height: segment.height,
              summary: segment.summary?.trim() || defaultImageSummary(subType),
              subType,
            },
          ];
        }
        case 'record': {
          const fileId = `data:audio/silk;base64,${Buffer.from(segment.data).toString('base64')}`;
          return [{ type: 'record', fileId, duration: segment.duration }];
        }
        case 'video': {
          const fileId = `data:video/webm;base64,${Buffer.from(segment.data).toString('base64')}`;
          const thumbFileId = `data:image/${segment.thumbFormat};base64,${Buffer.from(segment.thumb).toString('base64')}`;
          return [
            {
              type: 'video',
              fileId,
              thumbFileId,
              duration: segment.duration,
              width: segment.width,
              height: segment.height,
            },
          ];
        }
        case 'light-app': {
          let appName = '';
          try {
            const parsed = JSON.parse(segment.payload) as { app?: unknown };
            if (typeof parsed.app === 'string') appName = parsed.app;
          } catch {
            // Keep empty appName on malformed payloads.
          }
          return [{ type: 'light-app', appName, payload: segment.payload }];
        }
        case 'forward': {
          const resId = `mock-forward-sent-${++this.forwardCounter}`;
          if (!inForward && rootForwardResId === undefined) rootForwardResId = resId;
          const items: ForwardedMessage[] = segment.nodes.map((node, index) => ({
            seq: node.sequence != null && node.sequence > 0 ? node.sequence : index + 1,
            senderName: node.senderName,
            avatarUrl: node.avatarUrl ?? '',
            time: node.timestamp,
            segments: this.materializeOutgoingSegments(peer, node.segments, true).segments,
          }));
          this.sentForwards.set(resId, items);
          return [
            {
              type: 'forward',
              resId,
              title: segment.title,
              preview: [...segment.preview],
              summary: segment.summary,
            },
          ];
        }
        default:
          return toLocalSegments([segment]);
      }
    });
    return { segments: echoed, ...(rootForwardResId ? { rootForwardResId } : {}) };
  }

  async sendMessage(peer: Peer, segments: OutgoingSegment[], clientSeq: number, random: number): Promise<SendResult> {
    this.ensureOnline();
    await delay(250);
    const text = segments.map((segment) => (segment.type === 'text' ? segment.text : '')).join('');
    if (text.includes('失败一次')) {
      const key = `${peerKey(peer)}:${text}`;
      if (!this.failedOnce.has(key)) {
        this.failedOnce.add(key);
        throw new AppError('bad_gateway', '模拟的首次发送失败');
      }
      this.failedOnce.delete(key);
    } else if (text.includes('失败')) {
      throw new AppError('bad_gateway', '模拟的发送失败');
    }
    const seq = this.nextSeq(peer);
    const time = this.mockNow();
    // Like the server, it sends the quoted message along with a reply.
    const { segments: echoed, rootForwardResId } = this.materializeOutgoingSegments(peer, segments, false);
    // The server echoes messages sent from this account back to every device, this one included.
    const selfMember =
      peer.scene === 'group'
        ? this.groupMembersOf(peer.uin).find((candidate) => candidate.uin === self.uin)
        : undefined;
    this.emitMessage({
      peer,
      seq,
      time,
      sender: { uin: self.uin, name: selfMember ? memberName(selfMember) : self.nickname },
      ...(selfMember ? { senderMember: this.toSenderMember(selfMember) } : {}),
      segments: echoed,
      reactions: [],
      clientSeq,
      random,
    });
    const replyPreview = text || summarize(echoed);
    if (text.trim() === '/remote-read') {
      this.simulateRemoteRead(peer);
      return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
    }
    if (this.triggerMockUnreadBurst(peer, text.trim())) {
      return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
    }
    if (peer.scene === 'group' && this.triggerMockGroupNotice(peer.uin, seq, text.trim())) {
      return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
    }
    this.later(1200, () => this.receive(peer, [{ type: 'text', text: `收到：${replyPreview}` }]));
    if (peer.scene === 'group') {
      this.later(2000, () => this.simulateIncomingReaction(peer.uin, seq));
    }
    return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
  }

  /**
   * Simulates a burst of unread messages in another group when a developer sends `/unread [count] [@me|@all|reply]`
   * in mock mode so the top-right unread jump button and mention priority can be exercised easily.
   */
  private triggerMockUnreadBurst(exclude: Peer, command: string): boolean {
    const match = /^\/unread(?:\s+(\d+))?(?:\s+(@me|@all|reply))?$/i.exec(command);
    if (!match) return false;
    const count = Math.min(250, Math.max(1, Number(match[1] ?? 45)));
    const mentionKind = match[2]?.toLowerCase() as '@me' | '@all' | 'reply' | undefined;
    const targetGroup = exclude.scene === 'group' && exclude.uin === 20002 ? 20005 : 20002;
    const target: Peer = { scene: 'group', uin: targetGroup };
    const mentionIndex = mentionKind ? Math.floor(count * 0.6) : -1;
    this.later(200, () => {
      if (this.state.kind !== 'online') return;
      for (let i = 0; i < count; i += 1) {
        const label = `未读测试消息 #${i + 1}/${count}：${lines[i % lines.length] ?? ''}`;
        let segments: Segment[];
        if (i === mentionIndex && mentionKind === '@me') {
          segments = [
            { type: 'mention', uin: self.uin, name: self.nickname },
            { type: 'text', text: ` ${label}` },
          ];
        } else if (i === mentionIndex && mentionKind === '@all') {
          segments = [
            { type: 'mention', uin: null, name: '全体成员' },
            { type: 'text', text: ` ${label}` },
          ];
        } else if (i === mentionIndex && mentionKind === 'reply') {
          segments = [
            {
              type: 'reply',
              seq: Math.max(1, this.latestSeq(target)),
              senderUin: self.uin,
              senderName: self.nickname,
              time: this.mockNow() - 60,
              segments: [{ type: 'text', text: '之前发过的一条消息' }],
            },
            { type: 'text', text: label },
          ];
        } else {
          segments = [{ type: 'text', text: label }];
        }
        this.receive(target, segments);
      }
    });
    return true;
  }

  /** Emits mock group grey-tip events when a developer sends a `/…` trigger phrase in a group chat. */
  private triggerMockGroupNotice(group: number, seq: number, command: string): boolean {
    const groupMembers = this.groupMembersOf(group);
    const admin = groupMembers.find((candidate) => candidate.role === 'owner' || candidate.role === 'admin');
    const other = groupMembers.find((candidate) => candidate.uin !== self.uin && candidate.uin !== admin?.uin);
    const operatorUin = admin?.uin ?? 10001;
    const targetUin = other?.uin ?? 10002;
    const joinerUin = 10008;
    const invitorUin = other?.uin ?? 10003;

    const emit = (delayMs: number, run: () => void) => {
      this.later(delayMs, () => {
        if (this.state.kind !== 'online') return;
        run();
      });
    };
    const emitMute = (delayMs: number, userUin: number, duration: number) => {
      emit(delayMs, () => {
        const index = groupMembers.findIndex((candidate) => candidate.uin === userUin);
        const target = groupMembers[index];
        if (target) {
          const mutedUntil = duration > 0 ? Math.floor(Date.now() / 1000) + duration : 0;
          groupMembers[index] = { ...target, mutedUntil };
        }
        this.ctx.emit('client/group-mute', { group, userUin, operatorUin, duration });
      });
    };
    const emitWholeMute = (delayMs: number, isMute: boolean) => {
      emit(delayMs, () => {
        const index = this.groupList.findIndex((candidate) => candidate.uin === group);
        const target = this.groupList[index];
        if (target) {
          this.groupList[index] = { ...target, wholeMuted: isMute };
        }
        this.ctx.emit('client/group-whole-mute', { group, operatorUin, isMute });
      });
    };

    switch (command) {
      case '/join':
        emit(200, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, operatorUin }));
        return true;
      case '/invite':
        emit(200, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, invitorUin }));
        return true;
      case '/mute':
        emitMute(200, targetUin, 600);
        return true;
      case '/unmute':
        emitMute(200, targetUin, 0);
        return true;
      case '/mute-self':
        emitMute(200, self.uin, 60);
        return true;
      case '/whole-mute':
        emitWholeMute(200, true);
        return true;
      case '/whole-unmute':
        emitWholeMute(200, false);
        return true;
      case '/essence':
        emit(200, () => this.ctx.emit('client/group-essence', { group, seq, operatorUin, isSet: true }));
        return true;
      case '/unessence':
        emit(200, () => this.ctx.emit('client/group-essence', { group, seq, operatorUin, isSet: false }));
        return true;
      case '/greytip':
        emit(200, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, operatorUin }));
        emit(350, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, invitorUin }));
        emitMute(500, targetUin, 600);
        emitMute(650, self.uin, 93_600);
        emitMute(800, targetUin, 0);
        emitWholeMute(950, true);
        emitWholeMute(1100, false);
        emit(1250, () => this.ctx.emit('client/group-essence', { group, seq, operatorUin, isSet: true }));
        emit(1400, () =>
          this.ctx.emit('client/group-essence', {
            group,
            seq: Math.max(1, seq - 1),
            operatorUin: self.uin,
            isSet: false,
          }),
        );
        return true;
      default:
        return false;
    }
  }

  async getHistory(peer: Peer, limit: number, startSeq?: number): Promise<RemoteMessage[]> {
    this.ensureOnline();
    await delay(150);
    const end = Math.min(startSeq ?? this.latestSeq(peer), this.latestSeq(peer));
    const messages: RemoteMessage[] = [];
    // Only `initialHistory` messages exist before this run's first seq.
    for (let seq = Math.max(this.base - initialHistory + 1, end - limit + 1); seq <= end; seq++) {
      const base = this.recent.get(`${peerKey(peer)}:${seq}`) ?? this.generated(peer, seq);
      messages.push(peer.scene === 'group' ? { ...base, reactions: this.snapshotReactions(peer.uin, seq) } : base);
    }
    return messages;
  }

  /** Emits the latest scripted message(s) for each showcase peer once after login to populate the sidebar. */
  private seedInitialConversations() {
    for (const seed of initialConversationSeeds) {
      for (const offset of seed.offsets) {
        const message = this.scriptedMessage(seed.peer, this.base - offset);
        if (message) this.emitMessage(message);
      }
    }
  }

  /** Builds a hand-crafted tail message if the peer and seq match `scriptedTails`. */
  private scriptedMessage(peer: Peer, seq: number): RemoteMessage | undefined {
    const offset = this.base - seq;
    if (offset < 0) return undefined;
    const entries = scriptedTails.get(peerKey(peer));
    const entry = entries?.find((candidate) => candidate.offset === offset);
    if (!entry) return undefined;
    const segments: Segment[] = entry.segments.map((segment) => ({ ...segment }));
    if (entry.replyOffset !== undefined) {
      const quoted = entries?.find((candidate) => candidate.offset === entry.replyOffset);
      if (quoted) {
        const quotedSeq = this.base - quoted.offset;
        segments.unshift({
          type: 'reply',
          seq: quotedSeq,
          senderUin: quoted.senderUin,
          senderName: this.displayNameFor(peer, quoted.senderUin),
          time: showcaseClock(quoted.hour, quoted.minute, quoted.dayOffset),
          segments: quoted.segments.map((segment) => ({ ...segment })),
        });
      }
    }
    const senderMember =
      peer.scene === 'group'
        ? this.groupMembersOf(peer.uin).find((candidate) => candidate.uin === entry.senderUin)
        : undefined;
    return {
      peer,
      seq,
      time: showcaseClock(entry.hour, entry.minute, entry.dayOffset),
      sender: { uin: entry.senderUin, name: this.displayNameFor(peer, entry.senderUin) },
      ...(senderMember ? { senderMember: this.toSenderMember(senderMember) } : {}),
      segments,
      reactions: peer.scene === 'group' ? this.snapshotReactions(peer.uin, seq) : [],
      clientSeq: 0,
      random: 0,
    };
  }

  private displayNameFor(peer: Peer, uin: number): string {
    if (peer.scene === 'group') {
      const found = this.groupMembersOf(peer.uin).find((candidate) => candidate.uin === uin);
      if (found) return memberName(found);
    }
    if (uin === self.uin) return self.nickname;
    const friend = this.friendList.find((candidate) => candidate.uin === uin);
    return friend ? friend.remark || friend.nickname : `用户 ${uin}`;
  }

  /** A message from before this run, made up from its seq, so asking twice gives the same one. */
  private generated(peer: Peer, seq: number): RemoteMessage {
    const scripted = this.scriptedMessage(peer, seq);
    if (scripted) return scripted;
    const sender = this.senderOf(peer, seq);
    const time = (at: number) => this.baseTime - (this.latestSeq(peer) - at + 1) * 300;
    const text = (at: number): Segment => ({ type: 'text', text: lines[at % lines.length] ?? '' });
    // A few messages are a picture, face, light-app card, forward card, market face, file, or mixed text and media.
    const content = (at: number): Segment[] => {
      if (at % 20 === 11) return [mockVideo(at)];
      if (at % 10 === 1) return [mockImage(at)];
      if (at % 10 === 2) return mockFaceMessage(at);
      if (at % 10 === 3) return [mockLightApp(at)];
      if (at % 10 === 4) return [mockForward(at)];
      if (at % 10 === 5) return [mockMarketFace(at)];
      if (at % 10 === 6) return [mockRecord(at)];
      if (at % 10 === 7) return [mockFile(at)];
      if (at % 10 === 8) return [text(at), mockImage(at), text(at + 1)];
      if (at % 10 === 9) return [text(at), { type: 'face', faceId: 178, summary: '[斜眼笑]', isLarge: false }];
      return [text(at)];
    };
    // Now and then, a message recalled before this run, as the server returns it (uin 0, timestamp 0, `[已删除]`).
    if (seq % 17 === 0) {
      const deleted: Segment[] = [{ type: 'text', text: '[已删除]' }];
      return {
        peer,
        seq,
        time: 0,
        sender: { uin: 0, name: '' },
        segments: deleted,
        reactions: [],
        clientSeq: 0,
        random: 0,
      };
    }
    const segments = content(seq);
    // Group messages include immediate, near-gap, far-context, and expired reply samples near the live tail.
    if (peer.scene === 'group') {
      const offset = this.base - seq;
      const quotedSeq =
        offset === 2
          ? seq - 45
          : offset === 5
            ? seq - 200
            : offset === 8
              ? this.base - initialHistory - 10
              : seq % 3 === 0
                ? seq - 1
                : undefined;
      if (quotedSeq !== undefined && quotedSeq > 0) {
        segments.unshift({
          type: 'reply',
          seq: quotedSeq,
          senderUin: this.senderOf(peer, quotedSeq).uin,
          senderName: null,
          time: time(quotedSeq),
          segments: content(quotedSeq),
        });
      }
    }
    return {
      peer,
      seq,
      time: time(seq),
      sender,
      segments,
      reactions: peer.scene === 'group' ? this.snapshotReactions(peer.uin, seq) : [],
      clientSeq: 0,
      random: 0,
    };
  }

  /** The reply segment quoting `seq`, as the server sends it: without a reply of its own. */
  private quote(peer: Peer, seq: number): Segment {
    const quoted = this.recent.get(`${peerKey(peer)}:${seq}`) ?? this.generated(peer, seq);
    return {
      type: 'reply',
      seq,
      senderUin: quoted.sender.uin,
      senderName: quoted.sender.name || null,
      time: quoted.time,
      segments: quoted.segments.filter((segment) => segment.type !== 'reply'),
    };
  }

  async markRead(peer: Peer, seq: number, time: number) {
    this.ensureOnline();
    // Simulate the server's asynchronous cross-device read echo so idempotency is exercised in mock mode.
    this.later(120, () => {
      if (this.state.kind !== 'online') return;
      this.ctx.emit('client/read', { peer, readSeq: seq, readTime: peer.scene === 'friend' ? time : 0 });
    });
  }

  /** Simulates another logged-in device reading every other conversation so cross-device read sync can be tested in mock mode. */
  private simulateRemoteRead(exclude: Peer) {
    const excludeKey = peerKey(exclude);
    const now = this.mockNow();
    this.later(250, () => {
      if (this.state.kind !== 'online') return;
      for (const [key, latestSeq] of this.latest) {
        if (key === excludeKey || latestSeq <= 0) continue;
        const [scene, rawUin] = key.split(':');
        const uin = Number(rawUin);
        if ((scene !== 'friend' && scene !== 'group') || !Number.isFinite(uin) || uin <= 0) continue;
        const target: Peer = { scene, uin };
        const latestMessage = this.recent.get(`${key}:${latestSeq}`);
        this.ctx.emit('client/read', {
          peer: target,
          readSeq: latestSeq,
          readTime: scene === 'friend' ? (latestMessage?.time ?? now) : 0,
        });
      }
    });
  }

  async recallMessage(peer: Peer, seq: number) {
    this.ensureOnline();
    await delay(200);
    if (peer.scene === 'group') this.reactionUsers.delete(`${peer.uin}:${seq}`);
    this.ctx.emit('client/recall', { peer, seq, operatorUin: self.uin });
  }

  async sendNudge(peer: Peer, targetUin: number) {
    this.ensureOnline();
    await delay(150);
    const index = this.nudgeCounter++ % mockNudgeTemplates.length;
    const template = mockNudgeTemplates[index] ?? mockNudgeTemplates[0];
    this.ctx.emit('client/nudge', {
      peer,
      senderUin: self.uin,
      receiverUin: targetUin,
      senderSelf: true,
      receiverSelf: targetUin === self.uin,
      action: template.action,
      suffix: template.suffix,
      actionImgUrl: template.actionImgUrl,
    });
  }

  async setGroupMessageReaction(group: number, seq: number, code: string, type: number, isAdd: boolean) {
    this.ensureOnline();
    await delay(180);
    const bucket = this.ensureMockReactions(group, seq);
    const key = reactionKey(code, type);
    const entry = bucket.get(key);
    if (isAdd) {
      if (entry) {
        if (!entry.uins.includes(self.uin)) entry.uins.push(self.uin);
      } else {
        bucket.set(key, { code, type, uins: [self.uin] });
      }
    } else if (entry) {
      entry.uins = entry.uins.filter((uin) => uin !== self.uin);
      if (entry.uins.length === 0) bucket.delete(key);
    }
    // Simulate the server's asynchronous echo so S4 + S2 deduplication is exercised in mock mode.
    this.later(120, () => {
      if (this.state.kind !== 'online') return;
      this.ctx.emit('client/group-reaction', { group, seq, userUin: self.uin, code, type, isAdd });
    });
  }

  async getGroupMessageReactionUsers(group: number, seq: number, code: string, type: number): Promise<ReactionUser[]> {
    this.ensureOnline();
    await delay(220);
    const bucket = this.ensureMockReactions(group, seq);
    const entry = bucket.get(reactionKey(code, type));
    if (!entry) return [];
    return entry.uins.map((uin) => {
      const found = members.find((candidate) => candidate.uin === uin);
      return { uin, nickname: found?.nickname ?? (uin === 99999 ? '已退群的老群友' : `用户 ${uin}`) };
    });
  }

  private ensureMockReactions(group: number, seq: number) {
    const msgKey = `${group}:${seq}`;
    const existing = this.reactionUsers.get(msgKey);
    if (existing) return existing;
    const map = new Map<string, { code: string; type: number; uins: number[] }>();
    // Pre-populate realistic reactions on several recent messages (skipping deleted messages and messages sent this run).
    if (seq <= this.base) {
      const offset = this.base - seq;
      if (group === 20001 && offset <= 8) {
        if (offset === 1) {
          map.set(reactionKey('127881', reactionTypeEmoji), {
            code: '127881',
            type: reactionTypeEmoji,
            uins: [10001, 10003],
          });
        } else if (offset === 2) {
          map.set(reactionKey('128077', reactionTypeEmoji), {
            code: '128077',
            type: reactionTypeEmoji,
            uins: [10001, 10002, 10004],
          });
          map.set(reactionKey('10084', reactionTypeEmoji), {
            code: '10084',
            type: reactionTypeEmoji,
            uins: [10001, 10004],
          });
        } else if (offset === 3) {
          map.set(reactionKey('128293', reactionTypeEmoji), {
            code: '128293',
            type: reactionTypeEmoji,
            uins: [10002, 10003, 10004, self.uin],
          });
          map.set(reactionKey('128077', reactionTypeEmoji), {
            code: '128077',
            type: reactionTypeEmoji,
            uins: [10003, 10004, self.uin],
          });
        } else if (offset === 6) {
          map.set(reactionKey('10084', reactionTypeEmoji), {
            code: '10084',
            type: reactionTypeEmoji,
            uins: [10001, 10002, 10004, self.uin],
          });
          map.set(reactionKey('128293', reactionTypeEmoji), {
            code: '128293',
            type: reactionTypeEmoji,
            uins: [10001, 10004],
          });
        }
      } else if (seq % 17 !== 0) {
        if (offset === 0) {
          map.set(reactionKey('128077', reactionTypeEmoji), {
            code: '128077',
            type: reactionTypeEmoji,
            uins: [10001, 10002, 10004, self.uin],
          });
          map.set(reactionKey('178', reactionTypeFace), {
            code: '178',
            type: reactionTypeFace,
            uins: [10003, 10005, 99999],
          });
          map.set(reactionKey('10084', reactionTypeEmoji), {
            code: '10084',
            type: reactionTypeEmoji,
            uins: [10001, 10004],
          });
        } else if (offset === 2) {
          map.set(reactionKey('66', reactionTypeFace), {
            code: '66',
            type: reactionTypeFace,
            uins: [
              10001,
              10002,
              10003,
              10004,
              10005,
              self.uin,
              10100,
              10101,
              10102,
              10103,
              10104,
              10105,
              10106,
              10107,
              10108,
              99999,
            ],
          });
          map.set(reactionKey('128293', reactionTypeEmoji), {
            code: '128293',
            type: reactionTypeEmoji,
            uins: [10001, 10003],
          });
        } else if (offset % 7 === 4) {
          map.set(reactionKey('277', reactionTypeFace), {
            code: '277',
            type: reactionTypeFace,
            uins: [10002, 10004],
          });
        } else if (offset % 9 === 5) {
          map.set(reactionKey('14', reactionTypeFace), {
            code: '14',
            type: reactionTypeFace,
            uins: [10001],
          });
          map.set(reactionKey('128514', reactionTypeEmoji), {
            code: '128514',
            type: reactionTypeEmoji,
            uins: [10003, self.uin],
          });
        }
      }
    }
    this.reactionUsers.set(msgKey, map);
    return map;
  }

  private snapshotReactions(group: number, seq: number): MessageReaction[] {
    const bucket = this.ensureMockReactions(group, seq);
    const result: MessageReaction[] = [];
    for (const entry of bucket.values()) {
      if (entry.uins.length === 0) continue;
      result.push({
        code: entry.code,
        type: entry.type,
        count: entry.uins.length,
        isAdded: entry.uins.includes(self.uin),
        sampleUins: [],
      });
    }
    return result;
  }

  private simulateIncomingReaction(group: number, seq: number) {
    if (this.state.kind !== 'online') return;
    const bucket = this.ensureMockReactions(group, seq);
    const reactorUin = 10001;
    const code = seq % 2 === 0 ? '128077' : '178';
    const type = seq % 2 === 0 ? reactionTypeEmoji : reactionTypeFace;
    const key = reactionKey(code, type);
    const entry = bucket.get(key);
    if (entry) {
      if (entry.uins.includes(reactorUin)) return;
      entry.uins.push(reactorUin);
    } else {
      bucket.set(key, { code, type, uins: [reactorUin] });
    }
    this.ctx.emit('client/group-reaction', { group, seq, userUin: reactorUin, code, type, isAdd: true });
  }

  async getImageUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(300);
    if (fileId.startsWith('data:')) return fileId;
    return placeholderImage(JSON.parse(fileId) as Picture);
  }

  override async getUploadableImageUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(120);
    if (fileId.startsWith('data:') && !fileId.startsWith('data:image/svg+xml')) return fileId;
    if (fileId.startsWith('{')) return synthesizeMockPicturePng(JSON.parse(fileId) as Picture);
    return synthesizeMockPicturePng({ width: 120, height: 90, hue: 205 });
  }

  async getVideoThumbnailUrl(fileId: string, thumbFileId?: string): Promise<string> {
    this.ensureOnline();
    await delay(260);
    const resourceId = thumbFileId ?? fileId;
    if (resourceId.includes('fail')) throw new AppError('bad_gateway', '模拟的视频封面加载失败');
    if (resourceId.startsWith('data:')) return resourceId;
    if (resourceId.startsWith('{')) return placeholderImage(JSON.parse(resourceId) as Picture);
    return placeholderImage({ width: 1280, height: 720, sticker: false, hue: 205 });
  }

  override async getUploadableVideoThumbnailUrl(fileId: string, thumbFileId?: string): Promise<string> {
    this.ensureOnline();
    await delay(120);
    const resourceId = thumbFileId ?? fileId;
    if (resourceId.includes('fail')) throw new AppError('bad_gateway', '模拟的视频封面加载失败');
    if (resourceId.startsWith('data:') && !resourceId.startsWith('data:image/svg+xml')) return resourceId;
    if (resourceId.startsWith('{')) return synthesizeMockPicturePng(JSON.parse(resourceId) as Picture);
    return synthesizeMockPicturePng({ width: 1280, height: 720, hue: 205 });
  }

  async getVideoUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(260);
    if (fileId.includes('fail')) throw new AppError('bad_gateway', '模拟的视频下载失败');
    if (fileId.startsWith('data:')) return fileId;
    let portrait = false;
    let duration = 14;
    if (fileId === 'mock-video:showcase-sunset') {
      duration = 24;
    } else if (fileId.startsWith('mock-video:')) {
      const at = Number(fileId.slice('mock-video:'.length));
      if (Number.isFinite(at)) {
        const index = Math.floor(Math.abs(at) / 10) % mockVideoDurations.length;
        portrait = index % 2 === 1;
        duration = mockVideoDurations[index] ?? 14;
      }
    }
    const webm = synthesizeMockWebm(portrait, duration);
    return `data:video/webm;base64,${Buffer.from(webm.buffer, webm.byteOffset, webm.byteLength).toString('base64')}`;
  }

  async getRecordUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(250);
    if (fileId.includes('fail')) throw new AppError('bad_gateway', '模拟的语音下载失败');
    if (fileId.startsWith('data:')) return fileId;
    const [, rawDuration, rawVariant] = fileId.split(':');
    const duration = Number(rawDuration) || 4;
    const variant = Number(rawVariant) || 0;
    const silk = await synthesizeMockSilk(duration, variant);
    return `data:audio/silk;base64,${Buffer.from(silk.buffer, silk.byteOffset, silk.byteLength).toString('base64')}`;
  }

  async transcribeVoice(peer: Peer, seq: number): Promise<string> {
    this.ensureOnline();
    const [message] = await this.getHistory(peer, 1, seq);
    const records = message?.seq === seq ? message.segments.filter((segment) => segment.type === 'record') : [];
    const [record] = records;
    if (records.length !== 1 || !record) {
      throw new AppError('not_found', '找不到这条语音消息');
    }
    await delay(500);
    if (record.fileId.includes('fail')) {
      throw new AppError('bad_gateway', '模拟的语音转文字失败');
    }
    const rawVariant = Number(record.fileId.split(':')[2]);
    const index = Number.isFinite(rawVariant) ? Math.abs(rawVariant) : seq;
    return mockVoiceTranscripts[index % mockVoiceTranscripts.length] ?? mockVoiceTranscripts[0];
  }

  async getFileUrl(target: FileDownloadTarget): Promise<string> {
    this.ensureOnline();
    await delay(400);
    if (target.fileId.includes('fail')) throw new AppError('bad_gateway', '模拟的文件下载失败');
    const body = `Cecilia mock file\nfileId: ${target.fileId}\npeer: ${peerKey(target.peer)}\n`;
    return `data:application/octet-stream;base64,${Buffer.from(body, 'utf-8').toString('base64')}`;
  }

  async uploadFile(target: FileUploadTarget): Promise<string> {
    this.ensureOnline();
    const fileName = target.fileName.trim();
    if (!fileName) throw new AppError('bad_request', '文件名不能为空');
    if (!Number.isSafeInteger(target.size) || target.size <= 0) {
      throw new AppError('bad_request', '不能发送空文件');
    }
    let received = 0;
    for await (const chunk of target.openStream()) {
      received += chunk.byteLength;
    }
    if (received !== target.size) {
      throw new AppError('bad_request', '文件数据不完整');
    }
    // Simulate progressive transfer for mock uploads so the progress and speed UI can be exercised.
    const steps = 12;
    const shouldFail = fileName.includes('失败');
    for (let step = 1; step <= steps; step++) {
      await delay(90 + (step % 3) * 35);
      if (shouldFail && step === 4) throw new AppError('bad_gateway', '模拟的文件上传失败');
      target.onProgress?.(Math.round((target.size * step) / steps), target.size);
    }

    const now = Math.floor(Date.now() / 1000);
    const fileId = `/mock-upload-${now}-${++this.uploadCounter}`;
    const seq = this.nextSeq(target.peer);
    const selfMember =
      target.peer.scene === 'group'
        ? this.groupMembersOf(target.peer.uin).find((candidate) => candidate.uin === self.uin)
        : undefined;
    this.emitMessage({
      peer: target.peer,
      seq,
      time: now,
      sender: { uin: self.uin, name: selfMember ? memberName(selfMember) : self.nickname },
      ...(selfMember ? { senderMember: this.toSenderMember(selfMember) } : {}),
      segments: [
        {
          type: 'file',
          fileId,
          name: fileName,
          size: target.size,
          hash: target.peer.scene === 'friend' ? `mock-hash-${this.uploadCounter}` : null,
        },
      ],
      reactions: [],
      clientSeq: 0,
      random: 0,
    });

    if (target.peer.scene === 'group') {
      const folderId = target.folderId ?? '/';
      const key = `${target.peer.uin}:${folderId}`;
      const entry: GroupFile = {
        fileId,
        name: fileName,
        parentFolderId: folderId,
        size: target.size,
        expireTime: 0,
        modifiedTime: now,
        uploaderUin: self.uin,
        uploadedTime: now,
        downloadCount: 0,
      };
      const bucket = this.uploadedGroupFiles.get(key) ?? [];
      this.uploadedGroupFiles.set(key, [entry, ...bucket]);
      this.ctx.emit('client/group-files', { group: target.peer.uin });
    }
    return fileId;
  }

  async getGroupFiles(group: number, folderId = '/', startIndex = 0, limit = 100): Promise<GroupFileList> {
    this.ensureOnline();
    await delay(250);
    const uploadedIn = (targetFolderId: string) => this.uploadedGroupFiles.get(`${group}:${targetFolderId}`) ?? [];
    const uploadedHere = uploadedIn(folderId);
    if (group !== 20001) {
      const start = Math.max(0, startIndex);
      const size = Math.max(1, limit);
      const files = uploadedHere.slice(start, start + size);
      return { folderId, folders: [], files, isEnd: start + size >= uploadedHere.length };
    }
    const now = Math.floor(Date.now() / 1000);
    const day = 86_400;
    const makeFile = (
      id: string,
      name: string,
      size: number,
      uploaderUin: number,
      ageSeconds: number,
      expireDays = 0,
      downloadCount = 0,
    ): GroupFile => ({
      fileId: id,
      name,
      parentFolderId: folderId,
      size,
      expireTime: expireDays > 0 ? now + expireDays * day : 0,
      modifiedTime: now - ageSeconds,
      uploaderUin,
      uploadedTime: now - ageSeconds,
      downloadCount,
    });

    type MockEntry = { kind: 'folder'; folder: GroupFolder } | { kind: 'file'; file: GroupFile };
    const paginate = (folders: GroupFolder[], files: GroupFile[]): GroupFileList => {
      const start = Math.max(0, startIndex);
      const size = Math.max(1, limit);
      const all: MockEntry[] = [
        ...folders.map((folder): MockEntry => ({ kind: 'folder', folder })),
        ...files.map((file): MockEntry => ({ kind: 'file', file })),
      ];
      const slice = all.slice(start, start + size);
      return {
        folderId,
        folders: slice.filter((entry) => entry.kind === 'folder').map((entry) => entry.folder),
        files: slice.filter((entry) => entry.kind === 'file').map((entry) => entry.file),
        isEnd: start + size >= all.length,
      };
    };

    if (folderId === '/') {
      const folders: GroupFolder[] = [
        {
          folderId: '/design-specs',
          parentFolderId: '/',
          name: '设计稿与规范',
          createdAt: now - 30 * day,
          modifiedAt: now - 2 * day,
          creatorUin: 10001,
          fileCount: 4 + uploadedIn('/design-specs').length,
        },
        {
          folderId: '/releases',
          parentFolderId: '/',
          name: '版本归档',
          createdAt: now - 60 * day,
          modifiedAt: now - 5 * day,
          creatorUin: 10004,
          fileCount: 3 + uploadedIn('/releases').length,
        },
        {
          folderId: '/temp-empty',
          parentFolderId: '/',
          name: '临时共享',
          createdAt: now - 10 * day,
          modifiedAt: now - 10 * day,
          creatorUin: 10003,
          fileCount: uploadedIn('/temp-empty').length,
        },
      ];
      const featured: GroupFile[] = [
        makeFile('/gf-arch-pdf', 'Cecilia 架构设计与协议说明_v2.4.pdf', 4_620_288, 10001, 1800, 0, 18),
        makeFile(
          '/gf-roadmap-docx',
          '2026年第四季度产品研发规划与版本排期详细清单（最终修订版）.docx',
          1_342_510,
          10004,
          7200,
          7,
          6,
        ),
        makeFile('/gf-bench-xlsx', '性能基准测试数据.xlsx', 518_400, 10002, day + 3600, 0, 11),
        makeFile('/gf-logs-zip', 'cecilia-logs-20261201.zip', 44_302_336, 10003, 2 * day, 3, 4),
        makeFile('/gf-demo-mp4', '交互动效录屏_高帧率.mp4', 134_217_728, 10001, 4 * day, 0, 9),
        makeFile('/gf-sound-flac', '提示音采样_母带.flac', 31_457_280, 10004, 6 * day, 0, 3),
        makeFile('/gf-code-tsx', 'SegmentView.tsx', 14_820, self.uin, 9 * day, 0, 2),
        makeFile('/gf-notes-txt', '更新日志.txt', 4_920, 10002, 14 * day, 0, 25),
      ];
      const extensions = ['pdf', 'md', 'xlsx', 'zip', 'png', 'json', 'txt', 'mp4'] as const;
      const topics = ['需求评审记录', '协议抓包样本', '界面切图合集', '构建产物归档', '周会纪要', '故障复盘报告'];
      const uploaders = [10001, 10002, 10003, 10004, self.uin];
      const generated: GroupFile[] = Array.from({ length: 64 }, (_, index) => {
        const number = String(index + 1).padStart(2, '0');
        const ext = extensions[index % extensions.length] ?? 'txt';
        const topic = topics[index % topics.length] ?? '资料归档';
        const uploader = uploaders[index % uploaders.length] ?? 10001;
        return makeFile(
          `/gf-archive-${number}`,
          `${topic}_${number}.${ext}`,
          24_576 + ((index * 197_113) % 18_000_000),
          uploader,
          (15 + index * 2) * day,
          index % 11 === 0 ? 5 : 0,
          (index * 3) % 29,
        );
      });
      return paginate(folders, [...uploadedHere, ...featured, ...generated]);
    }

    if (folderId === '/design-specs') {
      const files: GroupFile[] = [
        makeFile('/gf-review-pptx', '桌面端设计评审汇报.pptx', 9_845_120, 10001, 2 * day, 0, 14),
        makeFile('/gf-splash-psd', '启动页设计稿.psd', 19_482_100, 10004, 5 * day, 0, 7),
        makeFile('/gf-tokens-json', 'theme-tokens.json', 8_640, 10001, 8 * day, 0, 12),
        makeFile('/gf-icon-png', 'app-icon-1024.png', 412_800, 10003, 12 * day, 0, 19),
      ];
      return paginate([], [...uploadedHere, ...files]);
    }

    if (folderId === '/releases') {
      const files: GroupFile[] = [
        makeFile('/gf-dmg-040', 'Cecilia-0.4.0-arm64.dmg', 162_529_280, 10001, 5 * day, 0, 31),
        makeFile('/gf-dmg-030', 'Cecilia-0.3.0-arm64.dmg', 158_120_960, 10001, 35 * day, 0, 48),
        makeFile('/gf-checksum-txt', 'SHA256SUMS.txt', 1_240, 10004, 5 * day, 0, 10),
      ];
      return paginate([], [...uploadedHere, ...files]);
    }

    return paginate([], uploadedHere);
  }

  async getGroupAlbums(group: number, attachInfo?: string): Promise<GroupAlbumPage> {
    this.ensureOnline();
    await delay(220);
    const now = Math.floor(Date.now() / 1000);
    const hour = 3600;
    const day = 86_400;

    const svgPhoto = (title: string, subtitle: string, from: string, to: string, width = 1200, height = 900) => {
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
    };

    const makeCover = (id: string, title: string, subtitle: string, from: string, to: string): GroupAlbumMedia => {
      const url = svgPhoto(title, subtitle, from, to);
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

  async getGroupAlbumMedia(group: number, albumId: string, attachInfo?: string): Promise<GroupAlbumMediaPage> {
    this.ensureOnline();
    await delay(240);
    const now = Math.floor(Date.now() / 1000);
    const hour = 3600;
    const day = 86_400;

    const svgPhoto = (title: string, subtitle: string, from: string, to: string, width = 1200, height = 900) => {
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const svg = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
        `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/></linearGradient></defs>`,
        '<rect width="100%" height="100%" fill="url(#g)"/>',
        `<circle cx="${Math.round(width * 0.8)}" cy="${Math.round(height * 0.22)}" r="${Math.round(height * 0.2)}" fill="rgba(255,255,255,0.14)"/>`,
        `<text x="64" y="${Math.round(height * 0.5)}" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="52" font-weight="600">${esc(title)}</text>`,
        `<text x="64" y="${Math.round(height * 0.61)}" fill="rgba(255,255,255,0.85)" font-family="system-ui,-apple-system,sans-serif" font-size="28">${esc(subtitle)}</text>`,
        '</svg>',
      ].join('');
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    };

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
      const url = svgPhoto(opts.title, opts.subtitle, opts.from, opts.to, width, height);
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
      const coverUrl = svgPhoto(opts.title, opts.subtitle, opts.from, opts.to, 1280, 720);
      return {
        type: 'video',
        image: null,
        video: {
          id: opts.id,
          url: `https://example.com/mock-album-video/${opts.id}.mp4`,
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

  async getGroupEssenceMessages(group: number, pageIndex: number, pageSize: number): Promise<GroupEssencePage> {
    this.ensureOnline();
    await delay(250);
    const now = Math.floor(Date.now() / 1000);
    const hour = 3600;
    const day = 86_400;

    const makeItem = (
      index: number,
      senderUin: number,
      senderName: string,
      operatorUin: number,
      operatorName: string,
      messageAge: number,
      operationAge: number,
      segments: EssenceSegment[],
    ): GroupEssenceMessage => ({
      groupUin: group,
      seq: 90_000 - index,
      messageTime: now - messageAge,
      senderUin,
      senderName,
      operatorUin,
      operatorName,
      operationTime: now - operationAge,
      segments,
    });

    if (group === 20003) {
      const singlePage: GroupEssenceMessage[] = [
        makeItem(0, 10001, '劳伦斯', 10004, '拉兹', 6 * hour, 4 * hour, [
          {
            type: 'text',
            text: 'HeroUI v3 样式变量和 Tailwind v4 的主题配置整理好了：https://github.com/Wesley-Young/Cecilia',
          },
        ]),
        makeItem(1, 10002, 'Abel', 10001, '劳伦斯', 3 * day, 2 * day, [
          { type: 'text', text: '遇到虚拟列表高度抖动时，给图片容器固定宽高比可以彻底避免重排 ' },
          { type: 'face', faceId: 178, summary: '[斜眼笑]' },
        ]),
        makeItem(2, 10003, 'Hazelita', 10001, '劳伦斯', 10 * day, 9 * day, [
          { type: 'text', text: '前端构建性能优化记录（附火焰图）：' },
          { type: 'image', url: placeholderImage({ width: 1200, height: 675, sticker: false, hue: 190 }) },
        ]),
      ];
      const start = pageIndex * pageSize;
      const slice = singlePage.slice(start, start + pageSize);
      return { messages: slice, isEnd: start + pageSize >= singlePage.length };
    }

    if (group !== 20001) return { messages: [], isEnd: true };

    const featured: GroupEssenceMessage[] = [
      makeItem(0, 10001, '劳伦斯', 10004, '拉兹', 2 * hour, hour, [
        {
          type: 'text',
          text: 'Cecilia 架构总览与日常排查清单已更新，新人入群先看这一条：\n1. 协议层源码以 https://github.com/LagrangeDev/acidify 为准\n2. 仓库主地址：https://github.com/Wesley-Young/Cecilia\n3. 本地调试直接跑 pnpm dev:mock，不影响已安装账号 ',
        },
        { type: 'face', faceId: 66, summary: '[爱心]' },
      ]),
      makeItem(1, 10004, '拉兹', 10001, '劳伦斯', 8 * hour, 6 * hour, [
        { type: 'text', text: '新版群资料卡与弹窗视觉规范定稿，大家按这两张图对齐边距和字号：' },
        { type: 'image', url: placeholderImage({ width: 1200, height: 800, sticker: false, hue: 220 }) },
        { type: 'image', url: placeholderImage({ width: 900, height: 1200, sticker: false, hue: 315 }) },
      ]),
      makeItem(2, 10003, 'Hazelita', 10001, '劳伦斯', day + 3 * hour, day, [
        { type: 'text', text: '刚才录了一段长图模式与窗口拖动流畅度的演示视频，放精华里方便后面对比：' },
        { type: 'video', thumbnailUrl: placeholderImage({ width: 1280, height: 720, sticker: false, hue: 150 }) },
      ]),
      makeItem(3, 3_889_000_001, '构建助手', 10004, '拉兹', 2 * day, 2 * day - 1800, [
        {
          type: 'text',
          text: 'v0.7.1 构建通过：macOS arm64 / Windows x64 / Linux AppImage 产物校验全部一致，详情见 https://github.com/electron/electron/releases/latest',
        },
      ]),
      makeItem(
        4,
        10005,
        '一个名字特别特别特别长的群成员，长到要截断',
        self.uin,
        self.nickname,
        3 * day,
        3 * day - 600,
        [
          { type: 'text', text: '长截图效果验收用图（点击可进入长图模式滚动浏览）：' },
          { type: 'image', url: placeholderImage({ width: 800, height: 3200, sticker: false, hue: 35 }) },
        ],
      ),
      makeItem(5, 99999, '已退群的老群友', 10001, '劳伦斯', 14 * day, 12 * day, [
        { type: 'text', text: '留个纪念，最早那版 SQLite 迁移脚本的坑都在这里了，大家记得新增迁移不要改旧迁移 ' },
        { type: 'face', faceId: 14, summary: '[微笑]' },
        { type: 'face', faceId: 277, summary: '[汪汪]' },
      ]),
    ];

    const mockFaceIds = [0, 1, 5, 14, 21, 66, 178, 277];
    const generated: GroupEssenceMessage[] = Array.from({ length: 39 }, (_, index) => {
      const seqIndex = featured.length + index;
      const speaker = members[index % speakers] ?? members[0];
      const operator = index % 3 === 0 ? members[0] : index % 3 === 1 ? members[3] : members[5];
      const age = (15 + index * 2) * day;
      const opAge = age - (index % 5) * hour;
      const faceId = mockFaceIds[index % mockFaceIds.length] ?? 14;
      const segments: EssenceSegment[] =
        index % 5 === 0
          ? [
              { type: 'text', text: `第 ${seqIndex + 1} 条精选记录：${lines[index % lines.length] ?? ''}` },
              {
                type: 'image',
                url: placeholderImage({ width: 1000, height: 640, sticker: false, hue: (index * 47) % 360 }),
              },
            ]
          : index % 7 === 0
            ? [
                { type: 'text', text: `第 ${seqIndex + 1} 条精选视频片段：${lines[index % lines.length] ?? ''}` },
                {
                  type: 'video',
                  thumbnailUrl: placeholderImage({
                    width: 1280,
                    height: 720,
                    sticker: false,
                    hue: (index * 61) % 360,
                  }),
                },
              ]
            : [
                { type: 'text', text: `第 ${seqIndex + 1} 条精华总结：${lines[index % lines.length] ?? ''} ` },
                { type: 'face', faceId, summary: '[表情]' },
              ];
      return makeItem(
        seqIndex,
        speaker?.uin ?? 10001,
        speaker ? memberName(speaker) : '群成员',
        operator?.uin ?? 10001,
        operator ? memberName(operator) : '管理员',
        age,
        opAge,
        segments,
      );
    });

    const all = [...featured, ...generated];
    const start = pageIndex * pageSize;
    const slice = all.slice(start, start + pageSize);
    return { messages: slice, isEnd: start + pageSize >= all.length };
  }

  async getForwardedMessages(resId: string): Promise<ForwardedMessage[]> {
    this.ensureOnline();
    await delay(250);
    const sent = this.sentForwards.get(resId);
    if (sent) return sent;
    const now = Math.floor(Date.now() / 1000);
    if (resId === 'mock-forward-nested') {
      return [
        {
          seq: 1,
          senderName: 'Abel',
          avatarUrl: '',
          time: now - 7200,
          segments: [{ type: 'text', text: '这是嵌套在里面的聊天记录' }],
        },
        {
          seq: 2,
          senderName: '劳伦斯',
          avatarUrl: '',
          time: now - 7180,
          segments: [mockMarketFace(2)],
        },
        {
          seq: 3,
          senderName: 'Hazelita',
          avatarUrl: '',
          time: now - 7160,
          segments: [{ type: 'face', faceId: 5, summary: '[流泪]', isLarge: true }],
        },
        {
          seq: 4,
          senderName: 'Abel',
          avatarUrl: '',
          time: now - 7140,
          segments: [
            {
              type: 'file',
              fileId: '/mock-forward-nested-notes',
              name: '嵌套转发协议核对记录.md',
              size: 18_432,
              hash: 'mock-forward-nested-hash',
            },
          ],
        },
      ];
    }
    if (resId === 'mock-forward-main') {
      return [
        {
          seq: 1,
          senderName: '劳伦斯',
          avatarUrl: '',
          time: now - 3600,
          segments: [
            { type: 'text', text: '构建总算过了' },
            { type: 'face', faceId: 277, summary: '[汪汪]', isLarge: false },
          ],
        },
        {
          seq: 2,
          senderName: '劳伦斯',
          avatarUrl: '',
          time: now - 3580,
          segments: [{ type: 'text', text: '刚刚还顺手把图片预览的缩放修了一下' }],
        },
        {
          seq: 3,
          senderName: 'Hazelita',
          avatarUrl: '',
          time: now - 1800,
          segments: [{ type: 'text', text: '效率这么高？截图发来看看' }],
        },
        {
          seq: 4,
          senderName: '拉兹',
          avatarUrl: '',
          time: now - 1770,
          segments: [mockImage(3)],
        },
        {
          seq: 5,
          senderName: '拉兹',
          avatarUrl: '',
          time: now - 1760,
          segments: [{ type: 'record', fileId: 'mock-record:5:2', duration: 5 }],
        },
        {
          seq: 6,
          senderName: 'Hazelita',
          avatarUrl: '',
          time: now - 1755,
          segments: [showcaseSunsetVideo],
        },
        {
          seq: 7,
          senderName: '劳伦斯',
          avatarUrl: '',
          time: now - 1752,
          segments: [
            {
              type: 'file',
              fileId: '/mock-forward-release-notes',
              name: 'Cecilia-合并转发文件联调清单.pdf',
              size: 1_842_304,
              hash: 'mock-forward-file-hash',
            },
          ],
        },
        {
          seq: 8,
          senderName: '拉兹',
          avatarUrl: '',
          time: now - 1750,
          segments: [
            {
              type: 'forward',
              resId: 'mock-forward-nested',
              title: '嵌套的聊天记录',
              preview: ['Abel: 这是嵌套在里面的聊天记录', '劳伦斯: [好耶]'],
              summary: '查看4条转发消息',
            },
          ],
        },
      ];
    }
    return [
      {
        seq: 1,
        senderName: 'Abel',
        avatarUrl: '',
        time: now - 86_400 - 600,
        segments: [{ type: 'text', text: '有人知道签名服务怎么配置吗？' }],
      },
      {
        seq: 2,
        senderName: '劳伦斯',
        avatarUrl: '',
        time: now - 86_400 - 540,
        segments: [{ type: 'text', text: '在设置里的账号页填地址就行，记得带上协议头 https://' }],
      },
      {
        seq: 3,
        senderName: '一个名字特别特别特别长的群成员，长到要截断',
        avatarUrl: '',
        time: now - 86_400 - 500,
        segments: [
          {
            type: 'reply',
            seq: 2,
            senderUin: 10001,
            senderName: '劳伦斯',
            time: now - 86_400 - 540,
            segments: [{ type: 'text', text: '在设置里的账号页填地址就行，记得带上协议头 https://' }],
          },
          { type: 'text', text: '顺便记得把 Token 也填上，不然接口会返回 401，填完保存就会自动重连。' },
        ],
      },
      {
        seq: 4,
        senderName: 'Hazelita',
        avatarUrl: '',
        time: now - 86_400 - 480,
        segments: [mockMarketFace(5)],
      },
      {
        seq: 5,
        senderName: 'Abel',
        avatarUrl: '',
        time: now - 7200,
        segments: [{ type: 'text', text: '配好了，已经正常上线！' }],
      },
      {
        seq: 6,
        senderName: '拉兹',
        avatarUrl: '',
        time: now - 7150,
        segments: [mockImage(4)],
      },
      {
        seq: 7,
        senderName: '劳伦斯',
        avatarUrl: '',
        time: now - 7100,
        segments: [{ type: 'text', text: '太棒了，有什么问题随时在群里说。' }],
      },
      {
        seq: 8,
        senderName: 'Hazelita',
        avatarUrl: '',
        time: now - 7080,
        segments: [{ type: 'text', text: '那我先去写合并转发的展示页面了，写完推上来大家 review。' }],
      },
    ];
  }

  async getFaceDetails(): Promise<FaceDetail[]> {
    this.ensureOnline();
    return mockFaceDetails;
  }

  async getFaceDetail(faceId: string): Promise<FaceDetail | null> {
    this.ensureOnline();
    return mockFaceDetails.find((detail) => detail.qSid === faceId) ?? null;
  }

  async getCustomFaces(): Promise<CustomFace[]> {
    this.ensureOnline();
    await delay(200);
    return this.customFaces.map((face) => ({ ...face }));
  }

  async addCustomFace(data: Uint8Array): Promise<AddCustomFaceResult> {
    this.ensureOnline();
    await delay(240);
    const format = sniffImageFormat(data);
    if (!format) throw new AppError('bad_request', '不支持这种图片格式');
    const md5 = createHash('md5').update(data).digest('hex');
    const resId = `mock_${md5}`;
    const dataUrl = `data:${mockImageMimeTypes[format]};base64,${Buffer.from(data).toString('base64')}`;
    const existing = this.customFaces.find((face) => face.resId === resId || face.url === dataUrl);
    if (existing) {
      return { resId: existing.resId, alreadyExists: true };
    }
    this.customFaces.push({
      url: dataUrl,
      resId,
      md5,
      desc: '',
      isMarketFace: false,
      emojiPackageId: null,
      emojiId: null,
    });
    return { resId, alreadyExists: false };
  }

  async setCustomFaceDesc(resId: string, desc: string): Promise<void> {
    this.ensureOnline();
    await delay(140);
    const target = this.customFaces.find((face) => face.resId === resId);
    if (!target) throw new AppError('not_found', '收藏表情不存在');
    target.desc = desc;
  }

  async deleteCustomFaces(resIds: string[]): Promise<void> {
    this.ensureOnline();
    await delay(160);
    const toDelete = new Set(resIds);
    for (let i = this.customFaces.length - 1; i >= 0; i--) {
      const face = this.customFaces[i];
      if (face && toDelete.has(face.resId)) this.customFaces.splice(i, 1);
    }
  }

  override getUploadableMarketFaceUrls(emojiId: string): string[] {
    return [synthesizeMockMarketFacePng(emojiId)];
  }

  async getMarketFacePackages(): Promise<MarketFacePackage[]> {
    this.ensureOnline();
    await delay(180);
    return buildMockMarketFacePackages();
  }

  async getMarketFaces(emojiPackageId: number, fetchKeys = true): Promise<MarketFace[]> {
    this.ensureOnline();
    await delay(180);
    return buildMockMarketFaces(emojiPackageId, fetchKeys);
  }

  async getMarketFaceKeys(emojiPackageId: number, emojiIds: string[]): Promise<string[]> {
    this.ensureOnline();
    await delay(100);
    const faces = buildMockMarketFaces(emojiPackageId, true);
    const keyById = new Map(faces.map((face) => [face.emojiId.toLowerCase(), face.key]));
    return emojiIds.map((id) => keyById.get(id.toLowerCase()) ?? '');
  }

  /** Some group chatter now and then, so there is something to receive. */
  startChatter() {
    if (this.quiet) return;
    this.later(
      4000,
      () => {
        if (this.state.kind === 'online') {
          const activeGroups = groups.filter((candidate) => candidate.msgMask !== 'shield');
          const group = activeGroups[Math.floor(Math.random() * activeGroups.length)];
          if (group) {
            const text = lines[Math.floor(Math.random() * lines.length)] ?? '';
            this.receive({ scene: 'group', uin: group.uin }, [{ type: 'text', text }]);
          }
        }
        this.startChatter();
      },
      20_000,
    );
  }

  private receive(peer: Peer, segments: Segment[]) {
    if (this.state.kind !== 'online') return;
    const seq = this.nextSeq(peer);
    const sender = this.senderOf(peer, seq);
    const member =
      peer.scene === 'group' && seq % 3 !== 0
        ? this.groupMembersOf(peer.uin).find((item) => item.uin === sender.uin)
        : undefined;
    this.emitMessage({
      peer,
      seq,
      time: this.mockNow(),
      sender,
      ...(member ? { senderMember: this.toSenderMember(member) } : {}),
      segments,
      reactions: [],
      clientSeq: 0,
      random: 0,
    });
  }

  private toSenderMember(member: GroupMember): SenderMemberInfo {
    return {
      nickname: member.nickname,
      card: member.card,
      title: member.title,
      level: member.level,
      role: member.role,
    };
  }

  private emitMessage(message: RemoteMessage) {
    this.recent.set(`${peerKey(message.peer)}:${message.seq}`, message);
    this.ctx.emit('client/message', message);
  }

  private senderOf(peer: Peer, seq: number): Sender {
    if (peer.scene === 'friend') {
      // Every fourth message is from this account.
      if (seq % 4 === 0) return { uin: self.uin, name: self.nickname };
      return { uin: peer.uin, name: '' };
    }
    const member = members[seq % speakers] ?? members[0];
    // Like acidify, every third message (one with a reply) comes without the sender's name.
    return { uin: member?.uin ?? 0, name: member && seq % 3 !== 0 ? memberName(member) : '' };
  }

  private latestSeq(peer: Peer): number {
    return this.latest.get(peerKey(peer)) ?? this.base;
  }

  private nextSeq(peer: Peer): number {
    const seq = this.latestSeq(peer) + 1;
    this.latest.set(peerKey(peer), seq);
    return seq;
  }

  private mockNow(): number {
    return Math.max(Math.floor(Date.now() / 1000), this.baseTime + 60);
  }

  private ensureOnline() {
    if (this.state.kind !== 'online') throw new AppError('precondition_failed', '尚未登录');
  }

  private later(ms: number, callback: () => void, jitter = 0) {
    const timer = setTimeout(
      () => {
        this.timers.delete(timer);
        callback();
      },
      ms + Math.random() * jitter,
    );
    this.timers.add(timer);
  }

  override get isMock(): boolean {
    return true;
  }

  async getQzoneFeeds(target: QzoneFeedTarget, cursor?: QzoneFeedCursor): Promise<QzoneFeedPage> {
    this.ensureOnline();
    return getMockQzonePage(target, cursor?.attachInfo);
  }

  async getQzoneFeedDetail(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneFeedDetail> {
    this.ensureOnline();
    return getMockQzoneFeedDetail(feed, attachInfo);
  }

  async getQzoneComments(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneCommentPage> {
    this.ensureOnline();
    return getMockQzoneComments(feed, attachInfo);
  }

  async getQzoneReplies(
    feed: QzoneFeedRef,
    comment: QzoneCommentRef,
    attachInfo?: string,
    _commentAttachInfo?: string,
  ): Promise<QzoneReplyPage> {
    this.ensureOnline();
    return getMockQzoneReplies(feed, comment, attachInfo);
  }

  async getCollectionUserInfo(): Promise<CollectionUserInfo> {
    this.ensureOnline();
    return this.collectionStore.userInfo();
  }

  async getCollectionCustomGroups(): Promise<CollectionCustomGroupList> {
    this.ensureOnline();
    return this.collectionStore.customGroups();
  }

  async getCollectionGroupMappings(): Promise<CollectionGroupMappingPage> {
    this.ensureOnline();
    return this.collectionStore.groupMappings();
  }

  async getCollectionItems(options?: CollectionListOptions): Promise<CollectionPage> {
    this.ensureOnline();
    return this.collectionStore.list(options);
  }

  async getCollectionContents(cids: string[]): Promise<CollectionContent[]> {
    this.ensureOnline();
    return this.collectionStore.contents(cids);
  }

  async getCollectionFullItems(cids: string[]): Promise<CollectionFullItem[]> {
    this.ensureOnline();
    return this.collectionStore.fullItems(cids);
  }

  async applyCollectionFileDownload(cid: string, fileInfo: CollectionFileInfo): Promise<CollectionFileDownloadInfo> {
    this.ensureOnline();
    return this.collectionStore.applyFileDownload(cid, fileInfo);
  }

  async createTextCollection(input: CreateTextCollectionInput): Promise<CollectionCreateResult> {
    this.ensureOnline();
    return this.collectionStore.createText(input);
  }

  async editCollectionItem(item: CollectionItem, content: CollectionContent): Promise<CollectionEditResult> {
    this.ensureOnline();
    return this.collectionStore.editItem(item, content);
  }

  async deleteCollectionItems(cids: string[]): Promise<CollectionDeleteResult> {
    this.ensureOnline();
    return this.collectionStore.deleteItems(cids);
  }

  getQuickLoginCredentials(): Promise<QuickLoginCredentials> {
    return Promise.reject(new AppError('precondition_failed', '模拟账号不支持网页快捷登录'));
  }

  private setState(state: LoginState) {
    this.state = state;
    this.ctx.emit('client/login', state);
  }

  dispose() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}
