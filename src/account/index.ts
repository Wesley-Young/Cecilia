import type { LogMessage } from '@fraqjs/kernel';
import type { MessagePortMain } from 'electron';

import { bundledAppInfoOptions } from '#core/acidify/app-info.ts';
import { ChatStore } from '#core/chat-store/service.ts';
import { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { ConversationService } from '#core/conversations/service.ts';
import { AppError } from '#core/errors.ts';
import type { LoginState } from '#core/model/login.ts';
import { peerKey } from '#core/model/peer.ts';
import { createAccount } from './app.ts';
import type { AccountMessage, AccountStatus, HostMessage, LocalFileUploadRequest } from './control.ts';
import { RpcServer } from './rpc/service.ts';
import { HostSecrets } from './secrets/service.ts';

import { createReadStream, mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { inspect } from 'node:util';

// Process-level lifecycle of an account: wait for `init`, start the context, hand RPC ports to it, stop on request.
// Everything else is a plugin.

const parent = process.parentPort;
const post = (message: AccountMessage) => parent.postMessage(message);
const describe = (value: unknown) =>
  value instanceof Error ? (value.stack ?? value.message) : inspect(value, { depth: 4, breakLength: Infinity });

const secrets = new HostSecrets();
let rpc: RpcServer | undefined;
let store: ChatStore | undefined;
/** Windows that connect before the context has started wait here. */
const waitingPorts: MessagePortMain[] = [];
let stopping = false;
let starting: Promise<void> | undefined;
let stop: (() => Promise<void>) | undefined;

function forwardLog(message: LogMessage) {
  post({
    type: 'log',
    log: {
      level: message.level,
      module: message.module,
      message: message.message,
      error: message.error === undefined ? undefined : describe(message.error),
      time: message.time,
    },
  });
}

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

/** Keeps the main process informed of login state and unmuted unread count, even with no window open. */
async function trackStatus(ctx: ChatContext) {
  const client = ctx.resolve(ChatClient);
  const conversations = ctx.resolve(ConversationService);
  const unreadByPeer = new Map<string, { unread: number; muted: boolean }>();
  let lastKey = '';

  const totalUnread = () => {
    let total = 0;
    for (const entry of unreadByPeer.values()) {
      if (!entry.muted) total += entry.unread;
    }
    return total;
  };

  const publish = (state: LoginState) => {
    if (stopping) return;
    const status = toAccountStatus(state, totalUnread());
    const key = `${status.login}|${status.nickname ?? ''}|${status.uin ?? ''}|${status.unread}`;
    if (key === lastKey) return;
    lastKey = key;
    post({ type: 'status', status });
  };

  const reloadConversations = async () => {
    const list = await conversations.list();
    if (stopping) return;
    unreadByPeer.clear();
    for (const conversation of list) {
      unreadByPeer.set(peerKey(conversation.peer), { unread: conversation.unread, muted: conversation.muted });
    }
    publish(client.loginState);
  };

  ctx.on('store/conversation', (conversation) => {
    unreadByPeer.set(peerKey(conversation.peer), { unread: conversation.unread, muted: conversation.muted });
    publish(client.loginState);
  });

  ctx.on('client/login', (state) => {
    publish(state);
    if (state.kind === 'online' || state.kind === 'logging-in' || state.kind === 'idle') {
      void reloadConversations().catch(() => undefined);
    }
  });

  await reloadConversations();
}

async function start(message: Extract<HostMessage, { type: 'init' }>) {
  if (message.config.profileDir) mkdirSync(message.config.profileDir, { recursive: true });
  const ctx = createAccount(message.config, secrets);
  ctx.logBus.on('log', forwardLog);
  stop = () => ctx.stop();
  await ctx.start();
  if (stopping) return;
  rpc = ctx.resolve(RpcServer);
  store = ctx.resolve(ChatStore);
  for (const port of waitingPorts.splice(0)) rpc.connect(port);
  await trackStatus(ctx);
  if (stopping) return;
  post({ type: 'ready', appInfoOptions: bundledAppInfoOptions() });
}

function shutdown() {
  if (stopping) return;
  stopping = true;
  (starting ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => stop?.())
    .catch((error: unknown) => post({ type: 'failed', error: describe(error) }))
    .finally(() => {
      post({ type: 'stopped' });
      process.exit(0);
    });
}

// Ctrl+C delivers SIGINT to the whole process group; let the main process drive shutdown with `stop` so logs keep
// forwarding until the account exits. SIGTERM sent directly still shuts down cleanly.
process.on('SIGINT', () => {});
process.on('SIGTERM', shutdown);

/**
 * Local all-in-one fast-path handler: streams a main-process-authorized local file straight into `ChatStore.files`
 * without copying chunks over IPC or staging a duplicate `.tmp` file. Kept outside `src/core/` so core stays agnostic
 * of host filesystem paths for future remote account deployments.
 */
async function handleLocalFileUpload(id: number, request: LocalFileUploadRequest) {
  if (!store || stopping) {
    post({ type: 'upload-local-file-result', id, error: { kind: 'precondition_failed', message: '尚未登录' } });
    return;
  }
  try {
    let size: number;
    try {
      const stats = await stat(request.filePath);
      if (!stats.isFile()) throw new AppError('bad_request', '无法读取所选文件');
      size = stats.size;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('bad_request', '无法读取所选文件');
    }
    if (size <= 0) throw new AppError('bad_request', '不能发送空文件');
    const result = await store.files.uploadStream({
      peer: request.peer,
      fileName: request.fileName,
      size,
      openStream: () => createReadStream(request.filePath),
      ...(request.folderId !== undefined ? { folderId: request.folderId } : {}),
    });
    post({ type: 'upload-local-file-result', id, fileId: result.fileId });
  } catch (error) {
    if (error instanceof AppError) {
      post({ type: 'upload-local-file-result', id, error: { kind: error.kind, message: error.message } });
    } else {
      post({ type: 'upload-local-file-result', id, error: { kind: 'internal', message: '文件上传失败' } });
    }
  }
}

parent.on('message', (event: { data: HostMessage; ports: MessagePortMain[] }) => {
  const message = event.data;
  switch (message.type) {
    case 'init':
      starting = start(message).catch((error: unknown) => {
        post({ type: 'failed', error: describe(error) });
        process.exit(1);
      });
      break;
    case 'connect':
      for (const port of event.ports) {
        if (rpc) rpc.connect(port);
        else waitingPorts.push(port);
      }
      break;
    case 'secret-result':
      secrets.settle(message.id, message.value, message.error);
      break;
    case 'upload-local-file':
      void handleLocalFileUpload(message.id, message.request);
      break;
    case 'stop':
      shutdown();
      break;
  }
});
