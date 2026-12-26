import { memberName } from '#core/model/contact.ts';
import type { EssenceSegment, GroupEssenceMessage, GroupEssencePage } from '#core/model/essence.ts';
import { members, self, speakers } from './contacts.ts';
import { placeholderImage } from './media.ts';
import { lines } from './messages.ts';

export function getMockGroupEssenceMessages(
  group: number,
  pageIndex: number,
  pageSize: number,
  now: number,
): GroupEssencePage {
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
    makeItem(4, 10005, '一个名字特别特别特别长的群成员，长到要截断', self.uin, self.nickname, 3 * day, 3 * day - 600, [
      { type: 'text', text: '长截图效果验收用图（点击可进入长图模式滚动浏览）：' },
      { type: 'image', url: placeholderImage({ width: 800, height: 3200, sticker: false, hue: 35 }) },
    ]),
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
