import { definePlugin } from '#core/context.ts';
import { Secrets } from '#core/secrets/service.ts';
import type { HostSecrets } from './service.ts';

export const HostSecretsPlugin = definePlugin({
  name: 'host-secrets',
  provides: [Secrets],
  apply(ctx, secrets: HostSecrets) {
    ctx.provide(Secrets, secrets);
  },
});
