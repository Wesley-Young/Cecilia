import type { RpcContract } from '@acidify/cecilia-plugin-sdk';

import type { QmPreviewResult, QmTarget } from './schema';

export type QmPreviewRpcContract = RpcContract<{
  queries: {
    preview: { input: QmTarget; output: QmPreviewResult };
  };
}>;
