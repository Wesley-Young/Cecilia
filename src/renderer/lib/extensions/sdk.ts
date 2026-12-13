import { pluginApiVersion } from '@acidify/cecilia-plugin-sdk';
import type { CeciliaRendererSdk } from '@acidify/cecilia-plugin-sdk/renderer';
import type { CeciliaUiBridge } from '@acidify/cecilia-plugin-sdk/ui';
import { toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { Fragment as JsxFragment, jsx, jsxs } from 'react/jsx-runtime';

import { openExternalLink } from './registry';

export type { CeciliaRendererSdk };

/** Exposes Cecilia's shared React / Query / UI runtime so external ESM plugins never bundle a duplicate React copy. */
export function installRendererExtensionSdk(ui: CeciliaUiBridge): CeciliaRendererSdk {
  if (globalThis.__CECILIA_SDK__) return globalThis.__CECILIA_SDK__;
  const sdkToast = Object.assign((message: string) => void toast(message), {
    danger: (message: string) => void toast.danger(message),
  });
  const sdk: CeciliaRendererSdk = Object.freeze({
    version: pluginApiVersion,
    React,
    h: React.createElement,
    Fragment: React.Fragment,
    jsxRuntime: Object.freeze({ jsx, jsxs, Fragment: JsxFragment }),
    query: Object.freeze({ useQuery, useMutation, useInfiniteQuery, useQueryClient }),
    ui,
    toast: sdkToast,
    openExternalLink: (url: string) => openExternalLink(url),
  });
  globalThis.__CECILIA_SDK__ = sdk;
  return sdk;
}
