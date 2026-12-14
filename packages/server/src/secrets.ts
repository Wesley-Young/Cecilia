import { Secrets } from '@acidify/cecilia-core/secrets/service';

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const formatVersion = 1;
const ivBytes = 12;
const authTagBytes = 16;

/** Derives a 32-byte AES-256 key from a raw secret string or loads/creates a persistent master key file. */
export async function loadOrCreateMasterKey(dataDir: string, explicitKey?: string): Promise<Buffer> {
  if (explicitKey) {
    return createHash('sha256').update(explicitKey, 'utf8').digest();
  }
  const keyPath = join(dataDir, 'master.key');
  try {
    const raw = await readFile(keyPath);
    if (raw.byteLength === 32) return raw;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  const tmpPath = join(dataDir, `.master.key.${randomBytes(6).toString('hex')}.tmp`);
  await writeFile(tmpPath, key, { mode: 0o600 });
  await rename(tmpPath, keyPath);
  return key;
}

/**
 * Pure-Node encrypted secret store for the standalone daemon, using AES-256-GCM with a server master key. Files use
 * the `.enc` extension so they never collide with Electron `safeStorage` `.bin` files if a directory is shared.
 */
export class FileSecrets extends Secrets {
  private readonly dir: string | null;
  private readonly key: Buffer;

  constructor(dir: string | null, key: Buffer) {
    super();
    this.dir = dir;
    this.key = key;
  }

  private path(name: string): string {
    if (!this.dir) throw new Error('No active account profile');
    if (!/^[\w-]+$/.test(name)) throw new Error(`Invalid secret key: ${name}`);
    return join(this.dir, `${name}.enc`);
  }

  async get(name: string): Promise<string | undefined> {
    if (!this.dir) return undefined;
    let raw: Buffer;
    try {
      raw = await readFile(this.path(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    const headerLength = 1 + ivBytes + authTagBytes;
    if (raw.byteLength < headerLength || raw[0] !== formatVersion) {
      throw new Error(`Unsupported secret format for ${name}`);
    }
    const iv = raw.subarray(1, 1 + ivBytes);
    const tag = raw.subarray(1 + ivBytes, headerLength);
    const ciphertext = raw.subarray(headerLength);
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  async set(name: string, value: string): Promise<void> {
    if (!this.dir) throw new Error('No active account profile');
    const target = this.path(name);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const iv = randomBytes(ivBytes);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([Buffer.from([formatVersion]), iv, tag, ciphertext]);
    const tmpPath = join(this.dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
    await writeFile(tmpPath, payload, { mode: 0o600 });
    await rename(tmpPath, target);
  }

  async delete(name: string): Promise<void> {
    if (!this.dir) return;
    await rm(this.path(name), { force: true });
  }
}
