import { isSignRequired, SignProvider, type SignRequest, SignResult } from '@acidify/core';
import type { Logger } from '@fraqjs/kernel';

import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { types } from 'node:util';

/** Payload passed to a local `.mjs` or `.node` sign module's `sign` function. */
export interface FileSignPayload {
  command: string;
  body: Uint8Array;
  seq: number;
  qua: string;
  uin: number;
  guid: string;
}

/** Return shape expected from a local `.mjs` or `.node` sign module's `sign` function. */
export interface FileSignOutput {
  sign: Uint8Array;
  token?: Uint8Array | null | undefined;
  extra?: Uint8Array | null | undefined;
}

type FileSignFn = (
  payload: FileSignPayload,
) => FileSignOutput | null | undefined | Promise<FileSignOutput | null | undefined>;

const emptyBytes = new Int8Array(0);

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

function toUint8Copy(data: Int8Array): Uint8Array {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
}

function toInt8Copy(data: Uint8Array): Int8Array {
  return new Int8Array(data.buffer, data.byteOffset, data.byteLength).slice();
}

function toHex(data: Int8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('hex');
}

function extractSignFn(mod: unknown, filePath: string): FileSignFn {
  if (mod && (typeof mod === 'object' || typeof mod === 'function')) {
    const record = mod as Record<string, unknown>;
    if (typeof record.sign === 'function') {
      return (record.sign as FileSignFn).bind(mod);
    }
    const defaultExport = record.default;
    if (defaultExport && (typeof defaultExport === 'object' || typeof defaultExport === 'function')) {
      const defaultRecord = defaultExport as Record<string, unknown>;
      if (typeof defaultRecord.sign === 'function') {
        return (defaultRecord.sign as FileSignFn).bind(defaultExport);
      }
    }
  }
  throw new Error(`本地签名模块未导出 sign 函数：${filePath}`);
}

/** Loads a local `.mjs` ES module or `.node` native addon from a `file://` URL and resolves its `sign` function. */
export async function loadFileSignFunction(rawUrl: string): Promise<FileSignFn> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (error) {
    throw new Error(`本地签名模块地址无效：${rawUrl}`, { cause: error });
  }
  if (parsed.protocol !== 'file:') {
    throw new Error(`本地签名模块地址须使用 file:// 协议：${rawUrl}`);
  }

  let filePath: string;
  try {
    filePath = fileURLToPath(parsed);
  } catch (error) {
    throw new Error(`无法解析本地签名模块路径：${rawUrl}`, { cause: error });
  }

  const ext = extname(filePath).toLowerCase();
  if (ext !== '.mjs' && ext !== '.node') {
    throw new Error(`本地签名模块仅支持 .mjs 或 .node 文件：${filePath}`);
  }

  let mtimeMs: number;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      throw new Error('目标路径不是文件');
    }
    mtimeMs = info.mtimeMs;
  } catch (error) {
    throw new Error(`无法访问本地签名模块（${filePath}）：${describe(error)}`, { cause: error });
  }

  let loaded: unknown;
  try {
    if (ext === '.node') {
      const requireFromModule = createRequire(pathToFileURL(filePath));
      loaded = requireFromModule(filePath);
    } else {
      const moduleUrl = new URL(parsed.href);
      moduleUrl.searchParams.set('mtime', String(mtimeMs));
      loaded = await import(moduleUrl.href);
    }
  } catch (error) {
    throw new Error(`加载本地签名模块失败（${filePath}）：${describe(error)}`, { cause: error });
  }

  return extractSignFn(loaded, filePath);
}

function expectOptionalBytes(value: unknown, field: 'token' | 'extra', cmd: string): Int8Array {
  if (value === undefined || value === null) return emptyBytes;
  if (!types.isUint8Array(value)) {
    throw new TypeError(`本地签名模块返回的 ${field} 必须是 Uint8Array（cmd=${cmd}）`);
  }
  return toInt8Copy(value);
}

/** Creates an `@acidify/core` `SignProvider` backed by a local `.mjs` or `.node` module referenced by a `file://` URL. */
export async function createFileSignProvider(
  rawUrl: string,
  fallbackUin: number,
  logger: Logger,
): Promise<SignProvider> {
  const signFn = await loadFileSignFunction(rawUrl);

  return {
    async sign(request: SignRequest): Promise<SignResult | null> {
      if (!isSignRequired(request.qua, request.cmd)) return null;

      const payload: FileSignPayload = {
        command: request.cmd,
        body: toUint8Copy(request.payload),
        seq: request.seq,
        qua: request.qua,
        uin: request.uin !== 0n ? Number(request.uin) : fallbackUin,
        guid: toHex(request.guid),
      };

      let rawResult: unknown;
      try {
        rawResult = await signFn(payload);
      } catch (error) {
        logger.warn(`Local sign provider failed for ${request.cmd}`, error);
        throw error;
      }

      if (rawResult === null || rawResult === undefined) return null;
      if (typeof rawResult !== 'object') {
        throw new TypeError(`本地签名模块返回值必须是对象（cmd=${request.cmd}）`);
      }

      const record = rawResult as Record<string, unknown>;
      if (!types.isUint8Array(record.sign)) {
        throw new TypeError(`本地签名模块返回的 sign 必须是 Uint8Array（cmd=${request.cmd}）`);
      }

      const token = expectOptionalBytes(record.token, 'token', request.cmd);
      const extra = expectOptionalBytes(record.extra, 'extra', request.cmd);
      return new SignResult(toInt8Copy(record.sign), token, extra);
    },
    [SignProvider.Symbol]: true,
  };
}
