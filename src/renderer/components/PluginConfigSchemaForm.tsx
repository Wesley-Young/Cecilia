import type { PluginConfigField, PluginConfigSchema } from '@acidify/cecilia-core/model/extension';
import {
  Button,
  Description,
  FieldError,
  Input,
  Label,
  ListBox,
  Select,
  Switch,
  TextArea,
  TextField,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';

import { errorMessage, queryClient, shell } from '@/lib/rpc';

function StringFieldRow({
  field,
  value,
  onSave,
}: {
  field: Extract<PluginConfigField, { type: 'string' }>;
  value: string;
  onSave: (next: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string>();
  const savingRef = useRef(false);
  const revertingRef = useRef(false);

  useEffect(() => {
    setDraft(value);
    setError(undefined);
  }, [value]);

  const commit = () => {
    if (revertingRef.current) {
      revertingRef.current = false;
      return;
    }
    if (savingRef.current) return;
    const trimmed = draft.trim();
    if (trimmed === value) {
      if (draft !== value) setDraft(value);
      if (error) setError(undefined);
      return;
    }
    if (field.minLength !== undefined && trimmed.length < field.minLength) {
      setError(field.minLength === 1 ? `请输入${field.title}` : `不能少于 ${field.minLength} 个字符`);
      return;
    }
    if (field.maxLength !== undefined && trimmed.length > field.maxLength) {
      setError(`不能超过 ${field.maxLength} 个字符`);
      return;
    }
    setError(undefined);
    savingRef.current = true;
    void onSave(trimmed)
      .then(
        () => {
          if (draft !== trimmed) setDraft(trimmed);
        },
        (err) => toast.danger(errorMessage(err)),
      )
      .finally(() => {
        savingRef.current = false;
      });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      revertingRef.current = true;
      setDraft(value);
      setError(undefined);
      event.currentTarget.blur();
    } else if (event.key === 'Enter' && !field.multiline) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };

  return (
    <TextField
      variant="secondary"
      value={draft}
      onChange={(next) => {
        setDraft(next);
        if (error) setError(undefined);
      }}
      isInvalid={error !== undefined}
    >
      <Label className="font-medium text-xs">{field.title}</Label>
      {field.multiline ? (
        <TextArea
          placeholder={field.placeholder}
          className={field.monospace ? 'font-mono text-xs' : undefined}
          rows={3}
          onBlur={commit}
          onKeyDown={handleKeyDown}
        />
      ) : (
        <Input
          placeholder={field.placeholder}
          className={field.monospace ? 'font-mono text-xs' : undefined}
          onBlur={commit}
          onKeyDown={handleKeyDown}
        />
      )}
      {field.description && !error && <Description className="text-muted text-xs">{field.description}</Description>}
      {error && <FieldError>{error}</FieldError>}
    </TextField>
  );
}

function NumberFieldRow({
  field,
  value,
  onSave,
}: {
  field: Extract<PluginConfigField, { type: 'number' }>;
  value: number;
  onSave: (next: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string>();
  const savingRef = useRef(false);
  const revertingRef = useRef(false);

  useEffect(() => {
    setDraft(String(value));
    setError(undefined);
  }, [value]);

  const commit = () => {
    if (revertingRef.current) {
      revertingRef.current = false;
      return;
    }
    if (savingRef.current) return;
    const trimmed = draft.trim();
    if (trimmed === String(value)) {
      if (draft !== trimmed) setDraft(trimmed);
      if (error) setError(undefined);
      return;
    }
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) {
      setError('请输入有效数字');
      return;
    }
    if (field.min !== undefined && parsed < field.min) {
      setError(`不能小于 ${field.min}`);
      return;
    }
    if (field.max !== undefined && parsed > field.max) {
      setError(`不能大于 ${field.max}`);
      return;
    }
    setError(undefined);
    savingRef.current = true;
    void onSave(parsed)
      .then(
        () => setDraft(String(parsed)),
        (err) => toast.danger(errorMessage(err)),
      )
      .finally(() => {
        savingRef.current = false;
      });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      revertingRef.current = true;
      setDraft(String(value));
      setError(undefined);
      event.currentTarget.blur();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };

  return (
    <TextField
      variant="secondary"
      value={draft}
      onChange={(next) => {
        setDraft(next);
        if (error) setError(undefined);
      }}
      isInvalid={error !== undefined}
    >
      <Label className="font-medium text-xs">{field.title}</Label>
      <Input
        type="number"
        min={field.min}
        max={field.max}
        step={field.step}
        className="tabular-nums"
        onBlur={commit}
        onKeyDown={handleKeyDown}
      />
      {field.description && !error && <Description className="text-muted text-xs">{field.description}</Description>}
      {error && <FieldError>{error}</FieldError>}
    </TextField>
  );
}

function SecretFieldRow({
  extensionId,
  fieldKey,
  field,
  hasValue,
}: {
  extensionId: string;
  fieldKey: string;
  field: Extract<PluginConfigField, { type: 'secret' }>;
  hasValue: boolean;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState('');
  const setSecret = useMutation(
    shell.extensions.setSchemaSecret.mutationOptions({
      onSuccess: (next, variables) => {
        setDraft('');
        queryClient.setQueryData(shell.extensions.schemaSecretStatus.queryKey({ id: extensionId }), next);
        toast(variables.value.trim() ? `已保存${field.title}` : `已清除${field.title}`);
      },
      onError: (err) => toast.danger(errorMessage(err)),
    }),
  );

  const trimmed = draft.trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || setSecret.isPending) return;
    setSecret.mutate({ id: extensionId, key: fieldKey, value: trimmed });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5" noValidate>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="font-medium text-foreground text-xs">
          {field.title}
        </label>
        {hasValue && (
          <Button
            variant="ghost"
            size="sm"
            isDisabled={setSecret.isPending}
            onPress={() => setSecret.mutate({ id: extensionId, key: fieldKey, value: '' })}
            className="h-6 px-2 text-muted text-xs hover:text-danger"
          >
            清除
          </Button>
        )}
      </div>
      <div className="flex items-center gap-2">
        <TextField
          variant="secondary"
          type="password"
          value={draft}
          onChange={setDraft}
          aria-label={field.title}
          className="flex-1"
        >
          <Input
            id={inputId}
            className="font-mono text-xs"
            placeholder={hasValue ? '已设置，留空不变' : (field.placeholder ?? '输入密钥')}
            spellCheck={false}
            autoComplete="off"
          />
        </TextField>
        <Button
          type="submit"
          variant={trimmed ? 'primary' : 'secondary'}
          size="sm"
          isDisabled={!trimmed}
          isPending={setSecret.isPending}
          className="shrink-0"
        >
          保存
        </Button>
      </div>
      {field.description && <p className="text-muted text-xs">{field.description}</p>}
    </form>
  );
}

function StringListFieldRow({
  field,
  values,
  onSave,
}: {
  field: Extract<PluginConfigField, { type: 'string-list' }>;
  values: readonly string[];
  onSave: (next: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const canAdd = Boolean(draft.trim()) && (field.maxItems === undefined || values.length < field.maxItems) && !saving;

  const addItem = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !canAdd) return;
    setSaving(true);
    void onSave([...values, trimmed])
      .then(
        () => setDraft(''),
        (err) => toast.danger(errorMessage(err)),
      )
      .finally(() => setSaving(false));
  };

  const removeItem = (target: string) => {
    if (saving) return;
    setSaving(true);
    const index = values.indexOf(target);
    if (index === -1) {
      setSaving(false);
      return;
    }
    const next = values.filter((_, i) => i !== index);
    void onSave(next)
      .catch((err) => toast.danger(errorMessage(err)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex flex-col gap-2">
      <div>
        <div className="font-medium text-foreground text-xs">{field.title}</div>
        {field.description && <p className="mt-0.5 text-muted text-xs">{field.description}</p>}
      </div>
      <form onSubmit={addItem} className="flex items-center gap-2">
        <TextField variant="secondary" value={draft} onChange={setDraft} className="flex-1">
          <Input placeholder={field.placeholder ?? '输入后添加'} />
        </TextField>
        <Button type="submit" variant="secondary" size="sm" isIconOnly aria-label="添加" isDisabled={!canAdd}>
          <Plus className="size-3.5" aria-hidden="true" />
        </Button>
      </form>
      {values.length > 0 && (
        <ul className="flex flex-col gap-1">
          {values.map((item) => (
            <li
              key={item}
              className="flex items-center justify-between gap-2 rounded-lg bg-default px-2.5 py-1.5 text-xs"
            >
              <span className="min-w-0 flex-1 truncate text-foreground">{item}</span>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label="删除"
                isDisabled={saving}
                onPress={() => removeItem(item)}
                className="size-6 shrink-0 text-muted hover:text-danger"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Auto-generated settings form for plugins declaring `manifest.configSchema`. */
export function PluginConfigSchemaForm({
  extensionId,
  schema,
  config,
  updateConfig,
}: {
  extensionId: string;
  schema: PluginConfigSchema;
  config: Record<string, unknown>;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const entries = useMemo(() => Object.entries(schema), [schema]);
  const hasSecretFields = useMemo(() => entries.some(([, field]) => field.type === 'secret'), [entries]);
  const secretStatusQuery = useQuery({
    ...shell.extensions.schemaSecretStatus.queryOptions({ id: extensionId }),
    enabled: hasSecretFields,
  });
  const secretStatus = secretStatusQuery.data ?? {};

  return (
    <div className="flex flex-col gap-4">
      {entries.map(([key, field]) => {
        switch (field.type) {
          case 'boolean': {
            const current = typeof config[key] === 'boolean' ? config[key] : (field.default ?? false);
            return (
              <div key={key} className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-foreground text-sm">{field.title}</div>
                  {field.description && <p className="mt-0.5 text-muted text-xs">{field.description}</p>}
                </div>
                <Switch
                  aria-label={field.title}
                  size="sm"
                  isSelected={current}
                  onChange={(selected) => void updateConfig({ [key]: selected })}
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                  </Switch.Content>
                </Switch>
              </div>
            );
          }
          case 'string': {
            const current = typeof config[key] === 'string' ? config[key] : (field.default ?? '');
            return (
              <StringFieldRow
                key={key}
                field={field}
                value={current}
                onSave={(next) => updateConfig({ [key]: next })}
              />
            );
          }
          case 'number': {
            const current =
              typeof config[key] === 'number' && Number.isFinite(config[key]) ? config[key] : (field.default ?? 0);
            return (
              <NumberFieldRow
                key={key}
                field={field}
                value={current}
                onSave={(next) => updateConfig({ [key]: next })}
              />
            );
          }
          case 'enum': {
            const fallback = field.default ?? field.options[0]?.value ?? '';
            const current =
              typeof config[key] === 'string' && field.options.some((opt) => opt.value === config[key])
                ? config[key]
                : fallback;
            return (
              <div key={key} className="flex flex-col gap-1.5">
                <Select
                  variant="secondary"
                  value={current}
                  onChange={(selected) => {
                    if (typeof selected === 'string') void updateConfig({ [key]: selected });
                  }}
                >
                  <Label className="font-medium text-xs">{field.title}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover className="app-no-drag">
                    <ListBox>
                      {field.options.map((option) => (
                        <ListBox.Item key={option.value} id={option.value} textValue={option.label}>
                          {option.label}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
                {field.description && <p className="text-muted text-xs">{field.description}</p>}
              </div>
            );
          }
          case 'secret':
            return (
              <SecretFieldRow
                key={key}
                extensionId={extensionId}
                fieldKey={key}
                field={field}
                hasValue={Boolean(secretStatus[key])}
              />
            );
          case 'string-list': {
            const raw = config[key];
            const current =
              Array.isArray(raw) && raw.every((item) => typeof item === 'string')
                ? (raw as string[])
                : [...(field.default ?? [])];
            return (
              <StringListFieldRow
                key={key}
                field={field}
                values={current}
                onSave={(next) => updateConfig({ [key]: next })}
              />
            );
          }
          default:
            return null;
        }
      })}
    </div>
  );
}
