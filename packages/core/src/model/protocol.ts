import { maxProtocolCommandsPerPlugin, protocolCommandPattern } from '@acidify/cecilia-plugin-sdk/protocol';

export { maxProtocolCommandsPerPlugin, protocolCommandPattern };

/** Maximum raw request payload size accepted from a plugin (256 KiB). */
export const maxProtocolPayloadBytes = 256 * 1024;

/** Minimum allowed timeout for a plugin protocol request (1s). */
export const minProtocolTimeoutMs = 1_000;

/** Maximum allowed timeout for a plugin protocol request (30s). */
export const maxProtocolTimeoutMs = 30_000;

/** Default timeout for a plugin protocol request (10s). */
export const defaultProtocolTimeoutMs = 10_000;

/** Non-sensitive static protocol/client metadata provided to plugin `build`/`parse` hooks. */
export interface ProtocolContextSnapshot {
  readonly self: {
    readonly uin: number;
    readonly uid: string;
  };
  readonly protocol: {
    readonly kind: 'pc' | 'android';
    readonly ssoVersion: number;
  };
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
}

/** Plain-JS representation of an SSO response returned from `ChatClient.sendRawPacket`. */
export interface RawSsoResponse {
  readonly retCode: number;
  readonly command: string;
  readonly response: Uint8Array;
  readonly sequence: number;
  readonly extra: string | null;
}

/** Plain-JS representation of an incoming server SSO push packet. */
export interface RawSsoPushPacket {
  readonly command: string;
  readonly sequence: number;
  readonly payload: Uint8Array;
  readonly handledInternally: boolean;
}

export interface ProtocolCommandCheckResult {
  readonly ok: boolean;
  readonly reason?: string;
}

interface DeniedCommandRule {
  readonly prefix: string;
  readonly reason: string;
}

/**
 * Hard-coded denylist enforced both at plugin install/load time and inside the account process.
 * Protects login credentials, ticket exchange (`clientKey`/`skey`/`pskey`), local DB keys,
 * anti-cheat/sign channels, online state machine control, and payment/wallet commands.
 */
const deniedCommandPrefixes: readonly DeniedCommandRule[] = [
  { prefix: 'wtlogin.', reason: '登录与会话鉴权通道禁止插件访问' },
  { prefix: 'trpc.login.', reason: '登录与票据通道禁止插件访问' },
  { prefix: 'oidbsvctrpctcp.0x102a_', reason: '网页票据与 clientKey 签发接口禁止插件访问' },
  { prefix: 'oidbsvc.0x102a_', reason: '网页票据与 clientKey 签发接口禁止插件访问' },
  { prefix: 'oidbsvctrpctcp.0x773_', reason: '快捷登录通道禁止插件访问' },
  { prefix: 'oidbsvc.0x773_', reason: '快捷登录通道禁止插件访问' },
  { prefix: 'oidbsvctrpctcp.0xcde_', reason: '本机数据库密钥交换接口禁止插件访问' },
  { prefix: 'oidbsvc.0xcde_', reason: '本机数据库密钥交换接口禁止插件访问' },
  { prefix: 'trpc.o3.', reason: '签名与安全校验通道禁止插件访问' },
  { prefix: 'seccheck.', reason: '安全校验通道禁止插件访问' },
  { prefix: 'trpc.qqsafe.', reason: '账号安全通道禁止插件访问' },
  { prefix: 'accountsecurity.', reason: '账号安全通道禁止插件访问' },
  { prefix: 'statsvc.', reason: '在线状态控制通道禁止插件访问' },
  { prefix: 'heartbeat.', reason: '连接心跳通道禁止插件访问' },
  { prefix: 'regprxysvc.', reason: '消息同步控制通道禁止插件访问' },
  { prefix: 'configpushsvc.', reason: '系统配置推送通道禁止插件访问' },
  { prefix: 'onlinepush.', reason: '在线系统控制推送通道禁止插件访问' },
  { prefix: 'qwallet.', reason: '支付与钱包通道禁止插件访问' },
  { prefix: 'trpc.qwallet.', reason: '支付与钱包通道禁止插件访问' },
  { prefix: 'tenpay.', reason: '支付与钱包通道禁止插件访问' },
  { prefix: 'mqupdatesvc.', reason: '客户端更新控制通道禁止插件访问' },
];

/** Validates an exact SSO command name against syntax rules and the hard-coded security denylist. */
export function checkProtocolCommandAllowed(rawCmd: string): ProtocolCommandCheckResult {
  const cmd = rawCmd.trim();
  if (!protocolCommandPattern.test(cmd)) {
    return { ok: false, reason: `协议命令格式无效：${rawCmd}` };
  }
  const lower = cmd.toLowerCase();
  for (const rule of deniedCommandPrefixes) {
    if (lower.startsWith(rule.prefix)) {
      return { ok: false, reason: `${rule.reason}（${cmd}）` };
    }
  }
  return { ok: true };
}

/** Clamps a caller-supplied timeout into the host's permitted `[minProtocolTimeoutMs, maxProtocolTimeoutMs]` window. */
export function clampProtocolTimeoutMs(timeoutMs?: number): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) return defaultProtocolTimeoutMs;
  return Math.min(maxProtocolTimeoutMs, Math.max(minProtocolTimeoutMs, Math.trunc(timeoutMs)));
}
