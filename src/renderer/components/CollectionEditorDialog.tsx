import type { CollectionCustomGroup } from '@acidify/cecilia-core/model/collection';
import { Button, Input, Label, ListBox, Modal, Select, TextArea, TextField, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useState } from 'react';

import { type CollectionEditorState, invalidateCollectionsQueries } from '@/lib/collections';
import { core, errorMessage } from '@/lib/rpc';

interface Props {
  editor: CollectionEditorState | null;
  groups: readonly CollectionCustomGroup[];
  online: boolean;
  onClose: () => void;
  onSaved?: (cid?: string) => void;
}

export default function CollectionEditorDialog({ editor, groups, online, onClose, onSaved }: Props) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [groupId, setGroupId] = useState('0');

  useEffect(() => {
    if (!editor) return;
    setTitle(editor.initialTitle ?? '');
    setText(editor.initialText ?? '');
    setGroupId(String(editor.initialGroupId ?? 0));
  }, [editor]);

  const createMutation = useMutation({
    ...core.collections.createText.mutationOptions(),
    onSuccess: (result) => {
      invalidateCollectionsQueries(result.cid);
      toast('已新建收藏');
      onSaved?.(result.cid);
      onClose();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const updateMutation = useMutation({
    ...core.collections.updateText.mutationOptions(),
    onSuccess: () => {
      invalidateCollectionsQueries(editor?.cid);
      toast('收藏已更新');
      onSaved?.(editor?.cid);
      onClose();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const submitting = createMutation.isPending || updateMutation.isPending;
  const canSubmit = online && !submitting && Boolean(title.trim() || text.trim());

  const submit = () => {
    if (!editor || !canSubmit) return;
    const numericGroupId = Number(groupId) || 0;
    if (editor.mode === 'edit' && editor.cid) {
      updateMutation.mutate({
        cid: editor.cid,
        title: title.trim(),
        text: text.trim(),
        customGroupId: numericGroupId,
      });
    } else {
      createMutation.mutate({
        title: title.trim() || undefined,
        text: text.trim(),
        customGroupId: numericGroupId > 0 ? numericGroupId : undefined,
      });
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  };

  const heading = editor?.mode === 'edit' ? '编辑收藏' : '新建收藏';

  return (
    <Modal.Backdrop
      isOpen={editor !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      isDismissable={!submitting}
      className="app-no-drag"
    >
      <Modal.Container placement="center">
        <Modal.Dialog aria-label={heading} className="w-[34rem] max-w-[calc(100vw-2rem)]">
          <Modal.Header>
            <Modal.Heading>{heading}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-3.5" onKeyDown={onKeyDown}>
            <TextField value={title} onChange={setTitle} isDisabled={submitting}>
              <Label className="font-medium text-xs text-muted">标题（可选）</Label>
              <Input autoFocus placeholder="输入标题" maxLength={200} />
            </TextField>

            <TextField value={text} onChange={setText} isDisabled={submitting}>
              <Label className="font-medium text-xs text-muted">内容</Label>
              <TextArea placeholder="写点什么…（Cmd/Ctrl + Enter 保存）" rows={7} className="resize-y" />
            </TextField>

            {groups.length > 0 && (
              <Select
                aria-label="自定义分组"
                value={groupId}
                onChange={(key) => {
                  if (key !== null) setGroupId(String(key));
                }}
                isDisabled={submitting}
              >
                <Label className="font-medium text-xs text-muted">分组</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    <ListBox.Item id="0" textValue="未分组">
                      未分组
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                    {groups.map((group) => (
                      <ListBox.Item key={group.groupId} id={String(group.groupId)} textValue={group.name}>
                        {group.name}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" isDisabled={submitting} onPress={onClose}>
              取消
            </Button>
            <Button variant="primary" isDisabled={!canSubmit} isPending={submitting} onPress={submit}>
              {editor?.mode === 'edit' ? '保存' : '创建'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
