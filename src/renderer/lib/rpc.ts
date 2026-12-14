import { PortConnection, portLink } from '@acidify/cecilia-rpc/port-link';
import type { CoreRouter } from '@acidify/cecilia-rpc/router';
import { QueryClient } from '@tanstack/react-query';
import { createTRPCClient, httpLink, httpSubscriptionLink, splitLink, TRPCClientError } from '@trpc/client';
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';

// The only renderer file allowed to reach into the main process, and only for types.
import type { ShellRouter } from '#main/shell-rpc.ts';

export type { ChatUpdate, CoreInputs, CoreOutputs } from '@acidify/cecilia-rpc/router';

export type {
  GitHubCommitPreview,
  GitHubIssuePreview,
  GitHubPreviewData,
  GitHubPreviewResult,
  GitHubProfilePreview,
  GitHubPullPreview,
  GitHubReleasePreview,
  GitHubRepoPreview,
  GitHubStatus,
  GitHubTarget,
} from '#main/extensions/github-preview/schema.ts';
export type {
  QmGroupPreview,
  QmPreviewData,
  QmPreviewResult,
  QmTarget,
  QmUserPreview,
} from '#main/extensions/qm-preview/schema.ts';
export type { QuickLoginStateKind, QuickLoginStatus } from '#main/extensions/quick-login/schema.ts';
export type {
  ImageCacheProgressUpdate,
  ShellInputs,
  ShellOutputs,
  StartUploadRequest,
  UploadEvent,
  UploadPhase,
} from '#main/shell-rpc.ts';

/** The account process, over the MessagePort the preload hands over (again after every restart or switch). */
const connection = new PortConnection();
window.addEventListener('message', (event) => {
  const port = event.ports[0];
  if (event.source === window && event.data === 'cecilia:core-port' && port) connection.attach(port);
});

/** Runs `listener` whenever the window receives a replacement port from the main process. */
export function onCorePortReconnect(listener: () => void): () => void {
  return connection.onReconnect(listener);
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Kept current by the updates subscription instead of refetching.
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: false,
      retry: (count, error) => count < 1 && !(error instanceof TRPCClientError),
    },
    mutations: { retry: false, gcTime: 0 },
  },
});

export const coreClient = createTRPCClient<CoreRouter>({ links: [portLink(connection)] });
export const core = createTRPCOptionsProxy<CoreRouter>({ client: coreClient, queryClient });

/** The main process, served from app://cecilia like the page itself. */
export const shellClient = createTRPCClient<ShellRouter>({
  links: [
    splitLink({
      condition: (op) => op.type === 'subscription',
      true: httpSubscriptionLink({ url: '/api/trpc' }),
      false: httpLink({ url: '/api/trpc' }),
    }),
  ],
});
export const shell = createTRPCOptionsProxy<ShellRouter>({ client: shellClient, queryClient });

/** The user-facing message of a failed request. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后重试';
}

/** The message for each invalid input field of a failed request, by field name. */
export function fieldErrors(error: unknown): Record<string, string | undefined> {
  if (!(error instanceof TRPCClientError)) return {};
  const data = error.data as { fieldErrors?: Record<string, string[] | undefined> } | undefined;
  const fields = data?.fieldErrors ?? {};
  return Object.fromEntries(Object.entries(fields).map(([field, messages]) => [field, messages?.[0]]));
}
