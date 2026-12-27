import { NtDbExtHeader } from './proto.ts';
import { ntqqLockBytePage, relocateLockBytePage, standardLockBytePage } from './relocate-lockbyte.ts';

import { createDecipheriv, createHmac, pbkdf2Sync } from 'node:crypto';
import { type FileHandle, open, stat } from 'node:fs/promises';

const ntExtHeaderSize = 1024;
const ntMagicOffset = 32;
const ntMagic = Buffer.from('QQ_NT DB', 'ascii');
const sqliteMagic = Buffer.from('SQLite format 3\0', 'ascii');
const defaultPageSize = 4096;
const kdfIterations = 4000;
const keyLength = 32;
const saltLength = 16;
const ivLength = 16;
const walHeaderSize = 32;
const walFrameHeaderSize = 24;
/** Number of pages buffered per read/write syscall during streaming decryption (~1 MiB at 4096 B/page). */
const ioChunkPages = 256;

export interface ParsedNtDbHeader {
  /** 128-byte ASCII hex `ps_key` passed verbatim to `OidbSvcTrpcTcp.0xcde_2`. */
  psKey: Uint8Array;
  version: string;
  hmacAlgorithm: string;
  createTime: number;
  pageSize: number;
}

type HmacSpec = {
  hash: 'sha1' | 'sha256' | 'sha512';
  digestBytes: number;
  reserveSize: number;
};

const defaultHmacAlgorithm = 'HMAC_SHA512';

function resolveHmacSpec(algorithm: string): HmacSpec {
  const normalized = algorithm.trim().toUpperCase();
  let hash: HmacSpec['hash'] = 'sha512';
  let digestBytes = 64;
  if (normalized === 'HMAC_SHA1') {
    hash = 'sha1';
    digestBytes = 20;
  } else if (normalized === 'HMAC_SHA256') {
    hash = 'sha256';
    digestBytes = 32;
  }
  const reserveSize = Math.ceil((ivLength + digestBytes) / 16) * 16;
  return { hash, digestBytes, reserveSize };
}

/** Reads and parses the 1024-byte `QQ_NT DB` plaintext header from an NTQQ SQLCipher database file. */
export async function readNtDbExtHeader(dbPath: string): Promise<ParsedNtDbHeader> {
  const handle = await open(dbPath, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < ntExtHeaderSize) {
      throw new Error('文件体积不足，不是有效的原版 QQ 数据库');
    }
    const header = Buffer.allocUnsafe(ntExtHeaderSize);
    const { bytesRead } = await handle.read(header, 0, ntExtHeaderSize, 0);
    if (bytesRead < ntExtHeaderSize) {
      throw new Error('无法读取完整的数据库文件头');
    }
    if (!header.subarray(ntMagicOffset, ntMagicOffset + ntMagic.length).equals(ntMagic)) {
      throw new Error('文件头魔数不匹配，不是原版 NTQQ 数据库');
    }
    const pbLength = header.readUInt32LE(ntMagicOffset + ntMagic.length);
    const pbStart = ntMagicOffset + ntMagic.length + 4;
    if (pbLength === 0 || pbStart + pbLength > ntExtHeaderSize) {
      throw new Error('数据库扩展头长度异常');
    }
    const parsed = NtDbExtHeader.decode(header.subarray(pbStart, pbStart + pbLength));
    if (!parsed.psKey || parsed.psKey.byteLength === 0) {
      throw new Error('数据库扩展头缺少密钥元数据 (ps_key)');
    }
    const headerPageSize = header.readUInt16BE(18);
    return {
      psKey: new Uint8Array(parsed.psKey.buffer, parsed.psKey.byteOffset, parsed.psKey.byteLength).slice(),
      version: parsed.version ?? '',
      hmacAlgorithm: parsed.hmacAlgorithm?.trim() || defaultHmacAlgorithm,
      createTime: parsed.createTime !== undefined ? Number(parsed.createTime) : 0,
      pageSize:
        headerPageSize === 4096 || headerPageSize === 1024 || headerPageSize === 8192
          ? headerPageSize
          : defaultPageSize,
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function decryptSqlcipherPage(
  encryptedPage: Buffer,
  pageNumber: number,
  encKey: Buffer,
  hmacKey: Buffer,
  hmacSpec: HmacSpec,
  pageSize: number,
  zeroPage: Buffer,
  outBuffer: Buffer,
  pgnoScratch: Buffer,
): void {
  // NTQQ's lock-byte page (page 262144 for 4096 B pages) and preallocated/uninitialized tail pages are all zeros.
  if (pageNumber > 1 && encryptedPage.equals(zeroPage)) {
    outBuffer.fill(0);
    return;
  }

  const dataOffset = pageNumber === 1 ? 16 : 0;
  const cipherLen = pageSize - hmacSpec.reserveSize - dataOffset;
  const cipherText = encryptedPage.subarray(dataOffset, dataOffset + cipherLen);
  const ivStart = pageSize - hmacSpec.reserveSize;
  const iv = encryptedPage.subarray(ivStart, ivStart + ivLength);
  const expectedHmac = encryptedPage.subarray(ivStart + ivLength, ivStart + ivLength + hmacSpec.digestBytes);

  pgnoScratch.writeUInt32LE(pageNumber, 0);
  const hmac = createHmac(hmacSpec.hash, hmacKey);
  hmac.update(cipherText);
  hmac.update(iv);
  hmac.update(pgnoScratch);
  const actualHmac = hmac.digest();
  if (!actualHmac.equals(expectedHmac)) {
    throw new Error(`第 ${pageNumber} 页 HMAC 校验失败，密钥可能不匹配或文件已损坏`);
  }

  const decipher = createDecipheriv('aes-256-cbc', encKey, iv);
  decipher.setAutoPadding(false);
  const part1 = decipher.update(cipherText);
  const part2 = decipher.final();

  outBuffer.fill(0);
  if (pageNumber === 1) {
    sqliteMagic.copy(outBuffer, 0);
    part1.copy(outBuffer, 16);
    if (part2.byteLength > 0) part2.copy(outBuffer, 16 + part1.byteLength);
  } else {
    part1.copy(outBuffer, 0);
    if (part2.byteLength > 0) part2.copy(outBuffer, part1.byteLength);
  }
}

async function readExact(handle: FileHandle, buffer: Buffer, length: number, position: number): Promise<boolean> {
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
    if (bytesRead <= 0) return false;
    offset += bytesRead;
  }
  return true;
}

async function writeExact(handle: FileHandle, buffer: Buffer, length: number, position: number): Promise<void> {
  let offset = 0;
  while (offset < length) {
    const { bytesWritten } = await handle.write(buffer, offset, length - offset, position + offset);
    if (bytesWritten <= 0) throw new Error('写入临时解密数据库失败');
    offset += bytesWritten;
  }
}

function recordRelocationCandidate(
  pgno: number,
  plainPage: Buffer,
  targetBe4: Buffer,
  targetPgno: number,
  btreeCandidates: Set<number>,
  overflowCandidates: Set<number>,
): void {
  if (pgno > 1 && plainPage.readUInt32BE(0) === targetPgno) {
    overflowCandidates.add(pgno);
    return;
  }
  const typeByte = plainPage[pgno === 1 ? 100 : 0] ?? 0;
  if (
    (typeByte === 0x02 || typeByte === 0x05 || typeByte === 0x0a || typeByte === 0x0d) &&
    plainPage.includes(targetBe4)
  ) {
    btreeCandidates.add(pgno);
  }
}

/**
 * Replays committed encrypted WAL frames from `<srcPath>-wal` onto the already-decrypted plaintext SQLite file so
 * recent messages written while original QQ is still open are never missed.
 */
async function replayEncryptedWal(
  walPath: string,
  outHandle: FileHandle,
  encKey: Buffer,
  hmacKey: Buffer,
  hmacSpec: HmacSpec,
  pageSize: number,
  zeroPage: Buffer,
  onDecryptedPage: (pgno: number, plainPage: Buffer) => void,
  signal?: AbortSignal,
): Promise<{ appliedFrames: number; maxPageNumber: number }> {
  let walSize: number;
  try {
    const info = await stat(walPath);
    if (!info.isFile() || info.size < walHeaderSize + walFrameHeaderSize + pageSize) {
      return { appliedFrames: 0, maxPageNumber: 0 };
    }
    walSize = info.size;
  } catch {
    return { appliedFrames: 0, maxPageNumber: 0 };
  }

  const walHandle = await open(walPath, 'r');
  try {
    const walHeader = Buffer.allocUnsafe(walHeaderSize);
    if (!(await readExact(walHandle, walHeader, walHeaderSize, 0))) {
      return { appliedFrames: 0, maxPageNumber: 0 };
    }
    const magic = walHeader.readUInt32BE(0);
    if (magic !== 0x377f0682 && magic !== 0x377f0683) return { appliedFrames: 0, maxPageNumber: 0 };
    const walPageSize = walHeader.readUInt32BE(8);
    if (walPageSize !== pageSize) return { appliedFrames: 0, maxPageNumber: 0 };
    const headerSalt1 = walHeader.readUInt32BE(16);
    const headerSalt2 = walHeader.readUInt32BE(20);

    const frameSize = walFrameHeaderSize + pageSize;
    const totalFrames = Math.floor((walSize - walHeaderSize) / frameSize);
    const frameBuf = Buffer.allocUnsafe(frameSize);
    const plainPage = Buffer.allocUnsafe(pageSize);
    const pgnoScratch = Buffer.allocUnsafe(4);

    // Collect frames per transaction; only apply once a commit frame (`dbSize > 0`) is encountered.
    const pendingTx: Array<{ pgno: number; page: Buffer }> = [];
    let appliedFrames = 0;
    let maxPageNumber = 0;

    for (let idx = 0; idx < totalFrames; idx += 1) {
      if (signal?.aborted) throw new Error('导入已取消');
      const pos = walHeaderSize + idx * frameSize;
      if (!(await readExact(walHandle, frameBuf, frameSize, pos))) break;

      const pgno = frameBuf.readUInt32BE(0);
      const dbSizeAfterCommit = frameBuf.readUInt32BE(4);
      const salt1 = frameBuf.readUInt32BE(8);
      const salt2 = frameBuf.readUInt32BE(12);
      if (pgno === 0 || salt1 !== headerSalt1 || salt2 !== headerSalt2) break;

      const encPage = Buffer.from(frameBuf.subarray(walFrameHeaderSize));
      pendingTx.push({ pgno, page: encPage });

      if (dbSizeAfterCommit > 0) {
        for (const frame of pendingTx) {
          decryptSqlcipherPage(
            frame.page,
            frame.pgno,
            encKey,
            hmacKey,
            hmacSpec,
            pageSize,
            zeroPage,
            plainPage,
            pgnoScratch,
          );
          await writeExact(outHandle, plainPage, pageSize, (frame.pgno - 1) * pageSize);
          onDecryptedPage(frame.pgno, plainPage);
          if (frame.pgno > maxPageNumber) maxPageNumber = frame.pgno;
          appliedFrames += 1;
        }
        if (dbSizeAfterCommit > maxPageNumber) maxPageNumber = dbSizeAfterCommit;
        pendingTx.length = 0;
      }
    }
    return { appliedFrames, maxPageNumber };
  } catch {
    // Ignore partially written/stale WAL snapshots; base DB remains intact.
    return { appliedFrames: 0, maxPageNumber: 0 };
  } finally {
    await walHandle.close().catch(() => undefined);
  }
}

export interface DecryptDbOptions {
  hmacAlgorithm?: string | undefined;
  pageSize?: number | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((currentPages: number, totalPages: number) => void) | undefined;
}

/**
 * Streams an NTQQ SQLCipher 4.5.1 database (`QQ_NT DB` 1024-byte header + AES-256-CBC/HMAC pages + optional `-wal`)
 * into a temporary plaintext SQLite file readable by `node:sqlite`, using constant memory.
 *
 * For databases larger than 1 GiB, NTQQ's patched SQLite places the lock-byte page at `262144` (shifted by the
 * 1024-byte external header) while storing live data on standard SQLite's lock-byte page `262145`. After decryption
 * and WAL replay, page `262145` is relocated into `262144` with all structural pointers updated in place.
 */
export async function decryptNtDbToPlaintext(
  srcPath: string,
  destPath: string,
  keyBytes: Uint8Array,
  options: DecryptDbOptions = {},
): Promise<{ pages: number; walFramesApplied: number; relocatedLockByte: boolean }> {
  const pageSize = options.pageSize ?? defaultPageSize;
  const hmacSpec = resolveHmacSpec(options.hmacAlgorithm?.trim() || defaultHmacAlgorithm);
  const key = Buffer.from(keyBytes.buffer, keyBytes.byteOffset, keyBytes.byteLength);

  const inHandle = await open(srcPath, 'r');
  let outHandle: FileHandle | undefined;
  try {
    const info = await inHandle.stat();
    const bodyBytes = info.size - ntExtHeaderSize;
    if (bodyBytes < pageSize) {
      return { pages: 0, walFramesApplied: 0, relocatedLockByte: false };
    }
    const totalPages = Math.floor(bodyBytes / pageSize);
    const stdLockPgno = standardLockBytePage(pageSize);
    const ntLockPgno = ntqqLockBytePage(pageSize, ntExtHeaderSize);
    const trackRelocation = totalPages >= stdLockPgno && ntLockPgno !== stdLockPgno;
    const targetBe4 = Buffer.allocUnsafe(4);
    targetBe4.writeUInt32BE(stdLockPgno, 0);
    const btreeCandidates = new Set<number>();
    const overflowCandidates = new Set<number>();

    const zeroPage = Buffer.alloc(pageSize);
    const pgnoScratch = Buffer.allocUnsafe(4);
    const firstEncPage = Buffer.allocUnsafe(pageSize);
    const firstPlainPage = Buffer.allocUnsafe(pageSize);

    // Read Page 1 first to extract the 16-byte SQLCipher salt.
    if (!(await readExact(inHandle, firstEncPage, pageSize, ntExtHeaderSize))) {
      throw new Error('无法读取加密数据库首页');
    }
    const salt = firstEncPage.subarray(0, saltLength);
    const encKey = pbkdf2Sync(key, salt, kdfIterations, keyLength, 'sha512');
    const hmacSalt = Buffer.allocUnsafe(saltLength);
    for (let i = 0; i < saltLength; i += 1) {
      hmacSalt[i] = (salt[i] ?? 0) ^ 0x3a;
    }
    const hmacKey = pbkdf2Sync(encKey, hmacSalt, 2, keyLength, 'sha512');

    // Open read+write so lock-byte relocation can patch structural pages in place after streaming decryption.
    outHandle = await open(destPath, 'w+');
    decryptSqlcipherPage(firstEncPage, 1, encKey, hmacKey, hmacSpec, pageSize, zeroPage, firstPlainPage, pgnoScratch);
    await writeExact(outHandle, firstPlainPage, pageSize, 0);
    if (trackRelocation) {
      recordRelocationCandidate(1, firstPlainPage, targetBe4, stdLockPgno, btreeCandidates, overflowCandidates);
    }
    options.onProgress?.(1, totalPages);

    const encChunk = Buffer.allocUnsafe(ioChunkPages * pageSize);
    const plainChunk = Buffer.allocUnsafe(ioChunkPages * pageSize);

    for (let startPg = 2; startPg <= totalPages; startPg += ioChunkPages) {
      if (options.signal?.aborted) throw new Error('导入已取消');
      const count = Math.min(ioChunkPages, totalPages - startPg + 1);
      const chunkBytes = count * pageSize;
      const inPos = ntExtHeaderSize + (startPg - 1) * pageSize;
      if (!(await readExact(inHandle, encChunk, chunkBytes, inPos))) break;

      for (let i = 0; i < count; i += 1) {
        const pg = startPg + i;
        const encView = encChunk.subarray(i * pageSize, (i + 1) * pageSize);
        const plainView = plainChunk.subarray(i * pageSize, (i + 1) * pageSize);
        decryptSqlcipherPage(encView, pg, encKey, hmacKey, hmacSpec, pageSize, zeroPage, plainView, pgnoScratch);
        if (trackRelocation) {
          recordRelocationCandidate(pg, plainView, targetBe4, stdLockPgno, btreeCandidates, overflowCandidates);
        }
      }

      await writeExact(outHandle, plainChunk, chunkBytes, (startPg - 1) * pageSize);
      options.onProgress?.(startPg + count - 1, totalPages);
    }

    const walResult = await replayEncryptedWal(
      `${srcPath}-wal`,
      outHandle,
      encKey,
      hmacKey,
      hmacSpec,
      pageSize,
      zeroPage,
      (pgno, plainPage) => {
        if (trackRelocation || pgno >= stdLockPgno) {
          recordRelocationCandidate(pgno, plainPage, targetBe4, stdLockPgno, btreeCandidates, overflowCandidates);
        }
      },
      options.signal,
    );

    const effectivePages = Math.max(totalPages, walResult.maxPageNumber);
    const relocatedLockByte =
      effectivePages >= stdLockPgno && ntLockPgno !== stdLockPgno
        ? await relocateLockBytePage(
            outHandle,
            pageSize,
            effectivePages,
            stdLockPgno,
            ntLockPgno,
            btreeCandidates,
            overflowCandidates,
          )
        : false;

    return { pages: effectivePages, walFramesApplied: walResult.appliedFrames, relocatedLockByte };
  } finally {
    await inHandle.close().catch(() => undefined);
    await outHandle?.close().catch(() => undefined);
  }
}
