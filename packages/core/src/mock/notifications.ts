import type { FriendNotification, GroupNotification, RequestState } from '#core/model/notification.ts';
import { self } from './contacts.ts';

export function createMockFriendNotifications(now: number): FriendNotification[] {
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

export function createMockFilteredFriendNotifications(now: number): FriendNotification[] {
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

export function createMockGroupNotifications(now: number): {
  normal: GroupNotification[];
  filtered: GroupNotification[];
} {
  const baseSeq = BigInt(now) * 1_000_000n;
  const states: readonly RequestState[] = ['pending', 'accepted', 'rejected'];
  const groupUins = [20001, 20002, 20003, 20004, 29999];
  const mockGroupNames: Record<number, string> = {
    20001: '教堂议事厅',
    20002: 'Cecilia 交流群',
    20003: '周末桌面游戏',
    20004: '设计评审组',
    20099: 'Cecilia 体验群',
    29998: '已归档测试群',
    29999: '前端与 Electron 交流群',
  };
  const strangerUins = [30001, 30002, 30003, 30004, 30005, 30006, 30007, 30008, 30009, 30012];
  const comments = [
    '问题：在哪看见的这个群\n答案：Wesley-Young/Cecilia',
    '问题：常用开发语言\n答案：TypeScript',
    '',
    '朋友推荐进群交流前端和 Electron 开发经验，希望能一起学习！',
    '问题：加群目的\n答案：围观发版\n顺便学习一下插件架构',
  ];

  const makeMeta = (index: number, groupUin: number, isFiltered = false, warningTips = '') => {
    const offsetSeconds = index < 6 ? (index + 1) * 600 : index * 5400;
    const time = now - offsetSeconds;
    const seq = (baseSeq - BigInt(offsetSeconds) * 1_000_000n - BigInt(index * 17)).toString();
    return {
      groupUin,
      groupName: mockGroupNames[groupUin] ?? `QQ 群 ${groupUin}`,
      seq,
      time,
      isFiltered,
      warningTips,
    };
  };

  // Lead with one representative example of every supported notification type so all states are easy to inspect.
  const normal: GroupNotification[] = [
    {
      ...makeMeta(0, 20099),
      type: 'invitation',
      initiatorUin: 10001,
      state: 'pending',
      operatorUin: null,
      comment: '来一起体验新版本群通知和插件开发！',
      waitStatus: 'init',
    },
    {
      ...makeMeta(1, 20001, false, '该账号近期加群频繁，请核实身份后再通过'),
      type: 'join-request',
      initiatorUin: 30001,
      state: 'pending',
      operatorUin: null,
      comment: comments[0] ?? '',
    },
    {
      ...makeMeta(2, 20002),
      type: 'invited-join-request',
      initiatorUin: 10001,
      targetUin: 30002,
      state: 'pending',
      operatorUin: null,
      comment: '一起做开源的小伙伴',
      waitStatus: 'wait-to-approve',
    },
    {
      ...makeMeta(3, 29999),
      type: 'invitation',
      initiatorUin: 10004,
      state: 'accepted',
      operatorUin: null,
      comment: '',
      waitStatus: 'wait-to-approve',
    },
    {
      ...makeMeta(4, 20002),
      type: 'joined',
      targetUin: 30003,
      byAdministrator: true,
      invitorUin: 10001,
      operatorUin: 10004,
      comment: '',
      waitStatus: 'joined',
    },
    {
      ...makeMeta(5, 29999),
      type: 'join-request-refused',
      targetUin: self.uin,
      operatorUin: 10001,
      comment: '请先在验证信息中注明常用技术栈',
    },
    {
      ...makeMeta(6, 20002),
      type: 'invitation-refused',
      targetUin: 30004,
      initiatorUin: 10004,
      comment: '最近消息太多，暂时先不加新群了',
    },
    {
      ...makeMeta(7, 29998),
      type: 'disband',
      operatorUin: 10001,
    },
    {
      ...makeMeta(8, 20003),
      type: 'transfer',
      oldOwnerUin: 10001,
      newOwnerUin: 10004,
    },
    {
      ...makeMeta(9, 20001),
      type: 'admin-change',
      targetUin: self.uin,
      isSet: true,
      operatorUin: 10001,
    },
    {
      ...makeMeta(10, 20004),
      type: 'kick',
      targetUin: 30005,
      operatorUin: 10004,
    },
    {
      ...makeMeta(11, 20003),
      type: 'quit',
      targetUin: 30006,
    },
  ];

  for (let index = normal.length; index < 56; index++) {
    const groupUin = groupUins[index % groupUins.length] ?? 20001;
    const targetUin = strangerUins[index % strangerUins.length] ?? 30001;
    const initiatorUin = index % 3 === 0 ? 10001 : (strangerUins[(index + 3) % strangerUins.length] ?? 30002);
    const operatorUin = index % 2 === 0 ? 10001 : 10004;
    const state = states[index % states.length] ?? 'accepted';
    const base = makeMeta(index, groupUin);

    switch (index % 11) {
      case 0:
        normal.push({
          ...base,
          type: 'join-request',
          initiatorUin: targetUin,
          state,
          operatorUin: state === 'pending' ? null : operatorUin,
          comment: comments[index % comments.length] ?? '',
        });
        break;
      case 1:
        normal.push({
          ...base,
          type: 'invited-join-request',
          initiatorUin,
          targetUin,
          state,
          operatorUin: state === 'pending' ? null : operatorUin,
          comment: index % 2 === 0 ? '朋友介绍进群交流' : '',
          waitStatus: state === 'accepted' ? 'joined' : state === 'rejected' ? 'refused-by-admin' : null,
        });
        break;
      case 2:
        normal.push({
          ...base,
          type: 'invitation',
          initiatorUin: 10001,
          state: index % 2 === 0 ? 'accepted' : 'rejected',
          operatorUin: index % 2 === 0 ? 10004 : null,
          comment: '',
          waitStatus: index % 2 === 0 ? 'refused-by-admin' : null,
        });
        break;
      case 3:
        normal.push({
          ...base,
          type: 'joined',
          targetUin,
          byAdministrator: index % 2 === 0,
          invitorUin: index % 3 === 0 ? initiatorUin : null,
          operatorUin: index % 2 === 0 ? operatorUin : null,
          comment: '',
          waitStatus: 'joined',
        });
        break;
      case 4:
        normal.push({
          ...base,
          type: 'join-request-refused',
          targetUin: index % 2 === 0 ? self.uin : targetUin,
          operatorUin: index % 4 === 0 ? null : operatorUin,
          comment: index % 2 === 0 ? '验证信息未通过审核' : '',
        });
        break;
      case 5:
        normal.push({
          ...base,
          type: 'invitation-refused',
          targetUin,
          initiatorUin: index % 2 === 0 ? self.uin : 10001,
          comment: '',
        });
        break;
      case 6:
        normal.push({
          ...base,
          type: 'admin-change',
          targetUin: index % 2 === 0 ? self.uin : 10004,
          isSet: index % 2 === 0,
          operatorUin: index % 4 === 0 ? null : 10001,
        });
        break;
      case 7:
        normal.push({
          ...base,
          type: 'kick',
          targetUin,
          operatorUin: index % 4 === 0 ? null : operatorUin,
        });
        break;
      case 8:
        normal.push({
          ...base,
          type: 'quit',
          targetUin,
        });
        break;
      case 9:
        normal.push({
          ...base,
          type: 'disband',
          operatorUin: index % 2 === 0 ? 10001 : null,
        });
        break;
      default:
        normal.push({
          ...base,
          type: 'transfer',
          oldOwnerUin: 10001,
          newOwnerUin: 10004,
        });
        break;
    }
  }

  const filtered: GroupNotification[] = Array.from({ length: 6 }, (_, index) => {
    const groupUin = groupUins[index % 3] ?? 20001;
    const offsetSeconds = (index + 1) * 5400;
    return {
      groupUin,
      groupName: mockGroupNames[groupUin] ?? `QQ 群 ${groupUin}`,
      seq: (baseSeq - BigInt(offsetSeconds) * 1_000_000n - BigInt(index * 23)).toString(),
      time: now - offsetSeconds,
      isFiltered: true,
      warningTips: index === 0 ? '该申请触发群聊风险过滤' : '',
      type: 'join-request',
      initiatorUin: index % 2 === 0 ? 30010 : 30011,
      state: index < 3 ? 'pending' : 'rejected',
      operatorUin: index < 3 ? null : 10001,
      comment: index % 2 === 0 ? '批量加群验证信息' : '',
    };
  });

  return { normal, filtered };
}
