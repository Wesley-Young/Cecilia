import { KyselyPlugin } from '@fraqjs/plugin-kysely';

import { AccountPlugin } from '#core/account/index.ts';
import { AcidifyPlugin } from '#core/acidify/index.ts';
import { ChatStorePlugin } from '#core/chat-store/index.ts';
import { CollectionsPlugin } from '#core/collections/index.ts';
import { ContactsPlugin } from '#core/contacts/index.ts';
import { ChatContext } from '#core/context.ts';
import { ConversationsPlugin } from '#core/conversations/index.ts';
import { DatabasePlugin } from '#core/database/index.ts';
import { FacesPlugin } from '#core/faces/index.ts';
import { ImportPlugin } from '#core/import/index.ts';
import { MailPlugin } from '#core/mail/index.ts';
import type { AccountConfig } from '#core/model/settings.ts';
import { ProtocolPlugin } from '#core/protocol/index.ts';
import { QzonePlugin } from '#core/qzone/index.ts';
import { HostSecretsPlugin } from '#core/secrets/index.ts';
import type { Secrets } from '#core/secrets/service.ts';
import { SettingsPlugin } from '#core/settings/index.ts';
import { SyncPlugin } from '#core/sync/index.ts';

import { join } from 'node:path';

function parseProfileUin(profileId: string | null) {
  if (!profileId) return null;
  const match = /^uin-([1-9]\d{4,10})$/.exec(profileId);
  return match ? Number(match[1]) : null;
}

/**
 * The composition root of an account context: every core plugin gets exactly the configuration it needs here. The
 * kernel orders them by what they inject, so the order below does not matter. Callers exposing RPC install `RpcPlugin`
 * before starting the returned context.
 *
 * Defaults to `AcidifyPlugin` so standalone server bundles do not statically pull in `MockPlugin` or `silk-wasm`;
 * dev callers running in mock mode pass a custom `installClient` callback.
 */
export function createAccount(
  config: AccountConfig,
  secrets: Secrets,
  installClient?: (ctx: ChatContext) => void,
): ChatContext {
  const ctx = ChatContext.create(undefined);
  ctx.install(HostSecretsPlugin, secrets);
  const sqliteUrl = config.profileDir ? join(config.profileDir, 'cecilia.db') : ':memory:';
  ctx.install(KyselyPlugin, {
    sqliteUrl,
    autoVacuum: { enabled: false },
  });
  ctx.install(DatabasePlugin);
  ctx.install(SettingsPlugin, {
    initialSettings: config.initialSettings,
    profileUin: parseProfileUin(config.profileId),
  });
  if (installClient) installClient(ctx);
  else ctx.install(AcidifyPlugin, { signBridgeUrl: config.signBridgeUrl, profileDir: config.profileDir });
  ctx.install(FacesPlugin, { cacheDir: config.profileDir });
  ctx.install(ContactsPlugin, { profileDir: config.profileDir });
  ctx.install(ChatStorePlugin, {
    mediaDir: config.profileDir ? join(config.profileDir, 'outgoing') : '',
    recordsDir: config.profileDir ? join(config.profileDir, 'outgoing-records') : '',
    videosDir: config.profileDir ? join(config.profileDir, 'outgoing-videos') : '',
    uploadsDir: config.profileDir ? join(config.profileDir, 'outgoing-files') : '',
    searchDbPath: config.profileDir ? sqliteUrl : undefined,
  });
  ctx.install(ConversationsPlugin);
  ctx.install(MailPlugin);
  ctx.install(SyncPlugin);
  ctx.install(QzonePlugin);
  ctx.install(CollectionsPlugin);
  ctx.install(ImportPlugin);
  ctx.install(ProtocolPlugin, { enabled: config.allowPluginProtocolPackets === true });
  ctx.install(AccountPlugin);
  return ctx;
}
