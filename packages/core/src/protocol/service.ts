import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';
import {
  checkProtocolCommandAllowed,
  clampProtocolTimeoutMs,
  maxProtocolCommandsPerPlugin,
  maxProtocolPayloadBytes,
  type ProtocolContextSnapshot,
  type RawSsoPushPacket,
  type RawSsoResponse,
} from '#core/model/protocol.ts';

/** Per-plugin burst/minute limits and concurrency limits for raw packet sending. */
const pluginRateWindowMs = 60_000;
const pluginMaxPerMinute = 60;
const pluginBurstWindowMs = 1_000;
const pluginMaxPerSecond = 5;
const pluginMaxConcurrent = 4;

/** Global limits across all plugins combined to protect account rate limits and sign servers. */
const globalBurstWindowMs = 1_000;
const globalMaxPerSecond = 15;
const globalMaxConcurrent = 10;

/** Network fallback rate limit for `identity:read` (`uin <-> uid` resolution) per plugin. */
const identityFallbackWindowMs = 60_000;
const identityFallbackMaxPerMinute = 30;

export interface ProtocolPluginOptions {
  /** Initial state of the account-side protocol packet gate (defaults to `false`). */
  enabled?: boolean | undefined;
}

export interface SendPluginPacketInput {
  pluginId: string;
  cmd: string;
  payload: Uint8Array;
  timeoutMs?: number | undefined;
}

export interface SubscribePluginPushesInput {
  pluginId: string;
  commands: readonly string[];
}

function pruneWindow(timestamps: number[], cutoff: number): void {
  let drop = 0;
  while (drop < timestamps.length) {
    const value = timestamps[drop];
    if (value === undefined || value > cutoff) break;
    drop += 1;
  }
  if (drop > 0) timestamps.splice(0, drop);
}

/**
 * Account-side security gateway for plugin protocol packet send/receive and `uin <-> uid` identity lookup.
 * Enforces the account-side opt-in toggle, hard-coded command denylist, payload size bounds, dual-tier rate &
 * concurrency limits, and audit logging.
 */
export class ProtocolService {
  static readonly token = serviceToken<ProtocolService>('cecilia/ProtocolService');

  private readonly client: ChatClient;
  private readonly logger: Logger;
  private enabled: boolean;

  private readonly pluginTimestamps = new Map<string, number[]>();
  private readonly pluginInflight = new Map<string, number>();
  private readonly globalTimestamps: number[] = [];
  private globalInflight = 0;

  private readonly identityFallbackTimestamps = new Map<string, number[]>();
  private readonly inflightUidLookups = new Map<string, Promise<string | null>>();
  private readonly inflightUinLookups = new Map<string, Promise<number | null>>();
  private readonly activePushTeardowns = new Set<() => void>();

  constructor(client: ChatClient, logger: Logger, options?: ProtocolPluginOptions) {
    this.client = client;
    this.logger = logger;
    this.enabled = options?.enabled === true;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.logger.info(`[protocol] plugin protocol packet gateway ${enabled ? 'enabled' : 'disabled'}`);
    if (!enabled) {
      for (const teardown of [...this.activePushTeardowns]) {
        teardown();
      }
      this.activePushTeardowns.clear();
    }
  }

  /** Returns the non-sensitive static protocol context for the currently signed-in account. */
  getContext(): ProtocolContextSnapshot {
    const context = this.client.getProtocolContext();
    if (!context) {
      throw new AppError('precondition_failed', '账号尚未在线，无法获取协议上下文');
    }
    return context;
  }

  /** Validates policy, enforces rate/concurrency limits, and sends a bounded SSO packet on behalf of a plugin. */
  async sendPacket(input: SendPluginPacketInput): Promise<RawSsoResponse> {
    const pluginId = input.pluginId.trim() || 'unknown';
    const cmd = input.cmd.trim();

    if (!this.enabled) {
      this.logger.warn(`[protocol] denied send plugin=${pluginId} cmd=${cmd} reason=disabled`);
      throw new AppError('forbidden', '当前未启用插件底层协议收发功能');
    }

    const check = checkProtocolCommandAllowed(cmd);
    if (!check.ok) {
      this.logger.warn(`[protocol] denied send plugin=${pluginId} cmd=${cmd} reason=policy`);
      throw new AppError('forbidden', check.reason ?? `协议命令被禁止：${cmd}`);
    }

    if (!(input.payload instanceof Uint8Array)) {
      throw new AppError('bad_request', '协议请求体必须为 Uint8Array');
    }
    if (input.payload.byteLength > maxProtocolPayloadBytes) {
      throw new AppError(
        'bad_request',
        `协议请求体超过上限（${input.payload.byteLength} > ${maxProtocolPayloadBytes} 字节）`,
      );
    }

    const timeoutMs = clampProtocolTimeoutMs(input.timeoutMs);
    this.acquireSendSlot(pluginId, cmd);
    const startedAt = Date.now();
    try {
      const response = await this.client.sendRawPacket(cmd, input.payload, { timeoutMs });
      const durationMs = Date.now() - startedAt;
      this.logger.info(
        `[protocol] send plugin=${pluginId} cmd=${cmd} reqBytes=${input.payload.byteLength} ` +
          `respBytes=${response.response.byteLength} retCode=${response.retCode} durationMs=${durationMs}`,
      );
      return response;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      this.logger.warn(
        `[protocol] send-error plugin=${pluginId} cmd=${cmd} reqBytes=${input.payload.byteLength} durationMs=${durationMs}`,
        error,
      );
      throw error;
    } finally {
      this.releaseSendSlot(pluginId);
    }
  }

  /** Subscribes to incoming server SSO push packets for a validated allowlist of commands. */
  subscribePushes(input: SubscribePluginPushesInput, listener: (packet: RawSsoPushPacket) => void): () => void {
    const pluginId = input.pluginId.trim() || 'unknown';
    if (!this.enabled) {
      this.logger.warn(`[protocol] denied push-subscribe plugin=${pluginId} reason=disabled`);
      throw new AppError('forbidden', '当前未启用插件底层协议收发功能');
    }

    const uniqueCommands: string[] = [];
    for (const raw of input.commands) {
      const cmd = raw.trim();
      const check = checkProtocolCommandAllowed(cmd);
      if (!check.ok) {
        this.logger.warn(`[protocol] denied push-subscribe plugin=${pluginId} cmd=${cmd} reason=policy`);
        throw new AppError('forbidden', check.reason ?? `推送命令被禁止：${cmd}`);
      }
      if (!uniqueCommands.includes(cmd)) uniqueCommands.push(cmd);
    }
    if (uniqueCommands.length === 0) {
      throw new AppError('bad_request', '至少需要订阅一个协议推送命令');
    }
    if (uniqueCommands.length > maxProtocolCommandsPerPlugin) {
      throw new AppError('bad_request', `订阅的协议推送命令不能超过 ${maxProtocolCommandsPerPlugin} 个`);
    }

    let closed = false;
    const unsubscribes: Array<() => void> = [];
    const teardown = () => {
      if (closed) return;
      closed = true;
      this.activePushTeardowns.delete(teardown);
      for (const unsub of unsubscribes.splice(0)) {
        try {
          unsub();
        } catch {
          // Ignore teardown errors.
        }
      }
      this.logger.info(`[protocol] push-unsubscribe plugin=${pluginId} cmds=${uniqueCommands.join(',')}`);
    };

    this.activePushTeardowns.add(teardown);
    for (const cmd of uniqueCommands) {
      const unsub = this.client.onPushPacket(cmd, (packet) => {
        if (closed || !this.enabled) return;
        listener(packet);
      });
      unsubscribes.push(unsub);
    }
    this.logger.info(`[protocol] push-subscribe plugin=${pluginId} cmds=${uniqueCommands.join(',')}`);
    return teardown;
  }

  /** Resolves a QQ number to an NT UID (`u_...`) with in-flight deduplication and fallback rate limiting. */
  async resolveUid(
    pluginId: string,
    uin: number,
    options?: { groupHint?: number | undefined; cacheOnly?: boolean | undefined },
  ): Promise<string | null> {
    if (!Number.isSafeInteger(uin) || uin <= 0) {
      throw new AppError('bad_request', 'QQ 号格式无效');
    }
    const cached = await this.client.resolveUid(uin, { cacheOnly: true });
    if (cached !== null || options?.cacheOnly) return cached;

    const groupHint =
      options?.groupHint !== undefined && Number.isSafeInteger(options.groupHint) && options.groupHint > 0
        ? options.groupHint
        : undefined;
    const key = `${uin}:${groupHint ?? 0}`;
    const existing = this.inflightUidLookups.get(key);
    if (existing) return existing;

    this.consumeIdentityFallbackQuota(pluginId.trim() || 'unknown');
    const promise = this.client
      .resolveUid(uin, { ...(groupHint !== undefined ? { groupHint } : {}), cacheOnly: false })
      .finally(() => {
        this.inflightUidLookups.delete(key);
      });
    this.inflightUidLookups.set(key, promise);
    return promise;
  }

  /** Resolves an NT UID (`u_...`) to a QQ number with in-flight deduplication and fallback rate limiting. */
  async resolveUin(
    pluginId: string,
    uid: string,
    options?: { cacheOnly?: boolean | undefined },
  ): Promise<number | null> {
    const trimmed = uid.trim();
    if (!trimmed || trimmed.length > 128) {
      throw new AppError('bad_request', 'UID 格式无效');
    }
    const cached = await this.client.resolveUin(trimmed, { cacheOnly: true });
    if (cached !== null || options?.cacheOnly) return cached;

    const existing = this.inflightUinLookups.get(trimmed);
    if (existing) return existing;

    this.consumeIdentityFallbackQuota(pluginId.trim() || 'unknown');
    const promise = this.client.resolveUin(trimmed, { cacheOnly: false }).finally(() => {
      this.inflightUinLookups.delete(trimmed);
    });
    this.inflightUinLookups.set(trimmed, promise);
    return promise;
  }

  private acquireSendSlot(pluginId: string, cmd: string): void {
    const now = Date.now();
    pruneWindow(this.globalTimestamps, now - globalBurstWindowMs);
    if (this.globalInflight >= globalMaxConcurrent || this.globalTimestamps.length >= globalMaxPerSecond) {
      this.logger.warn(`[protocol] rate-limited(global) plugin=${pluginId} cmd=${cmd}`);
      throw new AppError('too_many_requests', '插件协议发包过于频繁，请稍后重试');
    }

    let history = this.pluginTimestamps.get(pluginId);
    if (!history) {
      history = [];
      this.pluginTimestamps.set(pluginId, history);
    }
    pruneWindow(history, now - pluginRateWindowMs);
    const inLastSecond = history.filter((t) => t > now - pluginBurstWindowMs).length;
    const inflight = this.pluginInflight.get(pluginId) ?? 0;

    if (inflight >= pluginMaxConcurrent || inLastSecond >= pluginMaxPerSecond || history.length >= pluginMaxPerMinute) {
      this.logger.warn(`[protocol] rate-limited(plugin) plugin=${pluginId} cmd=${cmd}`);
      throw new AppError('too_many_requests', `插件「${pluginId}」协议发包达到速率上限，请稍后重试`);
    }

    history.push(now);
    this.globalTimestamps.push(now);
    this.pluginInflight.set(pluginId, inflight + 1);
    this.globalInflight += 1;
  }

  private releaseSendSlot(pluginId: string): void {
    this.globalInflight = Math.max(0, this.globalInflight - 1);
    const current = this.pluginInflight.get(pluginId) ?? 0;
    if (current <= 1) this.pluginInflight.delete(pluginId);
    else this.pluginInflight.set(pluginId, current - 1);
  }

  private consumeIdentityFallbackQuota(pluginId: string): void {
    const now = Date.now();
    let history = this.identityFallbackTimestamps.get(pluginId);
    if (!history) {
      history = [];
      this.identityFallbackTimestamps.set(pluginId, history);
    }
    pruneWindow(history, now - identityFallbackWindowMs);
    if (history.length >= identityFallbackMaxPerMinute) {
      throw new AppError('too_many_requests', `插件「${pluginId}」身份映射回源查询过于频繁，请稍后重试`);
    }
    history.push(now);
  }

  dispose(): void {
    for (const teardown of [...this.activePushTeardowns]) {
      teardown();
    }
    this.activePushTeardowns.clear();
    this.pluginTimestamps.clear();
    this.pluginInflight.clear();
    this.identityFallbackTimestamps.clear();
    this.inflightUidLookups.clear();
    this.inflightUinLookups.clear();
  }
}
