import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';

import type { ExtensionLogger } from '#main/plugins/extensions/types.ts';
import { buildPreamble, createChaCha20Counter1Decryptor } from './proto.ts';

import { randomBytes } from 'node:crypto';
import { createConnection, createServer, type Server, type Socket } from 'node:net';

export const quickLoginHost = '127.0.0.1';
export const quickLoginPorts = [4301, 4303, 4305, 4307, 4309] as const;
export const quickLoginUpstreamHost = 'sso.ptlogin2.qq.com';
export const quickLoginUpstreamPort = 443;

const firstPacketTimeoutMs = 10_000;
const upstreamConnectTimeoutMs = 10_000;
const activeSocketTimeoutMs = 30_000;
const maxFirstPacketBytes = 64 * 1024;

export interface PtloginRelayOptions {
  host?: string;
  ports?: readonly number[];
  upstreamHost?: string;
  upstreamPort?: number;
  getCredentials: (signal?: AbortSignal) => Promise<QuickLoginCredentials>;
  logger: ExtensionLogger;
}

/**
 * Loopback TCP relay replicating QQ NT's `webservice_forward.cc` / `webservice_session.cc`:
 * listens on `127.0.0.1:{4301,4303,4305,4307,4309}`, prepends the encrypted `PVAList` preamble before
 * the browser's raw TLS ClientHello, forwards to `sso.ptlogin2.qq.com:443`, and decrypts downlink bytes
 * with RFC 8439 ChaCha20 starting at counter `1`.
 */
export class PtloginRelayServer {
  private readonly host: string;
  private readonly ports: readonly number[];
  private readonly upstreamHost: string;
  private readonly upstreamPort: number;
  private readonly getCredentials: (signal?: AbortSignal) => Promise<QuickLoginCredentials>;
  private readonly logger: ExtensionLogger;
  private readonly activeSockets = new Set<Socket>();
  private readonly abortController = new AbortController();
  private server: Server | undefined;
  private boundPort: number | null = null;
  private closed = false;

  constructor(options: PtloginRelayOptions) {
    this.host = options.host ?? quickLoginHost;
    this.ports = options.ports ?? quickLoginPorts;
    this.upstreamHost = options.upstreamHost ?? quickLoginUpstreamHost;
    this.upstreamPort = options.upstreamPort ?? quickLoginUpstreamPort;
    this.getCredentials = options.getCredentials;
    this.logger = options.logger;
  }

  get port(): number | null {
    return this.boundPort;
  }

  /** Binds to the first available port in `ports` and starts accepting connections. */
  async start(): Promise<number> {
    if (this.closed) throw new Error('快捷登录服务已关闭');
    if (this.server && this.boundPort !== null) return this.boundPort;

    let lastError: unknown;
    for (const port of this.ports) {
      const candidate = createServer((socket) => {
        void this.handleClient(socket);
      });
      try {
        const bound = await new Promise<number>((resolve, reject) => {
          const onError = (error: Error) => {
            candidate.off('listening', onListening);
            reject(error);
          };
          const onListening = () => {
            candidate.off('error', onError);
            const address = candidate.address();
            if (!address || typeof address === 'string') {
              reject(new Error('无法获取监听端口'));
              return;
            }
            resolve(address.port);
          };
          candidate.once('error', onError);
          candidate.once('listening', onListening);
          candidate.listen({ host: this.host, port, exclusive: true });
        });

        candidate.on('error', (error) => {
          if (!this.closed) this.logger.warn(`Quick-login relay server error on port ${bound}`, error);
        });
        this.server = candidate;
        this.boundPort = bound;
        this.logger.info(`Quick-login relay listening on ${this.host}:${bound}`);
        return bound;
      } catch (error) {
        lastError = error;
        try {
          candidate.close();
        } catch {
          // Ignore close errors on failed bind.
        }
      }
    }

    const code = (lastError as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EADDRINUSE' || code === 'EACCES') {
      throw new Error('快捷登录端口（4301–4309）均已被占用');
    }
    throw new Error(lastError instanceof Error ? lastError.message : '无法启动本地快捷登录监听');
  }

  /** Stops accepting connections and destroys all active relay sockets immediately. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.abortController.abort();

    for (const socket of this.activeSockets) {
      socket.destroy();
    }
    this.activeSockets.clear();

    const server = this.server;
    this.server = undefined;
    this.boundPort = null;
    if (!server) return;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private trackSocket(socket: Socket) {
    this.activeSockets.add(socket);
    socket.once('close', () => {
      this.activeSockets.delete(socket);
    });
  }

  private async handleClient(client: Socket): Promise<void> {
    if (this.closed) {
      client.destroy();
      return;
    }
    this.trackSocket(client);
    client.setNoDelay(true);

    let upstream: Socket | undefined;
    const destroyBoth = () => {
      if (!client.destroyed) client.destroy();
      if (upstream && !upstream.destroyed) upstream.destroy();
    };

    try {
      const firstPacket = await this.readFirstPacket(client);
      if (!firstPacket || this.closed || client.destroyed) {
        destroyBoth();
        return;
      }
      client.pause();

      const credentials = await this.getCredentials(this.abortController.signal);
      if (this.closed || client.destroyed) {
        destroyBoth();
        return;
      }

      const chachaKey = randomBytes(32);
      const chachaNonce = randomBytes(12);
      const preamble = buildPreamble(credentials, chachaKey, chachaNonce);
      const decipher = createChaCha20Counter1Decryptor(chachaKey, chachaNonce);

      upstream = await this.connectUpstream();
      if (this.closed || client.destroyed) {
        destroyBoth();
        return;
      }

      this.trackSocket(upstream);
      upstream.setNoDelay(true);
      upstream.setTimeout(activeSocketTimeoutMs);
      client.setTimeout(activeSocketTimeoutMs);

      const onTimeout = () => destroyBoth();
      const onError = (error: Error) => {
        if (!this.closed) {
          this.logger.debug(`Quick-login relay socket error: ${error.message}`);
        }
        destroyBoth();
      };
      client.on('timeout', onTimeout);
      upstream.on('timeout', onTimeout);
      client.on('error', onError);
      upstream.on('error', onError);

      // Forward the preamble immediately followed by the browser's raw TLS ClientHello.
      upstream.write(Buffer.concat([preamble, firstPacket]));

      client.on('data', (chunk: Buffer) => {
        if (!upstream || upstream.destroyed) return;
        if (!upstream.write(chunk)) client.pause();
      });
      upstream.on('drain', () => {
        if (!client.destroyed) client.resume();
      });
      client.on('end', () => {
        if (upstream && !upstream.destroyed) upstream.end();
      });

      upstream.on('data', (chunk: Buffer) => {
        if (client.destroyed) return;
        const plain = decipher.update(chunk);
        if (plain.byteLength > 0 && !client.write(plain)) {
          upstream?.pause();
        }
      });
      client.on('drain', () => {
        if (upstream && !upstream.destroyed) upstream.resume();
      });
      upstream.on('end', () => {
        if (!client.destroyed) client.end();
      });

      client.resume();
    } catch (error) {
      if (!this.closed) {
        this.logger.warn('Quick-login relay connection failed', error);
      }
      destroyBoth();
    }
  }

  private readFirstPacket(client: Socket): Promise<Buffer | null> {
    return new Promise<Buffer | null>((resolve) => {
      let settled = false;
      const done = (value: Buffer | null) => {
        if (settled) return;
        settled = true;
        client.setTimeout(0);
        client.off('data', onData);
        client.off('end', onClose);
        client.off('close', onClose);
        client.off('error', onClose);
        client.off('timeout', onClose);
        resolve(value);
      };
      const onData = (chunk: Buffer) => {
        if (chunk.byteLength === 0 || chunk.byteLength > maxFirstPacketBytes) {
          done(null);
          return;
        }
        done(chunk);
      };
      const onClose = () => done(null);

      client.setTimeout(firstPacketTimeoutMs);
      client.once('data', onData);
      client.once('end', onClose);
      client.once('close', onClose);
      client.once('error', onClose);
      client.once('timeout', onClose);
    });
  }

  private connectUpstream(): Promise<Socket> {
    return new Promise<Socket>((resolve, reject) => {
      const socket = createConnection({ host: this.upstreamHost, port: this.upstreamPort });
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new Error(`连接 ${this.upstreamHost}:${this.upstreamPort} 超时`));
      }, upstreamConnectTimeoutMs);

      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(new Error('快捷登录服务已停止'));
      };
      this.abortController.signal.addEventListener('abort', onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timer);
        this.abortController.signal.removeEventListener('abort', onAbort);
        socket.off('connect', onConnect);
        socket.off('error', onError);
      };
      const onConnect = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(socket);
      };
      const onError = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.destroy();
        reject(error);
      };

      socket.once('connect', onConnect);
      socket.once('error', onError);
    });
  }
}
