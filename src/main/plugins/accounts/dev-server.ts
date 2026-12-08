import type { Logger } from '@fraqjs/kernel';

import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const readyPrefix = 'CECILIA_SERVER_READY ';
const startTimeoutMs = 15_000;
const stopTimeoutMs = 5_000;

export interface DevRemoteServerOptions {
  /** Built pure-Node server entry (`out/main/server.js`). */
  serverEntry: string;
  /** Isolated data directory for the dev daemon so it never locks local profiles. */
  dataDir: string;
  logsDir: string;
  mock: boolean;
  mockQuiet?: boolean | undefined;
}

export interface ManagedDevRemoteServer {
  url: string;
  token: string;
  stop: () => Promise<void>;
}

/**
 * Spawns `out/main/server.js` as a separate pure-Node process (`ELECTRON_RUN_AS_NODE=1`) listening on an ephemeral
 * loopback HTTP/2 (`h2c`) port with a random bearer token, so developers can test the full remote HTTP/2 path with a
 * single `pnpm dev:remote` / `pnpm dev:remote:mock` command.
 */
export async function spawnDevRemoteServer(
  options: DevRemoteServerOptions,
  logger: Logger,
): Promise<ManagedDevRemoteServer> {
  const token = randomBytes(24).toString('hex');
  const child: ChildProcess = spawn(process.execPath, [options.serverEntry], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      CECILIA_SERVER_HOST: '127.0.0.1',
      CECILIA_SERVER_PORT: '0',
      CECILIA_SERVER_TOKEN: token,
      CECILIA_DATA_DIR: options.dataDir,
      CECILIA_LOGS_DIR: options.logsDir,
      CECILIA_MOCK: options.mock ? '1' : '0',
      CECILIA_MOCK_QUIET: options.mockQuiet ? '1' : '0',
      CECILIA_SERVER_PRINT_READY: '1',
    },
  });

  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  const url = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error('Dev remote server timed out before becoming ready')));
    }, startTimeoutMs);

    child.once('error', (error) => finish(() => reject(error)));
    child.once('exit', (code) => {
      finish(() => reject(new Error(`Dev remote server exited before becoming ready (code ${code ?? 'null'})`)));
    });

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        if (!settled && line.startsWith(readyPrefix)) {
          try {
            const payload = JSON.parse(line.slice(readyPrefix.length)) as { url?: unknown };
            if (typeof payload.url === 'string' && payload.url) {
              finish(() => resolve(payload.url as string));
              return;
            }
          } catch {
            // Fall through to logging.
          }
        }
        logger.debug(`[remote-dev-server] ${line}`);
      });
    }
    if (child.stderr) {
      const rl = createInterface({ input: child.stderr });
      rl.on('line', (line) => {
        logger.warn(`[remote-dev-server] ${line}`);
      });
    }
  });

  logger.info(`Dev remote HTTP/2 server ready at ${url}`);

  const stop = async () => {
    if (exited) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (!exited) child.kill('SIGKILL');
        resolve();
      }, stopTimeoutMs);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  };

  return { url, token, stop };
}
