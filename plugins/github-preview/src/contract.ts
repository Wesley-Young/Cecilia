import type { RpcContract } from '@acidify/cecilia-plugin-sdk';

import type { GitHubPreviewResult, GitHubStatus, GitHubTarget } from './schema';

export type GitHubPreviewRpcContract = RpcContract<{
  queries: {
    preview: { input: GitHubTarget; output: GitHubPreviewResult };
    status: { output: GitHubStatus };
  };
  mutations: {
    setToken: { input: { token: string }; output: GitHubStatus };
  };
}>;
