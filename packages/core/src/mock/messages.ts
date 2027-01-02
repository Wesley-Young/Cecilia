import type { ForwardedMessage, InlineKeyboard, RemoteDatalineMessage } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import type { Segment } from '#core/model/segment.ts';
import { self } from './contacts.ts';
import { mockMarketFace } from './faces.ts';
import {
  mockImage,
  mockRecordWaveform,
  placeholderImage,
  showcaseSunsetImage,
  showcaseSunsetVideo,
  showcaseTerminalImage,
} from './media.ts';
import { encodeBase64Utf8, svgUrl } from './utils.ts';

export const lines = [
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
export const initialHistory = 300;

const mockNudgeStarImg = svgUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#f59e0b" d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z"/></svg>',
);

export const mockNudgeTemplates = [
  { action: '拍了拍', suffix: '的肩膀', actionImgUrl: '' },
  { action: '戳了戳', suffix: '的小脑袋', actionImgUrl: mockNudgeStarImg },
  { action: '', suffix: '的头', actionImgUrl: mockNudgeStarImg },
] as const;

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

export function mockFile(at: number): Segment {
  const sample = mockFiles[Math.abs(at) % mockFiles.length] ?? { name: 'backup.dat', size: 782_336 };
  return {
    type: 'file',
    fileId: `mock-file-${at}`,
    name: sample.name,
    size: sample.size,
    hash: `mock-hash-${at}`,
  };
}

export function mockForward(at: number): Segment {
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

export function getMockForwardedMessages(resId: string, now: number): ForwardedMessage[] {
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
        segments: [{ type: 'record', fileId: 'mock-record:5:2', duration: 5, waveform: mockRecordWaveform(52, 32) }],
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

function mockLightAppIcon(hue: number, label: string) {
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="hsl(${hue} 70% 52%)"/><text x="16" y="21" text-anchor="middle" fill="#fff" font-size="16" font-family="sans-serif" font-weight="600">${label}</text></svg>`,
  );
}

export function mockLightApp(at: number): Segment {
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

export interface ScriptedTailEntry {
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
  /** Optional QQ bot inline keyboard attached below the message. */
  inlineKeyboard?: InlineKeyboard;
  /** Optional `offset` of an earlier scripted entry in the same peer to quote. */
  replyOffset?: number;
}

const showcaseInlineKeyboard: InlineKeyboard = {
  botAppId: '102000001',
  rows: [
    {
      buttons: [
        {
          id: 'ci-approve',
          label: '确认发布',
          visitedLabel: '已触发发布',
          style: 4,
          action: {
            type: 1,
            data: 'release:confirm',
            unsupportTips: '',
            permission: { type: 2, specifyRoleIds: [], specifyUserIds: [] },
            isReply: false,
            enter: false,
            anchor: 0,
            clickLimit: 1,
            modal: {
              content: '确定要触发 Cecilia 正式版构建并发布到 Releases 吗？',
              confirmText: '开始发布',
              cancelText: '再等等',
            },
          },
        },
        {
          id: 'ci-rerun',
          label: '重新检查',
          visitedLabel: '已重新检查',
          style: 1,
          action: {
            type: 1,
            data: 'release:recheck',
            unsupportTips: '',
            permission: { type: 2, specifyRoleIds: [], specifyUserIds: [] },
            isReply: false,
            enter: false,
            anchor: 0,
            clickLimit: 0,
            modal: null,
          },
        },
        {
          id: 'ci-abort',
          label: '中止流水线',
          visitedLabel: '已中止',
          style: 3,
          action: {
            type: 1,
            data: 'release:abort',
            unsupportTips: '',
            permission: { type: 1, specifyRoleIds: [], specifyUserIds: [] },
            isReply: false,
            enter: false,
            anchor: 0,
            clickLimit: 0,
            modal: null,
          },
        },
      ],
    },
    {
      buttons: [
        {
          id: 'ci-cmd-status',
          label: '查询构建状态',
          visitedLabel: '查询构建状态',
          style: 0,
          action: {
            type: 2,
            data: '/status',
            unsupportTips: '',
            permission: { type: 2, specifyRoleIds: [], specifyUserIds: [] },
            isReply: true,
            enter: true,
            anchor: 0,
            clickLimit: 0,
            modal: null,
          },
        },
        {
          id: 'ci-cmd-draft',
          label: '填写发布备注',
          visitedLabel: '填写发布备注',
          style: 0,
          action: {
            type: 2,
            data: '/note ',
            unsupportTips: '',
            permission: { type: 2, specifyRoleIds: [], specifyUserIds: [] },
            isReply: true,
            enter: false,
            anchor: 0,
            clickLimit: 0,
            modal: null,
          },
        },
        {
          id: 'ci-link',
          label: '查看构建日志',
          visitedLabel: '查看构建日志',
          style: 0,
          action: {
            type: 0,
            data: 'https://github.com/Wesley-Young/Cecilia/actions',
            unsupportTips: '',
            permission: { type: 2, specifyRoleIds: [], specifyUserIds: [] },
            isReply: false,
            enter: false,
            anchor: 0,
            clickLimit: 0,
            modal: null,
          },
        },
      ],
    },
  ],
};

/** Hand-crafted recent tails so the showcase group and conversation list read like real, natural chats. */
export const scriptedTails: ReadonlyMap<string, readonly ScriptedTailEntry[]> = new Map([
  [
    'group:20001',
    [
      {
        offset: 9,
        senderUin: 2_854_196_306,
        hour: 19,
        minute: 50,
        segments: [
          {
            type: 'markdown',
            content:
              '### 构建预检已通过\n- **分支**：`main`\n- **检查项**：`typecheck`、`lint`、`build` 全部通过\n\n可直接点击下方按钮触发操作。',
          },
        ],
        inlineKeyboard: showcaseInlineKeyboard,
      },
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
        segments: [{ type: 'record', fileId: 'mock-record:8:1', duration: 8, waveform: mockRecordWaveform(81, 40) }],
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
export const initialConversationSeeds: readonly { peer: Peer; offsets: readonly number[] }[] = [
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

export function createMockDatalineMessages(baseTime: number): RemoteDatalineMessage[] {
  const phonePeer: Peer = { scene: 'dataline', uin: 1 };
  return [
    {
      peer: phonePeer,
      dedupKey: 'mock:phone:1',
      time: baseTime - 3600,
      outgoing: false,
      segments: [
        { type: 'text', text: '把刚才拍的白板照片和会议记录发到电脑了，记得整理一下' },
        { type: 'face', faceId: 14, summary: '[微笑]', isLarge: false },
      ],
    },
    {
      peer: phonePeer,
      dedupKey: 'mock:phone:2',
      time: baseTime - 3540,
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
      time: baseTime - 3480,
      outgoing: true,
      segments: [{ type: 'text', text: '收到，已同步到桌面端备查' }],
    },
  ];
}
