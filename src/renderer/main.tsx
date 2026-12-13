import '@/styles.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from '@/App';
import { builtinRendererExtensions, coreRendererExtensions } from '@/extensions';
import { registerBuiltinRendererExtensions, registerCoreRendererExtensions } from '@/lib/extensions/host';
import { migrateLegacySendShortcut } from '@/lib/keybindings';
import { queryClient } from '@/lib/rpc';
import { syncTheme } from '@/lib/theme';

syncTheme();
migrateLegacySendShortcut();
registerCoreRendererExtensions(coreRendererExtensions);
registerBuiltinRendererExtensions(builtinRendererExtensions);

const root = document.getElementById('root');
if (!root) throw new Error('Missing root element');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
