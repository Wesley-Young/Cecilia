import type { AccountStatus } from '@acidify/cecilia-model';

import { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { ConversationService } from '#core/conversations/service.ts';
import type { AlertDismiss, MailAlert, MessageAlert, RequestAlert, RequestAlertDismiss } from '#core/model/alert.ts';
import type { LoginState } from '#core/model/login.ts';
import { peerKey } from '#core/model/peer.ts';

function toAccountStatus(state: LoginState, unread: number): AccountStatus {
  switch (state.kind) {
    case 'online':
      return { login: 'online', nickname: state.self.nickname, uin: state.self.uin, unread };
    case 'offline':
      return { login: 'offline', unread };
    case 'logging-in':
      return { login: 'logging-in', unread: state.withSession ? unread : 0 };
    default:
      return { login: 'logged-out', unread: 0 };
  }
}

/**
 * Tracks high-level login state and unmuted unread count on a running `ChatContext` and notifies `publish` whenever
 * the summary changes. Shared by the Electron `utilityProcess` runner and the standalone HTTP/2 daemon.
 */
export async function trackAccountStatus(
  ctx: ChatContext,
  onStatus: (status: AccountStatus) => void,
): Promise<() => void> {
  const client = ctx.resolve(ChatClient);
  const conversations = ctx.resolve(ConversationService);
  const unreadByPeer = new Map<string, { unread: number; muted: boolean }>();
  let lastKey = '';
  let disposed = false;

  const totalUnread = () => {
    let total = 0;
    for (const entry of unreadByPeer.values()) {
      if (!entry.muted) total += entry.unread;
    }
    return total;
  };

  const publish = (state: LoginState) => {
    if (disposed) return;
    const status = toAccountStatus(state, totalUnread());
    const key = `${status.login}|${status.nickname ?? ''}|${status.uin ?? ''}|${status.unread}`;
    if (key === lastKey) return;
    lastKey = key;
    onStatus(status);
  };

  const reloadConversations = async () => {
    const list = await conversations.list();
    if (disposed) return;
    unreadByPeer.clear();
    for (const conversation of list) {
      unreadByPeer.set(peerKey(conversation.peer), { unread: conversation.unread, muted: conversation.muted });
    }
    publish(client.loginState);
  };

  const offConversation = ctx.on('store/conversation', (conversation) => {
    unreadByPeer.set(peerKey(conversation.peer), { unread: conversation.unread, muted: conversation.muted });
    publish(client.loginState);
  });

  const offLogin = ctx.on('client/login', (state) => {
    publish(state);
    if (state.kind === 'online' || state.kind === 'logging-in' || state.kind === 'idle') {
      void reloadConversations().catch(() => undefined);
    }
  });

  await reloadConversations();

  return () => {
    disposed = true;
    offConversation();
    offLogin();
    unreadByPeer.clear();
  };
}

/**
 * Forwards live desktop alert and dismissal events emitted by `ConversationService` and `ContactService` to the host
 * control plane. Shared by the Electron `utilityProcess` runner and the standalone HTTP/2 daemon.
 */
export function trackAccountAlerts(
  ctx: ChatContext,
  handlers: {
    onAlert: (alert: MessageAlert) => void;
    onDismiss: (dismiss: AlertDismiss) => void;
    onRequestAlert?: (alert: RequestAlert) => void;
    onRequestDismiss?: (dismiss: RequestAlertDismiss) => void;
    onMailAlert?: (alert: MailAlert) => void;
    onMailDismiss?: () => void;
  },
): () => void {
  const offAlert = ctx.on('store/alert', (alert) => handlers.onAlert(alert));
  const offDismiss = ctx.on('store/alert-dismiss', (dismiss) => handlers.onDismiss(dismiss));
  const offRequestAlert = ctx.on('contacts/alert', (alert) => handlers.onRequestAlert?.(alert));
  const offRequestDismiss = ctx.on('contacts/alert-dismiss', (dismiss) => handlers.onRequestDismiss?.(dismiss));
  const offMailAlert = ctx.on('store/mail-alert', (alert) => handlers.onMailAlert?.(alert));
  const offMailDismiss = ctx.on('store/mail-alert-dismiss', () => handlers.onMailDismiss?.());
  return () => {
    offAlert();
    offDismiss();
    offRequestAlert();
    offRequestDismiss();
    offMailAlert();
    offMailDismiss();
  };
}
