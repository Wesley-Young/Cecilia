import { KyselyService } from '@fraqjs/plugin-kysely';

import { ChatClient } from '#core/client/service.ts';
import { ContactService } from '#core/contacts/service.ts';
import { definePlugin } from '#core/context.ts';
import { FaceService } from '#core/faces/service.ts';
import { messageSchema } from './schema.ts';
import { ChatStore } from './service.ts';

export const ChatStorePlugin = definePlugin({
  name: 'chat-store',
  inject: { kysely: KyselyService, client: ChatClient, contacts: ContactService, faces: FaceService },
  provides: [ChatStore],
  apply(
    ctx,
    options: {
      mediaDir: string;
      uploadsDir: string;
      recordsDir?: string | undefined;
      videosDir?: string | undefined;
      searchDbPath?: string | undefined;
    },
  ) {
    ctx.kysely.schemas.register(messageSchema);
    const store = new ChatStore(
      ctx,
      ctx.kysely,
      ctx.client,
      ctx.contacts,
      ctx.faces,
      options.mediaDir,
      options.uploadsDir,
      options.recordsDir ?? '',
      options.searchDbPath,
      options.videosDir ?? '',
    );
    ctx.provide(ChatStore, store);
    ctx.on('client/message', (message) => store.receive(message, true).then(() => undefined));
    ctx.on('client/dataline-message', (message) => store.receiveDataline(message, true).then(() => undefined));
    ctx.on('client/recall', ({ peer, seq, operatorUin }) => store.recall(peer, seq, operatorUin));
    ctx.on('client/nudge', (event) => store.recordNudge(event).then(() => undefined));
    ctx.on('client/group-member-increase', (event) => store.recordGroupMemberIncrease(event).then(() => undefined));
    ctx.on('client/group-mute', (event) => store.recordGroupMute(event).then(() => undefined));
    ctx.on('client/group-whole-mute', (event) => store.recordGroupWholeMute(event).then(() => undefined));
    ctx.on('client/group-reaction', (event) => store.applyReactionEvent(event));
    ctx.on('client/group-essence', (event) => {
      ctx.emit('store/group-essence', { group: event.group });
      return store.recordGroupEssence(event).then(() => undefined);
    });
    ctx.on('client/group-files', ({ group }) => ctx.emit('store/group-files', { group }));
  },
  // The table is there once plugin-kysely has migrated, which its own `start` does before this one runs.
  async start(ctx) {
    const store = ctx.resolve(ChatStore);
    await store.failInterrupted();
    store.startSearchBackfill();
    store.images.prune().catch((error: unknown) => ctx.logger.warn('Cannot delete the images of sent messages', error));
    store.records
      .prune()
      .catch((error: unknown) => ctx.logger.warn('Cannot delete the voice records of sent messages', error));
    store.videos.prune().catch((error: unknown) => ctx.logger.warn('Cannot delete the videos of sent messages', error));
    store.files.prune().catch((error: unknown) => ctx.logger.warn('Cannot delete leftover staged file uploads', error));
  },
});
