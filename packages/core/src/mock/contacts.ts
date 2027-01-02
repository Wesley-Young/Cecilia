import type {
  Friend,
  FriendCategory,
  Group,
  GroupAnnouncement,
  GroupMember,
  GroupMemberLevelInfo,
  SelfInfo,
} from '#core/model/contact.ts';
import { placeholderImage } from './media.ts';

export const self: SelfInfo = { uin: 10000, nickname: 'Cecilia' };

export const mockStrangers: ReadonlyMap<number, { nickname: string; bio: string }> = new Map([
  [30001, { nickname: 'メル', bio: '占卜、写代码，偶尔画插画。' }],
  [30002, { nickname: 'kurokawa', bio: 'Rust / Electron 爱好者' }],
  [30003, { nickname: '一只很长很长很长很长很长昵称的测试用户', bio: '测试长昵称与长验证消息的折行效果。' }],
  [30004, { nickname: 'みるく', bio: 'maimai 每日打卡中' }],
  [30005, { nickname: 'ソルト', bio: '周末去爬山' }],
  [30006, { nickname: 'nyaa_dev', bio: '协议栈研究' }],
  [30007, { nickname: 'しろは', bio: 'Electron 打包爱好者' }],
  [30008, { nickname: 'かなで', bio: '音游 & 前端' }],
  [30009, { nickname: '白桃乌龙', bio: '摄影、咖啡和代码' }],
  [30010, { nickname: '广告推广号', bio: '' }],
  [30011, { nickname: '未知来客', bio: '' }],
  [30012, { nickname: '青柠苏打', bio: '安静看书' }],
]);

export const initialFriendCategories: readonly FriendCategory[] = [
  { id: 0, name: '我的好友', sortId: 0 },
  { id: 2, name: '同好', sortId: 1 },
  { id: 1, name: '教堂', sortId: 2 },
  { id: 3, name: '待整理', sortId: 3 },
];

export const friends: Friend[] = [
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

export const member = (uin: number, nickname: string, extra: Partial<GroupMember> = {}): GroupMember => ({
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
export const speakers = 5;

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

export const members: GroupMember[] = [
  member(10001, '劳伦斯', { card: '劳伦斯 | 协议栈', role: 'owner', title: '黑牧师' }),
  member(10002, 'Abel'),
  member(10003, 'Hazelita', { title: '摸鱼' }),
  member(10004, 'ラス', { card: '拉兹 | UI', role: 'admin' }),
  member(3_889_000_001, '构建助手', { level: 0 }),
  member(self.uin, self.nickname, { role: 'admin' }),
  member(10006, 'しゃま'),
  member(10007, '乙姬', { title: '音游' }),
  member(10008, 'シフォン', { card: '戚风' }),
  member(2_854_196_306, '构建助手', { title: '机器人' }),
  member(10005, '一个名字特别特别特别长的群成员，长到要截断'),
  ...communityHandles.map((entry, index) =>
    member(10100 + index, entry.nickname, {
      ...(entry.card ? { card: entry.card } : {}),
      ...(entry.title ? { title: entry.title } : {}),
    }),
  ),
];

export const groups: Group[] = [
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

export function getMockGroupAnnouncements(group: number, now: number): GroupAnnouncement[] {
  if (group !== 20001) return [];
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
      showEditCard: false,
      showTipWindow: true,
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
      showEditCard: false,
      showTipWindow: true,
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
      showEditCard: false,
      showTipWindow: false,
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
      showEditCard: true,
      showTipWindow: true,
    },
  ];
}

const defaultMockLevelNames = [
  { level: 1, name: '潜水' },
  { level: 2, name: '冒泡' },
  { level: 3, name: '吐槽' },
  { level: 4, name: '活跃' },
  { level: 5, name: '话唠' },
  { level: 6, name: '传说' },
] as const;

const devGroupMockLevelNames = [
  { level: 1, name: '围观' },
  { level: 2, name: '提单' },
  { level: 3, name: '修虫' },
  { level: 4, name: '核心' },
  { level: 5, name: '架构' },
  { level: 6, name: '传说' },
] as const;

/** Exercises all four `(showLevel, showTitle)` combinations across the primary mock groups. */
export function getMockGroupMemberLevelInfo(group: number): GroupMemberLevelInfo {
  switch (group) {
    case 20001:
      return {
        groupUin: group,
        showLevel: true,
        showTitle: true,
        displayMode: 'level-and-title',
        levelNames: devGroupMockLevelNames.map((item) => ({ ...item })),
      };
    case 20002:
      return {
        groupUin: group,
        showLevel: true,
        showTitle: false,
        displayMode: 'level-only',
        levelNames: defaultMockLevelNames.map((item) => ({ ...item })),
      };
    case 20003:
      return {
        groupUin: group,
        showLevel: false,
        showTitle: true,
        displayMode: 'title-only',
        levelNames: defaultMockLevelNames.map((item) => ({ ...item })),
      };
    case 20004:
      return {
        groupUin: group,
        showLevel: false,
        showTitle: false,
        displayMode: 'none',
        levelNames: defaultMockLevelNames.map((item) => ({ ...item })),
      };
    default:
      return {
        groupUin: group,
        showLevel: true,
        showTitle: true,
        displayMode: 'level-and-title',
        levelNames: defaultMockLevelNames.map((item) => ({ ...item })),
      };
  }
}
