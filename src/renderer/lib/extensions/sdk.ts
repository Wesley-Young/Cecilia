import { toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import * as React from 'react';

import { openExternalLink } from './registry';

/** Shared runtime bridge exposed to dynamically loaded external renderer extensions (`globalThis.__CECILIA_SDK__`). */
export interface CeciliaRendererSdk {
  readonly version: 1;
  readonly React: typeof React;
  readonly h: typeof React.createElement;
  readonly Fragment: typeof React.Fragment;
  readonly query: {
    readonly useQuery: typeof useQuery;
    readonly useMutation: typeof useMutation;
  };
  readonly toast: {
    (message: string): void;
    danger(message: string): void;
  };
  openExternalLink(url: string): void;
}

declare global {
  // eslint-disable-next-line no-var
  var __CECILIA_SDK__: CeciliaRendererSdk | undefined;
}

/** Exposes Cecilia's shared React / Query runtime so external ESM plugins never bundle a duplicate React copy. */
export function installRendererExtensionSdk(): CeciliaRendererSdk {
  if (globalThis.__CECILIA_SDK__) return globalThis.__CECILIA_SDK__;
  const sdkToast = Object.assign((message: string) => void toast(message), {
    danger: (message: string) => void toast.danger(message),
  });
  const sdk: CeciliaRendererSdk = Object.freeze({
    version: 1,
    React,
    h: React.createElement,
    Fragment: React.Fragment,
    query: Object.freeze({ useQuery, useMutation }),
    toast: sdkToast,
    openExternalLink: (url: string) => openExternalLink(url),
  });
  globalThis.__CECILIA_SDK__ = sdk;
  return sdk;
}
