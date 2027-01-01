import { type ExtensionsState, pluginIconFilename } from '@acidify/cecilia-core/model/extension';

import { createRendererContext } from './context';
import { closeOverlaysForExtension } from './registry';
import {
  addEssentialExtensionId,
  assertExtensionPermission,
  getEssentialExtensionIds,
  getExtensionConfig,
  hasExtensionPermission,
  replaceEssentialExtensionIds,
  setRendererError,
  syncExtensionPermissionsAndConfig,
  useExtensionConfig,
  useRendererExtensionErrors,
} from './state';
import { DisposableBag, type RendererExtensionDefinition } from './types';

export {
  assertExtensionPermission,
  getExtensionConfig,
  hasExtensionPermission,
  useExtensionConfig,
  useRendererExtensionErrors,
};

interface ActiveExtension {
  definition: RendererExtensionDefinition;
  bag: DisposableBag;
}

const definitions = new Map<string, RendererExtensionDefinition>();
const activeExtensions = new Map<string, ActiveExtension>();
const loadedExternalRevisions = new Map<string, number>();
const loadingExternalRevisions = new Map<string, { revision: number; token: number }>();
const mountedExternalStyles = new Map<string, { href: string; link: HTMLLinkElement }>();
let nextExternalLoadToken = 1;
let lastSyncedState: ExtensionsState | undefined;

function activateExtension(definition: RendererExtensionDefinition) {
  if (activeExtensions.has(definition.id)) return;
  const bag = new DisposableBag();
  const active: ActiveExtension = { definition, bag };
  activeExtensions.set(definition.id, active);
  setRendererError(definition.id, undefined);
  const ctx = createRendererContext(definition.id, bag, syncExtensionsState);
  try {
    const result = definition.activate(ctx);
    if (result && typeof (result as Promise<void>).catch === 'function') {
      void (result as Promise<void>).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[extension:${definition.id}] async activate failed`, error);
        setRendererError(definition.id, message);
        deactivateExtension(definition.id);
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[extension:${definition.id}] activate failed`, error);
    setRendererError(definition.id, message);
    deactivateExtension(definition.id);
  }
}

function deactivateExtension(id: string) {
  const active = activeExtensions.get(id);
  if (!active) return;
  activeExtensions.delete(id);
  try {
    const result = active.definition.deactivate?.();
    if (result && typeof (result as Promise<void>).catch === 'function') {
      void (result as Promise<void>).catch((error: unknown) => {
        console.error(`[extension:${id}] async deactivate failed`, error);
      });
    }
  } catch (error) {
    console.error(`[extension:${id}] deactivate failed`, error);
  }
  active.bag.dispose();
  closeOverlaysForExtension(id);
}

/** Registers bundled toggleable renderer extension definitions once at startup. */
export function registerBundledRendererExtensions(list: readonly RendererExtensionDefinition[]) {
  for (const def of list) {
    definitions.set(def.id, def);
  }
}

/** Registers and immediately activates always-on essential renderer extensions. */
export function registerEssentialRendererExtensions(list: readonly RendererExtensionDefinition[]) {
  for (const def of list) {
    addEssentialExtensionId(def.id);
    definitions.set(def.id, def);
    activateExtension(def);
  }
}

/**
 * Hot-replaces renderer extension definitions during Vite HMR without reloading the window.
 * Unchanged extension object references stay active untouched; changed definitions cleanly
 * deactivate and reactivate in place while preserving cached configs and enablement state.
 */
export function hotReloadRendererExtensions(
  essentialList: readonly RendererExtensionDefinition[],
  bundledList: readonly RendererExtensionDefinition[],
) {
  const nextEssentialIds = new Set(essentialList.map((def) => def.id));
  const nextAll = new Map<string, RendererExtensionDefinition>();
  for (const def of essentialList) nextAll.set(def.id, def);
  for (const def of bundledList) nextAll.set(def.id, def);

  const syncedEnabled = new Set<string>();
  if (lastSyncedState) {
    for (const item of lastSyncedState.items) {
      if (item.enabled && item.status === 'active') syncedEnabled.add(item.manifest.id);
    }
  }

  // Deactivate removed bundled/essential extensions first (leave dynamically loaded external extensions untouched).
  for (const id of [...definitions.keys()]) {
    if (loadedExternalRevisions.has(id)) continue;
    if (!nextAll.has(id)) {
      deactivateExtension(id);
      setRendererError(id, undefined);
      definitions.delete(id);
    }
  }

  replaceEssentialExtensionIds(nextEssentialIds);

  for (const [id, def] of nextAll) {
    const prevDef = definitions.get(id);
    const wasActive = activeExtensions.has(id);
    const shouldBeActive = nextEssentialIds.has(id) || (lastSyncedState ? syncedEnabled.has(id) : wasActive);
    definitions.set(id, def);

    if (!shouldBeActive) {
      if (wasActive) deactivateExtension(id);
      setRendererError(id, undefined);
      continue;
    }

    if (!prevDef || prevDef.activate !== def.activate || prevDef.deactivate !== def.deactivate || !wasActive) {
      if (wasActive) deactivateExtension(id);
      activateExtension(def);
    }
  }
}

function cancelExternalLoad(id: string) {
  loadingExternalRevisions.delete(id);
}

function buildExternalPluginUrl(id: string, entryPath: string, revision: number): string {
  const normalizedEntry = entryPath.split('/').map(encodeURIComponent).join('/');
  return new URL(`/ext-plugins/${encodeURIComponent(id)}/${normalizedEntry}?v=${revision}`, window.location.origin)
    .href;
}

/** Builds the revision-tagged `app://` URL for an external plugin's root `icon.svg`. */
export function buildExternalPluginIconUrl(id: string, revision: number): string {
  return buildExternalPluginUrl(id, pluginIconFilename, revision);
}

function reconcileExternalStyles(desired: ReadonlyMap<string, string>) {
  for (const [id, mounted] of [...mountedExternalStyles.entries()]) {
    const nextHref = desired.get(id);
    if (nextHref !== mounted.href) {
      mounted.link.remove();
      mountedExternalStyles.delete(id);
    }
  }
  for (const [id, href] of desired) {
    if (mountedExternalStyles.has(id)) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.ceciliaExtStyle = id;
    document.head.append(link);
    mountedExternalStyles.set(id, { href, link });
  }
}

async function loadAndActivateExternalRenderer(id: string, entryPath: string, revision: number) {
  const token = nextExternalLoadToken++;
  loadingExternalRevisions.set(id, { revision, token });
  setRendererError(id, undefined);

  const moduleUrl = buildExternalPluginUrl(id, entryPath, revision);

  try {
    const mod = (await import(/* @vite-ignore */ moduleUrl)) as Record<string, unknown>;
    const currentLoad = loadingExternalRevisions.get(id);
    if (!currentLoad || currentLoad.token !== token) return;
    loadingExternalRevisions.delete(id);

    const target = mod.default && typeof mod.default === 'object' ? (mod.default as Record<string, unknown>) : mod;
    const activate = target.activate;
    if (typeof activate !== 'function') {
      throw new Error('渲染进程入口未导出 activate(ctx) 函数');
    }
    const deactivate =
      typeof target.deactivate === 'function'
        ? (target.deactivate as RendererExtensionDefinition['deactivate'])
        : undefined;

    const definition: RendererExtensionDefinition = {
      id,
      activate: activate as RendererExtensionDefinition['activate'],
      ...(deactivate ? { deactivate } : {}),
    };
    definitions.set(id, definition);
    loadedExternalRevisions.set(id, revision);
    activateExtension(definition);
  } catch (error) {
    const currentLoad = loadingExternalRevisions.get(id);
    if (!currentLoad || currentLoad.token !== token) return;
    loadingExternalRevisions.delete(id);
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[extension:${id}] failed to load external renderer entry`, error);
    setRendererError(id, message);
  }
}

/** Reconciles renderer extension activation and cached configs with the authoritative main-process state. */
export function syncExtensionsState(state: ExtensionsState) {
  lastSyncedState = state;
  const desiredActive = new Set<string>(getEssentialExtensionIds());
  const externalItems = new Map<string, { entry: string; revision: number }>();
  const desiredExternalStyles = new Map<string, string>();

  for (const item of state.items) {
    const id = item.manifest.id;
    syncExtensionPermissionsAndConfig(id, item.manifest.permissions, item.config);
    if (item.enabled && item.status === 'active') {
      desiredActive.add(id);
      if (item.manifest.source === 'external') {
        const revision = item.manifest.revision ?? 1;
        if (item.manifest.rendererEntry) {
          externalItems.set(id, { entry: item.manifest.rendererEntry, revision });
        }
        if (item.manifest.stylesEntry) {
          desiredExternalStyles.set(id, buildExternalPluginUrl(id, item.manifest.stylesEntry, revision));
        }
      }
    }
  }

  reconcileExternalStyles(desiredExternalStyles);

  for (const id of [...activeExtensions.keys()]) {
    const externalTarget = externalItems.get(id);
    const loadedRev = loadedExternalRevisions.get(id);
    const needsExternalReload =
      externalTarget !== undefined && loadedRev !== undefined && loadedRev !== externalTarget.revision;
    if (!desiredActive.has(id) || needsExternalReload) {
      cancelExternalLoad(id);
      deactivateExtension(id);
      setRendererError(id, undefined);
      if (loadedRev !== undefined) {
        loadedExternalRevisions.delete(id);
        definitions.delete(id);
      }
    }
  }

  for (const id of [...loadingExternalRevisions.keys()]) {
    const target = externalItems.get(id);
    const current = loadingExternalRevisions.get(id);
    if (!target || (current && current.revision !== target.revision)) {
      cancelExternalLoad(id);
    }
  }

  for (const item of state.items) {
    const id = item.manifest.id;
    if (!desiredActive.has(id)) continue;

    if (item.manifest.source === 'external') {
      const target = externalItems.get(id);
      if (!target) continue;
      if (activeExtensions.has(id) && loadedExternalRevisions.get(id) === target.revision) continue;
      if (loadingExternalRevisions.get(id)?.revision === target.revision) continue;
      void loadAndActivateExternalRenderer(id, target.entry, target.revision);
      continue;
    }

    const def = definitions.get(id);
    if (def && !activeExtensions.has(id)) {
      activateExtension(def);
    }
  }
}
