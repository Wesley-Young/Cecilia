import type {
  ExtensionCacheCategory,
  ExtensionPermission,
  ExtensionStorageScope,
  ExtensionsState,
  LegacyToolboxMigrationInput,
} from '@acidify/cecilia-core/model/extension';
import { samePeer } from '@acidify/cecilia-core/model/peer';
import { useSyncExternalStore } from 'react';

import { core, coreClient, queryClient, shell, shellClient } from '@/lib/rpc';
import {
  getActiveChatSession,
  getActiveChatSnapshot,
  subscribeActiveChatSnapshot,
  useActiveChatSnapshot,
} from './chat-session';
import { getActiveComposerController } from './composer-controller';
import { getExtensionAccountSnapshot, subscribeDomainEvent, useExtensionAccountSnapshot } from './domain-events';
import {
  closeOverlay,
  closeOverlaysForExtension,
  executeCommand,
  hasMessageRowRenderer,
  invalidateMessageRowLayout,
  openExternalLink,
  openMediaImage,
  openMediaVideo,
  openOverlay,
  registerAfterSend,
  registerBeforeSend,
  registerCommand,
  registerComposerDrop,
  registerComposerPaste,
  registerComposerToolbarButton,
  registerComposerTrigger,
  registerGalleryExtractor,
  registerInlineRule,
  registerLinkHandler,
  registerMenuItem,
  registerMessageRowRenderer,
  registerNavView,
  registerNoticeRenderer,
  registerSegmentRenderer,
  registerSettingsPanel,
  registerSidePanel,
  registerSlot,
  registerStandaloneRenderer,
  runAfterSend,
  runBeforeSend,
} from './registry';
import {
  type Disposable,
  DisposableBag,
  type RendererExtensionContext,
  type RendererExtensionDefinition,
} from './types';

interface ActiveExtension {
  definition: RendererExtensionDefinition;
  bag: DisposableBag;
}

const definitions = new Map<string, RendererExtensionDefinition>();
const essentialIds = new Set<string>();
const activeExtensions = new Map<string, ActiveExtension>();
const configStore = new Map<string, Record<string, unknown>>();
const permissionStore = new Map<string, ReadonlySet<ExtensionPermission>>();
const loadedExternalRevisions = new Map<string, number>();
const loadingExternalRevisions = new Map<string, { revision: number; token: number }>();
const mountedExternalStyles = new Map<string, { href: string; link: HTMLLinkElement }>();
let nextExternalLoadToken = 1;
let lastSyncedState: ExtensionsState | undefined;
const configListeners = new Map<string, Set<() => void>>();
const configChangeCallbacks = new Map<string, Set<(config: Record<string, unknown>) => void>>();
interface ExtensionEventChannel {
  listeners: Map<string, Set<(payload: unknown) => void>>;
  subscription: { unsubscribe: () => void };
}
const eventChannels = new Map<string, ExtensionEventChannel>();
const rendererErrors = new Map<string, string>();
const errorListeners = new Set<() => void>();
let errorSnapshot: ReadonlyMap<string, string> = new Map();
const emptyConfig: Record<string, unknown> = Object.freeze({});

function notifyConfig(id: string, next: Record<string, unknown>) {
  const listeners = configListeners.get(id);
  if (listeners) {
    for (const listener of listeners) listener();
  }
  const callbacks = configChangeCallbacks.get(id);
  if (callbacks) {
    for (const cb of callbacks) {
      try {
        cb({ ...next });
      } catch (error) {
        console.error(`[extension:${id}] config onChange listener failed`, error);
      }
    }
  }
  if (hasMessageRowRenderer(id)) invalidateMessageRowLayout();
}

function setRendererError(id: string, message: string | undefined) {
  if (message === undefined) {
    if (!rendererErrors.delete(id)) return;
  } else {
    if (rendererErrors.get(id) === message) return;
    rendererErrors.set(id, message);
  }
  errorSnapshot = new Map(rendererErrors);
  for (const listener of errorListeners) listener();
}

export function useRendererExtensionErrors(): ReadonlyMap<string, string> {
  return useSyncExternalStore(
    (listener) => {
      errorListeners.add(listener);
      return () => {
        errorListeners.delete(listener);
      };
    },
    () => errorSnapshot,
  );
}

export function getExtensionConfig<T extends Record<string, unknown> = Record<string, unknown>>(id: string): T {
  return (configStore.get(id) ?? emptyConfig) as T;
}

export function useExtensionConfig<T extends Record<string, unknown> = Record<string, unknown>>(id: string): T {
  return useSyncExternalStore(
    (listener) => {
      let set = configListeners.get(id);
      if (!set) {
        set = new Set();
        configListeners.set(id, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    () => (configStore.get(id) ?? emptyConfig) as T,
  );
}

function shallowEqualRecord(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

function subscribeExtensionEvent(id: string, event: string, listener: (payload: unknown) => void): Disposable {
  let channel = eventChannels.get(id);
  if (!channel) {
    const listeners = new Map<string, Set<(payload: unknown) => void>>();
    const subscription = shellClient.extensions.events.subscribe(
      { id },
      {
        onData(message) {
          const handlers = listeners.get(message.event);
          if (!handlers) return;
          for (const handler of [...handlers]) {
            try {
              handler(message.payload);
            } catch (error) {
              console.error(`[extension:${id}] event listener "${message.event}" failed`, error);
            }
          }
        },
        onError(error) {
          console.error(`[extension:${id}] event subscription error`, error);
        },
      },
    );
    channel = { listeners, subscription };
    eventChannels.set(id, channel);
  }

  let handlers = channel.listeners.get(event);
  if (!handlers) {
    handlers = new Set();
    channel.listeners.set(event, handlers);
  }
  handlers.add(listener);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = eventChannels.get(id);
    if (!current) return;
    const set = current.listeners.get(event);
    set?.delete(listener);
    if (set && set.size === 0) current.listeners.delete(event);
    if (current.listeners.size === 0) {
      eventChannels.delete(id);
      current.subscription.unsubscribe();
    }
  };
}

export function hasExtensionPermission(id: string, permission: ExtensionPermission): boolean {
  if (essentialIds.has(id)) return true;
  return permissionStore.get(id)?.has(permission) ?? false;
}

export function assertExtensionPermission(id: string, permission: ExtensionPermission) {
  if (!hasExtensionPermission(id, permission)) {
    throw new Error(`插件 ${id} 未声明 ${permission} 权限`);
  }
}

function createStorageArea(id: string, scope: ExtensionStorageScope) {
  return {
    get: async <T = unknown>(key: string) => {
      assertExtensionPermission(id, 'storage');
      return (await shellClient.extensions.storageGet.query({ id, scope, key })) as T | undefined;
    },
    set: async (key: string, value: unknown) => {
      assertExtensionPermission(id, 'storage');
      await shellClient.extensions.storageSet.mutate({ id, scope, key, value });
    },
    delete: async (key: string) => {
      assertExtensionPermission(id, 'storage');
      await shellClient.extensions.storageDelete.mutate({ id, scope, key });
    },
    keys: async (prefix?: string) => {
      assertExtensionPermission(id, 'storage');
      return await shellClient.extensions.storageKeys.query({ id, scope, ...(prefix ? { prefix } : {}) });
    },
    clear: async () => {
      assertExtensionPermission(id, 'storage');
      await shellClient.extensions.storageClear.mutate({ id, scope });
    },
  };
}

function createRendererContext(id: string, bag: DisposableBag): RendererExtensionContext {
  return {
    id,
    subscriptions: bag,
    rpc: {
      query: async <TOutput = unknown>(method: string, payload?: unknown) =>
        (await shellClient.extensions.query.query({ id, method, payload })) as TOutput,
      mutate: async <TOutput = unknown>(method: string, payload?: unknown) =>
        (await shellClient.extensions.mutate.mutate({ id, method, payload })) as TOutput,
      queryKey: (method?: string, payload?: unknown) =>
        method !== undefined
          ? shell.extensions.query.queryKey(payload !== undefined ? { id, method, payload } : { id, method })
          : shell.extensions.query.pathKey(),
      invalidate: async (method?: string) => {
        await queryClient.invalidateQueries({
          queryKey: shell.extensions.query.pathKey(),
          predicate: (query) => {
            const meta = query.queryKey[1] as { input?: { id?: string; method?: string } } | undefined;
            if (meta?.input?.id !== id) return false;
            return method === undefined || meta.input.method === method;
          },
        });
      },
      onEvent: <TPayload = unknown>(event: string, listener: (payload: TPayload) => void) =>
        bag.add(subscribeExtensionEvent(id, event, listener as (payload: unknown) => void)),
    },
    config: {
      get: <T extends Record<string, unknown>>() => getExtensionConfig<T>(id),
      useConfig: <T extends Record<string, unknown>>() => useExtensionConfig<T>(id),
      update: async (patch) => {
        const nextState = await shellClient.extensions.updateConfig.mutate({ id, patch });
        queryClient.setQueryData(shell.extensions.state.queryKey(), nextState);
        syncExtensionsState(nextState);
      },
      onChange: (listener) => {
        let set = configChangeCallbacks.get(id);
        if (!set) {
          set = new Set();
          configChangeCallbacks.set(id, set);
        }
        set.add(listener);
        return bag.add(() => {
          set?.delete(listener);
        });
      },
    },
    settings: {
      registerPanel: (render) => bag.add(registerSettingsPanel(id, render)),
    },
    storage: {
      global: createStorageArea(id, 'global'),
      profile: createStorageArea(id, 'profile'),
    },
    cache: {
      get: async <T = unknown>(key: string, category?: ExtensionCacheCategory) => {
        assertExtensionPermission(id, 'cache');
        return (await shellClient.extensions.cacheGet.query({
          id,
          key,
          ...(category ? { category } : {}),
        })) as T | undefined;
      },
      set: async (key: string, value: unknown, options?: { category?: ExtensionCacheCategory; ttlMs?: number }) => {
        assertExtensionPermission(id, 'cache');
        await shellClient.extensions.cacheSet.mutate({
          id,
          key,
          value,
          ...(options?.category ? { category: options.category } : {}),
          ...(options?.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
        });
      },
      delete: async (key: string, category?: ExtensionCacheCategory) => {
        assertExtensionPermission(id, 'cache');
        await shellClient.extensions.cacheDelete.mutate({
          id,
          key,
          ...(category ? { category } : {}),
        });
      },
      clear: async (category?: ExtensionCacheCategory) => {
        assertExtensionPermission(id, 'cache');
        await shellClient.extensions.cacheClear.mutate({ id, ...(category ? { category } : {}) });
      },
    },
    account: {
      getSelf: () => getExtensionAccountSnapshot().self,
      isOnline: () => getExtensionAccountSnapshot().online,
      useAccount: () => useExtensionAccountSnapshot(),
    },
    workspace: {
      getActiveChat: () => getActiveChatSnapshot(),
      useActiveChat: () => useActiveChatSnapshot(),
      onActiveChatChange: (listener) => bag.add(subscribeActiveChatSnapshot(listener)),
      openChat: (peer) => {
        getActiveChatSession()?.openChat(peer);
      },
      jumpToMessage: async (peer, seq) => {
        const session = getActiveChatSession();
        if (!session) return false;
        if (!samePeer(session.peer, peer)) {
          session.openChat(peer);
          return false;
        }
        return await session.jumpToSeq(seq);
      },
      openSidePanel: (panelId) => {
        getActiveChatSession()?.openSidePanel(panelId);
      },
      toggleSidePanel: (panelId) => {
        getActiveChatSession()?.toggleSidePanel(panelId);
      },
      closeSidePanel: () => {
        getActiveChatSession()?.closeSidePanel();
      },
    },
    chat: {
      listConversations: async () => {
        assertExtensionPermission(id, 'chat:read');
        return await queryClient.ensureQueryData(core.conversations.list.queryOptions());
      },
      getConversation: async (peer) => {
        assertExtensionPermission(id, 'chat:read');
        const list = await queryClient.ensureQueryData(core.conversations.list.queryOptions());
        return list.find((item) => samePeer(item.peer, peer)) ?? null;
      },
      getMessages: async (peer, options) => {
        assertExtensionPermission(id, 'chat:read');
        const normalizedPeer = { scene: peer.scene, uin: peer.uin };
        return await coreClient.messages.history.query({
          peer: normalizedPeer,
          ...(options?.cursor != null ? { cursor: options.cursor } : {}),
        });
      },
      send: async (peer, content, options) => {
        assertExtensionPermission(id, 'chat:write');
        const normalizedPeer = { scene: peer.scene, uin: peer.uin };
        const source = options?.source ?? 'extension';
        const reply = options?.reply ?? undefined;
        const pipeline = await runBeforeSend({
          peer: normalizedPeer,
          source,
          content,
          ...(reply !== undefined ? { reply } : {}),
        });
        if (pipeline.cancelled) {
          throw new Error(pipeline.reason || '消息发送被拦截');
        }
        const message = await coreClient.messages.send.mutate({
          peer: normalizedPeer,
          content: pipeline.content,
          ...(reply !== undefined ? { reply } : {}),
        });
        runAfterSend({
          peer: normalizedPeer,
          source,
          content: pipeline.content,
          ...(reply !== undefined ? { reply } : {}),
          message,
        });
        return message;
      },
      toggleReaction: async (peer, seq, code, type, isAdd) => {
        assertExtensionPermission(id, 'chat:write');
        await coreClient.messages.setReaction.mutate({
          peer: { scene: peer.scene, uin: peer.uin },
          seq,
          code,
          type,
          isAdd,
        });
      },
      recall: async (peer, seq) => {
        assertExtensionPermission(id, 'chat:write');
        await coreClient.messages.recall.mutate({
          peer: { scene: peer.scene, uin: peer.uin },
          seq,
        });
      },
    },
    contacts: {
      listFriends: async () => {
        assertExtensionPermission(id, 'contacts:read');
        return await queryClient.ensureQueryData(core.contacts.friends.queryOptions());
      },
      getFriend: async (uin) => {
        assertExtensionPermission(id, 'contacts:read');
        return await queryClient.ensureQueryData(core.contacts.friend.queryOptions({ uin }));
      },
      listGroups: async () => {
        assertExtensionPermission(id, 'contacts:read');
        return await queryClient.ensureQueryData(core.contacts.groups.queryOptions());
      },
      getGroup: async (uin) => {
        assertExtensionPermission(id, 'contacts:read');
        return await queryClient.ensureQueryData(core.contacts.group.queryOptions({ uin }));
      },
      getGroupMembers: async (group) => {
        assertExtensionPermission(id, 'contacts:read');
        return await queryClient.ensureQueryData(core.contacts.members.queryOptions({ group }));
      },
    },
    events: {
      on: (event, listener) => {
        if (event !== 'account:changed') {
          assertExtensionPermission(id, 'chat:read');
        }
        return bag.add(subscribeDomainEvent(event, listener));
      },
    },
    slots: {
      register: (slot, entry) =>
        bag.add(
          registerSlot(slot, {
            id: entry.id,
            extensionId: id,
            priority: entry.priority ?? 0,
            ...(entry.when ? { when: entry.when } : {}),
            render: entry.render,
          }),
        ),
    },
    commands: {
      register: (command) => bag.add(registerCommand(id, command)),
      execute: (commandId, ...args) => executeCommand(commandId, ...args),
    },
    menus: {
      register: (location, item) => bag.add(registerMenuItem(id, location, item)),
    },
    panels: {
      registerChatSidePanel: (panel) => bag.add(registerSidePanel(id, panel)),
      registerNavView: (view) => bag.add(registerNavView(id, view)),
    },
    composer: {
      registerToolbarButton: (button) => bag.add(registerComposerToolbarButton(id, button)),
      registerTrigger: (trigger) => bag.add(registerComposerTrigger(id, trigger)),
      onPaste: (handler, options) => bag.add(registerComposerPaste(id, handler, options?.priority ?? 0)),
      onDrop: (handler, options) => bag.add(registerComposerDrop(id, handler, options?.priority ?? 0)),
      getDraftText: () => getActiveComposerController()?.getDraftText() ?? '',
      insert: (items, options) => {
        assertExtensionPermission(id, 'chat:write');
        getActiveComposerController()?.insert(items, options);
      },
      insertText: (text, options) => {
        assertExtensionPermission(id, 'chat:write');
        getActiveComposerController()?.insertText(text, options);
      },
      setReply: (message) => {
        assertExtensionPermission(id, 'chat:write');
        getActiveComposerController()?.setReply(message);
      },
      focus: () => {
        getActiveComposerController()?.focus();
      },
    },
    messages: {
      onBeforeSend: (hook, options) => bag.add(registerBeforeSend(id, hook, options?.priority ?? 0)),
      onAfterSend: (hook, options) => bag.add(registerAfterSend(id, hook, options?.priority ?? 0)),
      registerInlineRule: (rule) => bag.add(registerInlineRule(id, rule)),
      registerRowRenderer: (renderer) => bag.add(registerMessageRowRenderer(id, renderer)),
      invalidateRows: () => invalidateMessageRowLayout(),
      registerNoticeRenderer: (renderer) => bag.add(registerNoticeRenderer(id, renderer)),
      registerStandaloneRenderer: (renderer) => bag.add(registerStandaloneRenderer(id, renderer)),
      registerSegmentRenderer: (renderer) => bag.add(registerSegmentRenderer(id, renderer)),
      registerGalleryExtractor: (extractor) => bag.add(registerGalleryExtractor(id, extractor)),
    },
    media: {
      openImage: (image) => openMediaImage(image),
      openVideo: (segment, posterSrc) => openMediaVideo(segment, posterSrc),
      resolveUrl: async (segment, context) => {
        assertExtensionPermission(id, 'media:read');
        switch (segment.type) {
          case 'image':
            return await coreClient.media.imageUrl.query({ fileId: segment.fileId });
          case 'video':
            return await coreClient.media.videoUrl.query({ fileId: segment.fileId });
          case 'record':
            return await coreClient.media.recordUrl.query({ fileId: segment.fileId });
          case 'file':
            if (!context?.peer) {
              throw new Error('解析文件链接需要提供会话 context.peer');
            }
            return await coreClient.media.fileUrl.query({
              peer: { scene: context.peer.scene, uin: context.peer.uin },
              fileId: segment.fileId,
              hash: segment.hash,
              outgoing: context.outgoing ?? false,
            });
        }
      },
    },
    links: {
      registerHandler: (handler) => bag.add(registerLinkHandler(id, handler)),
      open: (url) => openExternalLink(url),
    },
    overlays: {
      open: (key, render) => bag.add(openOverlay(id, key, render)),
      close: (key) => closeOverlay(id, key),
    },
  };
}

function activateExtension(definition: RendererExtensionDefinition) {
  if (activeExtensions.has(definition.id)) return;
  const bag = new DisposableBag();
  const active: ActiveExtension = { definition, bag };
  activeExtensions.set(definition.id, active);
  setRendererError(definition.id, undefined);
  const ctx = createRendererContext(definition.id, bag);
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
    essentialIds.add(def.id);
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

  essentialIds.clear();
  for (const id of nextEssentialIds) essentialIds.add(id);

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

    if (prevDef !== def || !wasActive) {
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
  const desiredActive = new Set<string>(essentialIds);
  const externalItems = new Map<string, { entry: string; revision: number }>();
  const desiredExternalStyles = new Map<string, string>();

  for (const item of state.items) {
    const id = item.manifest.id;
    permissionStore.set(id, new Set(item.manifest.permissions));
    const prevConfig = configStore.get(id);
    if (!prevConfig || !shallowEqualRecord(prevConfig, item.config)) {
      const nextConfig = { ...item.config };
      configStore.set(id, nextConfig);
      notifyConfig(id, nextConfig);
    }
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

/**
 * One-time lossless migration from legacy localStorage Toolbox keys into main-process extension storage.
 * Runs at most once per browser profile and never overwrites settings already saved in `data/extensions.json`.
 */
const legacyMigratedKey = 'cecilia:toolbox:migrated';
let migrationStarted = false;

function readJsonRecord(key: string): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function runLegacyToolboxMigrationOnce(): Disposable {
  if (migrationStarted) return () => {};
  migrationStarted = true;
  try {
    if (localStorage.getItem(legacyMigratedKey) === '1') return () => {};
  } catch {
    return () => {};
  }

  const legacyEnabled = readJsonRecord('cecilia:toolbox');
  const legacyGithub = readJsonRecord('cecilia:toolbox:github-preview');
  const legacyPangu = readJsonRecord('cecilia:toolbox:auto-pangu');
  let legacyImageSummary: string | null = null;
  try {
    legacyImageSummary = localStorage.getItem('cecilia:toolbox:image-summary');
  } catch {
    // Ignore storage read failures.
  }

  const hasAnyLegacy =
    legacyEnabled !== null || legacyGithub !== null || legacyPangu !== null || legacyImageSummary !== null;

  if (!hasAnyLegacy) {
    try {
      localStorage.setItem(legacyMigratedKey, '1');
    } catch {
      // Ignore storage write failures.
    }
    return () => {};
  }

  const payload: LegacyToolboxMigrationInput = {};
  if (legacyEnabled) {
    const enabled: NonNullable<LegacyToolboxMigrationInput['enabled']> = {};
    if (typeof legacyEnabled['github-preview'] === 'boolean')
      enabled['github-preview'] = legacyEnabled['github-preview'];
    if (typeof legacyEnabled['auto-pangu'] === 'boolean') enabled['auto-pangu'] = legacyEnabled['auto-pangu'];
    if (typeof legacyEnabled['image-summary'] === 'boolean') enabled['image-summary'] = legacyEnabled['image-summary'];
    if (Object.keys(enabled).length > 0) payload.enabled = enabled;
  }
  if (legacyGithub && typeof legacyGithub.enhanced === 'boolean') {
    payload.githubPreview = { enhanced: legacyGithub.enhanced };
  }
  if (legacyPangu) {
    const autoPangu: NonNullable<LegacyToolboxMigrationInput['autoPangu']> = {};
    if (typeof legacyPangu.outgoing === 'boolean') autoPangu.outgoing = legacyPangu.outgoing;
    if (typeof legacyPangu.incoming === 'boolean') autoPangu.incoming = legacyPangu.incoming;
    if (Object.keys(autoPangu).length > 0) payload.autoPangu = autoPangu;
  }
  if (legacyImageSummary !== null) {
    payload.imageSummary = { summary: legacyImageSummary };
  }

  void shellClient.extensions.migrateLegacyToolbox
    .mutate(payload)
    .then((nextState) => {
      queryClient.setQueryData(shell.extensions.state.queryKey(), nextState);
      syncExtensionsState(nextState);
      try {
        localStorage.setItem(legacyMigratedKey, '1');
      } catch {
        // Ignore storage write failures.
      }
    })
    .catch((error: unknown) => {
      console.warn('Failed to migrate legacy Toolbox settings', error);
    });

  return () => {};
}
