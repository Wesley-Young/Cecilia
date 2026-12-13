import '@/styles.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from '@/App';
import { bundledRendererExtensions, essentialRendererExtensions } from '@/extensions';
import { registerBundledRendererExtensions, registerEssentialRendererExtensions } from '@/lib/extensions/host';
import { migrateLegacySendShortcut } from '@/lib/keybindings';
import { queryClient } from '@/lib/rpc';
import { syncTheme } from '@/lib/theme';

syncTheme();
migrateLegacySendShortcut();
registerEssentialRendererExtensions(essentialRendererExtensions);
registerBundledRendererExtensions(bundledRendererExtensions);

const root = document.getElementById('root');
if (!root) throw new Error('Missing root element');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
