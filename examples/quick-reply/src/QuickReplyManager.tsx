import { Button, Separator, SettingRow, Stack, Switch, TextField, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { type FormEvent, useState } from 'react';

import {
  defaultQuickReplies,
  isDefaultQuickReplies,
  maxQuickReplyCount,
  type QuickReplyConfig,
  validateQuickReplyText,
} from './config.ts';
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, TrashIcon } from './icons.tsx';

export interface QuickReplyManagerProps {
  config: QuickReplyConfig;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
  compact?: boolean;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '保存失败，请重试';
}

export function QuickReplyManager({ config, updateConfig, compact = false }: QuickReplyManagerProps) {
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | undefined>();
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editError, setEditError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);

  const activeEditIndex = editingIndex !== null && editingIndex < config.replies.length ? editingIndex : null;
  const reachedLimit = config.replies.length >= maxQuickReplyCount;

  const persist = async (patch: Record<string, unknown>, successMessage?: string): Promise<boolean> => {
    setSaving(true);
    try {
      await updateConfig(patch);
      if (successMessage) toast(successMessage);
      return true;
    } catch (error) {
      toast.danger(errorMessageOf(error));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAutoSend = (selected: boolean) => {
    if (saving) return;
    void persist({ autoSend: selected });
  };

  const handleAdd = async (event?: FormEvent) => {
    event?.preventDefault();
    if (saving) return;
    if (reachedLimit) {
      setDraftError(`最多添加 ${maxQuickReplyCount} 条快捷回复`);
      return;
    }
    const check = validateQuickReplyText(draft, config.replies);
    if (!check.ok) {
      setDraftError(check.message);
      return;
    }
    const ok = await persist({ replies: [...config.replies, check.text] }, '已添加快捷回复');
    if (ok) {
      setDraft('');
      setDraftError(undefined);
    }
  };

  const startEdit = (index: number) => {
    const current = config.replies[index];
    if (current === undefined) return;
    setEditingIndex(index);
    setEditDraft(current);
    setEditError(undefined);
  };

  const cancelEdit = () => {
    setEditingIndex(null);
    setEditDraft('');
    setEditError(undefined);
  };

  const saveEdit = async () => {
    if (saving || activeEditIndex === null) return;
    const check = validateQuickReplyText(editDraft, config.replies, activeEditIndex);
    if (!check.ok) {
      setEditError(check.message);
      return;
    }
    if (check.text === config.replies[activeEditIndex]) {
      cancelEdit();
      return;
    }
    const next = [...config.replies];
    next[activeEditIndex] = check.text;
    const ok = await persist({ replies: next }, '已更新快捷回复');
    if (ok) cancelEdit();
  };

  const moveItem = async (index: number, delta: -1 | 1) => {
    if (saving) return;
    const target = index + delta;
    if (target < 0 || target >= config.replies.length) return;
    const next = [...config.replies];
    const [moved] = next.splice(index, 1);
    if (moved === undefined) return;
    next.splice(target, 0, moved);
    const ok = await persist({ replies: next });
    if (ok && activeEditIndex !== null) {
      if (activeEditIndex === index) setEditingIndex(target);
      else if (activeEditIndex === target) setEditingIndex(index);
    }
  };

  const removeItem = async (index: number) => {
    if (saving) return;
    const next = config.replies.filter((_, i) => i !== index);
    const ok = await persist({ replies: next }, '已删除快捷回复');
    if (!ok || activeEditIndex === null) return;
    if (activeEditIndex === index) cancelEdit();
    else if (activeEditIndex > index) setEditingIndex(activeEditIndex - 1);
  };

  const restoreDefaults = async () => {
    if (saving) return;
    const ok = await persist({ replies: [...defaultQuickReplies] }, '已恢复默认快捷回复');
    if (ok) cancelEdit();
  };

  const showRestoreButton = !isDefaultQuickReplies(config.replies);

  return (
    <Stack
      direction="vertical"
      gap={compact ? 'sm' : 'md'}
      className={compact ? 'qr-manager qr-manager--compact' : 'qr-manager'}
    >
      <SettingRow title="点击后直接发送" description="关闭时点击仅插入输入框">
        <Switch
          isSelected={config.autoSend}
          isDisabled={saving}
          onChange={handleToggleAutoSend}
          aria-label="点击后直接发送"
        />
      </SettingRow>

      <Separator />

      <form
        className="qr-add-form"
        onSubmit={(event) => {
          void handleAdd(event);
        }}
        noValidate
      >
        <div className="qr-add-field">
          <TextField
            value={draft}
            onChange={(value) => {
              setDraft(value);
              if (draftError) setDraftError(undefined);
            }}
            placeholder={reachedLimit ? `已达上限（${maxQuickReplyCount} 条）` : '添加新的快捷回复'}
            isDisabled={saving || reachedLimit}
            errorMessage={draftError}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void handleAdd();
              }
            }}
          />
        </div>
        <Button
          type="submit"
          variant={activeEditIndex === null ? 'primary' : 'secondary'}
          size="sm"
          isDisabled={saving || reachedLimit || !draft.trim()}
          isPending={saving && activeEditIndex === null}
          className="qr-add-submit"
        >
          添加
        </Button>
      </form>

      {config.replies.length === 0 ? (
        <div className="qr-empty">
          <p className="qr-empty-text">还没有配置快捷回复</p>
          <Button variant="secondary" size="sm" isDisabled={saving} onPress={() => void restoreDefaults()}>
            恢复默认
          </Button>
        </div>
      ) : (
        <div className="qr-editor-list" role="list" aria-label="快捷回复列表">
          {config.replies.map((reply, index) => {
            const isEditing = activeEditIndex === index;
            if (isEditing) {
              return (
                <div key={reply} role="listitem" className="qr-editor-row qr-editor-row--editing">
                  <TextField
                    value={editDraft}
                    onChange={(value) => {
                      setEditDraft(value);
                      if (editError) setEditError(undefined);
                    }}
                    placeholder="输入快捷回复内容"
                    isDisabled={saving}
                    errorMessage={editError}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void saveEdit();
                      }
                    }}
                  />
                  <Stack direction="horizontal" gap="xs" justify="end">
                    <Button variant="secondary" size="sm" isDisabled={saving} onPress={cancelEdit}>
                      取消
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      isDisabled={saving || !editDraft.trim()}
                      isPending={saving}
                      onPress={() => void saveEdit()}
                    >
                      保存
                    </Button>
                  </Stack>
                </div>
              );
            }

            return (
              <div key={reply} role="listitem" className="qr-editor-row">
                <span className="qr-editor-text" title={reply}>
                  {reply}
                </span>
                <div className="qr-row-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    isDisabled={saving || index === 0}
                    aria-label="上移"
                    className="qr-icon-btn"
                    onPress={() => void moveItem(index, -1)}
                  >
                    <ArrowUpIcon className="qr-icon--sm" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    isDisabled={saving || index === config.replies.length - 1}
                    aria-label="下移"
                    className="qr-icon-btn"
                    onPress={() => void moveItem(index, 1)}
                  >
                    <ArrowDownIcon className="qr-icon--sm" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    isDisabled={saving}
                    aria-label="编辑"
                    className="qr-icon-btn"
                    onPress={() => startEdit(index)}
                  >
                    <PencilIcon className="qr-icon--sm" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    isDisabled={saving}
                    aria-label="删除"
                    className="qr-icon-btn qr-icon-btn--danger"
                    onPress={() => void removeItem(index)}
                  >
                    <TrashIcon className="qr-icon--sm" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {config.replies.length > 0 && (
        <Stack direction="horizontal" align="center" justify="between" className="qr-manager-footer">
          <span className="qr-count">
            共 {config.replies.length} / {maxQuickReplyCount} 条
          </span>
          {showRestoreButton ? (
            <Button variant="ghost" size="sm" isDisabled={saving} onPress={() => void restoreDefaults()}>
              恢复默认
            </Button>
          ) : null}
        </Stack>
      )}
    </Stack>
  );
}
