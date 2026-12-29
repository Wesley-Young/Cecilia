import {
  type Friend,
  type FriendCategory,
  friendCategoryLabel,
  friendName,
  type Group,
  type GroupCategoriesState,
  groupName,
  isRobotUin,
  robotCategoryName,
  sortGroupCategories,
} from '@acidify/cecilia-core/model/contact';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button, Chip, Dropdown, Input, Label, Separator, Spinner, TextField, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderCog,
  Heart,
  Megaphone,
  MessageCircle,
  MicOff,
  Pencil,
  Users,
  X,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useMemo, useState } from 'react';

import CategoriesDialog from '@/components/CategoriesDialog';
import { ExtensionSlot } from '@/components/ExtensionSlot';
import GroupAnnouncementsDialog from '@/components/GroupAnnouncementsDialog';
import PeerAvatar from '@/components/PeerAvatar';
import { AccountLevel, CopyButton, GenderAgeChip, locationOf, useProfile } from '@/components/ProfileCard';
import { friendCategories } from '@/lib/contacts';
import { fullDate } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';

function EmptyDetail() {
  return (
    <section className="app-drag flex min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-background text-muted motion-safe:animate-view-enter">
      <Users className="size-10 opacity-40" />
      <p className="text-sm">选择一个联系人</p>
    </section>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="selectable min-w-0 truncate text-right">{children}</dd>
    </div>
  );
}

/** Optional detail row that expands smoothly if async profile data arrives, instead of flashing a skeleton that collapses. */
function CollapsibleDetailRow({ open, label, children }: { open: boolean; label: string; children: ReactNode }) {
  return (
    <div
      className="collapsible-row"
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      <div className="collapsible-row__inner">
        <div className="flex items-center justify-between gap-4 border-separator border-t py-2.5">
          <dt className="shrink-0 text-muted">{label}</dt>
          <dd className="selectable min-w-0 truncate text-right">{children}</dd>
        </div>
      </div>
    </div>
  );
}

function RemarkRow({ friend, online }: { friend: Friend; online: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(friend.remark);
  const setRemark = useMutation(core.contacts.setFriendRemark.mutationOptions());

  const startEdit = () => {
    if (!online) return;
    setDraft(friend.remark);
    setEditing(true);
  };

  const cancelEdit = () => {
    if (setRemark.isPending) return;
    setEditing(false);
    setDraft(friend.remark);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!online || setRemark.isPending) return;
    const nextRemark = draft.trim();
    if (nextRemark === friend.remark) {
      setEditing(false);
      return;
    }
    setRemark.mutate(
      { uin: friend.uin, remark: nextRemark },
      {
        onSuccess: () => {
          setEditing(false);
        },
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  };

  return (
    <div className="flex min-h-11 items-center justify-between gap-4 py-1.5">
      <dt className="shrink-0 text-muted">备注</dt>
      <dd className="flex min-w-0 flex-1 items-center justify-end">
        {editing ? (
          <form
            onSubmit={submit}
            className="flex w-full max-w-64 items-center gap-1.5 motion-safe:animate-fade-in"
            noValidate
          >
            <TextField
              variant="secondary"
              aria-label="好友备注"
              value={draft}
              onChange={setDraft}
              isDisabled={setRemark.isPending}
              className="min-w-0 flex-1"
            >
              <Input
                placeholder={friend.nickname || '输入备注'}
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelEdit();
                  }
                }}
                className="h-8 px-2.5 py-1 text-sm"
              />
            </TextField>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              isIconOnly
              aria-label="保存备注"
              isDisabled={!online}
              isPending={setRemark.isPending}
              className="size-8 shrink-0"
            >
              {setRemark.isPending ? (
                <Spinner size="sm" color="current" className="size-3.5" />
              ) : (
                <Check className="size-4" aria-hidden="true" />
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              isIconOnly
              aria-label="取消"
              isDisabled={setRemark.isPending}
              onPress={cancelEdit}
              className="size-8 shrink-0 text-muted hover:text-foreground"
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </form>
        ) : (
          <button
            type="button"
            disabled={!online}
            aria-label={friend.remark ? `修改备注：${friend.remark}` : '添加备注'}
            onClick={startEdit}
            className="group -mr-2 inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-right outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:hover:bg-transparent"
          >
            <span className={`min-w-0 truncate ${friend.remark ? 'text-foreground' : 'text-muted'}`}>
              {friend.remark || '添加备注'}
            </span>
            <Pencil
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted transition-colors group-hover:text-foreground group-disabled:opacity-40"
            />
          </button>
        )}
      </dd>
    </div>
  );
}

function CategoryRow({
  friend,
  friends,
  serverCategories,
  online,
  onManageCategories,
}: {
  friend: Friend;
  friends: readonly Friend[];
  serverCategories: readonly FriendCategory[] | undefined;
  online: boolean;
  onManageCategories: () => void;
}) {
  const categories = useMemo(() => friendCategories(friends, serverCategories), [friends, serverCategories]);
  const setCategory = useMutation(core.contacts.setFriendCategory.mutationOptions());

  if (isRobotUin(friend.uin)) {
    return <DetailRow label="分组">{friend.category || robotCategoryName}</DetailRow>;
  }

  const selectedCategoryId =
    setCategory.isPending && setCategory.variables ? setCategory.variables.categoryId : friend.categoryId;
  const categoryName =
    categories.find((category) => category.id === selectedCategoryId)?.name ??
    friendCategoryLabel(selectedCategoryId, friend.category);

  const handleAction = (key: string | number) => {
    const action = String(key);
    if (action === manageCategoriesActionId) {
      onManageCategories();
      return;
    }
    if (!online || setCategory.isPending) return;
    const nextId = Number(action);
    if (nextId === friend.categoryId) return;
    setCategory.mutate(
      { uin: friend.uin, categoryId: nextId },
      {
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  };

  return (
    <div className="flex min-h-11 items-center justify-between gap-4 py-1.5">
      <dt className="shrink-0 text-muted">分组</dt>
      <dd className="flex min-w-0 flex-1 items-center justify-end">
        <Dropdown>
          <Dropdown.Trigger
            isDisabled={!online || setCategory.isPending}
            aria-label={`修改分组：${categoryName}`}
            className="group -mr-2 inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-right text-foreground outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:hover:bg-transparent"
          >
            <span className="min-w-0 truncate">{categoryName}</span>
            {setCategory.isPending ? (
              <Spinner size="sm" color="current" className="size-3.5 shrink-0 text-muted" />
            ) : (
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted transition-[color,transform] duration-200 ease-spring-gentle group-hover:text-foreground group-aria-expanded:rotate-180 group-disabled:opacity-40"
              />
            )}
          </Dropdown.Trigger>
          <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag max-h-64 min-w-40 rounded-xl">
            <Dropdown.Menu aria-label="选择好友分组" onAction={handleAction} className="gap-0.5">
              {categories.map((category) => (
                <Dropdown.Item
                  key={category.id}
                  id={String(category.id)}
                  textValue={category.name}
                  className="min-h-8 gap-2 rounded-lg py-1 text-sm"
                >
                  {selectedCategoryId === category.id ? (
                    <Check className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <span className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <Label className="min-w-0 flex-1 truncate">{category.name}</Label>
                </Dropdown.Item>
              ))}
              <Separator />
              <Dropdown.Item
                id={manageCategoriesActionId}
                textValue="管理分组"
                className="min-h-8 gap-2 rounded-lg py-1 text-sm"
              >
                <FolderCog className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                <Label className="min-w-0 flex-1 truncate">管理分组</Label>
              </Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      </dd>
    </div>
  );
}

function FriendDetail({
  friend,
  friends,
  serverCategories,
  online,
  onOpenChat,
}: {
  friend: Friend;
  friends: readonly Friend[];
  serverCategories: readonly FriendCategory[] | undefined;
  online: boolean;
  onOpenChat: (peer: Peer) => void;
}) {
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const closeCategories = useCallback(() => setCategoriesOpen(false), []);
  const profile = useProfile(friend.uin, online && !isRobotUin(friend.uin));
  const location = locationOf(profile.data);
  const level = profile.data?.level ?? 0;
  const name = friendName(friend);
  const nickname = friend.remark && friend.nickname !== friend.remark ? friend.nickname : undefined;
  const bio = friend.bio || profile.data?.bio || '';
  const qid = friend.qid || profile.data?.qid || '';

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <div className="app-drag h-14 shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-6 pt-2 pb-10 motion-safe:animate-view-enter">
          <div className="flex items-start gap-4">
            <PeerAvatar peer={{ scene: 'friend', uin: friend.uin }} name={name} size="xl" previewable />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h2 className="selectable break-words font-semibold text-xl leading-snug">{name}</h2>
              {nickname && <p className="selectable truncate text-muted text-sm">昵称：{nickname}</p>}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="flex items-center gap-0.5 text-muted text-xs">
                  <span className="selectable font-mono">{friend.uin}</span>
                  <CopyButton text={String(friend.uin)} label="复制 QQ 号" />
                </span>
                <GenderAgeChip gender={friend.gender} age={friend.age} />
                {friend.specialCare && (
                  <Chip size="sm" variant="soft" color="danger" className="gap-1">
                    <Heart className="size-3 fill-current" aria-hidden="true" />
                    特别关心
                  </Chip>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onPress={() => onOpenChat({ scene: 'friend', uin: friend.uin })}>
              <MessageCircle className="size-4" />
              发消息
            </Button>
            <ExtensionSlot name="contact.detail.actions" props={{ friend, name, online }} />
          </div>

          {bio && (
            <div className="rounded-2xl border border-separator bg-surface px-4 py-3 text-sm">
              <p className="mb-1 text-muted text-xs">签名</p>
              <p className="selectable whitespace-pre-wrap break-words leading-relaxed">{bio}</p>
            </div>
          )}

          <dl className="rounded-2xl border border-separator bg-surface px-4 text-sm">
            <RemarkRow friend={friend} online={online} />
            <div className="border-separator border-t">
              <CategoryRow
                friend={friend}
                friends={friends}
                serverCategories={serverCategories}
                online={online}
                onManageCategories={() => setCategoriesOpen(true)}
              />
            </div>
            <CollapsibleDetailRow open={Boolean(qid)} label="QID">
              {qid && (
                <span className="inline-flex items-center gap-0.5">
                  <span className="selectable font-mono">{qid}</span>
                  <CopyButton text={qid} label="复制 QID" />
                </span>
              )}
            </CollapsibleDetailRow>
            <CollapsibleDetailRow open={Boolean(location)} label="所在地">
              {location || null}
            </CollapsibleDetailRow>
            <CollapsibleDetailRow open={level > 0} label="等级">
              {level > 0 ? <AccountLevel level={level} /> : null}
            </CollapsibleDetailRow>
          </dl>
        </div>
      </div>
      <CategoriesDialog isOpen={categoriesOpen} initialTab="friend" online={online} onClose={closeCategories} />
    </section>
  );
}

const ungroupedGroupActionId = '__ungrouped__';
const manageCategoriesActionId = '__manage__';

function GroupCategoryRow({
  group,
  groupCategories,
  onManageCategories,
}: {
  group: Group;
  groupCategories: GroupCategoriesState | undefined;
  onManageCategories: () => void;
}) {
  const categories = useMemo(
    () => sortGroupCategories(groupCategories?.categories ?? []),
    [groupCategories?.categories],
  );
  const setGroupCategory = useMutation(core.contacts.setGroupCategory.mutationOptions());

  const assignedId = groupCategories?.assignments[String(group.uin)] ?? null;
  const currentCategoryId = assignedId && categories.some((category) => category.id === assignedId) ? assignedId : null;
  const selectedCategoryId =
    setGroupCategory.isPending && setGroupCategory.variables
      ? setGroupCategory.variables.categoryId
      : currentCategoryId;
  const categoryName = categories.find((category) => category.id === selectedCategoryId)?.name ?? '未分组';

  const handleAction = (key: string | number) => {
    const action = String(key);
    if (action === manageCategoriesActionId) {
      onManageCategories();
      return;
    }
    if (setGroupCategory.isPending) return;
    const nextId = action === ungroupedGroupActionId ? null : action;
    if (nextId === currentCategoryId) return;
    setGroupCategory.mutate(
      { group: group.uin, categoryId: nextId },
      {
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  };

  return (
    <div className="flex min-h-11 items-center justify-between gap-4 py-1.5">
      <dt className="shrink-0 text-muted">分组</dt>
      <dd className="flex min-w-0 flex-1 items-center justify-end">
        <Dropdown>
          <Dropdown.Trigger
            isDisabled={setGroupCategory.isPending}
            aria-label={`修改群聊分组：${categoryName}`}
            className="group -mr-2 inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-right text-foreground outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:hover:bg-transparent"
          >
            <span className={`min-w-0 truncate ${selectedCategoryId ? 'text-foreground' : 'text-muted'}`}>
              {categoryName}
            </span>
            {setGroupCategory.isPending ? (
              <Spinner size="sm" color="current" className="size-3.5 shrink-0 text-muted" />
            ) : (
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted transition-[color,transform] duration-200 ease-spring-gentle group-hover:text-foreground group-aria-expanded:rotate-180 group-disabled:opacity-40"
              />
            )}
          </Dropdown.Trigger>
          <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag max-h-64 min-w-40 rounded-xl">
            <Dropdown.Menu aria-label="选择群聊分组" onAction={handleAction} className="gap-0.5">
              {categories.map((category) => (
                <Dropdown.Item
                  key={category.id}
                  id={category.id}
                  textValue={category.name}
                  className="min-h-8 gap-2 rounded-lg py-1 text-sm"
                >
                  {selectedCategoryId === category.id ? (
                    <Check className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <span className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <Label className="min-w-0 flex-1 truncate">{category.name}</Label>
                </Dropdown.Item>
              ))}
              <Dropdown.Item
                id={ungroupedGroupActionId}
                textValue="未分组"
                className="min-h-8 gap-2 rounded-lg py-1 text-sm"
              >
                {selectedCategoryId === null ? (
                  <Check className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <span className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <Label className="min-w-0 flex-1 truncate">未分组</Label>
              </Dropdown.Item>
              <Separator />
              <Dropdown.Item
                id={manageCategoriesActionId}
                textValue="管理分组"
                className="min-h-8 gap-2 rounded-lg py-1 text-sm"
              >
                <FolderCog className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                <Label className="min-w-0 flex-1 truncate">管理分组</Label>
              </Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      </dd>
    </div>
  );
}

function GroupDetail({
  group,
  groupCategories,
  online,
  onOpenChat,
}: {
  group: Group;
  groupCategories: GroupCategoriesState | undefined;
  online: boolean;
  onOpenChat: (peer: Peer) => void;
}) {
  const [announcementsOpen, setAnnouncementsOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const closeAnnouncements = useCallback(() => setAnnouncementsOpen(false), []);
  const closeCategories = useCallback(() => setCategoriesOpen(false), []);
  const announcement = group.announcement.trim();
  const name = groupName(group);
  const groupTitle = group.name && group.name !== name ? group.name : undefined;
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <div className="app-drag h-14 shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-6 pt-2 pb-10 motion-safe:animate-view-enter">
          <div className="flex items-start gap-4">
            <PeerAvatar peer={{ scene: 'group', uin: group.uin }} name={name} size="xl" previewable />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h2 className="selectable break-words font-semibold text-xl leading-snug">{name}</h2>
              {groupTitle && <p className="selectable truncate text-muted text-sm">群名：{groupTitle}</p>}
              <span className="flex items-center gap-0.5 text-muted text-xs">
                <span className="selectable font-mono">{group.uin}</span>
                <CopyButton text={String(group.uin)} label="复制群号" />
              </span>
              {group.wholeMuted && (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <Chip size="sm" variant="soft" color="warning" className="gap-1">
                    <MicOff className="size-3" aria-hidden="true" />
                    全员禁言中
                  </Chip>
                </div>
              )}
            </div>
          </div>

          <div>
            <Button variant="primary" onPress={() => onOpenChat({ scene: 'group', uin: group.uin })}>
              <MessageCircle className="size-4" />
              发消息
            </Button>
          </div>

          <button
            type="button"
            onClick={() => setAnnouncementsOpen(true)}
            className="group block w-full cursor-pointer rounded-2xl border border-separator bg-surface px-4 py-3 text-left text-sm outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
          >
            <span className="mb-1 flex items-center justify-between gap-1 text-muted text-xs">
              <span className="flex items-center gap-1">
                <Megaphone className="size-3.5" />
                公告
              </span>
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
              />
            </span>
            {announcement ? (
              <span className="block whitespace-pre-wrap break-words leading-relaxed">{announcement}</span>
            ) : (
              <span className="block text-muted leading-relaxed">暂无公告</span>
            )}
          </button>

          {group.description && (
            <div className="rounded-2xl border border-separator bg-surface px-4 py-3 text-sm">
              <p className="mb-1 text-muted text-xs">简介</p>
              <p className="selectable whitespace-pre-wrap break-words leading-relaxed">{group.description}</p>
            </div>
          )}

          <dl className="divide-y divide-separator rounded-2xl border border-separator bg-surface px-4 text-sm">
            <GroupCategoryRow
              group={group}
              groupCategories={groupCategories}
              onManageCategories={() => setCategoriesOpen(true)}
            />
            <DetailRow label="成员">
              {group.memberCount} / {group.capacity}
            </DetailRow>
            {group.createdAt > 0 && <DetailRow label="创建于">{fullDate(group.createdAt)}</DetailRow>}
          </dl>
        </div>
      </div>
      <GroupAnnouncementsDialog group={group.uin} isOpen={announcementsOpen} onClose={closeAnnouncements} />
      <CategoriesDialog isOpen={categoriesOpen} initialTab="group" online={online} onClose={closeCategories} />
    </section>
  );
}

interface Props {
  selected: Peer | undefined;
  online: boolean;
  onOpenChat: (peer: Peer) => void;
}

export default function ContactDetail({ selected, online, onOpenChat }: Props) {
  // Reuse the lists already fetched by ContactList so selecting another contact renders immediately.
  const friends = useQuery({
    ...core.contacts.friends.queryOptions(),
    enabled: selected?.scene === 'friend',
  });
  const categories = useQuery({
    ...core.contacts.categories.queryOptions(),
    enabled: selected?.scene === 'friend',
  });
  const groups = useQuery({
    ...core.contacts.groups.queryOptions(),
    enabled: selected?.scene === 'group',
  });
  const groupCategories = useQuery({
    ...core.contacts.groupCategories.queryOptions(),
    enabled: selected?.scene === 'group',
  });

  if (!selected) return <EmptyDetail />;

  if (selected.scene === 'friend') {
    if (friends.isPending) {
      return (
        <section className="app-drag flex min-w-0 flex-1 items-center justify-center bg-background">
          <Spinner />
        </section>
      );
    }
    const friend = friends.data?.find((candidate) => candidate.uin === selected.uin);
    if (!friend) return <EmptyDetail />;
    return (
      <FriendDetail
        key={friend.uin}
        friend={friend}
        friends={friends.data ?? []}
        serverCategories={categories.data}
        online={online}
        onOpenChat={onOpenChat}
      />
    );
  }

  if (groups.isPending) {
    return (
      <section className="app-drag flex min-w-0 flex-1 items-center justify-center bg-background">
        <Spinner />
      </section>
    );
  }
  const group = groups.data?.find((candidate) => candidate.uin === selected.uin);
  if (!group) return <EmptyDetail />;
  return (
    <GroupDetail
      key={group.uin}
      group={group}
      groupCategories={groupCategories.data}
      online={online}
      onOpenChat={onOpenChat}
    />
  );
}
