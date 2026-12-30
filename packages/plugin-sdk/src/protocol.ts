/** Supported SSO command prefixes for NTQQ OIDB services. */
export type OidbCommandPrefix = 'OidbSvcTrpcTcp' | 'OidbSvc';

/** Allowed character set and length for an exact SSO command name (no wildcards or whitespace). */
export const protocolCommandPattern = /^[A-Za-z0-9._-]{1,128}$/;

/** Maximum number of send or push SSO commands a single plugin manifest may declare. */
export const maxProtocolCommandsPerPlugin = 32;

/** Builds the canonical SSO command name for an OIDB service (e.g. `OidbSvcTrpcTcp.0xeb7_1`). */
export function oidbCommand(command: number, service: number, prefix: OidbCommandPrefix = 'OidbSvcTrpcTcp'): string {
  if (!Number.isInteger(command) || command <= 0 || command > 0xffff_ffff) {
    throw new RangeError(`Invalid OIDB command: ${String(command)}`);
  }
  if (!Number.isInteger(service) || service < 0 || service > 0xffff_ffff) {
    throw new RangeError(`Invalid OIDB service: ${String(service)}`);
  }
  return `${prefix}.0x${command.toString(16)}_${service}`;
}

/** Options for resolving a QQ number to an NT UID (`u_...`). */
export interface ResolveUidOptions {
  /** Optional group UIN hint used when resolving a non-friend group member from the server. */
  groupHint?: number;
  /** When true, only checks the local identity cache without issuing network queries. */
  cacheOnly?: boolean;
  signal?: AbortSignal;
}

/** Options for resolving an NT UID (`u_...`) to a QQ number. */
export interface ResolveUinOptions {
  /** When true, only checks the local identity cache without issuing network queries. */
  cacheOnly?: boolean;
  signal?: AbortSignal;
}

/**
 * Bidirectional `uin <-> uid` identity resolver exposed under the `identity:read` permission.
 * Accessible both directly on `ctx.identity` and inside protocol service `build`/`parse` hooks.
 */
export interface ProtocolIdentityResolver {
  /** Requires `identity:read`. Resolves a QQ number to its NT UID (`u_...`), or `null` when unknown. */
  resolveUid(uin: number, options?: ResolveUidOptions): Promise<string | null>;
  /** Requires `identity:read`. Resolves an NT UID (`u_...`) to its QQ number, or `null` when unknown. */
  resolveUin(uid: string, options?: ResolveUinOptions): Promise<number | null>;
}

/** Non-sensitive protocol and client metadata supplied to `build` and `parse` hooks. */
export interface ProtocolServiceContext {
  /** Non-sensitive identity of the currently signed-in account. */
  readonly self: {
    readonly uin: number;
    readonly uid: string;
  };
  /** Active protocol family and SSO framing version. */
  readonly protocol: {
    readonly kind: 'pc' | 'android';
    readonly ssoVersion: number;
  };
  /** Non-sensitive client identity fields from the active AppInfo (never includes GUID, QIMEI, or secrets). */
  readonly app: {
    readonly os: string;
    readonly vendorOs: string;
    readonly kernel: string;
    readonly currentVersion: string;
    readonly buildVersion: number;
    readonly appId: number;
    readonly subAppId: number;
    readonly packageName: string;
    readonly qua: string;
  };
  /** Bidirectional `uin <-> uid` resolver; calling its methods requires the `identity:read` permission. */
  readonly identity: ProtocolIdentityResolver;
}

/** Transport-level metadata accompanying an SSO response packet. */
export interface ProtocolResponseMeta {
  readonly cmd: string;
  readonly sequence: number;
  readonly retCode: number;
  readonly extra: string | null;
}

/** Unwrapped OIDB envelope metadata accompanying an OIDB response body. */
export interface OidbResponseMeta extends ProtocolResponseMeta {
  readonly command: number;
  readonly service: number;
  readonly result: number;
  readonly errorMsg: string;
}

/** Transport-level metadata accompanying an incoming server SSO push packet. */
export interface ProtocolPushMeta {
  readonly cmd: string;
  readonly sequence: number;
  readonly handledInternally: boolean;
}

/** Context passed to `defineService(...).parse`. */
export interface ProtocolParseContext extends ProtocolServiceContext {
  readonly response: ProtocolResponseMeta;
}

/** Context passed to `defineOidbService(...).parse`. */
export interface OidbParseContext extends ProtocolServiceContext {
  readonly response: OidbResponseMeta;
}

/** Context passed to `definePushService(...).parse` and `ctx.protocol.onPush` listeners. */
export interface ProtocolPushContext extends ProtocolServiceContext {
  readonly push: ProtocolPushMeta;
}

/** Per-call options for `ctx.protocol.send`. */
export interface ProtocolSendOptions {
  /** Timeout in milliseconds (clamped by host policy to 1_000..30_000 ms). */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Structured error thrown when a server returns a non-zero SSO `retCode` or OIDB `result`. */
export class ProtocolError extends Error {
  readonly kind: 'sso' | 'oidb';
  readonly cmd: string;
  readonly retCode: number;
  readonly extra: string | null;
  readonly oidbResult?: number;
  readonly errorMsg?: string;

  constructor(options: {
    kind: 'sso' | 'oidb';
    cmd: string;
    retCode: number;
    extra: string | null;
    oidbResult?: number;
    errorMsg?: string;
    message?: string;
  }) {
    const defaultMessage =
      options.kind === 'oidb'
        ? options.errorMsg
          ? `OIDB ${options.cmd} returned ${options.oidbResult ?? -1}: ${options.errorMsg}`
          : `OIDB ${options.cmd} returned ${options.oidbResult ?? -1}`
        : options.extra
          ? `SSO ${options.cmd} returned ${options.retCode}: ${options.extra}`
          : `SSO ${options.cmd} returned ${options.retCode}`;
    super(options.message ?? defaultMessage);
    this.name = 'ProtocolError';
    this.kind = options.kind;
    this.cmd = options.cmd;
    this.retCode = options.retCode;
    this.extra = options.extra;
    this.oidbResult = options.oidbResult;
    this.errorMsg = options.errorMsg;
  }
}

/** Options for defining a custom SSO request/response protocol service. */
export interface ProtocolServiceOptions<TReq = void, TResp = Uint8Array> {
  /** Exact SSO command name (must also be declared in `manifest.protocolCommands`). */
  readonly cmd: string;
  /** Optional default timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** When false (default), non-zero SSO `retCode` throws `ProtocolError` before calling `parse`. */
  readonly allowNonZeroRetCode?: boolean;
  /** Encodes the request input into raw SSO payload bytes. */
  build(input: TReq, ctx: ProtocolServiceContext): Uint8Array | Promise<Uint8Array>;
  /** Decodes the raw SSO response bytes into a typed output. */
  parse(payload: Uint8Array, ctx: ProtocolParseContext): TResp | Promise<TResp>;
}

/** Options for defining an OIDB request/response service with automatic `OIDBSSOPkg` framing. */
export interface OidbServiceOptions<TReq = void, TResp = Uint8Array> {
  /** OIDB command number (e.g. `0xeb7`). */
  readonly command: number;
  /** OIDB sub-command / service type (e.g. `1`). */
  readonly service: number;
  /** SSO command prefix; defaults to `'OidbSvcTrpcTcp'`. */
  readonly prefix?: OidbCommandPrefix;
  /** Optional `is_lafter` / reserve flag encoded into `OIDBSSOPkg` field 12. */
  readonly isLafter?: boolean;
  /** Optional `client_version` string encoded into `OIDBSSOPkg` field 6 (`true` uses `ctx.app.currentVersion`). */
  readonly clientVersion?: string | boolean;
  /** Optional default timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** When false (default), non-zero `OIDBSSOPkg.result` throws `ProtocolError` before calling `parse`. */
  readonly allowNonZeroResult?: boolean;
  /** Encodes the inner OIDB `bodybuffer` bytes (field 4 of `OIDBSSOPkg`). */
  build(input: TReq, ctx: ProtocolServiceContext): Uint8Array | Promise<Uint8Array>;
  /** Decodes the unwrapped OIDB `bodybuffer` bytes into a typed output. */
  parse(body: Uint8Array, ctx: OidbParseContext): TResp | Promise<TResp>;
}

/** Compiled protocol service passed to `ctx.protocol.send`. */
export interface ProtocolService<TReq = void, TResp = Uint8Array> {
  readonly kind: 'sso' | 'oidb';
  readonly cmd: string;
  readonly command?: number;
  readonly service?: number;
  readonly timeoutMs?: number;
  readonly allowNonZeroRetCode?: boolean;
  build(input: TReq, ctx: ProtocolServiceContext): Uint8Array | Promise<Uint8Array>;
  parse(payload: Uint8Array, ctx: ProtocolParseContext): TResp | Promise<TResp>;
}

/** Options for defining an incoming server SSO push parser passed to `ctx.protocol.onPush`. */
export interface ProtocolPushServiceOptions<TPayload = Uint8Array> {
  /** Exact SSO push command name (must also be declared in `manifest.protocolPushCommands`). */
  readonly cmd: string;
  /** Decodes the raw push payload bytes into a typed event object. */
  parse(payload: Uint8Array, ctx: ProtocolPushContext): TPayload | Promise<TPayload>;
}

/** Compiled incoming SSO push service passed to `ctx.protocol.onPush`. */
export interface ProtocolPushService<TPayload = Uint8Array> {
  readonly kind: 'push';
  readonly cmd: string;
  parse(payload: Uint8Array, ctx: ProtocolPushContext): TPayload | Promise<TPayload>;
}

// --- Zero-dependency OIDBSSOPkg Protobuf wire codec ---

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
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

function encodeVarint(value: bigint | number): Uint8Array {
  let remaining = BigInt.asUintN(64, typeof value === 'bigint' ? value : BigInt(Math.trunc(value)));
  const bytes: number[] = [];
  while (remaining >= 0x80n) {
    bytes.push(Number((remaining & 0x7fn) | 0x80n));
    remaining >>= 7n;
  }
  bytes.push(Number(remaining));
  return Uint8Array.from(bytes);
}

function encodeTag(fieldNumber: number, wireType: 0 | 2): Uint8Array {
  return encodeVarint((BigInt(fieldNumber) << 3n) | BigInt(wireType));
}

function encodeVarintField(fieldNumber: number, value: bigint | number): Uint8Array {
  return concatBytes([encodeTag(fieldNumber, 0), encodeVarint(value)]);
}

function encodeBytesField(fieldNumber: number, bytes: Uint8Array): Uint8Array {
  return concatBytes([encodeTag(fieldNumber, 2), encodeVarint(bytes.byteLength), bytes]);
}

function encodeStringField(fieldNumber: number, value: string): Uint8Array {
  return encodeBytesField(fieldNumber, utf8Encoder.encode(value));
}

function readVarint(data: Uint8Array, start: number): { value: bigint; nextOffset: number } | null {
  let result = 0n;
  let shift = 0n;
  let offset = start;
  while (offset < data.byteLength && shift < 64n) {
    const byte = data[offset];
    if (byte === undefined) break;
    offset += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: offset };
    }
    shift += 7n;
  }
  return null;
}

interface DecodedOidbPkg {
  command: number;
  serviceType: number;
  result: number;
  bodyBuffer: Uint8Array;
  errorMsg: string;
}

function encodeOidbPkg(
  command: number,
  serviceType: number,
  bodyBuffer: Uint8Array,
  options?: { clientVersion?: string; isLafter?: boolean },
): Uint8Array {
  const parts: Uint8Array[] = [
    encodeVarintField(1, command),
    encodeVarintField(2, serviceType),
    encodeBytesField(4, bodyBuffer),
  ];
  if (options?.clientVersion) {
    parts.push(encodeStringField(6, options.clientVersion));
  }
  if (options?.isLafter) {
    parts.push(encodeVarintField(12, 1));
  }
  return concatBytes(parts);
}

function decodeOidbPkg(data: Uint8Array): DecodedOidbPkg {
  let command = 0;
  let serviceType = 0;
  let result = 0;
  let bodyBuffer: Uint8Array = new Uint8Array(0);
  let errorMsg = '';

  let offset = 0;
  while (offset < data.byteLength) {
    const tag = readVarint(data, offset);
    if (!tag) break;
    offset = tag.nextOffset;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);

    if (wireType === 0) {
      const value = readVarint(data, offset);
      if (!value) break;
      offset = value.nextOffset;
      if (fieldNumber === 1) command = Number(BigInt.asUintN(32, value.value));
      else if (fieldNumber === 2) serviceType = Number(BigInt.asUintN(32, value.value));
      else if (fieldNumber === 3) result = Number(BigInt.asIntN(32, value.value));
    } else if (wireType === 1) {
      if (offset + 8 > data.byteLength) break;
      offset += 8;
    } else if (wireType === 2) {
      const len = readVarint(data, offset);
      if (!len) break;
      const byteLength = Number(len.value);
      offset = len.nextOffset;
      if (byteLength < 0 || offset + byteLength > data.byteLength) break;
      const slice = data.subarray(offset, offset + byteLength);
      offset += byteLength;
      if (fieldNumber === 4) bodyBuffer = slice;
      else if (fieldNumber === 5) errorMsg = utf8Decoder.decode(slice);
    } else if (wireType === 5) {
      if (offset + 4 > data.byteLength) break;
      offset += 4;
    } else {
      break;
    }
  }

  return { command, serviceType, result, bodyBuffer, errorMsg };
}

function assertValidCommand(cmd: string, label: string): string {
  const trimmed = cmd.trim();
  if (!protocolCommandPattern.test(trimmed)) {
    throw new TypeError(`${label} "${cmd}" must match ${String(protocolCommandPattern)}`);
  }
  return trimmed;
}

/** Defines a typed SSO request/response service with custom encoding and decoding hooks. */
export function defineService<TReq = void, TResp = Uint8Array>(
  options: ProtocolServiceOptions<TReq, TResp>,
): ProtocolService<TReq, TResp> {
  const cmd = assertValidCommand(options.cmd, 'SSO command');
  return Object.freeze({
    kind: 'sso' as const,
    cmd,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.allowNonZeroRetCode !== undefined ? { allowNonZeroRetCode: options.allowNonZeroRetCode } : {}),
    build: options.build,
    parse: options.parse,
  });
}

/**
 * Defines a typed OIDB request/response service with automatic `OIDBSSOPkg` Protobuf wrapping and unwrapping.
 * Produces a `ProtocolService` consumable directly by `ctx.protocol.send`.
 */
export function defineOidbService<TReq = void, TResp = Uint8Array>(
  options: OidbServiceOptions<TReq, TResp>,
): ProtocolService<TReq, TResp> {
  const prefix = options.prefix ?? 'OidbSvcTrpcTcp';
  const cmd = oidbCommand(options.command, options.service, prefix);
  return Object.freeze({
    kind: 'oidb' as const,
    cmd,
    command: options.command,
    service: options.service,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    async build(input: TReq, ctx: ProtocolServiceContext): Promise<Uint8Array> {
      const inner = await options.build(input, ctx);
      if (!(inner instanceof Uint8Array)) {
        throw new TypeError(`OIDB service ${cmd} build() must return a Uint8Array`);
      }
      const clientVersion =
        options.clientVersion === true
          ? ctx.app.currentVersion
          : typeof options.clientVersion === 'string'
            ? options.clientVersion
            : undefined;
      return encodeOidbPkg(options.command, options.service, inner, {
        ...(clientVersion ? { clientVersion } : {}),
        ...(options.isLafter ? { isLafter: true } : {}),
      });
    },
    async parse(payload: Uint8Array, ctx: ProtocolParseContext): Promise<TResp> {
      const pkg = decodeOidbPkg(payload);
      if (pkg.result !== 0 && !options.allowNonZeroResult) {
        throw new ProtocolError({
          kind: 'oidb',
          cmd,
          retCode: ctx.response.retCode,
          extra: ctx.response.extra,
          oidbResult: pkg.result,
          errorMsg: pkg.errorMsg,
        });
      }
      const oidbCtx: OidbParseContext = Object.freeze({
        self: ctx.self,
        protocol: ctx.protocol,
        app: ctx.app,
        identity: ctx.identity,
        response: Object.freeze({
          ...ctx.response,
          command: pkg.command || options.command,
          service: pkg.serviceType || options.service,
          result: pkg.result,
          errorMsg: pkg.errorMsg,
        }),
      });
      return await options.parse(pkg.bodyBuffer, oidbCtx);
    },
  });
}

/** Defines a typed incoming server SSO push parser consumable by `ctx.protocol.onPush`. */
export function definePushService<TPayload = Uint8Array>(
  options: ProtocolPushServiceOptions<TPayload>,
): ProtocolPushService<TPayload> {
  const cmd = assertValidCommand(options.cmd, 'SSO push command');
  return Object.freeze({
    kind: 'push' as const,
    cmd,
    parse: options.parse,
  });
}
