#!/usr/bin/env node
import { buildCeciliaPlugin, devCeciliaPlugin } from './build.ts';

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

function readSdkVersion(): string {
  try {
    const dir = dirname(fileURLToPath(import.meta.url));
    const pkgPath = join(dir, '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function printHelp() {
  console.log(`Usage: cecilia-plugin <command> [options]

Commands:
  build             Build main/renderer bundles, validate manifest, and emit .zip
  dev               Watch main/renderer entrypoints and sync dist/ for Cecilia hot reload

Options:
  -c, --config <path>   Path to cecilia.config.ts (auto-detected by default)
  -m, --mode <mode>     Vite mode ("production" for build, "development" for dev)
      --no-zip          Skip .zip archive generation in build mode
  -v, --version         Print @acidify/cecilia-plugin-sdk version
  -h, --help            Show this help message`);
}

async function run() {
  const parsed = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string', short: 'c' },
      mode: { type: 'string', short: 'm' },
      'no-zip': { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (parsed.values.version) {
    console.log(readSdkVersion());
    return;
  }

  const command = parsed.positionals[0];
  if (parsed.values.help || !command) {
    printHelp();
    return;
  }

  const commonOptions = {
    ...(parsed.values.config ? { configFile: parsed.values.config } : {}),
    ...(parsed.values.mode ? { mode: parsed.values.mode } : {}),
  };

  if (command === 'build') {
    const startedAt = Date.now();
    const result = await buildCeciliaPlugin({
      ...commonOptions,
      ...(parsed.values['no-zip'] ? { zip: false } : {}),
    });
    const elapsedMs = Date.now() - startedAt;
    if (result.zip) {
      const kb = (result.zip.bytes / 1024).toFixed(1);
      console.log(
        `[cecilia-plugin] built ${result.manifest.id}@${result.manifest.version} in ${elapsedMs}ms -> ${result.zip.zipPath} (${kb} KiB, sha256:${result.zip.sha256.slice(0, 12)})`,
      );
    } else {
      console.log(
        `[cecilia-plugin] built ${result.manifest.id}@${result.manifest.version} in ${elapsedMs}ms -> ${result.outDir}`,
      );
    }
    return;
  }

  if (command === 'dev') {
    const handle = await devCeciliaPlugin(commonOptions);
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      void handle.close().finally(() => {
        process.exit(0);
      });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  console.error(`Unknown command: ${command}\n`);
  printHelp();
  process.exitCode = 1;
}

run().catch((error: unknown) => {
  console.error(`[cecilia-plugin] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
