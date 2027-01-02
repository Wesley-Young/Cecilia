import type { AccountService } from '@acidify/cecilia-core/account/service';
import type { ChatStore } from '@acidify/cecilia-core/chat-store/service';
import type { ChatClient } from '@acidify/cecilia-core/client';
import type { CollectionService } from '@acidify/cecilia-core/collections/service';
import type { ContactService } from '@acidify/cecilia-core/contacts/service';
import type { ChatContext } from '@acidify/cecilia-core/context';
import type { ConversationService } from '@acidify/cecilia-core/conversations/service';
import type { FaceService } from '@acidify/cecilia-core/faces/service';
import type { ImportService } from '@acidify/cecilia-core/import/service';
import type { MailService } from '@acidify/cecilia-core/mail/service';
import type { ProtocolService } from '@acidify/cecilia-core/protocol/service';
import type { QzoneService } from '@acidify/cecilia-core/qzone/service';
import type { SyncService } from '@acidify/cecilia-core/sync/service';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';

import { router } from './procedures.ts';
import { collectionRoutes } from './routes/collections.ts';
import { contactRoutes } from './routes/contacts.ts';
import { conversationRoutes } from './routes/conversations.ts';
import { faceRoutes } from './routes/faces.ts';
import { importRoutes } from './routes/import.ts';
import { loginRoutes } from './routes/login.ts';
import { mailRoutes } from './routes/mail.ts';
import { mediaRoutes } from './routes/media.ts';
import { messageRoutes } from './routes/messages.ts';
import { protocolRoutes } from './routes/protocol.ts';
import { qzoneRoutes } from './routes/qzone.ts';
import { settingRoutes } from './routes/settings.ts';
import { syncRoutes } from './routes/sync.ts';
import { updateRoutes } from './routes/updates.ts';

export type { ChatUpdate } from './routes/updates.ts';

/** The services behind the routes; the RPC plugin, which injects them, passes them in. */
export interface RouterServices {
  ctx: ChatContext;
  client: ChatClient;
  store: ChatStore;
  contacts: ContactService;
  conversations: ConversationService;
  faces: FaceService;
  sync: SyncService;
  qzone: QzoneService;
  collections: CollectionService;
  imports: ImportService;
  mail: MailService;
  protocol: ProtocolService;
  account: AccountService;
}

/** Combines every module's routes; this is the complete RPC surface of an account. */
export function createCoreRouter(services: RouterServices) {
  return router({
    login: loginRoutes(services.client, services.account),
    sync: syncRoutes(services.sync),
    conversations: conversationRoutes(services.conversations),
    contacts: contactRoutes(services.contacts),
    messages: messageRoutes(services.store),
    media: mediaRoutes(services.store, services.client),
    faces: faceRoutes(services.faces, services.store),
    qzone: qzoneRoutes(services.qzone),
    collections: collectionRoutes(services.collections),
    import: importRoutes(services.imports),
    mail: mailRoutes(services.mail),
    protocol: protocolRoutes(services.protocol),
    settings: settingRoutes(services.account),
    ...updateRoutes(services.ctx),
  });
}

export type CoreRouter = ReturnType<typeof createCoreRouter>;
export type CoreOutputs = inferRouterOutputs<CoreRouter>;
export type CoreInputs = inferRouterInputs<CoreRouter>;
