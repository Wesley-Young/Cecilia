import { serviceToken } from '@fraqjs/kernel';
import { safeStorage } from 'electron';

import { definePlugin } from '#main/context.ts';

import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Secrets encrypted with the OS keychain through safeStorage, one file per key. Where safeStorage is unavailable
 * (some Linux desktops) the value is stored as is, readable only by the user.
 */
export class SecretStore {
  static readonly token = serviceToken<SecretStore>('cecilia/SecretStore');
  private readonly dir: string;
  private readonly encrypted: boolean;

  constructor(dir: string, encrypted: boolean) {
    this.dir = dir;
    this.encrypted = encrypted;
  }

  /** Returns a store sharing this encryption capability, backed by another directory (e.g. one account profile). */
  forDir(dir: string): SecretStore {
    return new SecretStore(dir, this.encrypted);
  }

  private path(key: string) {
    if (!/^[\w-]+$/.test(key)) throw new Error(`Invalid secret key: ${key}`);
    return join(this.dir, `${key}.bin`);
  }

  async get(key: string): Promise<string | undefined> {
    let data: Buffer;
    try {
      data = await readFile(this.path(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (!this.encrypted) return data.toString('utf8');
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(data);
    if (shouldReEncrypt) await this.set(key, result);
    return result;
  }

  async set(key: string, value: string) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const data = this.encrypted ? await safeStorage.encryptStringAsync(value) : Buffer.from(value);
    await writeFile(this.path(key), data, { mode: 0o600 });
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
}

async function migrateShellSecret(legacyDir: string, targetDir: string, key: string) {
  const from = join(legacyDir, `${key}.bin`);
  const to = join(targetDir, `${key}.bin`);
  try {
    await access(to);
    return;
  } catch {
    // Target does not exist yet; try moving from legacyDir.
  }
  try {
    await access(from);
  } catch {
    return;
  }
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  await rename(from, to);
}

export const SecretsPlugin = definePlugin({
  name: 'secrets',
  provides: [SecretStore],
  async apply(ctx, options: { dir: string; legacyDir?: string | undefined }) {
    if (options.legacyDir && options.legacyDir !== options.dir) {
      await migrateShellSecret(options.legacyDir, options.dir, 'github-token').catch((error: unknown) =>
        ctx.logger.warn('Failed to migrate shell secret', error),
      );
    }
    const encrypted = await safeStorage.isAsyncEncryptionAvailable();
    if (!encrypted) ctx.logger.warn('safeStorage is unavailable; secrets are not encrypted');
    ctx.provide(SecretStore, new SecretStore(options.dir, encrypted));
  },
});
