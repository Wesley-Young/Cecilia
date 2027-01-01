import type {
  ExtensionCacheCategory,
  ExtensionStorageScope,
  ExtensionsState,
} from '@acidify/cecilia-core/model/extension';
import { useMemo } from 'react';

import { queryClient, shell, shellClient } from '@/lib/rpc';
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
import { createChatContext, createContactsContext, createFacesContext, createMediaContext } from './context-data';
import { getExtensionAccountSnapshot, subscribeDomainEvent, useExtensionAccountSnapshot } from './domain-events';
import {
  closeOverlay,
  executeCommand,
  invalidateMessageRowLayout,
  openExternalLink,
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
  useComposerTriggers,
} from './registry';
import {
  assertExtensionPermission,
  getExtensionConfig,
  subscribeExtensionConfigChange,
  subscribeExtensionEvent,
  useExtensionConfig,
} from './state';
import type { ChatHeaderActionMeta, DisposableBag, RendererExtensionContext, SlotContribution } from './types';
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

export function createRendererContext(
  id: string,
  bag: DisposableBag,
  syncState: (state: ExtensionsState) => void,
): RendererExtensionContext {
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
        syncState(nextState);
      },
      onChange: (listener) => bag.add(subscribeExtensionConfigChange(id, listener)),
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
    chat: createChatContext(id, bag),
    contacts: createContactsContext(id),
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
    faces: createFacesContext(id),
    media: createMediaContext(id),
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
