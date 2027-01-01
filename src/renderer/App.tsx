import { Button, Spinner, Toast, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { Download, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import AppLogo from '@/components/AppLogo';
import { backendConnectionLabels, RemoteBackendDialog } from '@/components/BackendCard';
import { ExternalLinkProvider } from '@/components/ExternalLinkDialog';
import { ForwardViewerProvider } from '@/components/ForwardViewer';
import { ImageViewerProvider } from '@/components/ImageViewer';
import InputContextMenu from '@/components/InputContextMenu';
import { MessagePreviewHost } from '@/components/MessagePreviewModal';
import { OverlayHost } from '@/components/OverlayHost';
import OverlayScrollbars from '@/components/OverlayScrollbars';
import { PeerAvatarModeProvider } from '@/components/PeerAvatar';
import TelemetryConsentDialog from '@/components/TelemetryConsentDialog';
import { UpdateDialog, VersionButton } from '@/components/UpdateCard';
import { VideoViewerProvider } from '@/components/VideoViewer';
import WindowControls from '@/components/WindowControls';
import { applyAvatarUpdate } from '@/lib/avatar';
import { applyDownloadUpdate, applyUpdate, resetAccountCache } from '@/lib/cache';
import { setExtensionAccountSnapshot } from '@/lib/extensions/domain-events';
import { syncExtensionsState } from '@/lib/extensions/host';
import { setHostAppInfo } from '@/lib/extensions/workspace';
import { applyImageCacheProgress, clearImageCacheProgress } from '@/lib/image-cache';
import { useKeybindingAction, useKeybindingDispatcher } from '@/lib/keybindings';
import { hasCustomWindowControls, isMac } from '@/lib/preferences';
import { core, errorMessage, onCorePortReconnect, queryClient, type ShellOutputs, shell, shellClient } from '@/lib/rpc';
import { installRendererTelemetry, reportRendererStartupOnce } from '@/lib/telemetry';
import { reloadAppearanceStylesheet } from '@/lib/theme';
import { clearActiveUploads } from '@/lib/upload';
import { clearVideoCache } from '@/lib/video-cache';
import { clearVoiceCache } from '@/lib/voice-player';
import { cancelVoiceRecording } from '@/lib/voice-recorder';
import LoginView from '@/views/LoginView';
import MainView from '@/views/MainView';

type CustomCssNoticeKind = NonNullable<ShellOutputs['customCss']['state']['notice']>['kind'];

const customCssNoticeLabels = {
  'auto-reverted': '未确认，已撤销自定义 CSS',
  'reverted-externally': '已撤销自定义 CSS 更改',
  'disabled-externally': '已停用自定义 CSS',
} satisfies Record<CustomCssNoticeKind, string>;

export default function App() {
  const seenCustomCssNotice = useRef<number>(null);
  const [editingRemoteRecovery, setEditingRemoteRecovery] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  useEffect(() => onCorePortReconnect(resetAccountCache), []);
  useEffect(() => installRendererTelemetry(), []);
  useSubscription(core.updates.subscriptionOptions(undefined, { onData: applyUpdate }));
  useSubscription(
    shell.extensions.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => {
        queryClient.setQueryData(shell.extensions.state.queryKey(), next);
        syncExtensionsState(next);
      },
    }),
  );
  useSubscription(
    shell.extensions.updateStateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.extensions.updateState.queryKey(), next),
    }),
  );
  useSubscription(shell.downloads.updates.subscriptionOptions(undefined, { onData: applyDownloadUpdate }));
  useSubscription(shell.media.avatarUpdates.subscriptionOptions(undefined, { onData: applyAvatarUpdate }));
  useSubscription(shell.media.imageProgress.subscriptionOptions(undefined, { onData: applyImageCacheProgress }));
  useSubscription(
    shell.updater.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    }),
  );
  useSubscription(
    shell.telemetry.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.telemetry.state.queryKey(), next),
    }),
  );
  useSubscription(
    shell.notices.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.notices.state.queryKey(), next),
    }),
  );
  useSubscription(
    shell.accounts.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.accounts.state.queryKey(), next),
    }),
  );
  useSubscription(
    shell.backend.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.backend.state.queryKey(), next),
    }),
  );
  useSubscription(
    shell.customCss.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => {
        queryClient.setQueryData(shell.customCss.state.queryKey(), next);
        if (seenCustomCssNotice.current === null) {
          seenCustomCssNotice.current = next.notice?.id ?? 0;
          return;
        }
        if (next.notice && next.notice.id !== seenCustomCssNotice.current) {
          seenCustomCssNotice.current = next.notice.id;
          toast(customCssNoticeLabels[next.notice.kind]);
        }
      },
    }),
  );
  useSubscription(
    shell.system.accentColorUpdates.subscriptionOptions(undefined, {
      onData: (next) => {
        const key = shell.system.accentColor.queryKey();
        const previous = queryClient.getQueryData(key);
        queryClient.setQueryData(key, next);
        // The stylesheet derives the system accent; the first report only confirms what it already used.
        if (previous !== undefined && previous.color !== next.color) reloadAppearanceStylesheet();
      },
    }),
  );
  useSubscription(
    shell.prefs.zoomUpdates.subscriptionOptions(undefined, {
      onData: ({ zoom }) =>
        queryClient.setQueryData(shell.prefs.get.queryKey(), (prev) => (prev ? { ...prev, zoom } : prev)),
    }),
  );
  useKeybindingDispatcher();
  useKeybindingAction('window.close', () => void shellClient.window.close.mutate());
  useKeybindingAction('window.minimize', () => void shellClient.window.minimize.mutate());
  const info = useQuery(shell.system.info.queryOptions());
  const update = useQuery(shell.updater.state.queryOptions());
  const backend = useQuery(shell.backend.state.queryOptions());
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const login = useQuery(core.login.state.queryOptions());
  const conversations = useQuery(core.conversations.list.queryOptions());
  const restored = useQuery({ ...shell.window.restoredChat.queryOptions(), enabled: isMac });
  const setActiveChat = useMutation(shell.window.setActiveChat.mutationOptions());
  const reconnectRemote = useMutation({
    ...shell.backend.reconnect.mutationOptions(),
    onSuccess: () => {
      void login.refetch();
      void conversations.refetch();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const switchToLocal = useMutation({
    ...shell.backend.apply.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.backend.state.queryKey(), next);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const checkUpdate = useMutation({
    ...shell.updater.check.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const installUpdate = useMutation({
    ...shell.updater.installAndRestart.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.updater.state.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const hadLoginScreen = useRef(false);
  const autoCheckedOutdated = useRef(false);
  const { mutate: syncActiveChat } = setActiveChat;
  const { mutate: triggerUpdateCheck } = checkUpdate;
  const { refetch: refetchLogin } = login;
  const { refetch: refetchConversations } = conversations;

  const backendState = backend.data;
  const state = login.data;
  const list = conversations.data;
  const accountState = accounts.data;
  useEffect(() => {
    setHostAppInfo({
      name: info.data?.name ?? 'Cecilia',
      version: info.data?.version ?? '',
      backendMode: backendState?.mode ?? 'local',
    });
  }, [info.data?.name, info.data?.version, backendState?.mode]);
  useEffect(() => {
    const activeProfile = accountState?.profiles.find((item) => item.id === accountState.activeId);
    const profile = activeProfile
      ? { id: activeProfile.id, uin: activeProfile.uin, nickname: activeProfile.nickname }
      : null;
    setExtensionAccountSnapshot({
      online: state?.kind === 'online',
      self: state?.kind === 'online' ? state.self : null,
      profileId: accountState?.activeId ?? null,
      ...(state ? { loginState: state.kind } : {}),
      profile,
    });
  }, [state, accountState]);
  const restoredReady = !isMac || restored.data !== undefined;
  const ready = state !== undefined && list !== undefined && accountState !== undefined && restoredReady;
  useEffect(() => {
    if (ready) reportRendererStartupOnce();
  }, [ready]);
  const remoteColdStartFailed =
    !ready &&
    backendState?.mode === 'remote' &&
    (login.isError ||
      conversations.isError ||
      backendState.connection === 'disconnected' ||
      Boolean(backendState.error));
  const clientOutdated = backendState?.protocolMismatch === 'client-outdated';
  const updateState = update.data;

  // Proactively check for an OTA update when blocked on cold start by an outdated client protocol.
  useEffect(() => {
    if (!remoteColdStartFailed || !clientOutdated) {
      autoCheckedOutdated.current = false;
      return;
    }
    if (autoCheckedOutdated.current || updateState?.kind !== 'idle') return;
    autoCheckedOutdated.current = true;
    triggerUpdateCheck();
  }, [remoteColdStartFailed, clientOutdated, updateState?.kind, triggerUpdateCheck]);

  // When the remote HTTP/2 session recovers after a cold-start failure, re-query initial state automatically.
  useEffect(() => {
    if (backendState?.mode !== 'remote' || backendState.connection !== 'connected' || backendState.error) return;
    if (login.isError) void refetchLogin();
    if (conversations.isError) void refetchConversations();
  }, [
    backendState?.mode,
    backendState?.connection,
    backendState?.error,
    login.isError,
    conversations.isError,
    refetchLogin,
    refetchConversations,
  ]);

  // While a saved session logs in, what the store already has is worth showing.
  const showMain =
    ready &&
    (state.kind === 'online' ||
      state.kind === 'offline' ||
      (state.kind === 'logging-in' && state.withSession && list.length > 0));
  const showLogin = ready && !showMain;
  if (showLogin) hadLoginScreen.current = true;
  else if (showMain) hadLoginScreen.current = false;
  // Keep LoginView's shell mounted while switching backends or accounts so the corner Tabs animation never remounts.
  const keepLoginShell = !ready && !remoteColdStartFailed && hadLoginScreen.current;
  const profileKey = `${backendState?.mode ?? 'local'}:${accountState?.activeId ?? 'none'}`;

  // Reaching the login screen invalidates any remembered conversation and releases cached voice/video media.
  useEffect(() => {
    if (!showLogin) return;
    clearActiveUploads();
    clearImageCacheProgress();
    clearVoiceCache();
    cancelVoiceRecording();
    clearVideoCache();
    if (isMac) queryClient.setQueryData(shell.window.restoredChat.queryKey(), null);
    syncActiveChat({ peer: null, viewing: false });
  }, [showLogin, syncActiveChat]);

  return (
    <PeerAvatarModeProvider mock={info.data?.mock}>
      <ExternalLinkProvider>
        <VideoViewerProvider resetKey={profileKey}>
          <ForwardViewerProvider resetKey={profileKey}>
            <ImageViewerProvider items={[]}>
              {remoteColdStartFailed ? (
                <div className="flex h-full flex-col bg-sidebar motion-safe:animate-view-enter">
                  <div className="app-drag h-10 shrink-0" />
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-between overflow-y-auto px-6 pb-6">
                    <div className="my-auto flex w-full max-w-sm flex-col items-center gap-5 rounded-2xl border border-separator bg-surface p-6 text-center">
                      <AppLogo size="lg" className="shadow-sm" />
                      <div className="flex w-full flex-col gap-1.5">
                        <h1 className="font-semibold text-lg">
                          {clientOutdated ? '需要更新 Cecilia' : '无法连接远端服务'}
                        </h1>
                        {backendState.url && (
                          <p className="selectable truncate font-mono text-muted text-xs">{backendState.url}</p>
                        )}
                        <p className="pt-1 text-danger text-sm">
                          {backendState.error ??
                            (login.error || conversations.error
                              ? errorMessage(login.error ?? conversations.error)
                              : backendConnectionLabels[backendState.connection])}
                        </p>
                      </div>
                      <div className="flex w-full flex-col gap-2">
                        {clientOutdated ? (
                          updateState?.kind === 'ready' ? (
                            <Button
                              variant="primary"
                              fullWidth
                              isPending={installUpdate.isPending}
                              onPress={() => installUpdate.mutate()}
                            >
                              <RotateCw className="size-4" aria-hidden="true" />
                              重启并更新
                            </Button>
                          ) : updateState?.kind === 'downloading' ? (
                            <Button variant="primary" fullWidth onPress={() => setUpdateDialogOpen(true)}>
                              <span className="tabular-nums">正在下载更新（{updateState.progress}%）</span>
                            </Button>
                          ) : updateState?.kind === 'available' ? (
                            <Button variant="primary" fullWidth onPress={() => setUpdateDialogOpen(true)}>
                              <Download className="size-4" aria-hidden="true" />
                              <span>
                                更新到 <span className="font-mono">v{updateState.version}</span>
                              </span>
                            </Button>
                          ) : updateState?.kind === 'unsupported' ? (
                            <Button variant="primary" fullWidth onPress={() => setUpdateDialogOpen(true)}>
                              <Download className="size-4" aria-hidden="true" />
                              获取更新
                            </Button>
                          ) : (
                            <Button
                              variant="primary"
                              fullWidth
                              isPending={updateState?.kind === 'checking' || checkUpdate.isPending}
                              onPress={() => setUpdateDialogOpen(true)}
                            >
                              <Download className="size-4" aria-hidden="true" />
                              检查更新
                            </Button>
                          )
                        ) : (
                          <Button
                            variant="primary"
                            fullWidth
                            isPending={reconnectRemote.isPending || login.isFetching || conversations.isFetching}
                            onPress={() => reconnectRemote.mutate()}
                          >
                            <RotateCw className="size-4" aria-hidden="true" />
                            重试连接
                          </Button>
                        )}
                        {!backendState.overriddenByEnv && !backendState.mock && (
                          <div className="flex w-full gap-2">
                            <Button
                              variant="secondary"
                              className="flex-1"
                              onPress={() => setEditingRemoteRecovery(true)}
                            >
                              修改配置
                            </Button>
                            <Button
                              variant="secondary"
                              className="flex-1"
                              isPending={switchToLocal.isPending}
                              onPress={() => switchToLocal.mutate({ mode: 'local' })}
                            >
                              切回本机
                            </Button>
                          </div>
                        )}
                        {clientOutdated && (
                          <Button
                            variant={backendState.overriddenByEnv || backendState.mock ? 'secondary' : 'ghost'}
                            size={backendState.overriddenByEnv || backendState.mock ? 'md' : 'sm'}
                            fullWidth
                            isPending={reconnectRemote.isPending || login.isFetching || conversations.isFetching}
                            onPress={() => reconnectRemote.mutate()}
                          >
                            <RotateCw className="size-3.5" aria-hidden="true" />
                            重试连接
                          </Button>
                        )}
                      </div>
                    </div>
                    {info.data && (
                      <div className="flex min-h-6 shrink-0 items-center justify-center pt-2 text-muted text-xs">
                        <VersionButton version={info.data.version} onPress={() => setUpdateDialogOpen(true)} />
                      </div>
                    )}
                  </div>
                  <RemoteBackendDialog
                    isOpen={editingRemoteRecovery}
                    onClose={() => setEditingRemoteRecovery(false)}
                    onApplied={() => {
                      void refetchLogin();
                      void refetchConversations();
                    }}
                  />
                  <UpdateDialog
                    isOpen={updateDialogOpen}
                    onClose={() => setUpdateDialogOpen(false)}
                    autoCheck={clientOutdated}
                  />
                </div>
              ) : !ready && !keepLoginShell ? (
                <div className="app-drag flex h-full items-center justify-center">
                  <Spinner />
                </div>
              ) : showMain ? (
                <MainView
                  key={profileKey}
                  state={state}
                  conversations={list}
                  initialChat={restored.data ?? undefined}
                />
              ) : (
                <LoginView state={state} profileKey={profileKey} />
              )}
              {hasCustomWindowControls && <WindowControls />}
              <MessagePreviewHost resetKey={profileKey} />
              <OverlayHost />
              <InputContextMenu />
              <TelemetryConsentDialog ready={ready} />
              <OverlayScrollbars />
              {/* Says what an action with no other visible result did, such as copying. Offset clears the 56px top bar. */}
              <Toast.Provider placement="top end" width={320} className="top-18" />
            </ImageViewerProvider>
          </ForwardViewerProvider>
        </VideoViewerProvider>
      </ExternalLinkProvider>
    </PeerAvatarModeProvider>
  );
}
