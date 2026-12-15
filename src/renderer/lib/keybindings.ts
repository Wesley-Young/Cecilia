import {
  chordOf,
  defaultKeybindings,
  type KeybindingAction,
  type KeybindingContext,
  type Keybindings,
  keybindingActions,
  keybindingContexts,
  keybindingOverrides,
  platformChord,
  resolveKeybindings,
} from '@acidify/cecilia-core/model/keybinding';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';

import { executeCommand, getCommands } from '@/lib/extensions/registry';
import { isMac } from '@/lib/preferences';
import { queryClient, shell, shellClient } from '@/lib/rpc';

export const keybindingActionLabels = {
  'window.toggle': '显示 / 隐藏主窗口',
  'window.close': '关闭窗口',
  'window.minimize': '最小化窗口',
  'chat.next': '下一个会话',
  'chat.previous': '上一个会话',
  'chat.nextUnread': '下一个未读会话',
  'chat.close': '关闭当前会话',
  'chat.bottom': '滚到最新消息',
  'chat.search': '搜索聊天记录',
  'chat.members': '显示 / 隐藏群成员',
  'chat.exitSelection': '退出多选',
  'nav.chats': '切到会话页',
  'nav.contacts': '切到联系人页',
  'nav.settings': '切到设置页',
  'nav.search': '聚焦搜索框',
  'nav.commands': '打开命令面板',
  'nav.exitFolder': '退出群助手 / 已屏蔽的群',
  'composer.send': '发送消息',
  'composer.newline': '换行',
  'composer.reedit': '重新编辑上一条',
  'composer.cancelReply': '取消引用',
  'view.zoomIn': '放大界面',
  'view.zoomOut': '缩小界面',
  'view.zoomReset': '界面实际大小',
  'image.previous': '上一张图片',
  'image.next': '下一张图片',
  'image.close': '关闭图片',
  'video.play': '播放 / 暂停',
  'video.back': '快退',
  'video.forward': '快进',
  'video.volumeUp': '增大音量',
  'video.volumeDown': '减小音量',
  'video.mute': '静音',
  'video.loop': '循环播放',
  'video.fullscreen': '全屏',
} satisfies Record<KeybindingAction, string>;

/** The actions as the settings list them. */
export const keybindingGroups: readonly { label: string; hint?: string; actions: readonly KeybindingAction[] }[] = [
  {
    label: '会话',
    actions: [
      'chat.next',
      'chat.previous',
      'chat.nextUnread',
      'chat.close',
      'chat.bottom',
      'chat.search',
      'chat.members',
      'chat.exitSelection',
    ],
  },
  {
    label: '页面',
    actions: ['nav.chats', 'nav.contacts', 'nav.settings', 'nav.search', 'nav.commands', 'nav.exitFolder'],
  },
  { label: '输入框', actions: ['composer.send', 'composer.newline', 'composer.reedit', 'composer.cancelReply'] },
  { label: '窗口', actions: ['window.close', 'window.minimize'] },
  { label: '界面缩放', actions: ['view.zoomIn', 'view.zoomOut', 'view.zoomReset'] },
  { label: '图片查看器', actions: ['image.previous', 'image.next', 'image.close'] },
  {
    label: '视频查看器',
    actions: [
      'video.play',
      'video.back',
      'video.forward',
      'video.volumeUp',
      'video.volumeDown',
      'video.mute',
      'video.loop',
      'video.fullscreen',
    ],
  },
  { label: '全局', hint: '窗口在后台时也生效', actions: ['window.toggle'] },
];

const defaults = defaultKeybindings(isMac);

/** The keys in effect; the defaults until the preferences have loaded. */
export function useKeybindings(): Keybindings {
  const overrides = useQuery({ ...shell.prefs.get.queryOptions(), select: (prefs) => prefs.keybindings }).data;
  return useMemo(() => (overrides ? resolveKeybindings(overrides, isMac) : defaults), [overrides]);
}

/** Returning `false` leaves the key to whatever else listens for it; any other result takes it. */
type ActionHandler = () => unknown;

/** What each action does right now; where several components offer one, the one mounted last. */
const handlers = new Map<KeybindingAction, ActionHandler[]>();

/**
 * Has `handler` run when a key bound to `action` is pressed anywhere in the window, for as long as the component is
 * mounted and passes one. The composer, the sidebar and the viewers listen for their own actions where the key lands
 * instead, and the application menu for the zoom.
 */
export function useKeybindingAction(action: KeybindingAction, handler: ActionHandler | undefined) {
  const latest = useRef(handler);
  latest.current = handler;
  const offered = handler !== undefined;
  useEffect(() => {
    if (!offered) return;
    const run: ActionHandler = () => latest.current?.();
    const stack = handlers.get(action) ?? [];
    handlers.set(action, stack);
    stack.push(run);
    return () => {
      stack.splice(stack.indexOf(run), 1);
    };
  }, [action, offered]);
}

/** Marks the control that is recording a key for the settings; while it has focus no key does anything else. */
export const keyRecorderAttr = 'data-key-recorder';

/** The viewers that are open, the one on top last. */
const viewers: KeybindingContext[] = [];

/** Declares that a viewer listening for the keys of `context` is open for as long as the component is mounted. */
export function useKeybindingViewer(context: KeybindingContext) {
  useEffect(() => {
    viewers.push(context);
    return () => {
      viewers.splice(viewers.lastIndexOf(context), 1);
    };
  }, [context]);
}

/** Listens for the keys of the actions that components offer through `useKeybindingAction`. */
export function useKeybindingDispatcher() {
  const bindings = useKeybindings();
  const latest = useRef(bindings);
  latest.current = bindings;
  useEffect(() => {
    const dispatch = (event: KeyboardEvent, early: boolean) => {
      if (event.defaultPrevented || event.isComposing || event.key === 'Process') return;
      const chord = chordOf(event);
      if (!chord || document.activeElement?.hasAttribute(keyRecorderAttr)) return;
      // A toast is announced as a dialog but takes no keys.
      const covered =
        document.querySelector(
          '[aria-modal="true"], [role="dialog"], [role="alertdialog"]:not(.toast), [role="menu"]',
        ) !== null;
      const viewer = viewers.at(-1);
      const bindings = latest.current;
      for (const [action, stack] of handlers) {
        const context = keybindingContexts[action];
        // Keys heard everywhere in the window act before whatever has focus, as menu shortcuts do: a text field would
        // otherwise keep Ctrl+U and the like for itself. The others wait until the focused control has passed on the
        // key.
        if ((context === 'window' || context === 'frame') !== early) continue;
        // A dialog, menu or viewer on top owns the keyboard. Only the window's own keys reach past it, and not the
        // ones the viewer uses itself.
        if (covered) {
          if (context !== 'frame') continue;
          if (keybindingActions.some((it) => keybindingContexts[it] === viewer && bindings[it].includes(chord))) {
            continue;
          }
        }
        const handler = stack.at(-1);
        if (!handler || !bindings[action].includes(chord) || handler() === false) continue;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (early && !covered) {
        for (const entry of getCommands()) {
          const shortcut = entry.command.defaultShortcut;
          if (!shortcut) continue;
          if (platformChord(shortcut, isMac) !== chord) continue;
          if (entry.command.when) {
            try {
              if (!entry.command.when()) continue;
            } catch {
              continue;
            }
          }
          event.preventDefault();
          event.stopPropagation();
          void executeCommand(entry.command.id);
          return;
        }
      }
    };
    const onCapture = (event: KeyboardEvent) => dispatch(event, true);
    const onBubble = (event: KeyboardEvent) => dispatch(event, false);
    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onBubble);
    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onBubble);
    };
  }, []);
}

/** Where earlier versions kept the choice between Enter and Cmd/Ctrl+Enter for sending. */
const legacySendShortcutKey = 'cecilia:send-shortcut';

/** Carries a send key chosen in an earlier version over to the keybindings once, then forgets it here. */
export function migrateLegacySendShortcut(): void {
  let legacy: string | null;
  try {
    legacy = localStorage.getItem(legacySendShortcutKey);
  } catch {
    return;
  }
  if (legacy === null) return;
  const forget = () => localStorage.removeItem(legacySendShortcutKey);
  // Enter to send was and still is the default.
  if (legacy !== 'mod-enter') {
    forget();
    return;
  }
  shellClient.prefs.get
    .query()
    .then((prefs) => {
      const bindings = resolveKeybindings(prefs.keybindings, isMac);
      const swapped = {
        ...bindings,
        'composer.send': defaults['composer.newline'],
        'composer.newline': defaults['composer.send'],
      };
      return shellClient.prefs.update.mutate({ keybindings: keybindingOverrides(swapped, isMac) });
    })
    .then(
      (next) => {
        queryClient.setQueryData(shell.prefs.get.queryKey(), next);
        forget();
      },
      () => {
        // Try again on the next start.
      },
    );
}
