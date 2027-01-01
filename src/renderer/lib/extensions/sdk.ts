import { pluginApiVersion } from '@acidify/cecilia-plugin-sdk';
import type {
  CeciliaRendererSdk,
  ClipboardWriteImageOptions,
  HostTheme,
  SearchFields,
} from '@acidify/cecilia-plugin-sdk/renderer';
import type { CeciliaUiBridge } from '@acidify/cecilia-plugin-sdk/ui';
import { toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { Fragment as JsxFragment, jsx, jsxs } from 'react/jsx-runtime';
import * as ReactDOM from 'react-dom';

import { getReducedMotion, useReducedMotion } from '@/lib/media';
import { hasCustomWindowControls } from '@/lib/preferences';
import { SearchIndex } from '@/lib/search';
import { openExternalLink } from './registry';

function detectPlatform() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Mac/i.test(ua)) return 'darwin';
  if (/Win/i.test(ua)) return 'win32';
  if (/Linux/i.test(ua)) return 'linux';
  return 'unknown';
}

function currentTheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function toImageRequestBody(data: Uint8Array | Blob): Blob {
  if (data instanceof Blob) {
    if (data.size === 0) throw new Error('图片内容为空');
    return data;
  }
  if (!(data instanceof Uint8Array) || data.byteLength === 0) {
    throw new Error('无效的图片数据');
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return new Blob([copy]);
}

async function writeClipboardImage(data: Uint8Array | Blob, options?: ClipboardWriteImageOptions) {
  const body = toImageRequestBody(data);
  const headers: Record<string, string> = {};
  if (options?.summary?.trim()) {
    headers['x-cecilia-image-summary'] = encodeURIComponent(options.summary.trim());
  }
  if (options?.subType) {
    headers['x-cecilia-image-subtype'] = options.subType;
  }
  const response = await fetch('/api/ext-clipboard-image', {
    method: 'POST',
    headers,
    body,
  });
  if (!response.ok) {
    let message = '写入剪贴板图片失败';
    try {
      const payload = (await response.json()) as { message?: unknown };
      if (typeof payload.message === 'string' && payload.message.trim()) {
        message = payload.message;
      }
    } catch {
      // Fall back to default message when response body is not JSON.
    }
    throw new Error(message);
  }
}

/** Exposes Cecilia's shared React / Query / UI runtime so external ESM plugins never bundle a duplicate React copy. */
export function installRendererExtensionSdk(ui: CeciliaUiBridge): CeciliaRendererSdk {
  if (globalThis.__CECILIA_SDK__) return globalThis.__CECILIA_SDK__;
  const sdkToast = Object.assign((message: string) => void toast(message), {
    danger: (message: string) => void toast.danger(message),
  });
  const platform = detectPlatform();
  const sdk: CeciliaRendererSdk = Object.freeze({
    version: pluginApiVersion,
    React,
    ReactDOM,
    h: React.createElement,
    Fragment: React.Fragment,
    jsxRuntime: Object.freeze({ jsx, jsxs, Fragment: JsxFragment }),
    query: Object.freeze({ useQuery, useMutation, useInfiniteQuery, useQueryClient }),
    ui,
    toast: sdkToast,
    env: Object.freeze({
      getTheme: currentTheme,
      onThemeChange: (listener: (theme: HostTheme) => void) => {
        const query = window.matchMedia('(prefers-color-scheme: dark)');
        const handler = () => listener(query.matches ? 'dark' : 'light');
        query.addEventListener('change', handler);
        return () => query.removeEventListener('change', handler);
      },
      getReducedMotion,
      useReducedMotion,
      platform,
      hasCustomWindowControls,
    }),
    createSearchIndex: <T>(items: readonly T[], fields: (item: T) => SearchFields) => new SearchIndex(items, fields),
    clipboard: Object.freeze({
      writeText: (text: string) => navigator.clipboard.writeText(text),
      writeImage: (data: Uint8Array | Blob, options?: ClipboardWriteImageOptions) => writeClipboardImage(data, options),
    }),
    openExternalLink: (url: string) => openExternalLink(url),
  });
  globalThis.__CECILIA_SDK__ = sdk;
  return sdk;
}
