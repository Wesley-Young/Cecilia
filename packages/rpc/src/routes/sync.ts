import type { SyncService } from '@acidify/cecilia-core/sync/service';

import { publicProcedure } from '../procedures.ts';

export function syncRoutes(sync: SyncService) {
  return {
    state: publicProcedure.query(() => ({ syncing: sync.isSyncing })),
  };
}
