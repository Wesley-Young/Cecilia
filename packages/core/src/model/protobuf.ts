export type ProtoWireType = 0 | 1 | 2 | 5;

export type ProtoField =
  | {
      readonly fieldNumber: number;
      readonly wireType: 0;
      readonly value: bigint;
    }
  | {
      readonly fieldNumber: number;
      readonly wireType: 1;
      readonly bytes: Uint8Array;
    }
  | {
      readonly fieldNumber: number;
      readonly wireType: 2;
      readonly bytes: Uint8Array;
    }
  | {
      readonly fieldNumber: number;
      readonly wireType: 5;
      readonly bytes: Uint8Array;
    };

export interface RawSsoMessageEnvelope {
  readonly retcode: number;
  readonly errorMsg: string;
  readonly messages: Uint8Array[];
}

const maxFieldNumber = 0x1fff_ffff;
const utf8Encoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function encodeVarint(value: bigint | number): Uint8Array {
  let remaining = BigInt.asUintN(64, typeof value === 'bigint' ? value : BigInt(Math.trunc(value)));
  const bytes: number[] = [];
  while (remaining >= 0x80n) {
    bytes.push(Number((remaining & 0x7fn) | 0x80n));
    remaining >>= 7n;
  }
  bytes.push(Number(remaining));
  return Uint8Array.from(bytes);
}

export function encodeTag(fieldNumber: number, wireType: ProtoWireType): Uint8Array {
  return encodeVarint((BigInt(fieldNumber) << 3n) | BigInt(wireType));
}

export function encodeVarintField(fieldNumber: number, value: bigint | number): Uint8Array {
  return concatBytes([encodeTag(fieldNumber, 0), encodeVarint(value)]);
}

export function encodeBytesField(fieldNumber: number, bytes: Uint8Array): Uint8Array {
  return concatBytes([encodeTag(fieldNumber, 2), encodeVarint(bytes.byteLength), bytes]);
}

export function encodeStringField(fieldNumber: number, value: string): Uint8Array {
  return encodeBytesField(fieldNumber, utf8Encoder.encode(value));
}

/** Encodes `trpc.msg.register_proxy.RegisterProxy.SsoGetC2cMsg` request (`SsoGetC2cMsgReq`). */
export function encodeSsoGetC2cMsgReq(peerUid: string, startSequence: number, endSequence: number): Uint8Array {
  return concatBytes([
    encodeStringField(2, peerUid),
    encodeVarintField(3, startSequence),
    encodeVarintField(4, endSequence),
  ]);
}

/** Encodes `trpc.msg.register_proxy.RegisterProxy.SsoGetGroupMsg` request (`SsoGetGroupMsgReq`). */
export function encodeSsoGetGroupMsgReq(
  groupUin: number,
  startSequence: number,
  endSequence: number,
  filter = 1,
): Uint8Array {
  const groupInfo = concatBytes([
    encodeVarintField(1, groupUin),
    encodeVarintField(2, startSequence),
    encodeVarintField(3, endSequence),
  ]);
  return concatBytes([encodeBytesField(1, groupInfo), encodeVarintField(2, filter)]);
}

function readVarint(data: Uint8Array, start: number): { value: bigint; nextOffset: number } | null {
  let result = 0n;
  let shift = 0n;
  let offset = start;
  for (let count = 0; count < 10; count += 1) {
    const byte = data[offset];
    if (byte === undefined) return null;
    offset += 1;
    if (count === 9 && byte > 1) return null;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: offset };
    }
    shift += 7n;
  }
  return null;
}

/**
 * Losslessly decodes protobuf wire fields in their exact wire order.
 * Returns `null` if the buffer is not a valid protobuf message.
 */
export function decodeProtoFields(data: Uint8Array): ProtoField[] | null {
  const fields: ProtoField[] = [];
  let offset = 0;

  while (offset < data.byteLength) {
    const tag = readVarint(data, offset);
    if (!tag) return null;
    offset = tag.nextOffset;

    const wireType = Number(tag.value & 7n);
    const fieldNumberBig = tag.value >> 3n;
    if (fieldNumberBig < 1n || fieldNumberBig > BigInt(maxFieldNumber)) return null;
    const fieldNumber = Number(fieldNumberBig);

    if (wireType === 0) {
      const val = readVarint(data, offset);
      if (!val) return null;
      offset = val.nextOffset;
      fields.push({ fieldNumber, wireType: 0, value: val.value });
      continue;
    }

    if (wireType === 1) {
      if (offset + 8 > data.byteLength) return null;
      fields.push({ fieldNumber, wireType: 1, bytes: data.subarray(offset, offset + 8) });
      offset += 8;
      continue;
    }

    if (wireType === 2) {
      const len = readVarint(data, offset);
      if (!len || len.value > BigInt(data.byteLength - len.nextOffset)) return null;
      const length = Number(len.value);
      offset = len.nextOffset;
      fields.push({ fieldNumber, wireType: 2, bytes: data.subarray(offset, offset + length) });
      offset += length;
      continue;
    }

    if (wireType === 5) {
      if (offset + 4 > data.byteLength) return null;
      fields.push({ fieldNumber, wireType: 5, bytes: data.subarray(offset, offset + 4) });
      offset += 4;
      continue;
    }

    return null;
  }

  return fields;
}

/** Strict UTF-8 decoder allowing control characters (used for explicit user text view). */
export function tryDecodeUtf8(bytes: Uint8Array): string | null {
  try {
    return strictUtf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

export function firstVarint(fields: readonly ProtoField[], fieldNumber: number): bigint | undefined {
  for (const field of fields) {
    if (field.fieldNumber === fieldNumber && field.wireType === 0) return field.value;
  }
  return undefined;
}

export function firstBytes(fields: readonly ProtoField[], fieldNumber: number): Uint8Array | undefined {
  for (const field of fields) {
    if (field.fieldNumber === fieldNumber && field.wireType === 2) return field.bytes;
  }
  return undefined;
}

export function firstString(fields: readonly ProtoField[], fieldNumber: number): string | undefined {
  const bytes = firstBytes(fields, fieldNumber);
  if (!bytes) return undefined;
  return tryDecodeUtf8(bytes) ?? undefined;
}

export function allBytes(fields: readonly ProtoField[], fieldNumber: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const field of fields) {
    if (field.fieldNumber === fieldNumber && field.wireType === 2) {
      out.push(field.bytes);
    }
  }
  return out;
}

function toSignedInt32(value: bigint): number {
  return Number(BigInt.asIntN(32, value));
}

/** Extracts raw `CommonMessage` byte slices from `SsoGetC2cMsgResp` without discarding unknown fields. */
export function extractC2cRawMessages(respBytes: Uint8Array): RawSsoMessageEnvelope {
  const fields = decodeProtoFields(respBytes);
  if (!fields) {
    return { retcode: -1, errorMsg: '无法解析 SsoGetC2cMsgResp', messages: [] };
  }
  const retcode = toSignedInt32(firstVarint(fields, 1) ?? 0n);
  const errorMsg = firstString(fields, 2) ?? '';
  const messages = allBytes(fields, 7).map((slice) => slice.slice());
  return { retcode, errorMsg, messages };
}

/** Extracts raw `CommonMessage` byte slices from `SsoGetGroupMsgResp` without discarding unknown fields. */
export function extractGroupRawMessages(respBytes: Uint8Array): RawSsoMessageEnvelope {
  const fields = decodeProtoFields(respBytes);
  if (!fields) {
    return { retcode: -1, errorMsg: '无法解析 SsoGetGroupMsgResp', messages: [] };
  }
  const outerRetcode = toSignedInt32(firstVarint(fields, 1) ?? 0n);
  const outerErrorMsg = firstString(fields, 2) ?? '';
  if (outerRetcode !== 0) {
    return { retcode: outerRetcode, errorMsg: outerErrorMsg, messages: [] };
  }
  const bodyBytes = firstBytes(fields, 3);
  if (!bodyBytes) {
    return { retcode: 0, errorMsg: '', messages: [] };
  }
  const bodyFields = decodeProtoFields(bodyBytes);
  if (!bodyFields) {
    return { retcode: -1, errorMsg: '无法解析 SsoGetGroupMsgResp.Body', messages: [] };
  }
  const innerRetcode = toSignedInt32(firstVarint(bodyFields, 1) ?? 0n);
  const innerErrorMsg = firstString(bodyFields, 2) ?? '';
  const messages = allBytes(bodyFields, 6).map((slice) => slice.slice());
  return { retcode: innerRetcode, errorMsg: innerErrorMsg, messages };
}

/** Picks the raw `CommonMessage` slice matching `seq` (falling back to the first returned slice). */
export function selectRawMessageBySeq(
  messages: readonly Uint8Array[],
  scene: 'friend' | 'group',
  seq: number,
): Uint8Array | null {
  const first = messages[0];
  if (!first) return null;
  if (messages.length === 1) return first;
  const target = BigInt(seq);
  for (const slice of messages) {
    const root = decodeProtoFields(slice);
    const contentHeadBytes = root ? firstBytes(root, 2) : undefined;
    const contentHead = contentHeadBytes ? decodeProtoFields(contentHeadBytes) : null;
    if (!contentHead) continue;
    const primarySeq = scene === 'friend' ? firstVarint(contentHead, 11) : firstVarint(contentHead, 5);
    if (primarySeq === target) return slice;
  }
  return first;
}
