import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';

import { createCipheriv, createDecipheriv, type Decipheriv, randomBytes } from 'node:crypto';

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

/**
 * Creates a streaming RFC 8439 ChaCha20 decryptor initialized at block counter `1`
 * (matching `EVP_chacha20_poly1305` `EVP_CipherUpdate`, where block `0` is reserved for Poly1305 key derivation).
 */
export function createChaCha20Counter1Decryptor(key: Uint8Array, nonce12: Uint8Array): Decipheriv {
  const iv16 = Buffer.allocUnsafe(16);
  iv16.writeUInt32LE(1, 0);
  iv16.set(nonce12, 4);
  return createDecipheriv('chacha20', key, iv16);
}
