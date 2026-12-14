import type { SettingsView } from '@acidify/cecilia-core/model/settings';
import { Button, FieldError, Input, Label, ListBox, Select, TextField } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';

import { core, errorMessage, fieldErrors, queryClient } from '@/lib/rpc';

interface Props {
  settings: SettingsView;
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
  const update = useMutation(
    core.settings.update.mutationOptions({
      onSuccess: async (next) => {
        setSignToken('');
        queryClient.setQueryData(core.settings.get.queryKey(), next);
        onSaved?.();
      },
    }),
  );
  const errors = fieldErrors(update.error);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    update.mutate({ signUrl, signToken, appInfo });
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-4" noValidate>
      {showUin && (
        <TextField variant={variant} value={settings.uin === null ? '' : String(settings.uin)} isReadOnly>
          <Label>QQ 号</Label>
          <Input className="font-mono text-muted" />
        </TextField>
      )}
      <TextField variant={variant} value={signUrl} onChange={setSignUrl} isInvalid={errors.signUrl !== undefined}>
        <Label>签名服务地址</Label>
        <Input className="font-mono" placeholder="https://" spellCheck={false} autoFocus={autoFocus} />
        <FieldError>{errors.signUrl}</FieldError>
      </TextField>
      <TextField variant={variant} type="password" value={signToken} onChange={setSignToken}>
        <Label>签名服务 Token</Label>
        <Input placeholder={settings.hasSignToken ? '已设置，留空不变' : ''} />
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
      {update.error && Object.keys(errors).length === 0 && (
        <p className="text-sm text-danger">{errorMessage(update.error)}</p>
      )}
      <div className="flex justify-end gap-2 pt-2">
        {onCancel && (
          <Button variant="ghost" size={actionSize} onPress={onCancel} isDisabled={update.isPending}>
            取消
          </Button>
        )}
        <Button type="submit" variant="primary" size={actionSize} isPending={update.isPending}>
          保存
        </Button>
      </div>
    </form>
  );
}
