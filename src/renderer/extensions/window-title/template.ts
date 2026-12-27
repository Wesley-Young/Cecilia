import type { Conversation, Group } from '@acidify/cecilia-core/model/contact';
import { defaultWindowTitleTemplate, maxWindowTitleTemplateLength } from '@acidify/cecilia-core/model/extension';
import type { LoginState, LoginStateKind } from '@acidify/cecilia-core/model/login';
import type { Scene } from '@acidify/cecilia-core/model/peer';
import { hashKey, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import type { Disposable, RendererExtensionContext } from '@/lib/extensions/types';
import {
  getWorkspaceWindowContext,
  subscribeWorkspaceWindowContext,
  useWorkspaceWindowContext,
} from '@/lib/extensions/workspace';
import { core, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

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

/** Clamps and extracts the saved window title template from extension config. */
export function readWindowTitleTemplate(config: Record<string, unknown>): string {
  const raw = config.template;
  if (typeof raw !== 'string') return defaultWindowTitleTemplate;
  return raw.length > maxWindowTitleTemplateLength ? raw.slice(0, maxWindowTitleTemplateLength) : raw;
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

interface TitleSnapshotInput {
  info: ShellOutputs['system']['info'] | undefined;
  backend: ShellOutputs['backend']['state'] | undefined;
  accounts: ShellOutputs['accounts']['state'] | undefined;
  state: LoginState | undefined;
  conversations: readonly Conversation[] | undefined;
  chat: Conversation | undefined;
  tab: string;
  group: Group | null | undefined;
}

function computeTitleValues({
  info,
  backend,
  accounts,
  state,
  conversations,
  chat,
  tab,
  group,
}: TitleSnapshotInput): TitleValues {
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
  const mention = atMe ? '有人@我' : replyMe ? '有人回复我' : atAll ? '@全体成员' : '';
  const self = state?.kind === 'online' ? state.self : undefined;
  // Outside of being online the login state names no account; the saved profile still does.
  const profile = accounts?.profiles.find((item) => item.id === accounts.activeId);
  const groupUin = chat?.peer.scene === 'group' ? chat.peer.uin : undefined;

  return {
    app: info?.name ?? 'Cecilia',
    version: info?.version ?? '',
    backend: backend ? backendLabels[backend.mode] : '',
    tab,
    nickname: self?.nickname || profile?.nickname || '',
    uin: String(self?.uin ?? profile?.uin ?? ''),
    status: state ? statusLabels[state.kind] : '',
    unread: String(messages),
    unread_chats: String(chats),
    mention,
    chat: chat?.name ?? '',
    chat_uin: chat ? String(chat.peer.uin) : '',
    chat_type: chat ? sceneLabels[chat.peer.scene] : '',
    chat_members: group && groupUin !== undefined ? String(group.memberCount) : '',
  };
}

/** Transient template previewed live while the user edits in the config dialog before debounce flushes. */
let previewTemplate: string | null = null;
const previewListeners = new Set<() => void>();

export function setWindowTitlePreview(template: string | null) {
  if (previewTemplate === template) return;
  previewTemplate = template;
  for (const listener of previewListeners) listener();
}

/** Keeps `document.title` synchronized with the configured template and live app state while the plugin is active. */
export function activateWindowTitle(ctx: RendererExtensionContext): Disposable {
  const fixedHashes = new Set<string>([
    hashKey(shell.system.info.queryKey()),
    hashKey(shell.backend.state.queryKey()),
    hashKey(shell.accounts.state.queryKey()),
    hashKey(core.login.state.queryKey()),
    hashKey(core.conversations.list.queryKey()),
  ]);

  let currentTemplate = readWindowTitleTemplate(ctx.config.get());
  let watchedGroupUin: number | undefined;
  let watchedGroupHash: string | undefined;

  const syncTitle = () => {
    const workspace = getWorkspaceWindowContext();
    const info = queryClient.getQueryData(shell.system.info.queryKey());
    const backend = queryClient.getQueryData(shell.backend.state.queryKey());
    const accounts = queryClient.getQueryData(shell.accounts.state.queryKey());
    const state = queryClient.getQueryData(core.login.state.queryKey());
    const conversations = workspace.inMainView
      ? queryClient.getQueryData(core.conversations.list.queryKey())
      : undefined;
    const chat = workspace.inMainView ? (workspace.selectedChat ?? undefined) : undefined;
    const groupUin = chat?.peer.scene === 'group' ? chat.peer.uin : undefined;

    if (groupUin !== watchedGroupUin) {
      watchedGroupUin = groupUin;
      watchedGroupHash = groupUin !== undefined ? hashKey(core.contacts.group.queryKey({ uin: groupUin })) : undefined;
      if (
        groupUin !== undefined &&
        queryClient.getQueryData(core.contacts.group.queryKey({ uin: groupUin })) === undefined
      ) {
        void queryClient.prefetchQuery(core.contacts.group.queryOptions({ uin: groupUin }));
      }
    }

    const group =
      groupUin !== undefined ? queryClient.getQueryData(core.contacts.group.queryKey({ uin: groupUin })) : undefined;

    const values = computeTitleValues({
      info,
      backend,
      accounts,
      state,
      conversations,
      chat,
      tab: workspace.inMainView ? workspace.tabLabel : '',
      group,
    });
    const template = previewTemplate ?? currentTemplate;
    // A template that renders nothing would leave the taskbar entry without a name.
    const nextTitle = renderTitle(template, values).trim() || values.app;
    if (document.title !== nextTitle) {
      document.title = nextTitle;
    }
  };

  syncTitle();

  const offConfig = ctx.config.onChange((next) => {
    currentTemplate = readWindowTitleTemplate(next);
    syncTitle();
  });
  const offWorkspace = subscribeWorkspaceWindowContext(syncTitle);
  const offQueryCache = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' && event.type !== 'added' && event.type !== 'removed') return;
    const hash = event.query.queryHash;
    if (fixedHashes.has(hash) || (watchedGroupHash !== undefined && hash === watchedGroupHash)) {
      syncTitle();
    }
  });
  previewListeners.add(syncTitle);

  return () => {
    previewListeners.delete(syncTitle);
    offQueryCache();
    offWorkspace();
    offConfig();
    const defaultTitle = queryClient.getQueryData(shell.system.info.queryKey())?.name ?? 'Cecilia';
    if (document.title !== defaultTitle) {
      document.title = defaultTitle;
    }
  };
}

/** Reactively computes all window title variable values for the plugin's settings preview panel. */
export function useTitleValues(): TitleValues {
  const workspace = useWorkspaceWindowContext();
  const info = useQuery(shell.system.info.queryOptions()).data;
  const backend = useQuery(shell.backend.state.queryOptions()).data;
  const accounts = useQuery(shell.accounts.state.queryOptions()).data;
  const state = useQuery(core.login.state.queryOptions()).data;
  const conversations = useQuery({
    ...core.conversations.list.queryOptions(),
    enabled: workspace.inMainView,
  }).data;
  const chat = workspace.inMainView ? (workspace.selectedChat ?? undefined) : undefined;
  const groupUin = chat?.peer.scene === 'group' ? chat.peer.uin : undefined;
  const group = useQuery({
    ...core.contacts.group.queryOptions({ uin: groupUin ?? 0 }),
    enabled: groupUin !== undefined,
  }).data;
  const tab = workspace.inMainView ? workspace.tabLabel : '';

  return useMemo(
    () =>
      computeTitleValues({
        info,
        backend,
        accounts,
        state,
        conversations: workspace.inMainView ? conversations : undefined,
        chat,
        tab,
        group,
      }),
    [info, backend, accounts, state, workspace.inMainView, conversations, chat, tab, group],
  );
}
