import { KyselyService } from '@fraqjs/plugin-kysely';

import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { mailSchema } from './schema.ts';
import { MailService } from './service.ts';

export const MailPlugin = definePlugin({
  name: 'mail',
  inject: { kysely: KyselyService, client: ChatClient },
  provides: [MailService],
  apply(ctx) {
    ctx.kysely.schemas.register(mailSchema);
    const mail = new MailService(ctx, ctx.kysely, ctx.client);
    ctx.provide(MailService, mail);
    ctx.on('client/login', (state) => {
      mail.onLoginStateChanged(state.kind === 'online');
    });
    ctx.on('client/mail', (incoming) => mail.receive(incoming));
  },
});
