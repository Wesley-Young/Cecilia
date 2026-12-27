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

export interface MessagePbMeta {
  readonly scene: 'friend' | 'group' | 'unknown';
  readonly fromUin?: string;
  readonly fromUid?: string;
  readonly fromAppId?: number;
  readonly fromInstId?: number;
  readonly toUin?: string;
  readonly toUid?: string;
  readonly groupCode?: string;
  readonly groupName?: string;
  readonly groupCard?: string;
  readonly groupLevel?: number;
  readonly groupType?: number;
  readonly c2cType?: number;
  readonly serviceType?: number;
  readonly msgType?: number;
  readonly subType?: number;
  readonly c2cCommand?: number;
  readonly sequence?: string;
  readonly clientSequence?: string;
  readonly msgUid?: string;
  readonly random?: number;
  readonly time?: number;
  readonly pkgNum?: number;
  readonly pkgIndex?: number;
  readonly divSeq?: number;
  readonly hasRichText: boolean;
  readonly elemCount: number;
  readonly msgContentLength: number;
  readonly msgEncryptContentLength: number;
  readonly byteLength: number;
}

export interface MessagePbElemItem {
  readonly index: number;
  readonly fieldNumbers: readonly number[];
  readonly rawBytes: Uint8Array;
  readonly fields: readonly ProtoField[];
}

export interface InspectedMessagePb {
  readonly rawBytes: Uint8Array;
  readonly rootFields: readonly ProtoField[];
  readonly meta: MessagePbMeta;
  readonly elems: readonly MessagePbElemItem[];
}

export type ProtoBytesDisplayMode = 'message' | 'utf8' | 'hex';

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

/** Strictly decodes valid UTF-8 bytes when they contain no control characters other than tab/newline/CR. */
export function tryDecodePrintableUtf8(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) return '';
  let decoded: string;
  try {
    decoded = strictUtf8Decoder.decode(bytes);
  } catch {
    return null;
  }
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || code === 0x7f || code === 0xfffd) return null;
  }
  return decoded;
}

/** Strict UTF-8 decoder allowing control characters (used for explicit user text view). */
export function tryDecodeUtf8(bytes: Uint8Array): string | null {
  try {
    return strictUtf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

/** Chooses the most informative default representation for a wire-type 2 (`bytes`) field. */
export function detectBytesDisplayMode(bytes: Uint8Array): {
  defaultMode: ProtoBytesDisplayMode;
  nestedFields: ProtoField[] | null;
  utf8Text: string | null;
} {
  if (bytes.byteLength === 0) {
    return { defaultMode: 'hex', nestedFields: null, utf8Text: '' };
  }

  const nestedFields = decodeProtoFields(bytes);
  const printableUtf8 = tryDecodePrintableUtf8(bytes);
  const utf8Text = printableUtf8 ?? tryDecodeUtf8(bytes);

  if (printableUtf8 !== null) {
    if (!nestedFields || nestedFields.length === 0) {
      return { defaultMode: 'utf8', nestedFields: null, utf8Text: printableUtf8 };
    }
    // Printable ASCII rarely starts with protobuf field tags 1..3 (bytes 0x08..0x1d are C0 control chars),
    // so when all decoded field numbers are >= 4 the payload is almost always plain text.
    const hasLowFieldNumber = nestedFields.some((field) => field.fieldNumber <= 3);
    if (!hasLowFieldNumber) {
      return { defaultMode: 'utf8', nestedFields, utf8Text: printableUtf8 };
    }
  }

  if (nestedFields && nestedFields.length > 0) {
    return { defaultMode: 'message', nestedFields, utf8Text };
  }

  if (printableUtf8 !== null) {
    return { defaultMode: 'utf8', nestedFields: null, utf8Text: printableUtf8 };
  }

  return { defaultMode: 'hex', nestedFields: null, utf8Text };
}

function firstVarint(fields: readonly ProtoField[], fieldNumber: number): bigint | undefined {
  for (const field of fields) {
    if (field.fieldNumber === fieldNumber && field.wireType === 0) return field.value;
  }
  return undefined;
}

function firstBytes(fields: readonly ProtoField[], fieldNumber: number): Uint8Array | undefined {
  for (const field of fields) {
    if (field.fieldNumber === fieldNumber && field.wireType === 2) return field.bytes;
  }
  return undefined;
}

function firstString(fields: readonly ProtoField[], fieldNumber: number): string | undefined {
  const bytes = firstBytes(fields, fieldNumber);
  if (!bytes) return undefined;
  return tryDecodeUtf8(bytes) ?? undefined;
}

function allBytes(fields: readonly ProtoField[], fieldNumber: number): Uint8Array[] {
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

function toNumberIfSafe(value: bigint | undefined): number | undefined {
  if (value === undefined) return undefined;
  const signed = BigInt.asIntN(64, value);
  if (signed < BigInt(Number.MIN_SAFE_INTEGER) || signed > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(signed);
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

/** Parses `CommonMessage` raw bytes into structured metadata, ordered `Elem` items, and the lossless root wire tree. */
export function inspectMessageProtobuf(rawBytes: Uint8Array): InspectedMessagePb {
  const rootFields = decodeProtoFields(rawBytes) ?? [];

  const routingBytes = firstBytes(rootFields, 1);
  const routingFields = routingBytes ? (decodeProtoFields(routingBytes) ?? []) : [];
  const c2cBytes = firstBytes(routingFields, 7);
  const c2cFields = c2cBytes ? (decodeProtoFields(c2cBytes) ?? []) : [];
  const groupBytes = firstBytes(routingFields, 8);
  const groupFields = groupBytes ? (decodeProtoFields(groupBytes) ?? []) : [];

  const contentBytes = firstBytes(rootFields, 2);
  const contentFields = contentBytes ? (decodeProtoFields(contentBytes) ?? []) : [];

  const bodyBytes = firstBytes(rootFields, 3);
  const bodyFields = bodyBytes ? (decodeProtoFields(bodyBytes) ?? []) : [];
  const richTextBytes = firstBytes(bodyFields, 1);
  const richTextFields = richTextBytes ? (decodeProtoFields(richTextBytes) ?? []) : [];
  const msgContentBytes = firstBytes(bodyFields, 2);
  const msgEncryptContentBytes = firstBytes(bodyFields, 3);

  const rawElemSlices = allBytes(richTextFields, 2);
  const elems: MessagePbElemItem[] = rawElemSlices.map((slice, index) => {
    const fields = decodeProtoFields(slice) ?? [];
    const seen = new Set<number>();
    const fieldNumbers: number[] = [];
    for (const field of fields) {
      if (!seen.has(field.fieldNumber)) {
        seen.add(field.fieldNumber);
        fieldNumbers.push(field.fieldNumber);
      }
    }
    return {
      index,
      fieldNumbers,
      rawBytes: slice,
      fields,
    };
  });

  const msgType = toNumberIfSafe(firstVarint(contentFields, 1));
  const groupCode = firstVarint(groupFields, 1);
  const scene: MessagePbMeta['scene'] =
    groupCode !== undefined && groupCode > 0n
      ? 'group'
      : msgType === 82
        ? 'group'
        : msgType === 166 || msgType === 208 || msgType === 529 || c2cBytes !== undefined
          ? 'friend'
          : 'unknown';

  const fromUin = firstVarint(routingFields, 1);
  const toUin = firstVarint(routingFields, 5);
  const sequence = firstVarint(contentFields, 5);
  const clientSequence = firstVarint(contentFields, 11);
  const msgUid = firstVarint(contentFields, 12);
  const random = firstVarint(contentFields, 4);

  const meta: MessagePbMeta = {
    scene,
    ...(fromUin !== undefined && fromUin > 0n ? { fromUin: fromUin.toString() } : {}),
    ...(firstString(routingFields, 2) ? { fromUid: firstString(routingFields, 2) } : {}),
    ...(toNumberIfSafe(firstVarint(routingFields, 3)) !== undefined
      ? { fromAppId: toNumberIfSafe(firstVarint(routingFields, 3)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(routingFields, 4)) !== undefined
      ? { fromInstId: toNumberIfSafe(firstVarint(routingFields, 4)) }
      : {}),
    ...(toUin !== undefined && toUin > 0n ? { toUin: toUin.toString() } : {}),
    ...(firstString(routingFields, 6) ? { toUid: firstString(routingFields, 6) } : {}),
    ...(groupCode !== undefined && groupCode > 0n ? { groupCode: groupCode.toString() } : {}),
    ...(firstString(groupFields, 7) ? { groupName: firstString(groupFields, 7) } : {}),
    ...(firstString(groupFields, 4) ? { groupCard: firstString(groupFields, 4) } : {}),
    ...(toNumberIfSafe(firstVarint(groupFields, 6)) !== undefined
      ? { groupLevel: toNumberIfSafe(firstVarint(groupFields, 6)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(groupFields, 2)) !== undefined
      ? { groupType: toNumberIfSafe(firstVarint(groupFields, 2)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(c2cFields, 1)) !== undefined
      ? { c2cType: toNumberIfSafe(firstVarint(c2cFields, 1)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(c2cFields, 2)) !== undefined
      ? { serviceType: toNumberIfSafe(firstVarint(c2cFields, 2)) }
      : {}),
    ...(msgType !== undefined ? { msgType } : {}),
    ...(toNumberIfSafe(firstVarint(contentFields, 2)) !== undefined
      ? { subType: toNumberIfSafe(firstVarint(contentFields, 2)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(contentFields, 3)) !== undefined
      ? { c2cCommand: toNumberIfSafe(firstVarint(contentFields, 3)) }
      : {}),
    ...(sequence !== undefined ? { sequence: sequence.toString() } : {}),
    ...(clientSequence !== undefined ? { clientSequence: clientSequence.toString() } : {}),
    ...(msgUid !== undefined ? { msgUid: msgUid.toString() } : {}),
    ...(random !== undefined ? { random: toSignedInt32(random) } : {}),
    ...(toNumberIfSafe(firstVarint(contentFields, 6)) !== undefined
      ? { time: toNumberIfSafe(firstVarint(contentFields, 6)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(contentFields, 7)) !== undefined
      ? { pkgNum: toNumberIfSafe(firstVarint(contentFields, 7)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(contentFields, 8)) !== undefined
      ? { pkgIndex: toNumberIfSafe(firstVarint(contentFields, 8)) }
      : {}),
    ...(toNumberIfSafe(firstVarint(contentFields, 9)) !== undefined
      ? { divSeq: toNumberIfSafe(firstVarint(contentFields, 9)) }
      : {}),
    hasRichText: richTextBytes !== undefined,
    elemCount: elems.length,
    msgContentLength: msgContentBytes?.byteLength ?? 0,
    msgEncryptContentLength: msgEncryptContentBytes?.byteLength ?? 0,
    byteLength: rawBytes.byteLength,
  };

  return {
    rawBytes,
    rootFields,
    meta,
    elems,
  };
}

export function bytesToHex(bytes: Uint8Array, separator = ''): string {
  const parts: string[] = new Array(bytes.byteLength);
  for (let i = 0; i < bytes.byteLength; i += 1) {
    parts[i] = (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return parts.join(separator);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function readFixed32(bytes: Uint8Array): { uint32: number; int32: number; float32: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    uint32: view.getUint32(0, true),
    int32: view.getInt32(0, true),
    float32: view.getFloat32(0, true),
  };
}

export function readFixed64(bytes: Uint8Array): { uint64: bigint; int64: bigint; float64: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    uint64: view.getBigUint64(0, true),
    int64: view.getBigInt64(0, true),
    float64: view.getFloat64(0, true),
  };
}

/** Converts a nameless decoded protobuf tree into a JSON-serializable object keyed solely by field numbers. */
export function protoFieldsToJson(fields: readonly ProtoField[], maxDepth = 16): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const addEntry = (key: string, value: unknown) => {
    if (!(key in out)) {
      out[key] = value;
      return;
    }
    const existing = out[key];
    if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      out[key] = [existing, value];
    }
  };

  for (const field of fields) {
    const key = String(field.fieldNumber);
    if (field.wireType === 0) {
      const n = toNumberIfSafe(field.value);
      addEntry(key, n !== undefined ? n : field.value.toString());
      continue;
    }
    if (field.wireType === 5) {
      addEntry(key, readFixed32(field.bytes).uint32);
      continue;
    }
    if (field.wireType === 1) {
      const { uint64 } = readFixed64(field.bytes);
      const n = toNumberIfSafe(uint64);
      addEntry(key, n !== undefined ? n : uint64.toString());
      continue;
    }
    if (field.bytes.byteLength === 0) {
      addEntry(key, '');
      continue;
    }
    const detected = detectBytesDisplayMode(field.bytes);
    if (detected.defaultMode === 'message' && detected.nestedFields && maxDepth > 0) {
      addEntry(key, protoFieldsToJson(detected.nestedFields, maxDepth - 1));
    } else if (detected.defaultMode === 'utf8' && detected.utf8Text !== null) {
      addEntry(key, detected.utf8Text);
    } else {
      addEntry(key, `hex:${bytesToHex(field.bytes)}`);
    }
  }
  return out;
}
