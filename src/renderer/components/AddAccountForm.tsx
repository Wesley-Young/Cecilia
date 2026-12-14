import type { SettingsView } from '@acidify/cecilia-core/model/settings';
import { Button, FieldError, Input, Label, ListBox, Select, TextField, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';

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
  const add = useMutation({
    ...shell.accounts.add.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.accounts.state.queryKey(), next);
      toast('已添加账号');
      onAdded?.();
    },
  });
  const errors = fieldErrors(add.error);
  const canReuseToken =
    Boolean(sourceProfileId) && settings.hasSignToken && signUrl.trim() !== '' && signUrl.trim() === settings.signUrl;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate({
      uin: uin === '' ? Number.NaN : Number(uin),
      signUrl,
      signToken,
      ...(canReuseToken && signToken.trim() === '' && sourceProfileId ? { copySignTokenFrom: sourceProfileId } : {}),
      appInfo,
    });
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-4" noValidate>
      <TextField
        variant={variant}
        value={uin}
        onChange={(value) => setUin(value.replace(/\D/g, ''))}
        isInvalid={errors.uin !== undefined}
      >
        <Label>QQ 号</Label>
        <Input className="font-mono" inputMode="numeric" autoFocus={autoFocus} />
        <FieldError>{errors.uin}</FieldError>
      </TextField>
      <TextField variant={variant} value={signUrl} onChange={setSignUrl} isInvalid={errors.signUrl !== undefined}>
        <Label>签名服务地址</Label>
        <Input className="font-mono" placeholder="https://" spellCheck={false} />
        <FieldError>{errors.signUrl}</FieldError>
      </TextField>
      <TextField variant={variant} type="password" value={signToken} onChange={setSignToken}>
        <Label>签名服务 Token</Label>
        <Input placeholder={canReuseToken ? '留空沿用当前 Token' : ''} />
      </TextField>
      <Select
        variant={variant}
        selectedKey={appInfo}
        onSelectionChange={(key) => key !== null && setAppInfo(String(key))}
        isInvalid={errors.appInfo !== undefined}
      >
        <Label>协议版本</Label>
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover className="app-no-drag">
          <ListBox>
            {settings.appInfoOptions.map((option) => (
              <ListBox.Item key={option.id} id={option.id} textValue={option.label}>
                {option.label}
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
        <FieldError>{errors.appInfo}</FieldError>
      </Select>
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
