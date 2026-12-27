import { customAppInfoId, isFileSignUrl, type SettingsView } from '@acidify/cecilia-core/model/settings';
import { Button, Description, FieldError, Input, Label, ListBox, Select, TextField } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';

import AppInfoField, {
  type CustomAppInfoDraft,
  type CustomAppInfoFieldErrors,
  createCustomAppInfoDraft,
  validateCustomAppInfoDraft,
} from '@/components/AppInfoField';
import {
  isProxyMode,
  isValidProxyUrl,
  type ProxyMode,
  proxyModeLabels,
  proxyModes,
} from '@/components/NetworkProxyCard';
import { core, errorMessage, fieldErrors, queryClient, shell } from '@/lib/rpc';

interface ProxyConfig {
  mode: ProxyMode;
  url: string;
}

interface Props {
  settings: SettingsView;
  /** When provided (on the pre-login account setup screen), also lets the user configure the global network proxy. */
  proxy?: ProxyConfig;
  /** Use `secondary` when the form sits inside a `bg-surface` card so fields stay distinct from the card. */
  variant?: 'primary' | 'secondary';
  /** Use `sm` inside compact settings cards so action buttons match sibling cards. */
  actionSize?: 'sm' | 'md';
  /** Focuses the first editable input on mount; leave on for dialogs and login, turn off inside a tabbed page. */
  autoFocus?: boolean;
  /** Shows the read-only QQ number field; hide when the surrounding view already displays the active account. */
  showUin?: boolean;
  /** Called after the settings are saved and the account has reconnected with them. */
  onSaved?: () => void;
  onCancel?: () => void;
}

/** The sign service and protocol version the active account profile logs in with. Its QQ number is read-only. */
export default function SettingsForm({
  settings,
  proxy,
  variant = 'primary',
  actionSize = 'md',
  autoFocus = true,
  showUin = true,
  onSaved,
  onCancel,
}: Props) {
  const [signUrl, setSignUrl] = useState(settings.signUrl);
  const [signToken, setSignToken] = useState('');
  const [appInfo, setAppInfo] = useState(settings.appInfo);
  const [customAppInfo, setCustomAppInfo] = useState<CustomAppInfoDraft>(() => createCustomAppInfoDraft(settings));
  const [customAppInfoErrors, setCustomAppInfoErrors] = useState<CustomAppInfoFieldErrors>();
  const [proxyMode, setProxyMode] = useState<ProxyMode>(proxy?.mode ?? 'system');
  const [proxyUrl, setProxyUrl] = useState(proxy?.url ?? '');
  const [proxyError, setProxyError] = useState<string>();
  const versionInputRef = useRef<HTMLInputElement | null>(null);
  const subAppIdInputRef = useRef<HTMLInputElement | null>(null);
  const proxyInputRef = useRef<HTMLInputElement | null>(null);
  const update = useMutation(core.settings.update.mutationOptions());
  const updatePrefs = useMutation(shell.prefs.update.mutationOptions());
  const errors = fieldErrors(update.error);
  const pending = update.isPending || updatePrefs.isPending;
  const fileSign = isFileSignUrl(signUrl);
  const formError = (update.error && Object.keys(errors).length === 0 ? update.error : undefined) ?? updatePrefs.error;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;

    let validatedCustomAppInfo: SettingsView['customAppInfo'];
    if (appInfo === customAppInfoId) {
      const checked = validateCustomAppInfoDraft(customAppInfo, settings.appInfoOptions);
      if (checked.errors) {
        setCustomAppInfoErrors(checked.errors);
        (checked.firstInvalid === 'version' ? versionInputRef : subAppIdInputRef).current?.focus();
        return;
      }
      validatedCustomAppInfo = checked.value;
    }
    setCustomAppInfoErrors(undefined);

    const trimmedProxyUrl = proxyUrl.trim();
    if (proxy && proxyMode === 'custom' && !isValidProxyUrl(trimmedProxyUrl)) {
      setProxyError('请输入有效的 http://、https://、socks4:// 或 socks5:// 代理地址');
      proxyInputRef.current?.focus();
      return;
    }
    setProxyError(undefined);
    updatePrefs.reset();

    try {
      const next = await update.mutateAsync({
        signUrl,
        signToken: fileSign ? '' : signToken,
        appInfo,
        ...(validatedCustomAppInfo ? { customAppInfo: validatedCustomAppInfo } : {}),
      });
      setSignToken('');
      queryClient.setQueryData(core.settings.get.queryKey(), next);

      if (proxy) {
        const proxyChanged = proxyMode !== proxy.mode || (proxyMode === 'custom' && trimmedProxyUrl !== proxy.url);
        if (proxyChanged) {
          const nextPrefs = await updatePrefs.mutateAsync(
            proxyMode === 'custom' ? { proxyMode: 'custom', proxyUrl: trimmedProxyUrl } : { proxyMode },
          );
          queryClient.setQueryData(shell.prefs.get.queryKey(), nextPrefs);
        }
      }

      onSaved?.();
    } catch {
      // Mutation errors are rendered inline via `errors` / `formError`.
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex w-full flex-col gap-4" noValidate>
      {showUin && (
        <TextField variant={variant} value={settings.uin === null ? '' : String(settings.uin)} isReadOnly>
          <Label>QQ 号</Label>
          <Input className="font-mono text-muted" />
        </TextField>
      )}
      <TextField
        variant={variant}
        value={signUrl}
        onChange={setSignUrl}
        isDisabled={pending}
        isInvalid={errors.signUrl !== undefined}
      >
        <Label>签名服务地址</Label>
        <Input className="font-mono" placeholder="https:// 或 file://" spellCheck={false} autoFocus={autoFocus} />
        <FieldError>{errors.signUrl}</FieldError>
      </TextField>
      {!fileSign && (
        <TextField variant={variant} type="password" value={signToken} onChange={setSignToken} isDisabled={pending}>
          <Label>签名服务 Token</Label>
          <Input placeholder={settings.hasSignToken ? '已设置，留空不变' : ''} />
        </TextField>
      )}
      <AppInfoField
        options={settings.appInfoOptions}
        value={appInfo}
        onChange={(next) => {
          setAppInfo(next);
          if (next !== customAppInfoId) setCustomAppInfoErrors(undefined);
        }}
        custom={customAppInfo}
        onCustomChange={(next) => {
          setCustomAppInfo(next);
          if (customAppInfoErrors) {
            setCustomAppInfoErrors({
              version:
                next.version !== customAppInfo.version || next.platform !== customAppInfo.platform
                  ? undefined
                  : customAppInfoErrors.version,
              subAppId: next.subAppId !== customAppInfo.subAppId ? undefined : customAppInfoErrors.subAppId,
            });
          }
        }}
        variant={variant}
        isDisabled={pending}
        error={errors.appInfo}
        customError={errors.customAppInfo}
        draftErrors={customAppInfoErrors}
        versionInputRef={versionInputRef}
        subAppIdInputRef={subAppIdInputRef}
      />
      {proxy && (
        <div className="flex flex-col gap-2">
          <Select
            variant={variant}
            selectedKey={proxyMode}
            onSelectionChange={(key) => {
              if (key === null) return;
              const next = String(key);
              if (!isProxyMode(next)) return;
              setProxyMode(next);
              setProxyError(undefined);
              if (next === 'custom') requestAnimationFrame(() => proxyInputRef.current?.focus());
            }}
            isDisabled={pending}
          >
            <Label>网络代理</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover className="app-no-drag">
              <ListBox>
                {proxyModes.map((mode) => (
                  <ListBox.Item key={mode} id={mode} textValue={proxyModeLabels[mode]}>
                    {proxyModeLabels[mode]}
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          {proxyMode === 'custom' && (
            <TextField
              variant={variant}
              value={proxyUrl}
              onChange={(value) => {
                setProxyUrl(value);
                if (proxyError) setProxyError(undefined);
              }}
              isDisabled={pending}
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
          )}
        </div>
      )}
      {formError && <p className="text-sm text-danger">{errorMessage(formError)}</p>}
      <div className="flex justify-end gap-2 pt-2">
        {onCancel && (
          <Button variant="ghost" size={actionSize} onPress={onCancel} isDisabled={pending}>
            取消
          </Button>
        )}
        <Button type="submit" variant="primary" size={actionSize} isPending={pending}>
          保存
        </Button>
      </div>
    </form>
  );
}
