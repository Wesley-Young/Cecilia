import { type Conversation, friendName, groupName } from '@acidify/cecilia-core/model/contact';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import { maxForwardTargets } from '@acidify/cecilia-core/model/segment';
import { Button, Modal, SearchField, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import PeerAvatar from '@/components/PeerAvatar';
import { compareNames } from '@/lib/collate';
import { isFriendListReady } from '@/lib/contacts';
import { core, errorMessage, queryClient } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

export interface ForwardTargetPeer {
  peer: Peer;
  name: string;
}

interface Candidate {
  key: string;
  peer: Peer;
  name: string;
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
  heading: string;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: (targets: readonly ForwardTargetPeer[]) => void;
}

function snapshotConversations(): readonly Conversation[] {
  return queryClient.getQueryData(core.conversations.list.queryKey()) ?? [];
}

/**
 * Target conversation picker for single and merged forwarding. Lists recent chats first, followed by friends and
 * groups, with pinyin and number search via `SearchIndex` and multi-target selection up to `maxForwardTargets`.
 */
export default function ForwardTargetDialog({ isOpen, online, heading, isSubmitting, onClose, onConfirm }: Props) {
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  // Snapshot recent conversations on open so incoming messages cannot reorder rows under the pointer, while keeping
  // the last snapshot intact during the modal's exit transition.
  const [recentConversations, setRecentConversations] = useState<readonly Conversation[] | undefined>(() =>
    isOpen ? snapshotConversations() : undefined,
  );
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<readonly ForwardTargetPeer[]>([]);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setRecentConversations(snapshotConversations());
      setQuery('');
      setSelected([]);
      setFocusedKey(null);
    }
  }

  const login = useQuery(core.login.state.queryOptions());
  const selfUin = login.data?.kind === 'online' ? login.data.self.uin : undefined;
  const friendsQuery = useQuery({ ...core.contacts.friends.queryOptions(), enabled: isOpen && online });
  const groupsQuery = useQuery({ ...core.contacts.groups.queryOptions(), enabled: isOpen && online });
  const friendsReady = isFriendListReady(online, friendsQuery.data, friendsQuery.isFetching);

  const candidates = useMemo<Candidate[]>(() => {
    if (recentConversations === undefined) return [];
    const friendByUin = new Map((friendsQuery.data ?? []).map((friend) => [friend.uin, friend] as const));
    const groupByUin = new Map((groupsQuery.data ?? []).map((group) => [group.uin, group] as const));
    const seen = new Set<string>();
    const list: Candidate[] = [];

    for (const conv of recentConversations) {
      if (conv.peer.scene === 'dataline') continue;
      const key = peerKey(conv.peer);
      if (seen.has(key)) continue;
      seen.add(key);
      if (conv.peer.scene === 'friend') {
        const friend = friendByUin.get(conv.peer.uin);
        if (friendsReady && !friend && conv.peer.uin !== selfUin) continue;
        const name = friend ? friendName(friend) : conv.name || String(conv.peer.uin);
        const searchNames = friend ? [friend.remark, friend.nickname, conv.name] : [conv.name];
        list.push({ key, peer: conv.peer, name, searchNames, section: 'recent' });
      } else {
        const group = groupByUin.get(conv.peer.uin);
        const name = group ? groupName(group) : conv.name || String(conv.peer.uin);
        const searchNames = group ? [group.remark, group.name, conv.name] : [conv.name];
        list.push({ key, peer: conv.peer, name, searchNames, section: 'recent' });
      }
    }

    const sortedFriends = [...(friendsQuery.data ?? [])].sort((a, b) => compareNames(friendName(a), friendName(b)));
    for (const friend of sortedFriends) {
      const peer: Peer = { scene: 'friend', uin: friend.uin };
      const key = peerKey(peer);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = friendName(friend);
      list.push({ key, peer, name, searchNames: [friend.remark, friend.nickname], section: 'friend' });
    }

    const sortedGroups = [...(groupsQuery.data ?? [])].sort((a, b) => compareNames(groupName(a), groupName(b)));
    for (const group of sortedGroups) {
      const peer: Peer = { scene: 'group', uin: group.uin };
      const key = peerKey(peer);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        key,
        peer,
        name: groupName(group),
        searchNames: [group.remark, group.name],
        section: 'group',
      });
    }

    return list;
  }, [recentConversations, friendsQuery.data, groupsQuery.data, friendsReady, selfUin]);

  const queriesPending = friendsQuery.isPending || groupsQuery.isPending;
  const queriesError = friendsQuery.error ?? groupsQuery.error;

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

  const isCandidateDisabled = (key: string) => isSubmitting || (!selectedKeys.has(key) && limitReached);

  // Roving tabindex target so Tab enters and leaves the candidate list in a single stop while arrows move within it.
  const tabTargetKey = useMemo(() => {
    if (focusedKey) {
      const current = visible.find((item) => item.key === focusedKey);
      if (current && !isSubmitting && (selectedKeys.has(current.key) || !limitReached)) return current.key;
    }
    return visible.find((item) => !isSubmitting && (selectedKeys.has(item.key) || !limitReached))?.key ?? null;
  }, [focusedKey, visible, selectedKeys, isSubmitting, limitReached]);

  const findEnabledIndex = (start: number, step: 1 | -1): number => {
    for (let index = start; index >= 0 && index < visible.length; index += step) {
      const candidate = visible[index];
      if (candidate && !isCandidateDisabled(candidate.key)) return index;
    }
    return -1;
  };

  const focusCandidate = (index: number) => {
    const candidate = visible[index];
    if (!candidate) return;
    const element = itemRefs.current.get(candidate.key);
    if (!element) return;
    setFocusedKey(candidate.key);
    element.focus();
    element.scrollIntoView({ block: 'nearest' });
  };

  const focusSearchInput = () => {
    if (document.activeElement !== searchInputRef.current) {
      searchInputRef.current?.focus({ preventScroll: true });
    }
  };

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
  const loadingContacts = candidates.length === 0 && queriesPending;
  const contactsError = candidates.length === 0 && queriesError ? queriesError : undefined;

  const submit = () => {
    if (!canSubmit) return;
    onConfirm(selected);
  };

  const onDialogKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.key === 'Process') return;
    if (event.key !== 'Enter' || event.altKey || event.shiftKey || !canSubmit) return;
    const dialog = searchInputRef.current?.closest('[role="dialog"]');
    if (!dialog) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('button, a, input, textarea, select')) return;
    if (target instanceof Node && target !== document.body && !dialog.contains(target)) return;
    event.preventDefault();
    submit();
  });

  useEffect(() => {
    if (!isOpen) return;
    window.addEventListener('keydown', onDialogKeyDown);
    return () => window.removeEventListener('keydown', onDialogKeyDown);
  }, [isOpen]);

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
      isDismissable={!isSubmitting}
      className="app-no-drag"
    >
      <Modal.Container scroll="inside">
        <Modal.Dialog className="h-[min(80vh,600px)] w-[min(28rem,calc(100vw-2rem))] overflow-hidden">
          <Modal.Header className="shrink-0">
            <Modal.Heading className="tabular-nums">{heading}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-3 overflow-visible">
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
                  ref={searchInputRef}
                  autoFocus
                  placeholder="搜索会话、好友或群聊"
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.key === 'Process') return;
                    if (event.key === 'Enter' && !event.altKey && !event.shiftKey) {
                      event.preventDefault();
                      if (canSubmit) submit();
                      return;
                    }
                    if (event.key === 'ArrowDown' && !event.metaKey && !event.ctrlKey && !event.altKey) {
                      const firstIndex = findEnabledIndex(0, 1);
                      if (firstIndex !== -1) {
                        event.preventDefault();
                        focusCandidate(firstIndex);
                      }
                    }
                  }}
                />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>

            {selected.length > 0 && (
              <div className="flex max-h-20 shrink-0 flex-wrap gap-1.5 overflow-y-auto">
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
                        onMouseDown={(event) => {
                          if (isSubmitting || event.button !== 0) return;
                          event.preventDefault();
                          focusSearchInput();
                        }}
                        onClick={(event) => {
                          const wasFocused = document.activeElement === event.currentTarget;
                          removeTarget(key);
                          if (wasFocused) focusSearchInput();
                        }}
                        className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-colors hover:bg-accent/15 focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-separator bg-background/60 p-1.5">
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
                          ref={(node) => {
                            if (node) {
                              itemRefs.current.set(candidate.key, node);
                            } else {
                              itemRefs.current.delete(candidate.key);
                            }
                          }}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          disabled={disabled}
                          tabIndex={candidate.key === tabTargetKey ? 0 : -1}
                          onFocus={() => setFocusedKey(candidate.key)}
                          onMouseDown={(event) => {
                            if (disabled || event.button !== 0) return;
                            // Keep focus on the search input on pointer selection so pressing Enter submits right away
                            // and the user can keep typing to filter additional targets without re-focusing it.
                            event.preventDefault();
                            focusSearchInput();
                          }}
                          onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || event.key === 'Process') return;
                            if (event.key === 'Enter') {
                              // Strictly decouple Enter (submit dialog) from Space (toggle checkbox).
                              event.preventDefault();
                              if (!event.altKey && !event.shiftKey && canSubmit) submit();
                              return;
                            }
                            if (event.metaKey || event.ctrlKey || event.altKey) return;
                            if (event.key === 'ArrowDown') {
                              event.preventDefault();
                              const nextIndex = findEnabledIndex(index + 1, 1);
                              if (nextIndex !== -1) focusCandidate(nextIndex);
                            } else if (event.key === 'ArrowUp') {
                              event.preventDefault();
                              const prevIndex = findEnabledIndex(index - 1, -1);
                              if (prevIndex !== -1) {
                                focusCandidate(prevIndex);
                              } else {
                                focusSearchInput();
                              }
                            } else if (event.key === 'Home') {
                              event.preventDefault();
                              const firstIndex = findEnabledIndex(0, 1);
                              if (firstIndex !== -1) focusCandidate(firstIndex);
                            } else if (event.key === 'End') {
                              event.preventDefault();
                              const lastIndex = findEnabledIndex(visible.length - 1, -1);
                              if (lastIndex !== -1) focusCandidate(lastIndex);
                            }
                          }}
                          onClick={() => toggleTarget(candidate)}
                          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-45 ${
                            checked ? 'bg-accent-soft/75 text-foreground' : 'hover:bg-default-hover'
                          }`}
                        >
                          <PeerAvatar peer={candidate.peer} name={candidate.name} size="sm" />
                          <span className="min-w-0 flex-1 truncate font-medium text-sm">{candidate.name}</span>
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
              <p className="shrink-0 text-danger text-xs">离线中</p>
            ) : limitReached ? (
              <p className="shrink-0 text-muted text-xs tabular-nums">一次最多同时转发给 {maxForwardTargets} 个会话</p>
            ) : null}
          </Modal.Body>
          <Modal.Footer className="shrink-0">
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
