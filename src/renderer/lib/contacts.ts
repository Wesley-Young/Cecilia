import {
  type Friend,
  type FriendCategory,
  type FriendCategoryOption,
  friendCategoryLabel,
  isServerCategoryId,
  sortFriendCategories,
} from '@acidify/cecilia-core/model/contact';

/**
 * Remembers server friend categories seen during the current account session so moving the last friend out of a
 * category does not immediately erase its label or remove it from the selector when server metadata is unavailable.
 */
const knownCategories = new Map<number, string>();

export function resetKnownFriendCategories() {
  knownCategories.clear();
}

/** Whether a `contacts.friends` query holds an authoritative online friend list (excluding a stale offline `[]`). */
export function isFriendListReady(
  online: boolean,
  friends: readonly Friend[] | undefined,
  isFetching: boolean,
): friends is readonly Friend[] {
  return online && friends !== undefined && !(isFetching && friends.length === 0);
}

/**
 * Server friend categories in server display order (`sortId`), excluding synthetic categories like robots.
 * Falls back to categories inferred from the friend list before the server category list arrives.
 */
export function friendCategories(
  friends: readonly Friend[],
  categories?: readonly FriendCategory[],
): FriendCategoryOption[] {
  for (const friend of friends) {
    if (!isServerCategoryId(friend.categoryId)) continue;
    if (friend.category || !knownCategories.has(friend.categoryId)) {
      knownCategories.set(friend.categoryId, friend.category);
    }
  }

  if (categories && categories.length > 0) {
    const ordered = sortFriendCategories(categories);
    const seen = new Set<number>();
    const options: FriendCategoryOption[] = [];
    for (const category of ordered) {
      if (!isServerCategoryId(category.id) || seen.has(category.id)) continue;
      seen.add(category.id);
      if (category.name) knownCategories.set(category.id, category.name);
      options.push({ id: category.id, name: friendCategoryLabel(category.id, category.name) });
    }
    const extra = new Map<number, string>();
    for (const friend of friends) {
      if (!isServerCategoryId(friend.categoryId) || seen.has(friend.categoryId)) continue;
      if (friend.category || !extra.has(friend.categoryId)) {
        extra.set(friend.categoryId, friend.category);
      }
    }
    for (const [id, name] of [...extra.entries()].sort(([a], [b]) => a - b)) {
      options.push({ id, name: friendCategoryLabel(id, name) });
    }
    return options;
  }

  const byId = new Map<number, string>(knownCategories);
  if (!byId.has(0)) byId.set(0, '');
  return [...byId.entries()]
    .sort(([a], [b]) => a - b)
    .map(([id, name]) => ({ id, name: friendCategoryLabel(id, name) }));
}
