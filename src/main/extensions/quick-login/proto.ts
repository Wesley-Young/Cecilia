import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';

import { createCipheriv, randomBytes } from 'node:crypto';

/** Encodes a 64-bit unsigned integer as Protobuf base-128 varint. */
function encodeVarint(value: number | bigint): Buffer {
  let n = BigInt(value) & 0xffffffffffffffffn;
  const bytes: number[] = [];
  for (;;) {
    const low = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) {
      bytes.push(low | 0x80);
    } else {
      bytes.push(low);
      break;
    }
  }
  return Buffer.from(bytes);
}

function pbVarint(fieldNum: number, value: number | bigint): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function pbSint32(fieldNum: number, value: number): Buffer {
  const zigzag = ((value << 1) ^ (value >> 31)) >>> 0;
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(zigzag)]);
}

function pbBytes(fieldNum: number, data: Uint8Array): Buffer {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.byteLength), buf]);
}

function uint32BE(value: number): Buffer {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32BE(value, 0);
  return buf;
}

/**
 * Encodes `PVAList` (`webservice_session.cc` `EncodePVAList`) carrying the signed-in account's `clientKey`
 * and the per-connection ChaCha20 downlink cipher parameters.
 */
export function encodePvaList(
  credentials: Pick<QuickLoginCredentials, 'uin' | 'nickname' | 'clientKey' | 'keyIndex'>,
  chachaKey: Uint8Array,
  chachaNonce: Uint8Array,
  localKey: Uint8Array = randomBytes(16),
): Buffer {
  const item = Buffer.concat([
    pbVarint(1, credentials.uin),
    pbSint32(2, 0), // face_index
    pbSint32(3, 0), // gender
    pbBytes(4, Buffer.from(credentials.nickname || String(credentials.uin), 'utf8')),
    pbVarint(5, 0), // client_type
    pbVarint(6, 0), // uin_flag
    pbVarint(7, credentials.uin), // account
    pbBytes(8, Buffer.from(credentials.clientKey, 'ascii')),
  ]);

  const downlinkCipher = Buffer.concat([
    pbVarint(1, 1), // ChaCha20-Poly1305 stream mode
    pbBytes(2, chachaKey),
    pbBytes(3, chachaNonce),
  ]);

  return Buffer.concat([
    pbBytes(1, item),
    pbSint32(2, credentials.keyIndex),
    pbBytes(3, localKey),
    pbBytes(4, downlinkCipher),
  ]);
}

/**
 * Wraps the encrypted `PVAList` and `OidbSvcTrpcTcp.0x773_0` ticket into the wire preamble prepended before
 * the browser's raw TLS ClientHello when forwarding to `sso.ptlogin2.qq.com:443`.
 */
export function buildPreamble(
  credentials: QuickLoginCredentials,
  chachaKey: Uint8Array,
  chachaNonce: Uint8Array,
  iv: Uint8Array = randomBytes(16),
): Buffer {
  const pvaList = encodePvaList(credentials, chachaKey, chachaNonce);
  const cipher = createCipheriv('aes-128-cbc', credentials.aesKey, iv);
  const ciphertext = Buffer.concat([cipher.update(pvaList), cipher.final()]);
  const ticket = Buffer.isBuffer(credentials.cipherTicket)
    ? credentials.cipherTicket
    : Buffer.from(
        credentials.cipherTicket.buffer,
        credentials.cipherTicket.byteOffset,
        credentials.cipherTicket.byteLength,
      );
  const ivBuf = Buffer.isBuffer(iv) ? iv : Buffer.from(iv.buffer, iv.byteOffset, iv.byteLength);

  return Buffer.concat([
    uint32BE(ticket.byteLength),
    ticket,
    uint32BE(ivBuf.byteLength + ciphertext.byteLength),
    ivBuf,
    ciphertext,
  ]);
}

export interface StreamDecryptor {
  update(chunk: Uint8Array): Buffer;
}

const chachaConstants = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);

function rotl32(v: number, n: number): number {
  return (v << n) | (v >>> (32 - n));
}

function quarterRound(x: Uint32Array, a: number, b: number, c: number, d: number) {
  let xa = x[a] ?? 0;
  let xb = x[b] ?? 0;
  let xc = x[c] ?? 0;
  let xd = x[d] ?? 0;
  xa = (xa + xb) >>> 0;
  xd = rotl32(xd ^ xa, 16);
  xc = (xc + xd) >>> 0;
  xb = rotl32(xb ^ xc, 12);
  xa = (xa + xb) >>> 0;
  xd = rotl32(xd ^ xa, 8);
  xc = (xc + xd) >>> 0;
  xb = rotl32(xb ^ xc, 7);
  x[a] = xa;
  x[b] = xb;
  x[c] = xc;
  x[d] = xd;
}

/**
 * Pure-JS RFC 8439 ChaCha20 stream cipher starting at block counter `1` (matching `EVP_chacha20_poly1305`
 * `EVP_CipherUpdate`, where block `0` is reserved for Poly1305 key derivation). Implemented directly rather than
 * via `node:crypto` `'chacha20'` because Electron links BoringSSL, which does not expose raw `'chacha20'` to
 * `createDecipheriv`.
 */
class ChaCha20Stream implements StreamDecryptor {
  private readonly state = new Uint32Array(16);
  private readonly working = new Uint32Array(16);
  private readonly keystream = Buffer.allocUnsafe(64);
  private offset = 64;

  constructor(key: Uint8Array, nonce12: Uint8Array, initialCounter = 1) {
    if (key.byteLength !== 32) throw new RangeError('ChaCha20 key must be 32 bytes');
    if (nonce12.byteLength !== 12) throw new RangeError('ChaCha20 nonce must be 12 bytes');
    const keyView = new DataView(key.buffer, key.byteOffset, 32);
    const nonceView = new DataView(nonce12.buffer, nonce12.byteOffset, 12);
    this.state.set(chachaConstants, 0);
    for (let i = 0; i < 8; i++) this.state[4 + i] = keyView.getUint32(i * 4, true);
    this.state[12] = initialCounter >>> 0;
    for (let i = 0; i < 3; i++) this.state[13 + i] = nonceView.getUint32(i * 4, true);
  }

  private refillBlock() {
    this.working.set(this.state);
    for (let i = 0; i < 10; i++) {
      quarterRound(this.working, 0, 4, 8, 12);
      quarterRound(this.working, 1, 5, 9, 13);
      quarterRound(this.working, 2, 6, 10, 14);
      quarterRound(this.working, 3, 7, 11, 15);
      quarterRound(this.working, 0, 5, 10, 15);
      quarterRound(this.working, 1, 6, 11, 12);
      quarterRound(this.working, 2, 7, 8, 13);
      quarterRound(this.working, 3, 4, 9, 14);
    }
    for (let i = 0; i < 16; i++) {
      this.keystream.writeUInt32LE(((this.working[i] ?? 0) + (this.state[i] ?? 0)) >>> 0, i * 4);
    }
    this.state[12] = ((this.state[12] ?? 0) + 1) >>> 0;
    this.offset = 0;
  }

  update(chunk: Uint8Array): Buffer {
    const out = Buffer.allocUnsafe(chunk.byteLength);
    for (let i = 0; i < chunk.byteLength; i++) {
      if (this.offset === 64) this.refillBlock();
      out[i] = (chunk[i] ?? 0) ^ (this.keystream[this.offset++] ?? 0);
    }
    return out;
  }
}

/**
 * Creates a streaming RFC 8439 ChaCha20 decryptor initialized at block counter `1`
 * (matching `EVP_chacha20_poly1305` `EVP_CipherUpdate`, where block `0` is reserved for Poly1305 key derivation).
 */
export function createChaCha20Counter1Decryptor(key: Uint8Array, nonce12: Uint8Array): StreamDecryptor {
  return new ChaCha20Stream(key, nonce12, 1);
}
