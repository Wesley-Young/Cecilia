import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { createContext, useContext } from 'react';

/** Payload for a QQ bot inline command link (`mqqapi://aio/inlinecmd`) or inline keyboard command button. */
export interface BotCommandInvocation {
  command: string;
  /** True to send immediately; false to prefill the composer so the user can edit before sending. */
  enter: boolean;
  /** True to quote the source bot message. */
  reply: boolean;
  /** Optional inline keyboard anchor (`1` opens the composer image picker instead of sending). */
  anchor?: number;
  /** Sender of the bot message; mentioned automatically in group chats. */
  bot?: { uin: number; name: string };
  /** Source message to quote when `reply` is true. */
  message?: ChatMessage;
}

/** What the people and bot links shown in a chat can lead to, provided by the chat pane. */
export interface ChatActions {
  /** Puts a mention of a group member in the composer, at the caret. `uin` is `null` for @全体成员; `name` is without the '@'. */
  mention: (uin: number | null, name: string) => void;
  /** Opens the chat with a friend. */
  openChat: (uin: number) => void;
  /** Sends a poke / nudge to a user in the current conversation; absent when offline. */
  nudge: ((uin: number) => void) | undefined;
  /** Invokes a QQ bot inline command from a Markdown link or inline keyboard button; returns true when accepted. */
  invokeBotCommand?: (invocation: BotCommandInvocation) => boolean;
}

export const ChatActionsContext = createContext<ChatActions | undefined>(undefined);

/** Undefined outside a chat pane, where the cards and menus leave these actions out. */
export const useChatActions = () => useContext(ChatActionsContext);
