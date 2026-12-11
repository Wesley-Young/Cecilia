import { Button, Modal, SearchField, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { type Conversation, friendName } from '#core/model/contact.ts';
import { type Peer, peerKey } from '#core/model/peer.ts';
import { maxForwardTargets } from '#core/model/segment.ts';
import PeerAvatar from '@/components/PeerAvatar';
import { compareNames } from '@/lib/collate';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

export interface ForwardTargetPeer {
  peer: Peer;
  name: string;
}

interface Candidate {
  key: string;
  peer: Peer;
  name: string;
  secondary?: string;
  searchNames: readonly string[];
  section: 'recent' | 'friend' | 'group';
}

const sectionLabels = {
  recent: '最近会话',
  friend: '好友',
  group: '群聊',
} satisfies Record<Candidate['section'], string>;

interface Props {
  isOpen: boolean;
  online: boolean;
  messageCount: number;
  conversations: readonly Conversation[];
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: (targets: readonly ForwardTargetPeer[]) => void;
}

/**
 * Target conversation picker for merged forwarding. Lists recent chats first, followed by friends and groups, with
 * pinyin and number search via `SearchIndex` and multi-target selection up to `maxForwardTargets`.
 */
export default function ForwardTargetDialog({
  isOpen,
  online,
  messageCount,
  conversations,
  isSubmitting,
  onClose,
  onConfirm,
}: Props) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<readonly ForwardTargetPeer[]>([]);

  const friendsQuery = useQuery({ ...core.contacts.friends.queryOptions(), enabled: isOpen });
  const groupsQuery = useQuery({ ...core.contacts.groups.queryOptions(), enabled: isOpen });

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelected([]);
    }
  }, [isOpen]);

  const candidates = useMemo<Candidate[]>(() => {
    const friendByUin = new Map((friendsQuery.data ?? []).map((friend) => [friend.uin, friend] as const));
    const groupByUin = new Map((groupsQuery.data ?? []).map((group) => [group.uin, group] as const));
    const seen = new Set<string>();
    const list: Candidate[] = [];

    for (const conv of conversations) {
      const key = peerKey(conv.peer);
      if (seen.has(key)) continue;
      seen.add(key);
      if (conv.peer.scene === 'friend') {
        const friend = friendByUin.get(conv.peer.uin);
        const name = friend ? friendName(friend) : conv.name || String(conv.peer.uin);
        const secondary = friend?.remark && friend.nickname !== friend.remark ? friend.nickname : undefined;
        const searchNames = friend ? [friend.remark, friend.nickname, conv.name] : [conv.name];
        list.push({ key, peer: conv.peer, name, secondary, searchNames, section: 'recent' });
      } else {
        const group = groupByUin.get(conv.peer.uin);
        const name = group?.name || conv.name || String(conv.peer.uin);
        const secondary = group ? `${group.memberCount} 位成员` : undefined;
        list.push({ key, peer: conv.peer, name, secondary, searchNames: [name, conv.name], section: 'recent' });
      }
    }

    const sortedFriends = [...(friendsQuery.data ?? [])].sort((a, b) => compareNames(friendName(a), friendName(b)));
    for (const friend of sortedFriends) {
      const peer: Peer = { scene: 'friend', uin: friend.uin };
      const key = peerKey(peer);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = friendName(friend);
      const secondary = friend.remark && friend.nickname !== friend.remark ? friend.nickname : undefined;
      list.push({ key, peer, name, secondary, searchNames: [friend.remark, friend.nickname], section: 'friend' });
    }

    const sortedGroups = [...(groupsQuery.data ?? [])].sort((a, b) => compareNames(a.name, b.name));
    for (const group of sortedGroups) {
      const peer: Peer = { scene: 'group', uin: group.uin };
      const key = peerKey(peer);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        key,
        peer,
        name: group.name,
        secondary: `${group.memberCount} 位成员`,
        searchNames: [group.name],
        section: 'group',
      });
    }

    return list;
  }, [conversations, friendsQuery.data, groupsQuery.data]);

  const searchIndex = useMemo(
    () => new SearchIndex(candidates, (item) => ({ names: item.searchNames, number: item.peer.uin })),
    [candidates],
  );

  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;
  const visible = useMemo(
    () => (searching ? searchIndex.search(trimmedQuery) : candidates),
    [candidates, searchIndex, searching, trimmedQuery],
  );

  const selectedKeys = useMemo(() => new Set(selected.map((item) => peerKey(item.peer))), [selected]);
  const limitReached = selected.length >= maxForwardTargets;

  const toggleTarget = (candidate: Candidate) => {
    setSelected((prev) => {
      const exists = prev.some((item) => peerKey(item.peer) === candidate.key);
      if (exists) return prev.filter((item) => peerKey(item.peer) !== candidate.key);
      if (prev.length >= maxForwardTargets) return prev;
      return [...prev, { peer: candidate.peer, name: candidate.name }];
    });
  };

  const removeTarget = (key: string) => {
    setSelected((prev) => prev.filter((item) => peerKey(item.peer) !== key));
  };

  const canSubmit = online && selected.length > 0 && !isSubmitting;
  const loadingContacts = candidates.length === 0 && (friendsQuery.isPending || groupsQuery.isPending);
  const contactsError =
    candidates.length === 0 && (friendsQuery.isError || groupsQuery.isError)
      ? (friendsQuery.error ?? groupsQuery.error)
      : undefined;

  const submit = () => {
    if (!canSubmit) return;
    onConfirm(selected);
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
      isDismissable={!isSubmitting}
      className="app-no-drag"
    >
      <Modal.Container>
        <Modal.Dialog className="w-[min(28rem,calc(100vw-2rem))] overflow-hidden">
          <Modal.Header>
            <Modal.Heading className="tabular-nums">合并转发 {messageCount} 条消息</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-3">
            <SearchField
              aria-label="搜索转发目标"
              value={query}
              onChange={setQuery}
              isDisabled={isSubmitting}
              className="shrink-0"
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input
                  autoFocus
                  placeholder="搜索会话、好友或群聊"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && canSubmit) {
                      event.preventDefault();
                      submit();
                    }
                  }}
                />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>

            {selected.length > 0 && (
              <div className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto">
                {selected.map((target) => {
                  const key = peerKey(target.peer);
                  return (
                    <span
                      key={key}
                      className="inline-flex max-w-44 items-center gap-1.5 rounded-full bg-accent-soft py-0.5 pr-1 pl-1.5 text-accent-soft-foreground text-xs"
                    >
                      <PeerAvatar peer={target.peer} name={target.name} size="2xs" />
                      <span className="min-w-0 truncate">{target.name}</span>
                      <button
                        type="button"
                        aria-label={`移除 ${target.name}`}
                        disabled={isSubmitting}
                        onClick={() => removeTarget(key)}
                        className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-colors hover:bg-accent/15 focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            <div className="h-64 overflow-y-auto rounded-xl border border-separator bg-background/60 p-1.5">
              {loadingContacts ? (
                <div className="flex h-full items-center justify-center">
                  <Spinner />
                </div>
              ) : contactsError ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
                  <p className="text-danger text-sm">{errorMessage(contactsError)}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      void friendsQuery.refetch();
                      void groupsQuery.refetch();
                    }}
                  >
                    重试
                  </Button>
                </div>
              ) : visible.length === 0 ? (
                <div className="flex h-full items-center justify-center text-muted text-sm">
                  {searching ? '没有匹配的会话或联系人' : '暂无可转发的会话'}
                </div>
              ) : (
                <ul className="space-y-0.5">
                  {visible.map((candidate, index) => {
                    const showSection =
                      !searching && (index === 0 || visible[index - 1]?.section !== candidate.section);
                    const checked = selectedKeys.has(candidate.key);
                    const disabled = isSubmitting || (!checked && limitReached);
                    return (
                      <li key={candidate.key}>
                        {showSection && (
                          <div
                            className={`px-2.5 pb-1 font-medium text-[11px] text-muted ${index > 0 ? 'pt-2.5' : 'pt-1'}`}
                          >
                            {sectionLabels[candidate.section]}
                          </div>
                        )}
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          disabled={disabled}
                          onClick={() => toggleTarget(candidate)}
                          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-45 ${
                            checked ? 'bg-accent-soft/75 text-foreground' : 'hover:bg-default-hover'
                          }`}
                        >
                          <PeerAvatar peer={candidate.peer} name={candidate.name} size="sm" />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate font-medium text-sm leading-snug">{candidate.name}</span>
                            {candidate.secondary && (
                              <span className="truncate text-muted text-xs leading-tight">{candidate.secondary}</span>
                            )}
                          </span>
                          <span
                            aria-hidden="true"
                            className={`flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                              checked ? 'border-accent bg-accent text-accent-foreground' : 'border-separator bg-surface'
                            }`}
                          >
                            {checked && <Check className="size-3" strokeWidth={2.5} />}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {!online ? (
              <p className="text-danger text-xs">离线中，暂时无法发送</p>
            ) : limitReached ? (
              <p className="text-muted text-xs tabular-nums">一次最多同时转发给 {maxForwardTargets} 个会话</p>
            ) : null}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" isDisabled={isSubmitting} onPress={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              isDisabled={!canSubmit}
              isPending={isSubmitting}
              onPress={submit}
              className="tabular-nums"
            >
              {selected.length > 1 ? `发送 (${selected.length})` : '发送'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
