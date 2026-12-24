import type { Conversation } from '@acidify/cecilia-core/model/contact';
import type { LoginState, LoginStateKind } from '@acidify/cecilia-core/model/login';
import type { Scene } from '@acidify/cecilia-core/model/peer';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';

import { useWindowTitleTemplate } from '@/lib/preferences';
import { core, type ShellOutputs, shell } from '@/lib/rpc';

/** What a window title template can show, written `{name}`; grouped as the settings list them. */
export const titleVariableGroups = [
  { label: '应用', variables: ['app', 'version', 'backend', 'tab'] },
  { label: '账号', variables: ['nickname', 'uin', 'status'] },
  { label: '未读', variables: ['unread', 'unread_chats', 'mention'] },
  { label: '当前会话', variables: ['chat', 'chat_uin', 'chat_type', 'chat_members'] },
] as const;

export type TitleVariable = (typeof titleVariableGroups)[number]['variables'][number];

/** Each variable's meaning, read under its group's label. */
export const titleVariableLabels = {
  app: '名称',
  version: '版本号',
  backend: '后端',
  tab: '当前页面',
  nickname: '昵称',
  uin: 'QQ 号',
  status: '登录状态',
  unread: '消息数',
  unread_chats: '会话数',
  mention: '@ 提醒',
  chat: '名称',
  chat_uin: '号码',
  chat_type: '类型',
  chat_members: '群成员数',
} satisfies Record<TitleVariable, string>;

/** A variable without a value right now is an empty string. */
export type TitleValues = Record<TitleVariable, string>;

const variableNames: ReadonlySet<string> = new Set(titleVariableGroups.flatMap((group) => group.variables));

function isTitleVariable(name: string): name is TitleVariable {
  return variableNames.has(name);
}

/**
 * Fills a title template in. `{name}` is replaced by the variable's value, and anything else in braces stays as
 * written. A `[…]` segment is left out when a variable directly inside it has no value or is 0, so
 * `[({unread}) ][{chat} - ]{app}` drops the count and the conversation when there is none. A backslash keeps the next
 * character literal.
 */
export function renderTitle(template: string, values: TitleValues): string {
  let at = 0;
  /** Renders to the end of the segment opened at `depth`; `undefined` when the segment is left out. */
  const segment = (depth: number): string | undefined => {
    let out = '';
    let blank = false;
    while (at < template.length) {
      const char = template[at];
      if (char === '\\' && at + 1 < template.length) {
        out += template[at + 1];
        at += 2;
      } else if (char === '[') {
        at += 1;
        out += segment(depth + 1) ?? '';
      } else if (char === ']' && depth > 0) {
        at += 1;
        return blank ? undefined : out;
      } else {
        const end = char === '{' ? template.indexOf('}', at) : -1;
        const name = end === -1 ? '' : template.slice(at + 1, end);
        if (isTitleVariable(name)) {
          const value = values[name];
          if (value === '' || value === '0') blank = true;
          out += value;
          at = end + 1;
        } else {
          out += char;
          at += 1;
        }
      }
    }
    // A segment left open runs to the end of the template.
    return depth > 0 && blank ? undefined : out;
  };
  return segment(0) ?? '';
}

const statusLabels = {
  idle: '未登录',
  unconfigured: '未登录',
  'logging-in': '正在登录',
  qrcode: '未登录',
  online: '在线',
  offline: '连接已断开',
  failed: '未登录',
} satisfies Record<LoginStateKind, string>;

const backendLabels = {
  local: '本机',
  remote: '远程',
} satisfies Record<ShellOutputs['backend']['state']['mode'], string>;

const sceneLabels = { friend: '好友', group: '群聊', dataline: '我的设备' } satisfies Record<Scene, string>;

/** What the window shows right now, as far as the title can tell it. */
export interface TitleSource {
  /** `undefined` until the login state has loaded. */
  state: LoginState | undefined;
  /** Left out on the login screen, where there is no conversation list. */
  conversations?: readonly Conversation[];
  /** The selected conversation, whichever page is showing. */
  chat?: Conversation | undefined;
  /** The label of the page the sidebar is on. */
  tab?: string;
}

/** Keeps the window title following the saved template, and returns the variables' current values. */
export function useWindowTitle({ state, conversations, chat, tab = '' }: TitleSource): TitleValues {
  const template = useWindowTitleTemplate();
  const info = useQuery(shell.system.info.queryOptions()).data;
  const backend = useQuery(shell.backend.state.queryOptions()).data;
  const accounts = useQuery(shell.accounts.state.queryOptions()).data;
  const groupUin = chat?.peer.scene === 'group' ? chat.peer.uin : undefined;
  // The chat header asks for the same group, so this adds no request.
  const group = useQuery({
    ...core.contacts.group.queryOptions({ uin: groupUin ?? 0 }),
    enabled: groupUin !== undefined,
  }).data;

  const unread = useMemo(() => {
    let messages = 0;
    let chats = 0;
    let atMe = false;
    let replyMe = false;
    let atAll = false;
    for (const conversation of conversations ?? []) {
      if (!conversation.muted && conversation.unread > 0) {
        messages += conversation.unread;
        chats += 1;
      }
      if (conversation.shielded) continue;
      atMe ||= conversation.atMeSeq > 0;
      replyMe ||= conversation.replyMeSeq > 0;
      atAll ||= conversation.atAllSeq > 0;
    }
    return { messages, chats, mention: atMe ? '有人@我' : replyMe ? '有人回复我' : atAll ? '@全体成员' : '' };
  }, [conversations]);

  const self = state?.kind === 'online' ? state.self : undefined;
  // Outside of being online the login state names no account; the saved profile still does.
  const profile = accounts?.profiles.find((item) => item.id === accounts.activeId);
  const values = useMemo<TitleValues>(
    () => ({
      app: info?.name ?? 'Cecilia',
      version: info?.version ?? '',
      backend: backend ? backendLabels[backend.mode] : '',
      tab,
      nickname: self?.nickname || profile?.nickname || '',
      uin: String(self?.uin ?? profile?.uin ?? ''),
      status: state ? statusLabels[state.kind] : '',
      unread: String(unread.messages),
      unread_chats: String(unread.chats),
      mention: unread.mention,
      chat: chat?.name ?? '',
      chat_uin: chat ? String(chat.peer.uin) : '',
      chat_type: chat ? sceneLabels[chat.peer.scene] : '',
      chat_members: group && groupUin !== undefined ? String(group.memberCount) : '',
    }),
    [info, backend, tab, self, profile, state, unread, chat, group, groupUin],
  );

  // A template that renders nothing would leave the taskbar entry without a name.
  const title = renderTitle(template, values).trim() || values.app;
  useEffect(() => {
    document.title = title;
  }, [title]);
  return values;
}
