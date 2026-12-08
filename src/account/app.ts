import { KyselyPlugin } from '@fraqjs/plugin-kysely';

import { AccountPlugin } from '#core/account/index.ts';
import { AcidifyPlugin } from '#core/acidify/index.ts';
import { ChatStorePlugin } from '#core/chat-store/index.ts';
import { ContactsPlugin } from '#core/contacts/index.ts';
import { ChatContext } from '#core/context.ts';
import { ConversationsPlugin } from '#core/conversations/index.ts';
import { DatabasePlugin } from '#core/database/index.ts';
import { FacesPlugin } from '#core/faces/index.ts';
import { MockPlugin } from '#core/mock/index.ts';
import { SettingsPlugin } from '#core/settings/index.ts';
import { VoicePlugin } from '#core/voice/index.ts';
import type { AccountConfig } from './control.ts';
import { RpcPlugin } from './rpc/index.ts';
import { HostSecretsPlugin } from './secrets/index.ts';
import type { HostSecrets } from './secrets/service.ts';

import { join } from 'node:path';

function parseProfileUin(profileId: string | null): number | null {
  if (!profileId) return null;
  const match = /^uin-([1-9]\d{4,10})$/.exec(profileId);
  return match ? Number(match[1]) : null;
}

/**
 * The composition root of an account process: every plugin gets exactly the configuration it needs here. The kernel
 * orders them by what they inject, so the order below does not matter.
 */
export function createAccount(config: AccountConfig, secrets: HostSecrets): ChatContext {
  const ctx = ChatContext.create(undefined);
  ctx.install(HostSecretsPlugin, secrets);
  ctx.install(KyselyPlugin, {
    sqliteUrl: config.profileDir ? join(config.profileDir, 'cecilia.db') : ':memory:',
    autoVacuum: { enabled: false },
  });
  ctx.install(DatabasePlugin);
  ctx.install(SettingsPlugin, {
    initialSettings: config.initialSettings,
    profileUin: parseProfileUin(config.profileId),
  });
  if (config.mock) ctx.install(MockPlugin);
  else ctx.install(AcidifyPlugin, { signBridgeUrl: config.signBridgeUrl });
  ctx.install(FacesPlugin, {
    facesDir: config.facesDir,
    customFacesDir: config.profileDir ? join(config.profileDir, 'custom-faces') : null,
    marketFacesDir: config.profileDir ? join(config.profileDir, 'market-faces') : null,
    profileId: config.profileId,
  });
  ctx.install(VoicePlugin, { cacheDir: config.profileDir ? join(config.profileDir, 'voice-cache') : '' });
  ctx.install(ContactsPlugin);
  ctx.install(ChatStorePlugin, {
    mediaDir: config.profileDir ? join(config.profileDir, 'outgoing') : '',
    downloadsDir: config.downloadsDir,
  });
  ctx.install(ConversationsPlugin);
  ctx.install(AccountPlugin);
  ctx.install(RpcPlugin);
  return ctx;
}
