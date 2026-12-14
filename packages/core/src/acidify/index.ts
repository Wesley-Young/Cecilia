import { KyselyService } from '@fraqjs/plugin-kysely';

import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { Secrets } from '#core/secrets/service.ts';
import { SettingsStore } from '#core/settings/service.ts';
import { IdentityCache } from './identities.ts';
import { identitySchema } from './schema.ts';
import { AcidifyClient, type AcidifyOptions } from './service.ts';

/** Provides the ChatClient for a real account, built from the account settings. */
export const AcidifyPlugin = definePlugin({
  name: 'acidify',
  inject: { kysely: KyselyService, secrets: Secrets, settings: SettingsStore },
  provides: [ChatClient],
  apply(ctx, options: AcidifyOptions = {}) {
    ctx.kysely.schemas.register(identitySchema);
    const identities = new IdentityCache(ctx.kysely, ctx.logger);
    ctx.provide(ChatClient, new AcidifyClient(ctx, ctx.secrets, ctx.settings, identities, options));
  },
  // Tables are migrated by plugin-kysely's `start` before this runs; preload identities before connecting.
  async start(ctx) {
    const client = ctx.resolve(ChatClient) as AcidifyClient;
    await client.loadIdentities();
    await client.applySettings(await ctx.settings.load());
  },
});
