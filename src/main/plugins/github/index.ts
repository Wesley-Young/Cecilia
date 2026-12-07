import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { SecretStore } from '#main/plugins/secrets/service.ts';
import { type GitHubPreviewOptions, GitHubPreviewService } from './service.ts';

export const GitHubPreviewPlugin = definePlugin({
  name: 'github-preview',
  inject: { secrets: SecretStore, network: NetworkService },
  provides: [GitHubPreviewService],
  async apply(ctx, options: GitHubPreviewOptions) {
    ctx.provide(GitHubPreviewService, await GitHubPreviewService.create(options, ctx.secrets, ctx.network, ctx.logger));
  },
});
