import { Button, Input, Label, ListBox, Modal, Select, TextField, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';

import type { Friend } from '#core/model/contact.ts';
import type { FriendNotification } from '#core/model/notification.ts';
import PeerAvatar from '@/components/PeerAvatar';
import { core, errorMessage } from '@/lib/rpc';

const profileStaleTime = 5 * 60 * 1000;

const fromRemarkPattern = /我是来自([^，,。！？!?；;]+)的\s*([^，,。！？!?；;]+)/;
const directRemarkPattern = /我是(?!来自)\s*([^，,。！？!?；;]+)/;

/**
 * Extracts a default remark from a single-line friend verification comment, preferring `我是来自...的xxx` over
 * `我是xxx`.
 */
function extractRemarkFromComment(comment: string): string {
  const line = comment.trim();
  if (!line || /[\r\n]/.test(line)) return '';
  const fromRemark = line.match(fromRemarkPattern)?.[2]?.trim();
  if (fromRemark) return fromRemark;
  return line.match(directRemarkPattern)?.[1]?.trim() ?? '';
}

interface FriendCategoryOption {
  id: number;
  name: string;
}

/** Server friend categories inferred from the friend list, excluding synthetic categories like robots. */
function friendCategories(friends: readonly Friend[]): FriendCategoryOption[] {
  const byId = new Map<number, string>();
  for (const friend of friends) {
    if (friend.categoryId < 0 || friend.categoryId > 0x7fffffff) continue;
    const existing = byId.get(friend.categoryId);
    if (!existing) byId.set(friend.categoryId, friend.category);
  }
  if (!byId.has(0)) byId.set(0, '');
  return [...byId.entries()]
    .sort(([a], [b]) => a - b)
    .map(([id, name]) => ({
      id,
      name: name || (id === 0 ? '未分组' : `分组 ${id}`),
    }));
}

interface Props {
  request: FriendNotification;
  name: string;
  friends: readonly Friend[];
  online: boolean;
  onClose: () => void;
}

/** Modal dialog for configuring a friend's remark and category before accepting a friend request. */
export default function AcceptFriendDialog({ request, name: initialName, friends, online, onClose }: Props) {
  const [remark, setRemark] = useState(() => extractRemarkFromComment(request.comment));
  const [categoryId, setCategoryId] = useState(0);
  const categories = useMemo(() => friendCategories(friends), [friends]);
  const acceptMutation = useMutation(core.contacts.handleFriendRequest.mutationOptions());

  const profile = useQuery({
    ...core.contacts.profile.queryOptions({ uin: request.initiatorUin }, { staleTime: profileStaleTime }),
    enabled: request.initiatorUin > 0 && initialName === String(request.initiatorUin),
  });
  const displayName = profile.data?.nickname || initialName;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!online || acceptMutation.isPending) return;
    const trimmedRemark = remark.trim();
    acceptMutation.mutate(
      {
        initiatorUid: request.initiatorUid,
        accept: true,
        isFiltered: request.isFiltered,
        initiatorUin: request.initiatorUin > 0 ? request.initiatorUin : undefined,
        remark: trimmedRemark || undefined,
        categoryId,
      },
      {
        onSuccess: (result) => {
          if (result?.remarkFailed && result?.categoryFailed) {
            toast.danger('已同意好友申请，但设置备注和分组失败');
          } else if (result?.remarkFailed) {
            toast.danger('已同意好友申请，但设置备注失败');
          } else if (result?.categoryFailed) {
            toast.danger('已同意好友申请，但设置分组失败');
          } else {
            toast('已同意好友申请');
          }
          onClose();
        },
      },
    );
  };

  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open && !acceptMutation.isPending) onClose();
      }}
      isDismissable={!acceptMutation.isPending}
      className="app-no-drag"
    >
      <Modal.Container>
        <Modal.Dialog className="w-88 max-w-[calc(100vw-2rem)]">
          <form onSubmit={submit} noValidate>
            <Modal.Header>
              <Modal.Heading>同意好友申请</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="flex flex-col gap-4">
              <div className="flex items-center gap-3 rounded-xl bg-default/50 px-3 py-2.5">
                <PeerAvatar peer={{ scene: 'friend', uin: request.initiatorUin }} name={displayName} size="sm" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium text-foreground text-sm">{displayName}</span>
                  {request.initiatorUin > 0 && (
                    <span className="truncate font-mono text-muted text-xs">{request.initiatorUin}</span>
                  )}
                </div>
              </div>
              <TextField
                variant="secondary"
                value={remark}
                onChange={(value) => {
                  setRemark(value);
                  if (acceptMutation.isError) acceptMutation.reset();
                }}
                isDisabled={acceptMutation.isPending}
              >
                <Label>备注</Label>
                <Input placeholder="可选" autoFocus />
              </TextField>
              <Select
                variant="secondary"
                selectedKey={String(categoryId)}
                onSelectionChange={(key) => {
                  if (key !== null) setCategoryId(Number(key));
                }}
                isDisabled={acceptMutation.isPending}
              >
                <Label>分组</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover className="app-no-drag">
                  <ListBox>
                    {categories.map((category) => (
                      <ListBox.Item key={category.id} id={String(category.id)} textValue={category.name}>
                        {category.name}
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              {acceptMutation.isError && <p className="text-danger text-sm">{errorMessage(acceptMutation.error)}</p>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" onPress={onClose} isDisabled={acceptMutation.isPending}>
                取消
              </Button>
              <Button type="submit" variant="primary" isDisabled={!online} isPending={acceptMutation.isPending}>
                同意
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
