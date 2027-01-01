import {
  type ExtensionCacheCategory,
  type ExtensionPermission,
  type ExtensionStorageScope,
  type ExtensionsState,
  pluginIconFilename,
} from '@acidify/cecilia-core/model/extension';
import { samePeer } from '@acidify/cecilia-core/model/peer';
import { maxDatalineFaceId } from '@acidify/cecilia-core/model/segment';
import { hashKey, useQuery } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';

import { resolvePeerAvatarUrl } from '@/lib/avatar';
import {
  getRecentNormalFaces,
  loadCustomFaceImage,
  recordRecentCustomFace,
  recordRecentMarketFace,
  recordRecentNormalFace,
  resolveCustomFaceSendPayload,
  resolveMarketFaceSendPayload,
  toSystemFaceItems,
  useCustomFaceAsset,
  useRecentCustomFaces,
} from '@/lib/faces';
import { core, coreClient, queryClient, shell, shellClient } from '@/lib/rpc';
import {
  getActiveChatSession,
  getActiveChatSnapshot,
  subscribeActiveChatSnapshot,
  useActiveChatSnapshot,
} from './chat-session';
import {
  getActiveComposerController,
  getActiveComposerDraft,
  subscribeActiveComposerDraft,
  useActiveComposerDraft,
} from './composer-controller';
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
  registerComposerKeyDown,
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
  useComposerTriggers,
} from './registry';
import {
  type ChatHeaderActionMeta,
  type Disposable,
  DisposableBag,
  type RendererExtensionContext,
  type RendererExtensionDefinition,
  type SlotContribution,
} from './types';
import {
  getActiveWorkspaceView,
  getHostAppInfo,
  getWorkspaceWindowContext,
  invalidateWindowTitle,
  jumpToWorkspaceMessage,
  openWorkspaceChat,
  openWorkspaceMessagePreview,
  openWorkspaceNavView,
  registerWindowTitleProvider,
  subscribeActiveWorkspaceView,
  subscribeHostAppInfo,
  subscribeWorkspaceWindowContext,
  useActiveWorkspaceView,
  useHostAppInfo,
  useWorkspaceWindowContext,
} from './workspace';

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

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(bRec, key) || !deepEqualJson(aRec[key], bRec[key])) return false;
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
      query: async <TOutput = unknown>(method: string, payload?: unknown, options?: { signal?: AbortSignal }) =>
        (await shellClient.extensions.query.query(
          { id, method, payload },
          options?.signal ? { signal: options.signal } : undefined,
        )) as TOutput,
      mutate: async <TOutput = unknown>(method: string, payload?: unknown, options?: { signal?: AbortSignal }) =>
        (await shellClient.extensions.mutate.mutate(
          { id, method, payload },
          options?.signal ? { signal: options.signal } : undefined,
        )) as TOutput,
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
      getSnapshot: () => getExtensionAccountSnapshot(),
      useAccount: () => useExtensionAccountSnapshot(),
    },
    workspace: {
      getActiveChat: () => getActiveChatSnapshot(),
      useActiveChat: () => useActiveChatSnapshot(),
      onActiveChatChange: (listener) => bag.add(subscribeActiveChatSnapshot(listener)),
      getActiveView: () => getActiveWorkspaceView(),
      useActiveView: () => useActiveWorkspaceView(),
      onActiveViewChange: (listener) => bag.add(subscribeActiveWorkspaceView(listener)),
      getWindowContext: () => getWorkspaceWindowContext(),
      useWindowContext: () => useWorkspaceWindowContext(),
      onWindowContextChange: (listener) => bag.add(subscribeWorkspaceWindowContext(listener)),
      openNavView: (viewId, options) => {
        openWorkspaceNavView(options?.extensionId ?? id, viewId);
      },
      openChat: (peer) => {
        openWorkspaceChat(peer);
      },
      jumpToMessage: (peer, seq) => jumpToWorkspaceMessage(peer, seq),
      openMessagePreview: (peer, seq, options) => openWorkspaceMessagePreview(peer, seq, options),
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
    window: {
      getAppInfo: () => getHostAppInfo(),
      useAppInfo: () => useHostAppInfo(),
      onAppInfoChange: (listener) => bag.add(subscribeHostAppInfo(listener)),
      registerTitleProvider: (provider, options) =>
        bag.add(registerWindowTitleProvider(id, provider, options?.priority ?? 0)),
      invalidateTitle: () => invalidateWindowTitle(),
    },
    chat: {
      listConversations: async () => {
        assertExtensionPermission(id, 'chat:read');
        return await queryClient.ensureQueryData(core.conversations.list.queryOptions());
      },
      useConversations: (options) => {
        assertExtensionPermission(id, 'chat:read');
        return useQuery({
          ...core.conversations.list.queryOptions(),
          enabled: options?.enabled ?? true,
        }).data;
      },
      onConversationsChange: (listener) => {
        assertExtensionPermission(id, 'chat:read');
        const listHash = hashKey(core.conversations.list.queryKey());
        return bag.add(
          queryClient.getQueryCache().subscribe((event) => {
            if (event.type !== 'updated' && event.type !== 'added' && event.type !== 'removed') return;
            if (event.query.queryHash !== listHash) return;
            try {
              listener(queryClient.getQueryData(core.conversations.list.queryKey()));
            } catch (error) {
              console.error(`[extension:${id}] conversations change listener failed`, error);
            }
          }),
        );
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
      getMessagesAround: async (peer, seq, options) => {
        assertExtensionPermission(id, 'chat:read');
        const normalizedPeer = { scene: peer.scene, uin: peer.uin };
        return await coreClient.messages.historyAround.query({
          peer: normalizedPeer,
          seq,
          ...(options?.cursor != null ? { cursor: options.cursor } : {}),
          ...(options?.direction !== undefined ? { direction: options.direction } : {}),
        });
      },
      searchMessages: async (options) => {
        assertExtensionPermission(id, 'chat:read');
        return await coreClient.messages.search.query({
          query: options.query,
          ...(options.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
          ...(options.type !== undefined ? { type: options.type } : {}),
          ...(options.startTime !== undefined ? { startTime: options.startTime } : {}),
          ...(options.endTime !== undefined ? { endTime: options.endTime } : {}),
          ...(options.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
          ...(options.cursor != null ? { cursor: options.cursor } : {}),
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
        });
      },
      scanLocalMessages: async (options) => {
        assertExtensionPermission(id, 'chat:read');
        return await coreClient.messages.scanLocal.query(
          {
            ...(options?.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
            ...(options?.startTime !== undefined ? { startTime: options.startTime } : {}),
            ...(options?.endTime !== undefined ? { endTime: options.endTime } : {}),
            ...(options?.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
            ...(options?.includeRecalled !== undefined ? { includeRecalled: options.includeRecalled } : {}),
            ...(options?.includeNotices !== undefined ? { includeNotices: options.includeNotices } : {}),
            ...(options?.includeReactions !== undefined ? { includeReactions: options.includeReactions } : {}),
            ...(options?.order !== undefined ? { order: options.order } : {}),
            ...(options?.cursor != null ? { cursor: options.cursor } : {}),
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          },
          options?.signal ? { signal: options.signal } : undefined,
        );
      },
      listSearchSenders: async (peer, options) => {
        assertExtensionPermission(id, 'chat:read');
        const normalizedPeer = { scene: peer.scene, uin: peer.uin };
        if (!options?.signal) {
          return await queryClient.ensureQueryData(core.messages.searchSenders.queryOptions({ peer: normalizedPeer }));
        }
        return await coreClient.messages.searchSenders.query({ peer: normalizedPeer }, { signal: options.signal });
      },
      getSearchActiveDates: async (options) => {
        assertExtensionPermission(id, 'chat:read');
        return await coreClient.messages.searchActiveDates.query(
          {
            peer: { scene: options.peer.scene, uin: options.peer.uin },
            windows: options.windows.map((window) => ({
              date: window.date,
              startTime: window.startTime,
              endTime: window.endTime,
            })),
            ...(options.type !== undefined ? { type: options.type } : {}),
            ...(options.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
          },
          options.signal ? { signal: options.signal } : undefined,
        );
      },
      getForwardedMessages: async (resId, options) => {
        assertExtensionPermission(id, 'chat:read');
        const normalizedResId = resId.trim();
        if (!normalizedResId) {
          throw new Error('合并转发 resId 不能为空');
        }
        if (!options?.signal) {
          return await queryClient.ensureQueryData(
            core.messages.forwarded.queryOptions({ resId: normalizedResId }, { staleTime: Number.POSITIVE_INFINITY }),
          );
        }
        return await coreClient.messages.forwarded.query({ resId: normalizedResId }, { signal: options.signal });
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
        const session = getActiveChatSession();
        if (session && samePeer(session.peer, normalizedPeer)) {
          session.notifyMessageSent(message);
        }
        runAfterSend({
          peer: normalizedPeer,
          source,
          content: pipeline.content,
          ...(reply !== undefined ? { reply } : {}),
          message,
        });
        return message;
      },
      repeat: async (peer, messageId) => {
        assertExtensionPermission(id, 'chat:write');
        const normalizedPeer = { scene: peer.scene, uin: peer.uin };
        const sent = await coreClient.messages.repeat.mutate({
          peer: normalizedPeer,
          messageId,
        });
        const session = getActiveChatSession();
        if (session && samePeer(session.peer, normalizedPeer)) {
          session.notifyMessageSent(sent);
        }
        return sent;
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
      getRawMessage: async (peer, seq, options) => {
        assertExtensionPermission(id, 'chat:raw');
        const raw: unknown = await coreClient.messages.rawProtobuf.query(
          { peer: { scene: peer.scene, uin: peer.uin }, seq },
          options?.signal ? { signal: options.signal } : undefined,
        );
        if (raw instanceof Uint8Array) return raw;
        if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
        throw new Error('返回了无效的 Protobuf 字节数据');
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
      listFriendCategories: async () => {
        assertExtensionPermission(id, 'contacts:read');
        return await queryClient.ensureQueryData(core.contacts.categories.queryOptions());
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
      getCachedGroupMembers: async (group, options) => {
        assertExtensionPermission(id, 'contacts:read');
        return await coreClient.contacts.cachedMembers.query(
          { group },
          options?.signal ? { signal: options.signal } : undefined,
        );
      },
      listCachedMemberGroups: async (options) => {
        assertExtensionPermission(id, 'contacts:read');
        return await coreClient.contacts.cachedMemberGroups.query(
          undefined,
          options?.signal ? { signal: options.signal } : undefined,
        );
      },
      getUserProfile: async (uin, options) => {
        assertExtensionPermission(id, 'contacts:read');
        if (!options?.signal) {
          return await queryClient.ensureQueryData(core.contacts.profile.queryOptions({ uin }));
        }
        return await coreClient.contacts.profile.query({ uin }, { signal: options.signal });
      },
      getGroupCategories: async () => {
        assertExtensionPermission(id, 'contacts:read');
        return await queryClient.ensureQueryData(core.contacts.groupCategories.queryOptions());
      },
      setFriendRemark: async (uin, remark) => {
        assertExtensionPermission(id, 'contacts:write');
        await coreClient.contacts.setFriendRemark.mutate({ uin, remark });
      },
      createFriendCategory: async (name) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.createFriendCategory.mutate({ name });
      },
      renameFriendCategory: async (categoryId, name) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.renameFriendCategory.mutate({ categoryId, name });
      },
      deleteFriendCategory: async (categoryId) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.deleteFriendCategory.mutate({ categoryId });
      },
      reorderFriendCategories: async (categoryIds) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.reorderFriendCategories.mutate({ categoryIds: [...categoryIds] });
      },
      setFriendCategory: async (uin, categoryId) => {
        assertExtensionPermission(id, 'contacts:write');
        await coreClient.contacts.setFriendCategory.mutate({ uin, categoryId });
      },
      setFriendCategoryMembers: async (categoryId, friendUins) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.setFriendCategoryMembers.mutate({
          categoryId,
          friendUins: [...friendUins],
        });
      },
      createGroupCategory: async (name) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.createGroupCategory.mutate({ name });
      },
      renameGroupCategory: async (categoryId, name) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.renameGroupCategory.mutate({ categoryId, name });
      },
      deleteGroupCategory: async (categoryId) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.deleteGroupCategory.mutate({ categoryId });
      },
      reorderGroupCategories: async (categoryIds) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.reorderGroupCategories.mutate({ categoryIds: [...categoryIds] });
      },
      setGroupCategory: async (group, categoryId) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.setGroupCategory.mutate({ group, categoryId });
      },
      setGroupCategoryMembers: async (categoryId, groupUins) => {
        assertExtensionPermission(id, 'contacts:write');
        return await coreClient.contacts.setGroupCategoryMembers.mutate({
          categoryId,
          groupUins: [...groupUins],
        });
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
      register: (slot, entry) => {
        const meta = entry as ChatHeaderActionMeta;
        return bag.add(
          registerSlot(slot, {
            id: entry.id,
            extensionId: id,
            priority: entry.priority ?? 0,
            ...(entry.when ? { when: entry.when } : {}),
            ...(typeof meta.label === 'string' ? { label: meta.label } : {}),
            ...(typeof meta.renderIcon === 'function' ? { renderIcon: meta.renderIcon } : {}),
            render: entry.render,
          } as SlotContribution<typeof slot>),
        );
      },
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
      useTriggerPrefixes: () => {
        const triggers = useComposerTriggers();
        return useMemo(() => triggers.map((entry) => entry.trigger.trigger).filter(Boolean), [triggers]);
      },
      onKeyDown: (handler, options) => bag.add(registerComposerKeyDown(id, handler, options?.priority ?? 0)),
      onPaste: (handler, options) => bag.add(registerComposerPaste(id, handler, options?.priority ?? 0)),
      onDrop: (handler, options) => bag.add(registerComposerDrop(id, handler, options?.priority ?? 0)),
      getDraftText: () => getActiveComposerController()?.getDraftText() ?? '',
      getDraft: () => getActiveComposerDraft(),
      useDraft: () => useActiveComposerDraft(),
      onDraftChange: (listener) => bag.add(subscribeActiveComposerDraft(listener)),
      clearDraft: () => {
        assertExtensionPermission(id, 'chat:write');
        getActiveComposerController()?.clearDraft();
      },
      replaceDraft: (items, options) => {
        assertExtensionPermission(id, 'chat:write');
        getActiveComposerController()?.replaceDraft(items, options);
      },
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
    faces: {
      getCachedSystemFaces: (options) => {
        const catalog = queryClient.getQueryData(core.faces.catalog.queryKey());
        if (!catalog) return undefined;
        const maxFaceId = options?.peer?.scene === 'dataline' ? maxDatalineFaceId : undefined;
        return toSystemFaceItems(catalog, maxFaceId);
      },
      listSystemFaces: async (options) => {
        const catalog = await queryClient.ensureQueryData(core.faces.catalog.queryOptions());
        const maxFaceId = options?.peer?.scene === 'dataline' ? maxDatalineFaceId : undefined;
        return toSystemFaceItems(catalog, maxFaceId);
      },
      getRecentSystemFaces: () => getRecentNormalFaces(),
      recordRecentSystemFace: (faceId) => recordRecentNormalFace(faceId),
      useCustomFaces: (options) => {
        assertExtensionPermission(id, 'media:read');
        return useQuery(core.faces.customList.queryOptions(undefined, { enabled: options?.enabled ?? true })).data;
      },
      useMarketFaces: (options) => {
        assertExtensionPermission(id, 'media:read');
        return useQuery(core.faces.marketCatalog.queryOptions(undefined, { enabled: options?.enabled ?? true })).data;
      },
      useCustomFaceAsset: (url, options) => {
        assertExtensionPermission(id, 'media:read');
        return useCustomFaceAsset(url, options?.enabled ?? true);
      },
      useRecentStickers: () => useRecentCustomFaces(),
      recordRecentCustomFace: (resId) => recordRecentCustomFace(resId),
      recordRecentMarketFace: (face) => recordRecentMarketFace(face),
      resolveCustomFaceSend: async (face, asset) => {
        assertExtensionPermission(id, 'media:read');
        return await resolveCustomFaceSendPayload(face, asset);
      },
      resolveMarketFaceSend: async (face) => {
        assertExtensionPermission(id, 'media:read');
        return await resolveMarketFaceSendPayload(face);
      },
      loadCustomFaceInlineImage: async (face, asset) => {
        assertExtensionPermission(id, 'media:read');
        const loaded = await loadCustomFaceImage(face.url, asset);
        return {
          type: 'image',
          file: loaded.blob,
          format: loaded.format,
          width: loaded.width,
          height: loaded.height,
          subType: 'sticker',
        };
      },
    },
    media: {
      openImage: (image) => openMediaImage(image),
      openVideo: (segment, posterSrc) => openMediaVideo(segment, posterSrc),
      getAvatarUrl: (peer, options) => resolvePeerAvatarUrl(peer, options),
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
      read: async (target, options) => {
        assertExtensionPermission(id, 'media:read');
        const response = await fetch('/api/ext-media', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            extensionId: id,
            target,
            ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
          }),
          signal: options?.signal,
        });
        if (!response.ok) {
          let message = '读取媒体失败';
          try {
            const payload = (await response.json()) as { message?: unknown };
            if (typeof payload.message === 'string' && payload.message.trim()) {
              message = payload.message;
            }
          } catch {
            // Fall back to default error message when body is not JSON.
          }
          throw new Error(message);
        }
        const data = new Uint8Array(await response.arrayBuffer());
        const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
        const rawFileName = response.headers.get('x-cecilia-media-filename');
        let fileName: string | undefined;
        if (rawFileName) {
          try {
            fileName = decodeURIComponent(rawFileName);
          } catch {
            fileName = rawFileName;
          }
        }
        return { data, mimeType, ...(fileName ? { fileName } : {}) };
      },
      encodeVoice: async (input, options) => {
        if (!(input instanceof Uint8Array) || input.byteLength === 0) {
          throw new Error('无效的音频数据');
        }
        const dataBase64 = encodeBase64Bytes(input);
        const encoded =
          options.format === 'wav'
            ? await shellClient.media.encodeVoice.mutate({ format: 'wav', dataBase64 })
            : await shellClient.media.encodeVoice.mutate({
                format: 'pcm',
                dataBase64,
                sampleRate: options.sampleRate,
              });
        return {
          data: decodeBase64Bytes(encoded.silkBase64),
          duration: encoded.duration,
        };
      },
      decodeVoice: async (silk, options) => {
        if (!(silk instanceof Uint8Array) || silk.byteLength === 0) {
          throw new Error('无效的语音数据');
        }
        const decoded = await shellClient.media.decodeVoice.mutate({
          silkBase64: encodeBase64Bytes(silk),
          ...(options?.sampleRate !== undefined ? { sampleRate: options.sampleRate } : {}),
          ...(options?.format !== undefined ? { format: options.format } : {}),
        });
        return {
          data: decodeBase64Bytes(decoded.dataBase64),
          duration: decoded.duration,
          sampleRate: decoded.sampleRate,
          format: decoded.format,
        };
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

function encodeBase64Bytes(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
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
  const desiredActive = new Set<string>(essentialIds);
  const externalItems = new Map<string, { entry: string; revision: number }>();
  const desiredExternalStyles = new Map<string, string>();

  for (const item of state.items) {
    const id = item.manifest.id;
    permissionStore.set(id, new Set(item.manifest.permissions));
    const prevConfig = configStore.get(id);
    if (!prevConfig || !deepEqualJson(prevConfig, item.config)) {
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
