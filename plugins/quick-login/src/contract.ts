import type { RpcContract } from '@acidify/cecilia-plugin-sdk';

/** Runtime state of the desktop web quick-login (`localhost.ptlogin2.qq.com`) TCP relay. */
export type QuickLoginStateKind = 'waiting-login' | 'starting' | 'running' | 'mock-unsupported' | 'error';

export interface QuickLoginStatus {
  state: QuickLoginStateKind;
  /** Bound loopback port in `4301..4309` while running, or `null` otherwise. */
  port: number | null;
  /** Active signed-in QQ account UIN while running, or `null` otherwise. */
  uin: number | null;
  /** Human-readable error message when `state` is `'error'`. */
  error?: string | undefined;
}

export type QuickLoginRpcContract = RpcContract<{
  queries: {
    status: { output: QuickLoginStatus };
  };
  mutations: {
    refresh: { output: QuickLoginStatus };
  };
  events: {
    status: QuickLoginStatus;
  };
}>;
