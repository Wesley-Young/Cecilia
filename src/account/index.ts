import { bundledAppInfoOptions } from '@acidify/cecilia-core/acidify/app-info';
import { formatAccountError } from '@acidify/cecilia-core/acidify/sourcemap';
import { createAccount } from '@acidify/cecilia-core/app';
import { ChatStore } from '@acidify/cecilia-core/chat-store/service';
import { ChatClient } from '@acidify/cecilia-core/client';
import type { ChatContext } from '@acidify/cecilia-core/context';
import { AppError } from '@acidify/cecilia-core/errors';
import { ProtocolService } from '@acidify/cecilia-core/protocol/service';
import { trackAccountAlerts, trackAccountStatus } from '@acidify/cecilia-core/status';
import { RpcPlugin } from '@acidify/cecilia-rpc';
import { PortRpcServer } from '@acidify/cecilia-rpc/port-server';
import type { RpcContext } from '@acidify/cecilia-rpc/procedures';
import { CoreRpc } from '@acidify/cecilia-rpc/service';
import type { LogMessage } from '@fraqjs/kernel';
import type { MessagePortMain } from 'electron';

import type { AccountMessage, HostMessage, LocalFileUploadRequest } from './control.ts';
import { HostSecrets } from './secrets/service.ts';

import { createReadStream, mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';

// Process-level lifecycle of an account: wait for `init`, start the context, hand RPC ports to it, stop on request.
// Everything else is a plugin.

const parent = process.parentPort;
const post = (message: AccountMessage) => parent.postMessage(message);
const describe = formatAccountError;

const secrets = new HostSecrets();
let rpc: PortRpcServer<RpcContext> | undefined;
let rpcLogger: RpcContext['logger'] | undefined;
let client: ChatClient | undefined;
let store: ChatStore | undefined;
let protocolService: ProtocolService | undefined;
/** Latest opt-in state synced from the main process (buffered if received before context start). */
let pendingProtocolPacketsEnabled: boolean | undefined;
/** Windows or host sessions that connect before the context has started wait here. */
const waitingPorts: Array<{ port: MessagePortMain; role: 'host' | 'window' }> = [];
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

let stopStatus: (() => void) | undefined;
let stopAlerts: (() => void) | undefined;

async function start(message: Extract<HostMessage, { type: 'init' }>) {
  if (message.config.profileDir) mkdirSync(message.config.profileDir, { recursive: true });
  const installClient = message.config.mock
    ? await import('@acidify/cecilia-core/mock').then(({ MockPlugin }) => (ctx: ChatContext) => {
        ctx.install(MockPlugin, { quiet: message.config.mockQuiet });
      })
    : undefined;
  const ctx = createAccount(message.config, secrets, installClient);
  ctx.install(RpcPlugin);
  ctx.logBus.on('log', forwardLog);
  stop = async () => {
    rpc?.dispose();
    rpc = undefined;
    rpcLogger = undefined;
    client = undefined;
    store = undefined;
    protocolService = undefined;
    stopStatus?.();
    stopStatus = undefined;
    stopAlerts?.();
    stopAlerts = undefined;
    await ctx.stop();
  };
  await ctx.start();
  if (stopping) return;
  const coreRpc = ctx.resolve(CoreRpc);
  rpcLogger = coreRpc.logger;
  rpc = new PortRpcServer<RpcContext>({
    router: coreRpc.router,
    createContext: () => ({ logger: coreRpc.logger, caller: 'window' }),
    onError: (error, path) => coreRpc.logger.error(`RPC ${path} failed`, error),
  });
  client = ctx.resolve(ChatClient);
  store = ctx.resolve(ChatStore);
  protocolService = ctx.resolve(ProtocolService);
  if (pendingProtocolPacketsEnabled !== undefined) {
    protocolService.setEnabled(pendingProtocolPacketsEnabled);
  }
  for (const { port, role } of waitingPorts.splice(0)) {
    rpc.connect(port, () => ({ logger: coreRpc.logger, caller: role }));
  }
  stopStatus = await trackAccountStatus(ctx, (status) => {
    if (!stopping) post({ type: 'status', status });
  });
  stopAlerts = trackAccountAlerts(ctx, {
    onAlert: (alert) => {
      if (!stopping) post({ type: 'alert', alert });
    },
    onDismiss: (dismiss) => {
      if (!stopping) post({ type: 'alert-dismiss', dismiss });
    },
    onRequestAlert: (alert) => {
      if (!stopping) post({ type: 'request-alert', alert });
    },
    onRequestDismiss: (dismiss) => {
      if (!stopping) post({ type: 'request-alert-dismiss', dismiss });
    },
    onMailAlert: (alert) => {
      if (!stopping) post({ type: 'mail-alert', alert });
    },
    onMailDismiss: () => {
      if (!stopping) post({ type: 'mail-alert-dismiss' });
    },
  });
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

/** Minimum interval between forwarded upload progress IPC messages, in ms. */
const uploadProgressIntervalMs = 80;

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
    let lastProgressAt = 0;
    const result = await store.files.uploadStream({
      peer: request.peer,
      fileName: request.fileName,
      size,
      openStream: () => createReadStream(request.filePath),
      ...(request.folderId !== undefined ? { folderId: request.folderId } : {}),
      onProgress: (uploaded, total) => {
        if (stopping) return;
        const now = Date.now();
        const final = total > 0 && uploaded >= total;
        if (!final && lastProgressAt > 0 && now - lastProgressAt < uploadProgressIntervalMs) return;
        lastProgressAt = now;
        post({ type: 'upload-local-file-progress', id, uploaded, total });
      },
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
    case 'connect': {
      const role = message.role === 'host' ? 'host' : 'window';
      for (const port of event.ports) {
        if (rpc && rpcLogger) {
          const logger = rpcLogger;
          rpc.connect(port, () => ({ logger, caller: role }));
        } else {
          waitingPorts.push({ port, role });
        }
      }
      break;
    }
    case 'set-protocol-packets-enabled':
      pendingProtocolPacketsEnabled = message.enabled;
      protocolService?.setEnabled(message.enabled);
      break;
    case 'secret-result':
      secrets.settle(message.id, message.value, message.error);
      break;
    case 'upload-local-file':
      void handleLocalFileUpload(message.id, message.request);
      break;
    case 'system-resume':
      client?.handleSystemResume(message.sleepMs);
      break;
    case 'stop':
      shutdown();
      break;
  }
});
