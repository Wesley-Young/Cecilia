import {
  Button,
  Description,
  FieldError,
  Input,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useId, useRef, useState } from 'react';

import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

export type ProxyMode = ShellOutputs['prefs']['get']['proxyMode'];

export const proxyModes: readonly ProxyMode[] = ['system', 'direct', 'custom'];
export const proxyModeLabels = {
  system: '跟随系统',
  direct: '直连',
  custom: '自定义',
} satisfies Record<ProxyMode, string>;

const allowedProxyProtocols = new Set(['http:', 'https:', 'socks4:', 'socks5:']);

export function isProxyMode(value: string): value is ProxyMode {
  return value === 'system' || value === 'direct' || value === 'custom';
}

export function isValidProxyUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (!allowedProxyProtocols.has(parsed.protocol)) return false;
  if (!parsed.hostname || parsed.username || parsed.password) return false;
  return (!parsed.pathname || parsed.pathname === '/') && !parsed.search && !parsed.hash;
}

/** Configures the global HTTP/SOCKS proxy used by app/plugin updates, local Sign API requests, and plugin network requests. */
export default function NetworkProxyCard() {
  const labelId = useId();
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const backend = useQuery(shell.backend.state.queryOptions());
  const isRemote = backend.data?.mode === 'remote';
  const [editingCustom, setEditingCustom] = useState(false);
  const [proxyDraft, setProxyDraft] = useState<string>();
  const [proxyError, setProxyError] = useState<string>();
  const proxyInputRef = useRef<HTMLInputElement | null>(null);
  const updatePrefs = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => queryClient.setQueryData(shell.prefs.get.queryKey(), next),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const savedMode: ProxyMode =
    updatePrefs.isPending && updatePrefs.variables?.proxyMode
      ? updatePrefs.variables.proxyMode
      : (prefs.data?.proxyMode ?? 'system');
  const savedUrl = prefs.data?.proxyUrl ?? '';
  const selectedMode: ProxyMode = editingCustom ? 'custom' : savedMode;
  const currentDraft = proxyDraft ?? savedUrl;
  const trimmedDraft = currentDraft.trim();
  const dirty = savedMode !== 'custom' || trimmedDraft !== savedUrl;

  const selectMode = (next: ProxyMode) => {
    setProxyError(undefined);
    if (next === 'custom') {
      if (savedUrl) {
        setEditingCustom(false);
        if (savedMode !== 'custom') updatePrefs.mutate({ proxyMode: 'custom' });
      } else {
        setEditingCustom(true);
        requestAnimationFrame(() => proxyInputRef.current?.focus());
      }
      return;
    }
    setEditingCustom(false);
    setProxyDraft(undefined);
    if (savedMode !== next) updatePrefs.mutate({ proxyMode: next });
  };

  const submitProxy = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    if (!isValidProxyUrl(trimmedDraft)) {
      setProxyError('请输入有效的 http://、https://、socks4:// 或 socks5:// 代理地址');
      return;
    }
    setProxyError(undefined);
    updatePrefs.mutate(
      { proxyMode: 'custom', proxyUrl: trimmedDraft },
      {
        onSuccess: (next) => {
          queryClient.setQueryData(shell.prefs.get.queryKey(), next);
          setEditingCustom(false);
          setProxyDraft(undefined);
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5">
      <div className="flex flex-col gap-1">
        <span id={labelId} className="font-semibold text-sm">
          网络代理
        </span>
        <span className="text-muted text-xs">
          {isRemote ? '用于更新和插件网络请求' : '用于更新、签名服务和插件网络请求'}
        </span>
      </div>
      <ToggleButtonGroup
        aria-labelledby={labelId}
        selectionMode="single"
        disallowEmptySelection
        fullWidth
        isDisabled={prefs.data === undefined || updatePrefs.isPending}
        selectedKeys={[selectedMode]}
        onSelectionChange={(keys) => {
          const [next] = keys;
          if (typeof next === 'string' && isProxyMode(next) && next !== selectedMode) {
            selectMode(next);
          }
        }}
        className="mt-1"
      >
        {proxyModes.map((id, index) => (
          <ToggleButton key={id} id={id}>
            {index > 0 && (
              <ToggleButtonGroup.Separator
                className={id === selectedMode || proxyModes[index - 1] === selectedMode ? 'opacity-0' : undefined}
              />
            )}
            {proxyModeLabels[id]}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>

      {selectedMode === 'custom' && (
        <form onSubmit={submitProxy} className="flex flex-col gap-2.5 pt-1" noValidate>
          <TextField
            variant="secondary"
            value={currentDraft}
            onChange={(value) => {
              setProxyDraft(value);
              if (proxyError) setProxyError(undefined);
            }}
            isDisabled={updatePrefs.isPending}
            isInvalid={proxyError !== undefined}
          >
            <Input
              ref={proxyInputRef}
              aria-label="自定义代理地址"
              className="font-mono"
              placeholder="http://127.0.0.1:7890"
              spellCheck={false}
            />
            <Description>支持 http://、https://、socks4://、socks5://，本地地址自动直连</Description>
            <FieldError>{proxyError}</FieldError>
          </TextField>
          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              isDisabled={!dirty || !trimmedDraft}
              isPending={updatePrefs.isPending}
            >
              应用
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
