import { type GroupMember, maxMemberTitleBytes, utf8ByteLength } from '@acidify/cecilia-core/model/contact';
import { Button, Description, FieldError, Input, Modal, TextField, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';

import { core, errorMessage } from '@/lib/rpc';

interface Props {
  group: number;
  member: GroupMember;
  onClose: () => void;
}

/** Grants or clears a group member's special title; QQ limits titles to 18 UTF-8 bytes. */
export default function EditTitleDialog({ group, member, onClose }: Props) {
  const [title, setTitle] = useState(member.title);
  const save = useMutation(core.contacts.setMemberTitle.mutationOptions());
  const trimmed = title.trim();
  const bytes = utf8ByteLength(trimmed);
  const tooLong = bytes > maxMemberTitleBytes;
  const error = tooLong
    ? `群头衔不能超过 ${maxMemberTitleBytes} 字节`
    : save.error
      ? errorMessage(save.error)
      : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (tooLong) return;
    save.mutate(
      { group, uin: member.uin, title: trimmed },
      {
        onSuccess: () => {
          toast(trimmed ? '已授予群头衔' : '已清除群头衔');
          onClose();
        },
      },
    );
  };

  return (
    <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-80">
          <form onSubmit={submit} noValidate>
            <Modal.Header>
              <Modal.Heading>授予群头衔</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <TextField
                variant="secondary"
                aria-label="群头衔"
                value={title}
                onChange={(value) => {
                  setTitle(value);
                  if (save.isError) save.reset();
                }}
                isInvalid={tooLong || save.isError}
              >
                <Input placeholder={member.title ? '留空清除头衔' : '输入群头衔'} autoFocus />
                <Description className="flex items-center justify-between tabular-nums">
                  <span>最多 6 个汉字，留空清除</span>
                  <span className={tooLong ? 'text-danger' : undefined}>
                    {bytes}/{maxMemberTitleBytes} 字节
                  </span>
                </Description>
                <FieldError>{error}</FieldError>
              </TextField>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" onPress={onClose}>
                取消
              </Button>
              <Button type="submit" variant="primary" isDisabled={tooLong} isPending={save.isPending}>
                保存
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
