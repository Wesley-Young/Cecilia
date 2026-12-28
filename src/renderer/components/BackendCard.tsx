import {
  Button,
  Chip,
  Description,
  FieldError,
  Input,
  Label,
  Modal,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';

import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

type BackendState = ShellOutputs['backend']['state'];
type BackendMode = BackendState['mode'];
type BackendConnectionState = BackendState['connection'];

const backendModes: readonly BackendMode[] = ['local', 'remote'];

const backendModeLabels = {
  local: '本机',
  remote: '远程服务',
} satisfies Record<BackendMode, string>;

export const backendConnectionLabels = {
  local: '本机',
  connecting: '正在连接…',
  connected: '已连接',
  reconnecting: '正在重连…',
  disconnected: '未连接',
} satisfies Record<BackendConnectionState, string>;

const backendConnectionColors = {
  local: 'default',
  connecting: 'warning',
  connected: 'success',
  reconnecting: 'warning',
  disconnected: 'danger',
} satisfies Record<BackendConnectionState, 'default' | 'warning' | 'success' | 'danger'>;

function isBackendMode(value: string): value is BackendMode {
  return value === 'local' || value === 'remote';
}

function isValidRemoteUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return Boolean(parsed.hostname) && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
}

interface Props {
  /** Opens directly on the remote configuration form (e.g. inside the RemoteBackendDialog modal). */
  defaultSelectRemote?: boolean;
  /** Hides the inner mode toggle when a parent control already selects Local vs Remote. */
  hideModeToggle?: boolean;
  /** Renders without the outer card chrome & title when embedded inside a modal dialog. */
  bare?: boolean;
  /** Called when the user cancels inside a modal dialog. */
  onCancel?: () => void;
  /** Called after a backend switch succeeds (e.g. to close the modal). */
  onApplied?: () => void;
}

/** Lets the user switch live between the colocated local account process and a remote HTTP/2 Cecilia daemon. */
export default function BackendCard({
  defaultSelectRemote = false,
  hideModeToggle = false,
  bare = false,
  onCancel,
  onApplied,
}: Props) {
  const backend = useQuery(shell.backend.state.queryOptions());
  const [editingRemote, setEditingRemote] = useState(defaultSelectRemote);
  const [urlDraft, setUrlDraft] = useState<string>();
  const [tokenDraft, setTokenDraft] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [insecureDraft, setInsecureDraft] = useState<boolean>();
  const [urlError, setUrlError] = useState<string>();
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!defaultSelectRemote) return;
    requestAnimationFrame(() => urlInputRef.current?.focus());
  }, [defaultSelectRemote]);

  const testRemote = useMutation({
    ...shell.backend.test.mutationOptions(),
    onSuccess: (result) => toast(`远端服务连接正常（v${result.serverVersion}）`),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const applyBackend = useMutation({
    ...shell.backend.apply.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.backend.state.queryKey(), next);
      setEditingRemote(false);
      setUrlDraft(undefined);
      setTokenDraft('');
      setClearToken(false);
      setInsecureDraft(undefined);
      setUrlError(undefined);
      onApplied?.();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const reconnect = useMutation({
    ...shell.backend.reconnect.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const state = backend.data;
  const savedMode: BackendMode = state?.mode ?? 'local';
  const locked = Boolean(state?.overriddenByEnv || state?.mock);
  const selectedMode: BackendMode = editingRemote ? 'remote' : savedMode;

  const currentUrl = urlDraft ?? state?.url ?? '';
  const trimmedUrl = currentUrl.trim();
  const currentInsecure = insecureDraft ?? state?.insecure ?? false;
  const hasSavedToken = Boolean(state?.hasToken);
  const busy = applyBackend.isPending || testRemote.isPending;

  const dirty =
    savedMode !== 'remote' ||
    trimmedUrl !== (state?.url ?? '') ||
    currentInsecure !== (state?.insecure ?? false) ||
    tokenDraft.trim().length > 0 ||
    clearToken;

  const selectMode = (next: BackendMode) => {
    setUrlError(undefined);
    if (next === 'remote') {
      setEditingRemote(true);
      requestAnimationFrame(() => urlInputRef.current?.focus());
      return;
    }
    setEditingRemote(false);
    setUrlDraft(undefined);
    setTokenDraft('');
    setClearToken(false);
    setInsecureDraft(undefined);
    if (savedMode !== 'local') {
      applyBackend.mutate({ mode: 'local' });
    }
  };

  const validateUrl = (): boolean => {
    if (!isValidRemoteUrl(trimmedUrl)) {
      setUrlError('地址须以 http:// 或 https:// 开头');
      return false;
    }
    setUrlError(undefined);
    return true;
  };

  const handleTest = () => {
    if (!validateUrl()) return;
    const trimmedToken = tokenDraft.trim();
    testRemote.mutate({
      url: trimmedUrl,
      ...(trimmedToken ? { token: trimmedToken } : {}),
      useSavedToken: !trimmedToken && !clearToken && hasSavedToken,
      insecure: currentInsecure,
    });
  };

  const submitRemote = (event: FormEvent) => {
    event.preventDefault();
    if (locked || !dirty) return;
    if (!validateUrl()) return;
    const trimmedToken = tokenDraft.trim();
    applyBackend.mutate({
      mode: 'remote',
      url: trimmedUrl,
      ...(trimmedToken ? { token: trimmedToken } : {}),
      ...(clearToken ? { clearToken: true } : {}),
      insecure: currentInsecure,
    });
  };

  return (
    <div
      className={
        bare ? 'flex flex-col gap-3' : 'flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5'
      }
    >
      {!bare && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span id="account-backend-label" className="font-semibold text-sm">
              服务端连接
            </span>
            <div className="flex items-center gap-1.5">
              {state?.overriddenByEnv && (
                <Chip size="sm" variant="soft" color="default" className="h-5 px-2 text-[11px]">
                  环境变量指定
                </Chip>
              )}
              {state?.mode === 'remote' && (
                <Chip
                  size="sm"
                  variant="soft"
                  color={backendConnectionColors[state.connection]}
                  className="h-5 px-2 text-[11px]"
                >
                  {backendConnectionLabels[state.connection]}
                </Chip>
              )}
            </div>
          </div>
          <span className="text-muted text-xs">切换本机或远程服务，对全部账号生效</span>
        </div>
      )}

      {!hideModeToggle && (
        <ToggleButtonGroup
          aria-labelledby="account-backend-label"
          selectionMode="single"
          disallowEmptySelection
          fullWidth
          isDisabled={state === undefined || locked || applyBackend.isPending}
          selectedKeys={[selectedMode]}
          onSelectionChange={(keys) => {
            const [next] = keys;
            if (typeof next === 'string' && isBackendMode(next) && next !== selectedMode) {
              selectMode(next);
            }
          }}
          className="mt-1"
        >
          {backendModes.map((id, index) => (
            <ToggleButton key={id} id={id}>
              {index > 0 && (
                <ToggleButtonGroup.Separator
                  className={id === selectedMode || backendModes[index - 1] === selectedMode ? 'opacity-0' : undefined}
                />
              )}
              {backendModeLabels[id]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      )}

      {state?.overriddenByEnv && (
        <div className="flex flex-col gap-2 pt-1">
          {state.url && <span className="selectable truncate font-mono text-muted text-xs">{state.url}</span>}
          <p className="text-muted text-xs">由环境变量指定</p>
        </div>
      )}

      {!state?.overriddenByEnv && selectedMode === 'remote' && (
        <form onSubmit={submitRemote} className="flex flex-col gap-3 pt-1" noValidate>
          <TextField
            variant="secondary"
            value={currentUrl}
            onChange={(value) => {
              setUrlDraft(value);
              if (urlError) setUrlError(undefined);
            }}
            isDisabled={locked || busy}
            isInvalid={urlError !== undefined}
          >
            <Label className="text-xs">服务地址</Label>
            <Input
              ref={urlInputRef}
              className="font-mono"
              placeholder="https://cecilia.example.com:4422"
              spellCheck={false}
            />
            <FieldError>{urlError}</FieldError>
          </TextField>

          <TextField
            variant="secondary"
            type="password"
            value={tokenDraft}
            onChange={(value) => {
              setTokenDraft(value);
              if (value && clearToken) setClearToken(false);
            }}
            isDisabled={locked || busy}
          >
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs">访问令牌</Label>
              {hasSavedToken && !clearToken && !locked && (
                <button
                  type="button"
                  onClick={() => {
                    setClearToken(true);
                    setTokenDraft('');
                  }}
                  className="cursor-pointer rounded-sm text-muted text-xs outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
                >
                  清除已保存令牌
                </button>
              )}
            </div>
            <Input
              className="font-mono"
              placeholder={hasSavedToken && !clearToken ? '已保存，留空不变' : '可选'}
              spellCheck={false}
              autoComplete="off"
            />
          </TextField>

          <Switch
            isSelected={currentInsecure}
            isDisabled={locked || busy}
            onChange={setInsecureDraft}
            className="w-full"
          >
            <Switch.Content className="flex w-full items-center justify-between gap-4">
              <Label className="font-normal text-sm">忽略 TLS 证书校验</Label>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
            <Description className="ps-0">仅用于自签证书</Description>
          </Switch>

          {!locked && (
            <div className="flex items-center justify-between gap-2 pt-1">
              <Button
                variant={onCancel ? 'ghost' : 'secondary'}
                size="sm"
                isDisabled={!trimmedUrl || busy}
                isPending={testRemote.isPending}
                onPress={handleTest}
              >
                测试连接
              </Button>
              <div className="flex items-center gap-2">
                {onCancel && (
                  <Button variant="secondary" size="sm" isDisabled={applyBackend.isPending} onPress={onCancel}>
                    取消
                  </Button>
                )}
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isDisabled={!trimmedUrl || !dirty || busy}
                  isPending={applyBackend.isPending}
                >
                  {savedMode === 'remote' ? '应用' : '连接'}
                </Button>
              </div>
            </div>
          )}
        </form>
      )}

      {state?.mode === 'remote' && (state.connection !== 'connected' || Boolean(state.error)) && !bare && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-warning/30 bg-warning-soft px-3.5 py-2.5">
          <span className="min-w-0 truncate text-warning-soft-foreground text-xs">
            {state.error ?? backendConnectionLabels[state.connection]}
          </span>
          <Button
            variant="ghost"
            size="sm"
            isPending={reconnect.isPending}
            onPress={() => reconnect.mutate()}
            className="shrink-0"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            立即重试
          </Button>
        </div>
      )}
    </div>
  );
}

/** Modal dialog for configuring or editing the remote HTTP/2 Cecilia daemon without leaving the current screen. */
export function RemoteBackendDialog({
  isOpen,
  onClose,
  onApplied,
}: {
  isOpen: boolean;
  onClose: () => void;
  onApplied?: () => void;
}) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-96">
          <Modal.Header>
            <Modal.Heading>远程服务</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="max-h-[calc(100vh-10rem)] overflow-y-auto pt-1 pb-4">
            {isOpen && (
              <BackendCard
                defaultSelectRemote
                hideModeToggle
                bare
                onCancel={onClose}
                onApplied={() => {
                  onClose();
                  onApplied?.();
                }}
              />
            )}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
