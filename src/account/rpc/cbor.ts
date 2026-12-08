// Minimal RFC 8949 CBOR codec for Cecilia's HTTP/2 RPC wire format.
// Preserves JSON primitives/objects/arrays plus `undefined` and raw `Uint8Array` without base64 overhead or external
// dependencies.

const maxDecodeDepth = 64;
const maxContainerItems = 1_000_000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

class CborEncoder {
  private readonly chunks: Uint8Array[] = [];
  private current = new Uint8Array(256);
  private offset = 0;

  encode(value: unknown): Uint8Array {
    this.writeValue(value, 0);
    if (this.chunks.length === 0) return this.current.slice(0, this.offset);
    if (this.offset > 0) this.chunks.push(this.current.subarray(0, this.offset));
    let total = 0;
    for (const chunk of this.chunks) total += chunk.byteLength;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, pos);
      pos += chunk.byteLength;
    }
    return out;
  }

  private ensure(needed: number) {
    if (this.offset + needed <= this.current.byteLength) return;
    if (this.offset > 0) this.chunks.push(this.current.subarray(0, this.offset));
    this.current = new Uint8Array(Math.max(256, needed * 2));
    this.offset = 0;
  }

  private pushByte(byte: number) {
    this.ensure(1);
    this.current[this.offset++] = byte;
  }

  private pushBytes(bytes: Uint8Array) {
    if (bytes.byteLength === 0) return;
    // Avoid copying large binary blobs (e.g. 512 KB upload chunks or images) into the scratch buffer.
    if (bytes.byteLength >= 4096) {
      if (this.offset > 0) {
        this.chunks.push(this.current.subarray(0, this.offset));
        this.current = new Uint8Array(256);
        this.offset = 0;
      }
      this.chunks.push(bytes);
      return;
    }
    this.ensure(bytes.byteLength);
    this.current.set(bytes, this.offset);
    this.offset += bytes.byteLength;
  }

  private writeTypeAndLength(majorType: number, length: number) {
    const prefix = majorType << 5;
    if (length < 24) {
      this.pushByte(prefix | length);
    } else if (length <= 0xff) {
      this.ensure(2);
      this.current[this.offset++] = prefix | 24;
      this.current[this.offset++] = length;
    } else if (length <= 0xffff) {
      this.ensure(3);
      this.current[this.offset++] = prefix | 25;
      this.current[this.offset++] = (length >>> 8) & 0xff;
      this.current[this.offset++] = length & 0xff;
    } else if (length <= 0xffff_ffff) {
      this.ensure(5);
      this.current[this.offset++] = prefix | 26;
      this.current[this.offset++] = (length >>> 24) & 0xff;
      this.current[this.offset++] = (length >>> 16) & 0xff;
      this.current[this.offset++] = (length >>> 8) & 0xff;
      this.current[this.offset++] = length & 0xff;
    } else {
      this.ensure(9);
      this.current[this.offset++] = prefix | 27;
      const view = new DataView(this.current.buffer, this.current.byteOffset + this.offset, 8);
      view.setBigUint64(0, BigInt(length), false);
      this.offset += 8;
    }
  }

  private writeFloat64(value: number) {
    this.ensure(9);
    this.current[this.offset++] = 0xfb;
    const view = new DataView(this.current.buffer, this.current.byteOffset + this.offset, 8);
    view.setFloat64(0, value, false);
    this.offset += 8;
  }

  private writeValue(value: unknown, depth: number) {
    if (depth > maxDecodeDepth) throw new RangeError('CBOR encode depth exceeded');
    if (value === undefined) {
      this.pushByte(0xf7);
      return;
    }
    if (value === null) {
      this.pushByte(0xf6);
      return;
    }
    switch (typeof value) {
      case 'boolean':
        this.pushByte(value ? 0xf5 : 0xf4);
        return;
      case 'number':
        if (Number.isInteger(value) && !Object.is(value, -0)) {
          if (value >= 0 && value <= Number.MAX_SAFE_INTEGER) {
            this.writeTypeAndLength(0, value);
            return;
          }
          if (value < 0 && value >= -Number.MAX_SAFE_INTEGER) {
            this.writeTypeAndLength(1, -1 - value);
            return;
          }
        }
        this.writeFloat64(value);
        return;
      case 'string': {
        const bytes = textEncoder.encode(value);
        this.writeTypeAndLength(3, bytes.byteLength);
        this.pushBytes(bytes);
        return;
      }
      case 'object': {
        if (value instanceof Uint8Array) {
          this.writeTypeAndLength(2, value.byteLength);
          this.pushBytes(value);
          return;
        }
        if (Array.isArray(value)) {
          this.writeTypeAndLength(4, value.length);
          for (let i = 0; i < value.length; i++) {
            this.writeValue(value[i], depth + 1);
          }
          return;
        }
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record);
        this.writeTypeAndLength(5, keys.length);
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i] as string;
          const keyBytes = textEncoder.encode(key);
          this.writeTypeAndLength(3, keyBytes.byteLength);
          this.pushBytes(keyBytes);
          this.writeValue(record[key], depth + 1);
        }
        return;
      }
      default:
        throw new TypeError(`Unsupported CBOR value type: ${typeof value}`);
    }
  }
}

function decodeFloat16(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1;
  const exp = (bits >>> 10) & 0x1f;
  const mant = bits & 0x03ff;
  if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
  if (exp === 31) return mant === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * 2 ** (exp - 15) * (1 + mant / 1024);
}

class CborDecoder {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  decode(): unknown {
    const value = this.readValue(0);
    if (this.offset !== this.bytes.byteLength) {
      throw new RangeError('Unexpected trailing bytes in CBOR payload');
    }
    return value;
  }

  private readByte(): number {
    if (this.offset >= this.bytes.byteLength) throw new RangeError('Unexpected end of CBOR payload');
    return this.bytes[this.offset++] as number;
  }

  private readLength(ai: number): number {
    if (ai < 24) return ai;
    if (ai === 24) return this.readByte();
    if (ai === 25) {
      if (this.offset + 2 > this.bytes.byteLength) throw new RangeError('Unexpected end of CBOR payload');
      const value = this.view.getUint16(this.offset, false);
      this.offset += 2;
      return value;
    }
    if (ai === 26) {
      if (this.offset + 4 > this.bytes.byteLength) throw new RangeError('Unexpected end of CBOR payload');
      const value = this.view.getUint32(this.offset, false);
      this.offset += 4;
      return value;
    }
    if (ai === 27) {
      if (this.offset + 8 > this.bytes.byteLength) throw new RangeError('Unexpected end of CBOR payload');
      const big = this.view.getBigUint64(this.offset, false);
      this.offset += 8;
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('CBOR integer exceeds MAX_SAFE_INTEGER');
      return Number(big);
    }
    throw new RangeError(`Unsupported CBOR additional info: ${ai}`);
  }

  private readSlice(length: number): Uint8Array {
    if (length < 0 || this.offset + length > this.bytes.byteLength) {
      throw new RangeError('Unexpected end of CBOR payload');
    }
    const start = this.offset;
    this.offset += length;
    return this.bytes.subarray(start, start + length);
  }

  private readValue(depth: number): unknown {
    if (depth > maxDecodeDepth) throw new RangeError('CBOR decode depth exceeded');
    const head = this.readByte();
    const majorType = head >>> 5;
    const ai = head & 0x1f;

    switch (majorType) {
      case 0:
        return this.readLength(ai);
      case 1:
        return -1 - this.readLength(ai);
      case 2: {
        const length = this.readLength(ai);
        const slice = this.readSlice(length);
        // Copy into a detached plain Uint8Array so consumers do not pin the full transport buffer.
        const out = new Uint8Array(length);
        out.set(slice);
        return out;
      }
      case 3: {
        const length = this.readLength(ai);
        return textDecoder.decode(this.readSlice(length));
      }
      case 4: {
        const length = this.readLength(ai);
        if (length > maxContainerItems) throw new RangeError('CBOR array too large');
        const out = new Array<unknown>(length);
        for (let i = 0; i < length; i++) {
          out[i] = this.readValue(depth + 1);
        }
        return out;
      }
      case 5: {
        const length = this.readLength(ai);
        if (length > maxContainerItems) throw new RangeError('CBOR map too large');
        const out: Record<string, unknown> = {};
        for (let i = 0; i < length; i++) {
          const key = this.readValue(depth + 1);
          if (typeof key !== 'string') throw new TypeError('CBOR map keys must be strings');
          const value = this.readValue(depth + 1);
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          out[key] = value;
        }
        return out;
      }
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai === 23) return undefined;
        if (ai === 25) {
          if (this.offset + 2 > this.bytes.byteLength) throw new RangeError('Unexpected end of CBOR payload');
          const bits = this.view.getUint16(this.offset, false);
          this.offset += 2;
          return decodeFloat16(bits);
        }
        if (ai === 26) {
          if (this.offset + 4 > this.bytes.byteLength) throw new RangeError('Unexpected end of CBOR payload');
          const value = this.view.getFloat32(this.offset, false);
          this.offset += 4;
          return value;
        }
        if (ai === 27) {
          if (this.offset + 8 > this.bytes.byteLength) throw new RangeError('Unexpected end of CBOR payload');
          const value = this.view.getFloat64(this.offset, false);
          this.offset += 8;
          return value;
        }
        throw new RangeError(`Unsupported CBOR simple value: ${ai}`);
      }
      default:
        throw new RangeError(`Unsupported CBOR major type: ${majorType}`);
    }
  }
}

export function encodeCbor(value: unknown): Uint8Array {
  return new CborEncoder().encode(value);
}

export function decodeCbor(bytes: Uint8Array): unknown {
  return new CborDecoder(bytes).decode();
}
