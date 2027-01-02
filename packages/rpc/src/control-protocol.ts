// Control-plane endpoints shared between the standalone HTTP/2 daemon and `RemoteAccountBackend`.
// Uses the same CBOR encoding and `[uint32be length][CBOR]` stream framing as Core RPC so both planes multiplex over
// a single HTTP/2 connection.

import type {
  AlertDismiss,
  MailAlert,
  MessageAlert,
  RequestAlert,
  RequestAlertDismiss,
} from '@acidify/cecilia-core/model/alert';
import type { AccountsState, AddAccountInput } from '@acidify/cecilia-core/profiles';
import type { AccountStatus } from '@acidify/cecilia-model';

import { decodeCbor, encodeCbor } from './cbor.ts';
import { maxH2FrameBytes } from './h2-protocol.ts';

export const h2ControlStatePath = '/api/control/state';
export const h2ControlAddAccountPath = '/api/control/accounts/add';
export const h2ControlSwitchAccountPath = '/api/control/accounts/switch';
export const h2ControlRemoveAccountPath = '/api/control/accounts/remove';
export const h2ControlEventsPath = '/api/control/events';

export type ControlErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'INTERNAL_SERVER_ERROR';

export type ControlResponse<T> = { ok: true; data: T } | { ok: false; code: ControlErrorCode; message: string };

export interface ControlStateSnapshot {
  accounts: AccountsState;
  status: AccountStatus;
  protocolVersion: number;
  serverVersion: string;
  /** Whether the remote daemon explicitly enabled plugin raw protocol packet send/receive. */
  allowPluginProtocolPackets?: boolean | undefined;
}

export type ControlAddAccountPayload = AddAccountInput;

export interface ControlAccountIdPayload {
  id: string;
}

export type ControlStreamFrame =
  | {
      kind: 'snapshot';
      accounts: AccountsState;
      status: AccountStatus;
      protocolVersion: number;
      serverVersion: string;
      allowPluginProtocolPackets?: boolean | undefined;
    }
  | { kind: 'accounts'; state: AccountsState }
  | { kind: 'status'; status: AccountStatus }
  | { kind: 'alert'; alert: MessageAlert }
  | { kind: 'alert-dismiss'; dismiss: AlertDismiss }
  | { kind: 'request-alert'; alert: RequestAlert }
  | { kind: 'request-alert-dismiss'; dismiss: RequestAlertDismiss }
  | { kind: 'mail-alert'; alert: MailAlert }
  | { kind: 'mail-alert-dismiss' }
  | { kind: 'ping' };

export function encodeControlFrame(frame: ControlStreamFrame): Uint8Array {
  const payload = encodeCbor(frame);
  if (payload.byteLength > maxH2FrameBytes) {
    throw new RangeError(`Control frame exceeds limit (${payload.byteLength} bytes)`);
  }
  const framed = new Uint8Array(4 + payload.byteLength);
  new DataView(framed.buffer, framed.byteOffset, 4).setUint32(0, payload.byteLength, false);
  framed.set(payload, 4);
  return framed;
}

export class ControlFrameDecoder {
  private readonly chunks: Uint8Array[] = [];
  private buffered = 0;

  push(chunk: Uint8Array): ControlStreamFrame[] {
    if (chunk.byteLength > 0) {
      this.chunks.push(chunk);
      this.buffered += chunk.byteLength;
    }
    const frames: ControlStreamFrame[] = [];
    while (this.buffered >= 4) {
      const length = this.peekUint32();
      if (length > maxH2FrameBytes) {
        throw new RangeError(`Incoming control frame exceeds limit (${length} bytes)`);
      }
      if (this.buffered < 4 + length) break;
      frames.push(decodeCbor(this.consume(4, length)) as ControlStreamFrame);
    }
    return frames;
  }

  private peekUint32() {
    const header = new Uint8Array(4);
    let copied = 0;
    for (const chunk of this.chunks) {
      const take = Math.min(4 - copied, chunk.byteLength);
      header.set(chunk.subarray(0, take), copied);
      copied += take;
      if (copied === 4) break;
    }
    return new DataView(header.buffer).getUint32(0, false);
  }

  private consume(skip: number, length: number) {
    let left = skip;
    while (left > 0) {
      const first = this.chunks[0];
      if (!first) throw new RangeError('Control frame buffer underflow');
      if (first.byteLength <= left) {
        left -= first.byteLength;
        this.chunks.shift();
      } else {
        this.chunks[0] = first.subarray(left);
        left = 0;
      }
    }
    this.buffered -= skip;

    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const first = this.chunks[0];
      if (!first) throw new RangeError('Control frame buffer underflow');
      const remaining = length - offset;
      if (first.byteLength <= remaining) {
        out.set(first, offset);
        offset += first.byteLength;
        this.chunks.shift();
      } else {
        out.set(first.subarray(0, remaining), offset);
        this.chunks[0] = first.subarray(remaining);
        offset += remaining;
      }
    }
    this.buffered -= length;
    return out;
  }
}
