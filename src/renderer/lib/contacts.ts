import {
  type Friend,
  type FriendCategoryOption,
  friendCategoryLabel,
  isServerCategoryId,
} from '@acidify/cecilia-core/model/contact';

/**
 * Remembers server friend categories seen during the current account session so moving the last friend out of a
 * category does not immediately erase its label or remove it from the selector.
 */
const knownCategories = new Map<number, string>();

export function resetKnownFriendCategories() {
  knownCategories.clear();
}

/** Server friend categories inferred from the friend list, excluding synthetic categories like robots. */
export function friendCategories(friends: readonly Friend[]): FriendCategoryOption[] {
  for (const friend of friends) {
    if (!isServerCategoryId(friend.categoryId)) continue;
    if (friend.category || !knownCategories.has(friend.categoryId)) {
      knownCategories.set(friend.categoryId, friend.category);
    }
  }
  const byId = new Map<number, string>(knownCategories);
  if (!byId.has(0)) byId.set(0, '');
  return [...byId.entries()]
    .sort(([a], [b]) => a - b)
    .map(([id, name]) => ({ id, name: friendCategoryLabel(id, name) }));
}
