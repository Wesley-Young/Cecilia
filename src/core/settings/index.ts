import { KyselyService } from '@fraqjs/plugin-kysely';

import { definePlugin } from '#core/context.ts';
import type { AccountSettings } from '#core/model/settings.ts';
import { settingSchema } from './schema.ts';
import { SettingsStore } from './service.ts';

export interface SettingsPluginOptions {
  /** Seed settings written once when a brand-new profile database has no rows yet. */
  initialSettings?: AccountSettings | undefined;
  /** QQ number bound to this profile, used as fallback if the settings table is incomplete. */
  profileUin?: number | null | undefined;
}

export const SettingsPlugin = definePlugin({
  name: 'settings',
  inject: { kysely: KyselyService },
  provides: [SettingsStore],
  apply(ctx, options?: SettingsPluginOptions) {
    ctx.kysely.schemas.register(settingSchema);
    ctx.provide(SettingsStore, new SettingsStore(ctx.kysely, options?.initialSettings, options?.profileUin ?? null));
  },
  async start(ctx) {
    await ctx.resolve(SettingsStore).seed();
  },
});
