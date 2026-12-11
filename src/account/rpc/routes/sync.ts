import type { SyncService } from '#core/sync/service.ts';
import { publicProcedure } from '../procedures.ts';

export function syncRoutes(sync: SyncService) {
  return {
    state: publicProcedure.query(() => ({ syncing: sync.isSyncing })),
  };
}
