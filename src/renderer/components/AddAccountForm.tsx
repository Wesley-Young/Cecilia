import { customAppInfoId, isFileSignUrl, type SettingsView } from '@acidify/cecilia-core/model/settings';
import { Button, FieldError, Input, Label, TextField } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';

import AppInfoField, {
  type CustomAppInfoDraft,
  type CustomAppInfoFieldErrors,
  createCustomAppInfoDraft,
  validateCustomAppInfoDraft,
} from '@/components/AppInfoField';
import { errorMessage, fieldErrors, queryClient, shell } from '@/lib/rpc';

interface Props {
  settings: SettingsView;
  /** Optional QQ number to prefill, e.g. when adding an account detected during a mismatched QR scan. */
  initialUin?: string | undefined;
  /** Active profile id used to prefill sign settings; when set and the URL stays unchanged, its token can be reused. */
  sourceProfileId?: string | null | undefined;
  /** Use `secondary` when the form sits inside a `bg-surface` card or modal dialog. */
  variant?: 'primary' | 'secondary';
  /** Use `secondary` inside modal dialogs to match other dialog footers; defaults to `ghost` in inline flows. */
  cancelVariant?: 'ghost' | 'secondary';
  autoFocus?: boolean;
  onAdded?: () => void;
  onCancel?: () => void;
}

/** Creates a new isolated account profile and switches to it without modifying any existing account's data. */
export default function AddAccountForm({
  settings,
  initialUin,
  sourceProfileId,
  variant = 'primary',
  cancelVariant = 'ghost',
  autoFocus = true,
  onAdded,
  onCancel,
}: Props) {
  const [uin, setUin] = useState(initialUin ?? '');
  const [signUrl, setSignUrl] = useState(settings.signUrl);
  const [signToken, setSignToken] = useState('');
  const [appInfo, setAppInfo] = useState(settings.appInfo);
  const [customAppInfo, setCustomAppInfo] = useState<CustomAppInfoDraft>(() => createCustomAppInfoDraft(settings));
  const [customAppInfoErrors, setCustomAppInfoErrors] = useState<CustomAppInfoFieldErrors>();
  const versionInputRef = useRef<HTMLInputElement | null>(null);
  const subAppIdInputRef = useRef<HTMLInputElement | null>(null);
  const add = useMutation({
    ...shell.accounts.add.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.accounts.state.queryKey(), next);
      onAdded?.();
    },
  });
  const errors = fieldErrors(add.error);
  const fileSign = isFileSignUrl(signUrl);
  const canReuseToken =
    !fileSign &&
    Boolean(sourceProfileId) &&
    settings.hasSignToken &&
    signUrl.trim() !== '' &&
    signUrl.trim() === settings.signUrl;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (add.isPending) return;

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

    add.mutate({
      uin: uin === '' ? Number.NaN : Number(uin),
      signUrl,
      signToken: fileSign ? '' : signToken,
      ...(canReuseToken && signToken.trim() === '' && sourceProfileId ? { copySignTokenFrom: sourceProfileId } : {}),
      appInfo,
      ...(validatedCustomAppInfo ? { customAppInfo: validatedCustomAppInfo } : {}),
    });
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-4" noValidate>
      <TextField
        variant={variant}
        value={uin}
        onChange={(value) => setUin(value.replace(/\D/g, ''))}
        isDisabled={add.isPending}
        isInvalid={errors.uin !== undefined}
      >
        <Label>QQ 号</Label>
        <Input className="font-mono" inputMode="numeric" autoFocus={autoFocus} />
        <FieldError>{errors.uin}</FieldError>
      </TextField>
      <TextField
        variant={variant}
        value={signUrl}
        onChange={setSignUrl}
        isDisabled={add.isPending}
        isInvalid={errors.signUrl !== undefined}
      >
        <Label>签名服务地址</Label>
        <Input className="font-mono" placeholder="https:// 或 file://" spellCheck={false} />
        <FieldError>{errors.signUrl}</FieldError>
      </TextField>
      {!fileSign && (
        <TextField
          variant={variant}
          type="password"
          value={signToken}
          onChange={setSignToken}
          isDisabled={add.isPending}
        >
          <Label>签名服务 Token</Label>
          <Input placeholder={canReuseToken ? '留空沿用当前 Token' : ''} />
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
        isDisabled={add.isPending}
        error={errors.appInfo}
        customError={errors.customAppInfo}
        draftErrors={customAppInfoErrors}
        versionInputRef={versionInputRef}
        subAppIdInputRef={subAppIdInputRef}
      />
      {add.error && Object.keys(errors).length === 0 && (
        <p className="text-sm text-danger">{errorMessage(add.error)}</p>
      )}
      <div className="flex justify-end gap-2 pt-2">
        {onCancel && (
          <Button variant={cancelVariant} onPress={onCancel} isDisabled={add.isPending}>
            取消
          </Button>
        )}
        <Button type="submit" variant="primary" isPending={add.isPending}>
          添加账号
        </Button>
      </div>
    </form>
  );
}
