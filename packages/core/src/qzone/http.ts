import type { Logger } from '@fraqjs/kernel';

import type { WebAuthBundle } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';

const requestTimeoutMs = 15_000;
const tokenCacheTtlMs = 20 * 60 * 1000;
const defaultUserAgent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const qzoneCookieDomain = 'qzone.qq.com';

export type QzoneErrorCode = 'auth_expired' | 'rate_limited' | 'permission_denied' | 'upstream';

/** Structured upstream error raised by Qzone HTTP endpoints so `QzoneService` can retry or fall back cleanly. */
export class QzoneApiError extends Error {
  readonly kind: QzoneErrorCode;
  readonly code?: number | undefined;

  constructor(kind: QzoneErrorCode, message: string, code?: number) {
    super(message);
    this.name = 'QzoneApiError';
    this.kind = kind;
    this.code = code;
  }

  toAppError(): AppError {
    switch (this.kind) {
      case 'auth_expired':
        return new AppError('precondition_failed', 'QQ 空间登录态已失效，请重新刷新或检查账号在线状态');
      case 'rate_limited':
        return new AppError('bad_gateway', 'QQ 空间访问频率受限，请稍后再试');
      case 'permission_denied':
        return new AppError('precondition_failed', this.message || '对方空间设置了访问权限，无法查看');
      case 'upstream':
        return new AppError('bad_gateway', this.message || '无法加载 QQ 空间数据');
    }
  }
}

/** Standard Hash33 CSRF token calculation used by Qzone (`g_tk` / `bkn`). */
export function computeGtk(key: string): number {
  let hash = 5381;
  for (let index = 0; index < key.length; index += 1) {
    hash += (hash << 5) + key.charCodeAt(index);
  }
  return hash & 0x7fffffff;
}

/** Formats the Cookie header expected by Qzone PC/H5 CGI endpoints. */
export function buildQzoneCookieHeader(auth: WebAuthBundle): string {
  const oUin = `o${auth.uin}`;
  const parts = [`uin=${oUin}`, `p_uin=${oUin}`, `p_skey=${auth.pSkey}`];
  if (auth.skey) parts.push(`skey=${auth.skey}`);
  return parts.join('; ');
}

/** Strips a JSONP wrapper such as `_Callback({...});` or `callback({...})`. */
export function unwrapJsonp(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return trimmed.replace(/;+\s*$/, '');
  }
  const openParen = trimmed.indexOf('(');
  const closeParen = trimmed.lastIndexOf(')');
  if (openParen !== -1 && closeParen > openParen) {
    return trimmed.slice(openParen + 1, closeParen).trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/**
 * Safe recursive-descent parser for Tencent Qzone JSONP payloads.
 * Supports strict JSON as well as JS object literals emitted by `ic2.qzone.qq.com` (unquoted keys, single-quoted
 * strings, `\xHH` hex escapes, trailing commas, and `undefined`).
 */
export function parseQzonePayload(raw: string): unknown {
  const body = unwrapJsonp(raw);
  if (!body) throw new QzoneApiError('upstream', 'QQ 空间返回了空响应');
  try {
    return JSON.parse(body);
  } catch {
    return new JsLiteralParser(body).parse();
  }
}

class JsLiteralParser {
  private readonly text: string;
  private pos = 0;

  constructor(text: string) {
    this.text = text;
  }

  parse(): unknown {
    this.skipWhitespaceAndComments();
    const value = this.parseValue();
    this.skipWhitespaceAndComments();
    return value;
  }

  private parseValue(): unknown {
    this.skipWhitespaceAndComments();
    const ch = this.text[this.pos];
    if (ch === undefined) throw new SyntaxError('Unexpected end of Qzone payload');
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === '"' || ch === "'") return this.parseString(ch);
    if (ch === '-' || ch === '+' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    if (this.consumeKeyword('true')) return true;
    if (this.consumeKeyword('false')) return false;
    if (this.consumeKeyword('null') || this.consumeKeyword('undefined')) return null;
    if (this.consumeKeyword('NaN') || this.consumeKeyword('Infinity')) return 0;
    throw new SyntaxError(`Unexpected token '${ch}' at offset ${this.pos}`);
  }

  private parseObject(): Record<string, unknown> {
    this.pos += 1; // '{'
    const result: Record<string, unknown> = {};
    this.skipWhitespaceAndComments();
    if (this.text[this.pos] === '}') {
      this.pos += 1;
      return result;
    }
    while (this.pos < this.text.length) {
      this.skipWhitespaceAndComments();
      if (this.text[this.pos] === '}') {
        this.pos += 1;
        return result;
      }
      const key = this.parseKey();
      this.skipWhitespaceAndComments();
      if (this.text[this.pos] !== ':') {
        throw new SyntaxError(`Expected ':' after key '${key}' at offset ${this.pos}`);
      }
      this.pos += 1;
      result[key] = this.parseValue();
      this.skipWhitespaceAndComments();
      const next = this.text[this.pos];
      if (next === ',') {
        this.pos += 1;
        continue;
      }
      if (next === '}') {
        this.pos += 1;
        return result;
      }
      throw new SyntaxError(`Expected ',' or '}' at offset ${this.pos}`);
    }
    throw new SyntaxError('Unterminated object in Qzone payload');
  }

  private parseArray(): unknown[] {
    this.pos += 1; // '['
    const result: unknown[] = [];
    this.skipWhitespaceAndComments();
    if (this.text[this.pos] === ']') {
      this.pos += 1;
      return result;
    }
    while (this.pos < this.text.length) {
      this.skipWhitespaceAndComments();
      if (this.text[this.pos] === ']') {
        this.pos += 1;
        return result;
      }
      // Sparse array slots like `[1,,3]` occasionally appear in legacy CGIs.
      if (this.text[this.pos] === ',') {
        result.push(null);
        this.pos += 1;
        continue;
      }
      result.push(this.parseValue());
      this.skipWhitespaceAndComments();
      const next = this.text[this.pos];
      if (next === ',') {
        this.pos += 1;
        continue;
      }
      if (next === ']') {
        this.pos += 1;
        return result;
      }
      throw new SyntaxError(`Expected ',' or ']' at offset ${this.pos}`);
    }
    throw new SyntaxError('Unterminated array in Qzone payload');
  }

  private parseKey(): string {
    const ch = this.text[this.pos];
    if (ch === '"' || ch === "'") return this.parseString(ch);
    const start = this.pos;
    while (this.pos < this.text.length) {
      const c = this.text[this.pos];
      if (c !== undefined && /[A-Za-z0-9_$]/.test(c)) {
        this.pos += 1;
      } else {
        break;
      }
    }
    if (this.pos === start) {
      throw new SyntaxError(`Expected property name at offset ${this.pos}`);
    }
    return this.text.slice(start, this.pos);
  }

  private parseString(quote: string): string {
    this.pos += 1;
    let out = '';
    let chunkStart = this.pos;
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === quote) {
        out += this.text.slice(chunkStart, this.pos);
        this.pos += 1;
        return out;
      }
      if (ch === '\\') {
        out += this.text.slice(chunkStart, this.pos);
        this.pos += 1;
        const esc = this.text[this.pos];
        if (esc === undefined) break;
        this.pos += 1;
        switch (esc) {
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'v':
            out += '\v';
            break;
          case '0':
            out += '\0';
            break;
          case '\\':
          case '/':
          case "'":
          case '"':
            out += esc;
            break;
          case 'x': {
            const hex = this.text.slice(this.pos, this.pos + 2);
            if (/^[0-9a-fA-F]{2}$/.test(hex)) {
              out += String.fromCharCode(Number.parseInt(hex, 16));
              this.pos += 2;
            } else {
              out += 'x';
            }
            break;
          }
          case 'u': {
            const hex = this.text.slice(this.pos, this.pos + 4);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              out += String.fromCharCode(Number.parseInt(hex, 16));
              this.pos += 4;
            } else {
              out += 'u';
            }
            break;
          }
          case '\n':
            break;
          case '\r':
            if (this.text[this.pos] === '\n') this.pos += 1;
            break;
          default:
            out += esc;
            break;
        }
        chunkStart = this.pos;
        continue;
      }
      this.pos += 1;
    }
    throw new SyntaxError('Unterminated string in Qzone payload');
  }

  private parseNumber(): number {
    const start = this.pos;
    if (this.text[this.pos] === '-' || this.text[this.pos] === '+') this.pos += 1;
    while (this.pos < this.text.length && /[0-9]/.test(this.text[this.pos] ?? '')) this.pos += 1;
    if (this.text[this.pos] === '.') {
      this.pos += 1;
      while (this.pos < this.text.length && /[0-9]/.test(this.text[this.pos] ?? '')) this.pos += 1;
    }
    if (this.text[this.pos] === 'e' || this.text[this.pos] === 'E') {
      this.pos += 1;
      if (this.text[this.pos] === '-' || this.text[this.pos] === '+') this.pos += 1;
      while (this.pos < this.text.length && /[0-9]/.test(this.text[this.pos] ?? '')) this.pos += 1;
    }
    const num = Number(this.text.slice(start, this.pos));
    if (!Number.isFinite(num)) throw new SyntaxError(`Invalid number at offset ${start}`);
    return num;
  }

  private consumeKeyword(word: string): boolean {
    if (!this.text.startsWith(word, this.pos)) return false;
    const after = this.text[this.pos + word.length];
    if (after !== undefined && /[A-Za-z0-9_$]/.test(after)) return false;
    this.pos += word.length;
    return true;
  }

  private skipWhitespaceAndComments() {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\ufeff') {
        this.pos += 1;
        continue;
      }
      if (ch === '/' && this.text[this.pos + 1] === '/') {
        this.pos += 2;
        while (this.pos < this.text.length && this.text[this.pos] !== '\n') this.pos += 1;
        continue;
      }
      if (ch === '/' && this.text[this.pos + 1] === '*') {
        const end = this.text.indexOf('*/', this.pos + 2);
        this.pos = end === -1 ? this.text.length : end + 2;
        continue;
      }
      break;
    }
  }
}

interface CachedQzoneToken {
  uin: number;
  pSkey: string;
  token: string;
  expiresAt: number;
}

/**
 * Low-level HTTPS client for Qzone Web/H5 CGI endpoints.
 * Keeps `Cookie` and `qzonetoken` strictly inside the account process and never logs secret tokens.
 */
export class QzoneHttpClient {
  private readonly logger: Logger;
  private tokenCache: CachedQzoneToken | undefined;
  private tokenInFlight: Promise<string> | undefined;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  clearTokenCache() {
    this.tokenCache = undefined;
  }

  /** Lazily extracts `window.g_qzonetoken` from the user's Qzone homepage HTML when available. */
  async getQzoneToken(auth: WebAuthBundle): Promise<string> {
    const now = Date.now();
    if (
      this.tokenCache &&
      this.tokenCache.uin === auth.uin &&
      this.tokenCache.pSkey === auth.pSkey &&
      this.tokenCache.expiresAt > now
    ) {
      return this.tokenCache.token;
    }
    if (!this.tokenInFlight) {
      this.tokenInFlight = this.fetchQzoneToken(auth).finally(() => {
        this.tokenInFlight = undefined;
      });
    }
    return this.tokenInFlight;
  }

  private async fetchQzoneToken(auth: WebAuthBundle): Promise<string> {
    try {
      const html = await this.getText(`https://user.qzone.qq.com/${auth.uin}`, auth);
      const match =
        /window\.g_qzonetoken\s*=\s*\(function\(\)\{[\s\S]*?return\s*["']([^"']+)["']/.exec(html) ??
        /g_qzonetoken\s*=\s*["']([^"']+)["']/.exec(html);
      const token = match?.[1] ?? '';
      this.tokenCache = {
        uin: auth.uin,
        pSkey: auth.pSkey,
        token,
        expiresAt: Date.now() + (token ? tokenCacheTtlMs : 60_000),
      };
      return token;
    } catch (error) {
      this.logger.warn('Cannot fetch qzonetoken from Qzone homepage; continuing without it', error);
      return '';
    }
  }

  async fetchFriendFeedsRaw(
    auth: WebAuthBundle,
    options: { begintime?: string; externparam?: string; pagenum?: number; dayspac?: string; count: number },
  ): Promise<unknown> {
    const token = await this.getQzoneToken(auth);
    const params = new URLSearchParams({
      uin: String(auth.uin),
      scope: '0',
      view: '1',
      daylist: '',
      uinlist: '',
      gid: '',
      flag: '1',
      filter: 'all',
      applist: 'all',
      refresh: '0',
      aisortEndTime: '0',
      aisortOffset: '0',
      getAisort: '0',
      aisortBeginTime: '0',
      pagenum: String(options.pagenum && options.pagenum > 0 ? options.pagenum : 1),
      externparam: options.externparam ?? '',
      firstGetGroup: '0',
      icServerTime: '0',
      mixnocache: '0',
      scene: '0',
      begintime: options.begintime ?? 'undefined',
      count: String(options.count),
      dayspac: options.dayspac || 'undefined',
      sidomain: 'qzonestyle.gtimg.cn',
      useutf8: '1',
      outputhtmlfeed: '1',
      rd: String(Math.random()),
      usertime: String(Date.now()),
      windowId: String(Math.random()),
      g_tk: String(auth.gTk),
    });
    if (token) params.set('qzonetoken', token);
    const url = `https://user.qzone.qq.com/proxy/domain/ic2.qzone.qq.com/cgi-bin/feeds/feeds3_html_more?${params.toString()}`;
    return this.getJsonp(url, auth, `https://user.qzone.qq.com/${auth.uin}/infocenter`);
  }

  /** Fetches the official Qzone homepage first-screen HTML (`feeds_html_module`) containing `_feedsdata` + HTML cards. */
  async fetchUserHomeModuleRaw(auth: WebAuthBundle, targetUin: number, options: { count: number }): Promise<string> {
    const params = new URLSearchParams({
      g_iframeUser: '1',
      i_uin: String(targetUin),
      i_login_uin: String(auth.uin),
      mode: '4',
      previewV8: '1',
      style: '35',
      version: '8',
      needDelOpr: 'true',
      transparence: 'true',
      hideExtend: 'false',
      showcount: String(options.count),
      MORE_FEEDS_CGI: 'http://ic2.s8.qzone.qq.com/cgi-bin/feeds/feeds_html_act_all',
      refer: '2',
      paramstring: 'os-mac|100',
    });
    const url = `https://user.qzone.qq.com/proxy/domain/ic2.qzone.qq.com/cgi-bin/feeds/feeds_html_module?${params.toString()}`;
    return this.getText(url, auth, `https://user.qzone.qq.com/${targetUin}/main`);
  }

  async fetchUserFeedsHtmlRaw(
    auth: WebAuthBundle,
    targetUin: number,
    options: { start: number; count: number },
  ): Promise<unknown> {
    // `feeds_html_act_all` requires `uin` to match the logged-in Cookie owner (`auth.uin`), while `hostuin` is the
    // visited space owner (`targetUin`); passing `uin = targetUin` for another user triggers `invalid right`.
    const params = new URLSearchParams({
      uin: String(auth.uin),
      hostuin: String(targetUin),
      scope: '0',
      filter: 'all',
      flag: '1',
      refresh: '0',
      firstGetGroup: '0',
      mixnocache: '0',
      scene: '0',
      begintime: 'undefined',
      icServerTime: '',
      start: String(options.start),
      count: String(options.count),
      sidomain: 'qzonestyle.gtimg.cn',
      useutf8: '1',
      outputhtmlfeed: '1',
      refer: '2',
      r: String(Math.random()),
      g_tk: String(auth.gTk),
    });
    const url = `https://user.qzone.qq.com/proxy/domain/ic2.qzone.qq.com/cgi-bin/feeds/feeds_html_act_all?${params.toString()}`;
    return this.getJsonp(url, auth, `https://user.qzone.qq.com/${targetUin}/main`);
  }

  async fetchUserShuoshuoRaw(
    auth: WebAuthBundle,
    targetUin: number,
    options: { pos: number; num: number },
  ): Promise<unknown> {
    const token = await this.getQzoneToken(auth);
    const params = new URLSearchParams({
      uin: String(targetUin),
      inCharset: 'utf-8',
      outCharset: 'utf-8',
      hostUin: String(targetUin),
      notice: '0',
      sort: '0',
      pos: String(options.pos),
      num: String(options.num),
      cgi_host: 'https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6',
      code_version: '1',
      format: 'jsonp',
      need_private_comment: '1',
      g_tk: String(auth.gTk),
    });
    if (token) params.set('qzonetoken', token);
    const url = `https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6?${params.toString()}`;
    return this.getJsonp(url, auth, `https://user.qzone.qq.com/${targetUin}`);
  }

  private async getJsonp(url: string, auth: WebAuthBundle, referer?: string): Promise<unknown> {
    const text = await this.getText(url, auth, referer);
    try {
      return parseQzonePayload(text);
    } catch (error) {
      this.logger.warn(`Failed to parse Qzone JSONP payload (length=${text.length})`, error);
      throw new QzoneApiError('upstream', '无法解析 QQ 空间返回数据');
    }
  }

  private async getText(url: string, auth: WebAuthBundle, referer?: string): Promise<string> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          cookie: buildQzoneCookieHeader(auth),
          referer: referer ?? `https://user.qzone.qq.com/${auth.uin}`,
          'user-agent': defaultUserAgent,
          accept: '*/*',
        },
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (error) {
      this.logger.warn('Qzone HTTP request failed', error);
      throw new QzoneApiError('upstream', '无法连接 QQ 空间服务，请稍后重试');
    }
    if (response.status === 401 || response.status === 403) {
      throw new QzoneApiError('auth_expired', 'QQ 空间鉴权失败', response.status);
    }
    if (response.status === 429) {
      throw new QzoneApiError('rate_limited', 'QQ 空间请求过于频繁', response.status);
    }
    if (!response.ok) {
      throw new QzoneApiError('upstream', `QQ 空间服务返回异常状态（${response.status}）`, response.status);
    }
    return response.text();
  }
}
