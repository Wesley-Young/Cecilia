import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';
import type { SystemFaceCatalog } from '@acidify/cecilia-core/model/face';
import { maxDatalineFaceId } from '@acidify/cecilia-core/model/segment';

import {
  type FaceItem,
  getRecentNormalFaces,
  recordRecentNormalFace,
  toNormalFaceItems,
} from '@/components/FacePicker';
import { FaceView } from '@/components/FaceView';
import type {
  ComposerTriggerMatch,
  ComposerTriggerSuggestion,
  RendererExtensionDefinition,
} from '@/lib/extensions/types';
import { core, queryClient } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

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
  catalog: SystemFaceCatalog;
  maxFaceId: number | undefined;
  recentIds: readonly number[];
  minuteBucket: number;
  index: SearchIndex<FaceItem>;
}

let cachedIndex: CachedIndex | undefined;

function getFaceSearchIndex(
  catalog: SystemFaceCatalog,
  maxFaceId: number | undefined,
  recentIds: readonly number[],
): SearchIndex<FaceItem> {
  const nowSec = Math.floor(Date.now() / 1000);
  const minuteBucket = Math.floor(nowSec / 60);
  if (
    cachedIndex &&
    cachedIndex.catalog === catalog &&
    cachedIndex.maxFaceId === maxFaceId &&
    cachedIndex.recentIds === recentIds &&
    cachedIndex.minuteBucket === minuteBucket
  ) {
    return cachedIndex.index;
  }
  const items = toNormalFaceItems(catalog, maxFaceId, nowSec);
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
  const index = new SearchIndex(ordered, (item) => ({ names: item.searchNames }));
  cachedIndex = { catalog, maxFaceId, recentIds, minuteBucket, index };
  return index;
}

function buildSuggestions(
  catalog: SystemFaceCatalog,
  maxFaceId: number | undefined,
  query: string,
): ComposerTriggerSuggestion[] {
  const index = getFaceSearchIndex(catalog, maxFaceId, getRecentNormalFaces());
  return index
    .search(query)
    .slice(0, maxOptions)
    .map((item) => ({
      id: String(item.faceId),
      label: item.label,
      icon: <FaceView faceId={item.faceId} summary={item.summary} mode="preview" size="md" />,
      insert: [{ type: 'face', faceId: item.faceId, summary: item.summary }],
      onSelect: () => recordRecentNormalFace(item.faceId),
    }));
}

export const slashFaceRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.slashFace,
  activate(ctx) {
    ctx.composer.registerTrigger({
      id: 'slash-face',
      trigger: '/',
      // Yield to more specific `/command` triggers registered at default priority `0`.
      priority: -10,
      match: matchSlashFaceTrigger,
      getSuggestions: (query, { peer }) => {
        const maxFaceId = peer.scene === 'dataline' ? maxDatalineFaceId : undefined;
        const cached = queryClient.getQueryData(core.faces.catalog.queryKey());
        if (cached) {
          return buildSuggestions(cached, maxFaceId, query);
        }
        return queryClient
          .ensureQueryData(core.faces.catalog.queryOptions())
          .then((catalog) => buildSuggestions(catalog, maxFaceId, query));
      },
    });
  },
};
