import type { SystemFaceItem } from '@acidify/cecilia-plugin-sdk/model';
import {
  type ComposerTriggerMatch,
  type ComposerTriggerSuggestion,
  createSearchIndex,
  defineRendererPlugin,
  type SearchMatcher,
} from '@acidify/cecilia-plugin-sdk/renderer';
import { FaceView } from '@acidify/cecilia-plugin-sdk/ui';

/** The menu lists at most this many faces; typing more of the name or pinyin narrows it down. */
const maxOptions = 30;

/**
 * A `/` starts a face search at the start of text or after non-path characters (spaces, punctuation, CJK), avoiding
 * false triggers inside URLs, dates, or file paths, and handing off cleanly if `@` is typed.
 */
function matchSlashFaceTrigger(text: string): ComposerTriggerMatch | null {
  const match = /(?:^|([^\w:/.-]))(\/([^\s/@]{0,32}))$/.exec(text);
  if (!match) return null;
  const prefix = match[1] ?? '';
  const replaceableString = match[2] ?? '';
  const matchingString = match[3] ?? '';
  return { leadOffset: match.index + prefix.length, matchingString, replaceableString };
}

interface CachedIndex {
  items: readonly SystemFaceItem[];
  recentIds: readonly number[];
  index: SearchMatcher<SystemFaceItem>;
}

let cachedIndex: CachedIndex | undefined;

function getFaceSearchIndex(
  items: readonly SystemFaceItem[],
  recentIds: readonly number[],
): SearchMatcher<SystemFaceItem> {
  if (cachedIndex && cachedIndex.items === items && cachedIndex.recentIds === recentIds) {
    return cachedIndex.index;
  }
  let ordered = items;
  if (recentIds.length > 0 && items.length > 0) {
    const byId = new Map(items.map((item) => [item.faceId, item]));
    const recents = recentIds.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
    if (recents.length > 0) {
      const recentSet = new Set(recents.map((item) => item.faceId));
      ordered = [...recents, ...items.filter((item) => !recentSet.has(item.faceId))];
    }
  }
  const index = createSearchIndex(ordered, (item) => ({ names: [item.label, ...item.aliases] }));
  cachedIndex = { items, recentIds, index };
  return index;
}

export const slashFaceRendererPlugin = defineRendererPlugin({
  activate(ctx) {
    const buildSuggestions = (items: readonly SystemFaceItem[], query: string): ComposerTriggerSuggestion[] => {
      const index = getFaceSearchIndex(items, ctx.faces.getRecentSystemFaces());
      return index
        .search(query)
        .slice(0, maxOptions)
        .map((item) => ({
          id: String(item.faceId),
          label: item.label,
          icon: <FaceView faceId={item.faceId} summary={item.summary} mode="preview" size="md" />,
          insert: [{ type: 'face', faceId: item.faceId, summary: item.summary }],
          onSelect: () => ctx.faces.recordRecentSystemFace(item.faceId),
        }));
    };

    ctx.composer.registerTrigger({
      id: 'slash-face',
      trigger: '/',
      // Yield to more specific `/command` triggers registered at default priority `0`.
      priority: -10,
      match: matchSlashFaceTrigger,
      getSuggestions: (query, { peer }) => {
        const cached = ctx.faces.getCachedSystemFaces({ peer });
        if (cached) {
          return buildSuggestions(cached, query);
        }
        return ctx.faces.listSystemFaces({ peer }).then((items) => buildSuggestions(items, query));
      },
    });
  },
});
