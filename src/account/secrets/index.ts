import { definePlugin } from '#core/context.ts';
import { Secrets } from '#core/secrets/service.ts';
export const HostSecretsPlugin = definePlugin({
  name: 'host-secrets',
  provides: [Secrets],
  apply(ctx, secrets: Secrets) {
    ctx.provide(Secrets, secrets);
  },
});
