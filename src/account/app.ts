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
import { type HostSecrets, HostSecretsPlugin } from './secrets.ts';

import { join } from 'node:path';

/**
 * The composition root of an account process: every plugin gets exactly the configuration it needs here. The kernel
 * orders them by what they inject, so the order below does not matter.
 */
export function createAccount(config: AccountConfig, secrets: HostSecrets): ChatContext {
  const ctx = ChatContext.create(undefined);
  ctx.install(HostSecretsPlugin, secrets);
  ctx.install(KyselyPlugin, {
    sqliteUrl: join(config.profileDir, 'cecilia.db'),
    autoVacuum: { enabled: false },
  });
  ctx.install(DatabasePlugin);
  ctx.install(SettingsPlugin);
  if (config.mock) ctx.install(MockPlugin);
  else ctx.install(AcidifyPlugin, { signBridgeUrl: config.signBridgeUrl });
  ctx.install(FacesPlugin, {
    facesDir: config.facesDir,
    customFacesDir: join(config.profileDir, 'custom-faces'),
  });
  ctx.install(VoicePlugin, { cacheDir: join(config.profileDir, 'voice-cache') });
  ctx.install(ContactsPlugin);
  ctx.install(ChatStorePlugin, {
    mediaDir: join(config.profileDir, 'outgoing'),
    downloadsDir: config.downloadsDir,
  });
  ctx.install(ConversationsPlugin);
  ctx.install(AccountPlugin);
  ctx.install(RpcPlugin);
  return ctx;
}
