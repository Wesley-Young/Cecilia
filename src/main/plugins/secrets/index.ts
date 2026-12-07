import { safeStorage } from 'electron';

import { definePlugin } from '#main/context.ts';
import { SecretStore } from './service.ts';

export interface SecretsOptions {
  dir: string;
}

export const SecretsPlugin = definePlugin({
  name: 'secrets',
  provides: [SecretStore],
  async apply(ctx, options: SecretsOptions) {
    const encrypted = await safeStorage.isAsyncEncryptionAvailable();
    if (!encrypted) ctx.logger.warn('safeStorage is unavailable; secrets are not encrypted');
    ctx.provide(SecretStore, new SecretStore(options.dir, encrypted));
  },
});
