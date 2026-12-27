import type { Disposable } from '@acidify/cecilia-plugin-sdk';
import type {
  Conversation,
  ExtensionAccountSnapshot,
  ExtensionLoginStateKind,
  Group,
  Scene,
} from '@acidify/cecilia-plugin-sdk/model';
import type { HostAppInfo, HostBackendMode, RendererExtensionContext } from '@acidify/cecilia-plugin-sdk/renderer';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

export const defaultWindowTitleTemplate = '{app}';
export const maxWindowTitleTemplateLength = 200;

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
} satisfies Record<ExtensionLoginStateKind, string>;

const backendLabels = {
  local: '本机',
  remote: '远程',
} satisfies Record<HostBackendMode, string>;

const sceneLabels = { friend: '好友', group: '群聊', dataline: '我的设备' } satisfies Record<Scene, string>;

interface TitleSnapshotInput {
  appInfo: HostAppInfo;
  account: ExtensionAccountSnapshot;
  conversations: readonly Conversation[] | undefined;
  chat: Conversation | undefined;
  tab: string;
  group: Group | null | undefined;
}

function computeTitleValues({ appInfo, account, conversations, chat, tab, group }: TitleSnapshotInput): TitleValues {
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
  const self = account.self;
  const profile = account.profile;
  const groupUin = chat?.peer.scene === 'group' ? chat.peer.uin : undefined;
  const loginState = account.loginState ?? (account.online ? 'online' : undefined);

  return {
    app: appInfo.name || 'Cecilia',
    version: appInfo.version,
    backend: backendLabels[appInfo.backendMode],
    tab,
    nickname: self?.nickname || profile?.nickname || '',
    uin: String(self?.uin ?? profile?.uin ?? ''),
    status: loginState ? statusLabels[loginState] : '',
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

/** Keeps the main window title synchronized with the configured template and live app state while active. */
export function activateWindowTitle(ctx: RendererExtensionContext): Disposable {
  let disposed = false;
  let currentTemplate = readWindowTitleTemplate(ctx.config.get());
  let cachedConversations: readonly Conversation[] | undefined;
  let watchedGroupUin: number | undefined;
  let cachedGroup: Group | null | undefined;
  let groupFetchToken = 0;

  const syncConversations = () => {
    const workspace = ctx.workspace.getWindowContext();
    if (!workspace.inMainView) return;
    void ctx.chat.listConversations().then(
      (list) => {
        if (disposed) return;
        cachedConversations = list;
        ctx.window.invalidateTitle();
      },
      () => {
        // Ignore transient fetch errors while offline or switching accounts.
      },
    );
  };

  const syncWatchedGroup = () => {
    const workspace = ctx.workspace.getWindowContext();
    const chat = workspace.inMainView ? (workspace.selectedChat ?? undefined) : undefined;
    const groupUin = chat?.peer.scene === 'group' ? chat.peer.uin : undefined;
    if (groupUin === watchedGroupUin) return;
    watchedGroupUin = groupUin;
    cachedGroup = undefined;
    const token = ++groupFetchToken;
    if (groupUin === undefined) return;
    void ctx.contacts.getGroup(groupUin).then(
      (group) => {
        if (disposed || token !== groupFetchToken) return;
        cachedGroup = group;
        ctx.window.invalidateTitle();
      },
      () => {
        // Ignore transient fetch errors while offline or switching accounts.
      },
    );
  };

  const computeTitle = () => {
    const workspace = ctx.workspace.getWindowContext();
    const chat = workspace.inMainView ? (workspace.selectedChat ?? undefined) : undefined;
    const values = computeTitleValues({
      appInfo: ctx.window.getAppInfo(),
      account: ctx.account.getSnapshot(),
      conversations: workspace.inMainView ? cachedConversations : undefined,
      chat,
      tab: workspace.inMainView ? workspace.tabLabel : '',
      group: cachedGroup,
    });
    const template = previewTemplate ?? currentTemplate;
    return renderTitle(template, values).trim() || values.app;
  };

  syncWatchedGroup();
  syncConversations();

  const offProvider = ctx.window.registerTitleProvider(computeTitle);
  const offConfig = ctx.config.onChange((next) => {
    currentTemplate = readWindowTitleTemplate(next);
    ctx.window.invalidateTitle();
  });
  const offWorkspace = ctx.workspace.onWindowContextChange((next) => {
    syncWatchedGroup();
    if (next.inMainView && cachedConversations === undefined) {
      syncConversations();
    }
    ctx.window.invalidateTitle();
  });
  const offAppInfo = ctx.window.onAppInfoChange(() => {
    ctx.window.invalidateTitle();
  });
  const offAccount = ctx.events.on('account:changed', () => {
    if (ctx.account.isOnline()) {
      syncConversations();
      if (watchedGroupUin !== undefined) {
        const uin = watchedGroupUin;
        const token = ++groupFetchToken;
        void ctx.contacts.getGroup(uin).then(
          (group) => {
            if (disposed || token !== groupFetchToken) return;
            cachedGroup = group;
            ctx.window.invalidateTitle();
          },
          () => {},
        );
      }
    }
    ctx.window.invalidateTitle();
  });
  const offConversations = ctx.chat.onConversationsChange((list) => {
    cachedConversations = list;
    ctx.window.invalidateTitle();
  });
  const onPreviewChange = () => ctx.window.invalidateTitle();
  previewListeners.add(onPreviewChange);

  return () => {
    disposed = true;
    previewListeners.delete(onPreviewChange);
    offConversations();
    offAccount();
    offAppInfo();
    offWorkspace();
    offConfig();
    offProvider();
  };
}

/** Reactively computes all window title variable values for the plugin's settings preview panel. */
export function useTitleValues(ctx: RendererExtensionContext): TitleValues {
  const appInfo = ctx.window.useAppInfo();
  const account = ctx.account.useAccount();
  const workspace = ctx.workspace.useWindowContext();
  const conversations = ctx.chat.useConversations({ enabled: workspace.inMainView });
  const chat = workspace.inMainView ? (workspace.selectedChat ?? undefined) : undefined;
  const groupUin = chat?.peer.scene === 'group' ? chat.peer.uin : undefined;
  const group = useQuery({
    queryKey: ['ext', ctx.id, 'group', groupUin],
    queryFn: () => ctx.contacts.getGroup(groupUin ?? 0),
    enabled: groupUin !== undefined,
  }).data;
  const tab = workspace.inMainView ? workspace.tabLabel : '';

  return useMemo(
    () =>
      computeTitleValues({
        appInfo,
        account,
        conversations: workspace.inMainView ? conversations : undefined,
        chat,
        tab,
        group,
      }),
    [appInfo, account, workspace.inMainView, conversations, chat, tab, group],
  );
}
