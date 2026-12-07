import { Spinner, Toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { useEffect } from 'react';

import { ExternalLinkProvider } from '@/components/ExternalLinkDialog';
import { ImageViewerProvider } from '@/components/ImageViewer';
import WindowControls from '@/components/WindowControls';
import { applyUpdate, resetAccountCache } from '@/lib/cache';
import { hasCustomWindowControls, isMac } from '@/lib/preferences';
import { core, onCorePortReconnect, queryClient, shell } from '@/lib/rpc';
import { clearVoiceCache } from '@/lib/voice-player';
import LoginView from '@/views/LoginView';
import MainView from '@/views/MainView';

export default function App() {
  useEffect(() => onCorePortReconnect(resetAccountCache), []);
  useSubscription(core.updates.subscriptionOptions(undefined, { onData: applyUpdate }));
  useSubscription(
    shell.updater.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    }),
  );
  useSubscription(
    shell.accounts.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.accounts.state.queryKey(), next),
    }),
  );
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const login = useQuery(core.login.state.queryOptions());
  const conversations = useQuery(core.conversations.list.queryOptions());
  const restored = useQuery({ ...shell.window.restoredChat.queryOptions(), enabled: isMac });
  const setActiveChat = useMutation(shell.window.setActiveChat.mutationOptions());
  const { mutate: syncActiveChat } = setActiveChat;

  const state = login.data;
  const list = conversations.data;
  const accountState = accounts.data;
  const restoredReady = !isMac || restored.data !== undefined;
  const ready = state !== undefined && list !== undefined && accountState !== undefined && restoredReady;
  // While a saved session logs in, what the store already has is worth showing.
  const showMain =
    ready &&
    (state.kind === 'online' ||
      state.kind === 'offline' ||
      (state.kind === 'logging-in' && state.withSession && list.length > 0));
  const showLogin = ready && !showMain;
  const profileKey = accountState?.activeId ?? 'none';

  // Reaching the login screen invalidates any remembered conversation and releases cached voice audio.
  useEffect(() => {
    if (!showLogin) return;
    clearVoiceCache();
    if (!isMac) return;
    queryClient.setQueryData(shell.window.restoredChat.queryKey(), null);
    syncActiveChat({ peer: null });
  }, [showLogin, syncActiveChat]);

  return (
    <ExternalLinkProvider>
      <ImageViewerProvider items={[]}>
        {!ready ? (
          <div className="app-drag flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : showMain ? (
          <MainView key={profileKey} state={state} conversations={list} initialChat={restored.data ?? undefined} />
        ) : (
          <LoginView key={profileKey} state={state} />
        )}
        {hasCustomWindowControls && <WindowControls />}
        {/* Says what an action with no other visible result did, such as copying. */}
        <Toast.Provider placement="bottom" />
      </ImageViewerProvider>
    </ExternalLinkProvider>
  );
}
