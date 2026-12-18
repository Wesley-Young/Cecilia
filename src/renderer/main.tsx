import '@/styles.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from '@/App';
import { extensionUiBridge } from '@/components/ExtensionUiBridge';
import { bundledRendererExtensions, essentialRendererExtensions } from '@/extensions';
import {
  hotReloadRendererExtensions,
  registerBundledRendererExtensions,
  registerEssentialRendererExtensions,
} from '@/lib/extensions/host';
import { installRendererExtensionSdk } from '@/lib/extensions/sdk';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { migrateLegacySendShortcut } from '@/lib/keybindings';
import { syncMotion } from '@/lib/media';
import { migrateLegacyUiPrefs } from '@/lib/preferences';
import { queryClient, shell } from '@/lib/rpc';
import { syncTheme } from '@/lib/theme';

syncTheme();
migrateLegacySendShortcut();
installRendererExtensionSdk(extensionUiBridge);
registerEssentialRendererExtensions(essentialRendererExtensions);
registerBundledRendererExtensions(bundledRendererExtensions);

if (import.meta.hot) {
  import.meta.hot.accept('@/extensions', (next) => {
    if (!next) return;
    hotReloadRendererExtensions(
      next.essentialRendererExtensions as readonly RendererExtensionDefinition[],
      next.bundledRendererExtensions as readonly RendererExtensionDefinition[],
    );
  });
}

async function bootstrap() {
  await queryClient.prefetchQuery({ ...shell.prefs.get.queryOptions(), retry: false });
  await migrateLegacyUiPrefs();
  syncMotion();

  const root = document.getElementById('root');
  if (!root) throw new Error('Missing root element');

  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void bootstrap();
