import type { FileHandle } from 'node:fs/promises';

const pendingByte = 0x40000000;

/** Returns the 1-indexed lock-byte page number for a standard SQLite file (no external header). */
export function standardLockBytePage(pageSize: number): number {
  return Math.floor(pendingByte / pageSize) + 1;
}

/**
 * Returns the 1-indexed lock-byte page number used by NTQQ's patched SQLite (`wrapper.node`:
 * `((PENDING_BYTE - extHeaderSize) / pageSize) + 1`). For 4096-byte pages and a 1024-byte `QQ_NT DB` header this
 * equals `262144`, one page earlier than standard SQLite's `262145`.
 */
export function ntqqLockBytePage(pageSize: number, extHeaderSize: number): number {
  return Math.floor((pendingByte - extHeaderSize) / pageSize) + 1;
}

async function readPage(handle: FileHandle, pageSize: number, pgno: number, buf: Buffer): Promise<boolean> {
  const pos = (pgno - 1) * pageSize;
  let offset = 0;
  while (offset < pageSize) {
    const { bytesRead } = await handle.read(buf, offset, pageSize - offset, pos + offset);
    if (bytesRead <= 0) return false;
    offset += bytesRead;
  }
  return true;
}

async function writePage(handle: FileHandle, pageSize: number, pgno: number, buf: Buffer): Promise<void> {
  const pos = (pgno - 1) * pageSize;
  let offset = 0;
  while (offset < pageSize) {
    const { bytesWritten } = await handle.write(buf, offset, pageSize - offset, pos + offset);
    if (bytesWritten <= 0) throw new Error('写入临时解密数据库失败');
    offset += bytesWritten;
  }
}

function readVarint(buf: Buffer, start: number): { value: number; next: number } {
  let value = 0;
  for (let i = 0; i < 8; i += 1) {
    const byte = buf[start + i] ?? 0;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, next: start + i + 1 };
  }
  const last = buf[start + 8] ?? 0;
  return { value: value * 256 + last, next: start + 9 };
}

function serialTypeByteLength(serialType: number): number {
  switch (serialType) {
    case 0:
    case 8:
    case 9:
      return 0;
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    case 4:
      return 4;
    case 5:
      return 6;
    case 6:
    case 7:
      return 8;
    default:
      if (serialType >= 12) return serialType % 2 === 0 ? (serialType - 12) / 2 : (serialType - 13) / 2;
      return 0;
  }
}

function readBigEndianInt(buf: Buffer, offset: number, length: number): number {
  if (length <= 0 || offset + length > buf.byteLength) return 0;
  let value = 0;
  for (let i = 0; i < length; i += 1) {
    value = value * 256 + (buf[offset + i] ?? 0);
  }
  return value;
}

function writeBigEndianInt(buf: Buffer, offset: number, length: number, value: number): void {
  let remaining = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    buf[offset + i] = remaining & 0xff;
    remaining = Math.floor(remaining / 256);
  }
}

function localPayloadSize(
  pageType: number,
  payloadSize: number,
  usableSize: number,
): { local: number; hasOverflow: boolean } {
  const maxLocal = pageType === 0x0d ? usableSize - 35 : Math.floor(((usableSize - 12) * 64) / 255) - 23;
  if (payloadSize <= maxLocal) return { local: payloadSize, hasOverflow: false };
  const minLocal = Math.floor(((usableSize - 12) * 32) / 255) - 23;
  const surplus = minLocal + ((payloadSize - minLocal) % (usableSize - 4));
  return { local: surplus <= maxLocal ? surplus : minLocal, hasOverflow: true };
}

/**
 * Inspects a leaf cell of `sqlite_master` (Page 1 B-tree) to extract its `rootpage` column (column index 3) and, if
 * it equals `fromPgno`, rewrites it in place to `toPgno`.
 */
function inspectMasterLeafCell(
  page: Buffer,
  cellOff: number,
  usableSize: number,
  fromPgno: number,
  toPgno: number,
): { rootpage: number; modified: boolean } {
  const payload = readVarint(page, cellOff);
  const rowid = readVarint(page, payload.next);
  const recordStart = rowid.next;
  const { local } = localPayloadSize(0x0d, payload.value, usableSize);
  const recordEnd = Math.min(page.byteLength, recordStart + local);

  const hdr = readVarint(page, recordStart);
  const hdrEnd = recordStart + hdr.value;
  if (hdrEnd > recordEnd) return { rootpage: 0, modified: false };

  let stPos = hdr.next;
  let bodyOff = hdrEnd;
  let modified = false;
  let rootpage = 0;

  for (let col = 0; col <= 3 && stPos < hdrEnd; col += 1) {
    const st = readVarint(page, stPos);
    stPos = st.next;
    const len = serialTypeByteLength(st.value);
    if (bodyOff + len > recordEnd) break;
    if (col === 3 && st.value >= 1 && st.value <= 6) {
      rootpage = readBigEndianInt(page, bodyOff, len);
      if (rootpage === fromPgno) {
        writeBigEndianInt(page, bodyOff, len, toPgno);
        rootpage = toPgno;
        modified = true;
      }
    }
    bodyOff += len;
  }
  return { rootpage, modified };
}

/**
 * Patches B-tree cell overflow pointers (`0x02`, `0x0a`, `0x0d`) equal to `fromPgno` on a single page.
 * Returns true if the page was modified.
 */
function patchCellOverflowPointers(
  page: Buffer,
  pgno: number,
  usableSize: number,
  fromPgno: number,
  toPgno: number,
): boolean {
  const hdrOff = pgno === 1 ? 100 : 0;
  const pageType = page[hdrOff] ?? 0;
  if (pageType !== 0x02 && pageType !== 0x0a && pageType !== 0x0d) return false;

  const cellCount = page.readUInt16BE(hdrOff + 3);
  const ptrStart = hdrOff + (pageType === 0x02 ? 12 : 8);
  let modified = false;

  for (let i = 0; i < cellCount; i += 1) {
    const cellOff = page.readUInt16BE(ptrStart + i * 2);
    let cursor = cellOff;
    if (pageType === 0x02) cursor += 4; // skip leftChild
    const payload = readVarint(page, cursor);
    cursor = payload.next;
    if (pageType === 0x0d) {
      const rowid = readVarint(page, cursor);
      cursor = rowid.next;
    }
    const { local, hasOverflow } = localPayloadSize(pageType, payload.value, usableSize);
    if (!hasOverflow) continue;
    const ovfOff = cursor + local;
    if (ovfOff + 4 <= page.byteLength && page.readUInt32BE(ovfOff) === fromPgno) {
      page.writeUInt32BE(toPgno, ovfOff);
      modified = true;
    }
  }
  return modified;
}

/**
 * Relocates `fromPgno` (standard SQLite's lock-byte page, e.g. `262145`) into `toPgno` (NTQQ's unused lock-byte page,
 * e.g. `262144`) in an already-decrypted plaintext SQLite file, then zeroes `fromPgno` and updates every structural
 * SQLite pointer referencing `fromPgno` so standard `node:sqlite` can read >1 GiB NTQQ databases cleanly.
 */
export async function relocateLockBytePage(
  handle: FileHandle,
  pageSize: number,
  totalPages: number,
  fromPgno: number,
  toPgno: number,
  candidatePages: ReadonlySet<number>,
  overflowCandidates: ReadonlySet<number>,
): Promise<boolean> {
  if (totalPages < fromPgno || fromPgno === toPgno) return false;

  const pageBuf = Buffer.allocUnsafe(pageSize);
  const zeroPage = Buffer.alloc(pageSize);

  // If `fromPgno` is already all-zero, nothing was stored there and no relocation is needed.
  if (!(await readPage(handle, pageSize, fromPgno, pageBuf)) || pageBuf.equals(zeroPage)) {
    return false;
  }

  // Step 1: Copy `fromPgno` -> `toPgno` and zero out `fromPgno` (standard SQLite's lock-byte page).
  await writePage(handle, pageSize, toPgno, pageBuf);
  await writePage(handle, pageSize, fromPgno, zeroPage);

  // Read Page 1 header to obtain usableSize, freelist trunk, and auto_vacuum mode.
  const page1 = Buffer.allocUnsafe(pageSize);
  if (!(await readPage(handle, pageSize, 1, page1))) return true;
  const reserved = page1[20] ?? 0;
  const usableSize = pageSize - reserved;
  let page1Dirty = false;

  let firstFreelistTrunk = page1.readUInt32BE(32);
  if (firstFreelistTrunk === fromPgno) {
    page1.writeUInt32BE(toPgno, 32);
    firstFreelistTrunk = toPgno;
    page1Dirty = true;
  }
  const largestRootBtreePage = page1.readUInt32BE(52);
  if (largestRootBtreePage === fromPgno) {
    page1.writeUInt32BE(toPgno, 52);
    page1Dirty = true;
  }
  if (page1Dirty) {
    await writePage(handle, pageSize, 1, page1);
  }

  // Step 2: Walk freelist trunk chain so integrity checks and freelist links stay consistent.
  const freelistPages = new Set<number>();
  let trunkPgno = firstFreelistTrunk;
  while (trunkPgno > 0 && trunkPgno <= totalPages && !freelistPages.has(trunkPgno)) {
    freelistPages.add(trunkPgno);
    if (!(await readPage(handle, pageSize, trunkPgno, pageBuf))) break;
    let dirty = false;
    let nextTrunk = pageBuf.readUInt32BE(0);
    if (nextTrunk === fromPgno) {
      pageBuf.writeUInt32BE(toPgno, 0);
      nextTrunk = toPgno;
      dirty = true;
    }
    const maxEntries = Math.floor((usableSize - 8) / 4);
    const leafCount = Math.min(pageBuf.readUInt32BE(4), maxEntries);
    for (let i = 0; i < leafCount; i += 1) {
      const off = 8 + i * 4;
      const leafPgno = pageBuf.readUInt32BE(off);
      if (leafPgno === fromPgno) {
        pageBuf.writeUInt32BE(toPgno, off);
        dirty = true;
        freelistPages.add(toPgno);
      } else if (leafPgno > 0) {
        freelistPages.add(leafPgno);
      }
    }
    if (dirty) await writePage(handle, pageSize, trunkPgno, pageBuf);
    trunkPgno = nextTrunk;
  }

  // Step 3: Walk `sqlite_master` (root = Page 1) to collect all table/index roots and patch any `rootpage == fromPgno`.
  const roots = new Set<number>();
  const walkMaster = async (pgno: number, visited: Set<number>): Promise<void> => {
    if (pgno <= 0 || pgno > totalPages || visited.has(pgno)) return;
    visited.add(pgno);
    const buf = Buffer.allocUnsafe(pageSize);
    if (!(await readPage(handle, pageSize, pgno, buf))) return;
    const hdrOff = pgno === 1 ? 100 : 0;
    const pageType = buf[hdrOff] ?? 0;
    const cellCount = buf.readUInt16BE(hdrOff + 3);
    let dirty = false;

    if (pageType === 0x05) {
      const ptrStart = hdrOff + 12;
      const children: number[] = [];
      for (let i = 0; i < cellCount; i += 1) {
        const cellOff = buf.readUInt16BE(ptrStart + i * 2);
        let child = buf.readUInt32BE(cellOff);
        if (child === fromPgno) {
          buf.writeUInt32BE(toPgno, cellOff);
          child = toPgno;
          dirty = true;
        }
        children.push(child);
      }
      let rightChild = buf.readUInt32BE(hdrOff + 8);
      if (rightChild === fromPgno) {
        buf.writeUInt32BE(toPgno, hdrOff + 8);
        rightChild = toPgno;
        dirty = true;
      }
      children.push(rightChild);
      if (dirty) await writePage(handle, pageSize, pgno, buf);
      for (const child of children) {
        await walkMaster(child, visited);
      }
    } else if (pageType === 0x0d) {
      const ptrStart = hdrOff + 8;
      for (let i = 0; i < cellCount; i += 1) {
        const cellOff = buf.readUInt16BE(ptrStart + i * 2);
        const res = inspectMasterLeafCell(buf, cellOff, usableSize, fromPgno, toPgno);
        if (res.rootpage > 0) roots.add(res.rootpage);
        if (res.modified) dirty = true;
      }
      if (patchCellOverflowPointers(buf, pgno, usableSize, fromPgno, toPgno)) dirty = true;
      if (dirty) await writePage(handle, pageSize, pgno, buf);
    }
  };
  await walkMaster(1, new Set<number>());

  // Step 4: Walk interior B-tree pages from every root in `sqlite_master` (all leaves sit at uniform depth, so we
  // inspect only interior pages plus leaf pages present in `candidatePages`).
  const visitedBtree = new Set<number>();
  const walkBtree = async (rootPgno: number): Promise<void> => {
    const queue: number[] = [rootPgno];
    while (queue.length > 0) {
      const pgno = queue.shift() ?? 0;
      if (pgno <= 0 || pgno > totalPages || visitedBtree.has(pgno)) continue;
      visitedBtree.add(pgno);

      if (!(await readPage(handle, pageSize, pgno, pageBuf))) continue;
      const hdrOff = pgno === 1 ? 100 : 0;
      const pageType = pageBuf[hdrOff] ?? 0;
      if (pageType !== 0x02 && pageType !== 0x05 && pageType !== 0x0a && pageType !== 0x0d) continue;

      let dirty = false;
      if (pageType === 0x02 || pageType === 0x05) {
        const cellCount = pageBuf.readUInt16BE(hdrOff + 3);
        const ptrStart = hdrOff + 12;
        const children: number[] = [];
        for (let i = 0; i < cellCount; i += 1) {
          const cellOff = pageBuf.readUInt16BE(ptrStart + i * 2);
          let child = pageBuf.readUInt32BE(cellOff);
          if (child === fromPgno) {
            pageBuf.writeUInt32BE(toPgno, cellOff);
            child = toPgno;
            dirty = true;
          }
          children.push(child);
        }
        let rightChild = pageBuf.readUInt32BE(hdrOff + 8);
        if (rightChild === fromPgno) {
          pageBuf.writeUInt32BE(toPgno, hdrOff + 8);
          rightChild = toPgno;
          dirty = true;
        }
        children.push(rightChild);

        if (pageType === 0x02 && (candidatePages.has(pgno) || pgno === toPgno)) {
          if (patchCellOverflowPointers(pageBuf, pgno, usableSize, fromPgno, toPgno)) dirty = true;
        }
        if (dirty) await writePage(handle, pageSize, pgno, pageBuf);

        // Probe the first child to check whether the next level consists of interior nodes or leaf nodes.
        const firstChild = children[0];
        if (firstChild && firstChild > 0 && firstChild <= totalPages) {
          const probe = Buffer.allocUnsafe(pageSize);
          if (await readPage(handle, pageSize, firstChild, probe)) {
            const childType = probe[firstChild === 1 ? 100 : 0] ?? 0;
            const childrenAreInterior = childType === 0x02 || childType === 0x05;
            for (const child of children) {
              if (childrenAreInterior || candidatePages.has(child) || child === toPgno) {
                queue.push(child);
              }
            }
          }
        }
      } else if (candidatePages.has(pgno) || pgno === toPgno) {
        if (patchCellOverflowPointers(pageBuf, pgno, usableSize, fromPgno, toPgno)) {
          await writePage(handle, pageSize, pgno, pageBuf);
        }
      }
    }
  };

  for (const root of roots) {
    await walkBtree(root);
  }

  // Step 5: Patch any chained overflow page whose `nextOverflowPage` (offset 0..3) points to `fromPgno`.
  const ptrmapPages = new Set<number>();
  if (largestRootBtreePage > 0) {
    const entriesPerPtrmap = Math.floor(usableSize / 5);
    const span = entriesPerPtrmap + 1;
    for (let pm = 2; pm <= totalPages; pm += span) {
      ptrmapPages.add(pm);
    }
    // Relocate the ptrmap slot for `fromPgno` -> `toPgno` and update parent references inside ptrmap pages.
    const ptrmapOf = (pg: number) => {
      if (pg <= 2) return null;
      const group = Math.floor((pg - 2) / span);
      const pmPgno = group * span + 2;
      const idx = pg - pmPgno - 1;
      return idx >= 0 && idx < entriesPerPtrmap ? { pmPgno, offset: idx * 5 } : null;
    };
    const fromSlot = ptrmapOf(fromPgno);
    const toSlot = ptrmapOf(toPgno);
    if (fromSlot && toSlot) {
      const fromPm = Buffer.allocUnsafe(pageSize);
      if (await readPage(handle, pageSize, fromSlot.pmPgno, fromPm)) {
        const entry = Buffer.from(fromPm.subarray(fromSlot.offset, fromSlot.offset + 5));
        fromPm.fill(0, fromSlot.offset, fromSlot.offset + 5);
        await writePage(handle, pageSize, fromSlot.pmPgno, fromPm);
        const toPm = Buffer.allocUnsafe(pageSize);
        if (await readPage(handle, pageSize, toSlot.pmPgno, toPm)) {
          entry.copy(toPm, toSlot.offset);
          await writePage(handle, pageSize, toSlot.pmPgno, toPm);
        }
      }
    }
    for (const pm of ptrmapPages) {
      if (!(await readPage(handle, pageSize, pm, pageBuf))) continue;
      let dirty = false;
      for (let i = 0; i < entriesPerPtrmap; i += 1) {
        const off = i * 5;
        if (pageBuf[off] !== 0 && pageBuf.readUInt32BE(off + 1) === fromPgno) {
          pageBuf.writeUInt32BE(toPgno, off + 1);
          dirty = true;
        }
      }
      if (dirty) await writePage(handle, pageSize, pm, pageBuf);
    }
  }

  for (const ovfPgno of overflowCandidates) {
    const actualPgno = ovfPgno === fromPgno ? toPgno : ovfPgno;
    if (actualPgno <= 1 || actualPgno > totalPages) continue;
    if (actualPgno === fromPgno || freelistPages.has(actualPgno) || ptrmapPages.has(actualPgno)) continue;
    if (!(await readPage(handle, pageSize, actualPgno, pageBuf))) continue;
    if (pageBuf.readUInt32BE(0) === fromPgno) {
      pageBuf.writeUInt32BE(toPgno, 0);
      await writePage(handle, pageSize, actualPgno, pageBuf);
    }
  }

  return true;
}
