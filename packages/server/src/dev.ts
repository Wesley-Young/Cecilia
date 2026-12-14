import manifest from '../../../package.json' with { type: 'json' };
import { CeciliaDaemon } from './daemon.ts';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Development-only server entry built by `electron-vite` for `pnpm dev:remote` / `pnpm dev:remote:mock`.
// Keeps lazy `MockPlugin` support isolated from the standalone production CLI entry (`index.ts`).

const env = process.env;

function parsePort(raw: string | undefined): number {
  if (!raw) return 4422;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid CECILIA_SERVER_PORT: ${raw}`);
  }
  return parsed;
}

const host = env.CECILIA_SERVER_HOST?.trim() || '127.0.0.1';
const port = parsePort(env.CECILIA_SERVER_PORT);
const dataDir = resolve(env.CECILIA_DATA_DIR?.trim() || './cecilia-server-data');
const logsDir = env.CECILIA_LOGS_DIR?.trim() ? resolve(env.CECILIA_LOGS_DIR.trim()) : undefined;
const authToken = env.CECILIA_SERVER_TOKEN?.trim() || undefined;
const masterKey = env.CECILIA_MASTER_KEY?.trim() || undefined;
const mock = env.CECILIA_MOCK === '1';
const mockQuiet = env.CECILIA_MOCK_QUIET === '1';

const certPath = env.CECILIA_TLS_CERT?.trim();
const keyPath = env.CECILIA_TLS_KEY?.trim();
if ((certPath && !keyPath) || (!certPath && keyPath)) {
  throw new Error('Both CECILIA_TLS_CERT and CECILIA_TLS_KEY must be set to enable TLS');
}
const tls = certPath && keyPath ? { cert: readFileSync(certPath), key: readFileSync(keyPath) } : undefined;

const daemon = new CeciliaDaemon({
  host,
  port,
  dataDir,
  logsDir,
  authToken,
  masterKey,
  tls,
  appVersion: manifest.version,
  mock,
  loadMockClient: async () => {
    const { MockPlugin } = await import('@acidify/cecilia-core/mock');
    return (ctx) => {
      ctx.install(MockPlugin, { quiet: mockQuiet });
    };
  },
});

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  daemon
    .stop()
    .catch((error: unknown) => {
      process.stderr.write(
        `Shutdown failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
    })
    .finally(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

daemon
  .start()
  .then((bound) => {
    if (env.CECILIA_SERVER_PRINT_READY === '1') {
      process.stdout.write(`CECILIA_SERVER_READY ${JSON.stringify(bound)}\n`);
    }
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `Cecilia daemon failed to start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exit(1);
  });
