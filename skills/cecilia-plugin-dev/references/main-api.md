# Main Process API Reference (`@acidify/cecilia-plugin-sdk/main`)

Main-process entrypoints run inside Cecilia's Electron main process (Node.js runtime). Export a default object wrapped with `defineMainPlugin`:

```ts
import { defineMainPlugin } from '@acidify/cecilia-plugin-sdk/main';

export default defineMainPlugin({
  async activate(ctx) {
    // Register RPC handlers, notification hooks, tray/menu items, timers, etc.
  },
  async deactivate() {
    // Optional async teardown; `ctx.subscriptions` is disposed automatically afterward.
  },
});
```

## `MainExtensionContext` Capabilities

| Property                                                   | Signature / Purpose                                                                                                                                                                            | Required Permission       |
| :--------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------ |
| `ctx.id`                                                   | `string` — plugin ID from `manifest.json`                                                                                                                                                      | —                         |
| `ctx.manifest`                                             | `ExtensionManifest` — normalized runtime manifest                                                                                                                                              | —                         |
| `ctx.logger`                                               | `ExtensionLogger` (`debug`, `info`, `warn`, `error`) — forwarded to Cecilia's log file                                                                                                         | —                         |
| `ctx.userAgent`                                            | `string` — Cecilia's default HTTP User-Agent                                                                                                                                                   | —                         |
| `ctx.subscriptions`                                        | `DisposableBag` — collects cleanup callbacks; auto-disposed on deactivation in reverse order                                                                                                   | —                         |
| `ctx.rpc.handle(method, handler)`                          | Registers an RPC handler invoked from renderer via `ctx.rpc.query` / `ctx.rpc.mutate`. Method name must match `/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/`. Receives `(input, signal: AbortSignal)`. | —                         |
| `ctx.rpc.emit(event, payload?)`                            | Pushes a live event to the plugin's renderer entrypoint (`ctx.rpc.onEvent`).                                                                                                                   | —                         |
| `ctx.config.get<T>()`                                      | Returns a shallow copy of the plugin's persisted config merged with `defaultConfig`.                                                                                                           | —                         |
| `ctx.config.update(patch)`                                 | Persists a partial patch to disk, notifies listeners, and syncs state to the renderer.                                                                                                         | — (`storage` recommended) |
| `ctx.config.onChange(listener)`                            | Subscribes to config updates. Returns `Disposable`.                                                                                                                                            | —                         |
| `ctx.net.fetch(url, init?)`                                | Proxy-aware outbound HTTP `fetch` via Cecilia's `NetworkService`.                                                                                                                              | `network`                 |
| `ctx.secrets.get(key)` / `set(key, value)` / `delete(key)` | Encrypted per-plugin key-value store backed by Electron `safeStorage`. Never log secret values or return raw tokens to renderer queries.                                                       | `secrets`                 |
| `ctx.cache.dir`                                            | Absolute path to this plugin's isolated cache directory.                                                                                                                                       | `cache`                   |
| `ctx.cache.registerCleaner('previews', cleaner, getPaths)` | Hooks into Cecilia's Storage Settings cache size reporting and clearing.                                                                                                                       | `cache`                   |
| `ctx.notifications.onBeforeNotify(hook)`                   | Intercepts desktop notifications before display. Can rewrite `title`/`body`/`silent` or return `{ cancel: true }` to suppress.                                                                 | —                         |
| `ctx.menu.addItem({ id, label, click })`                   | Appends an item under Cecilia's application menu. Auto-removed on disposal.                                                                                                                    | —                         |
| `ctx.tray.addMenuItem({ id, label, click })`               | Appends an item to Cecilia's system tray menu. Auto-removed on disposal.                                                                                                                       | —                         |
| `ctx.window.insertCSS(css)`                                | Injects CSS directly into the main window (`cssOrigin: 'author'`). Auto-removed on disposal.                                                                                                   | —                         |
| `ctx.account.getStatus()`                                  | Returns current `AccountStatus` (`{ login, nickname?, uin?, unread }`).                                                                                                                        | —                         |
| `ctx.account.onStatusChange(listener)`                     | Subscribes to login state and unread count changes. Returns `Disposable`.                                                                                                                      | —                         |

## Common Main-Process Patterns

### 1. Notification Filter / Focus Mode (Pure Main Plugin)

```ts
import { defineMainPlugin } from '@acidify/cecilia-plugin-sdk/main';

export default defineMainPlugin({
  activate(ctx) {
    let mutedUntil = 0;

    ctx.tray.addMenuItem({
      id: 'mute-30m',
      label: '专注模式（静音 30 分钟）',
      click: () => {
        mutedUntil = Date.now() + 30 * 60 * 1000;
        ctx.logger.info('Notifications muted for 30 minutes');
      },
    });

    ctx.notifications.onBeforeNotify((input) => {
      if (Date.now() < mutedUntil && input.alert.mention !== 'at-me') {
        return { cancel: true };
      }
      return undefined;
    });
  },
});
```

### 2. Main RPC + Push Events to Renderer

```ts
import { defineMainPlugin } from '@acidify/cecilia-plugin-sdk/main';

export default defineMainPlugin({
  activate(ctx) {
    ctx.rpc.handle<{ text: string }, { saved: string }>('saveNote', async (input) => {
      const text = input?.text?.trim();
      if (!text) throw new Error('内容不能为空');
      await ctx.config.update({ lastNote: text });
      ctx.rpc.emit('note:changed', { text });
      return { saved: text };
    });
  },
});
```

### 3. Secrets & Proxy-Aware Fetch

```ts
// Requires manifest permissions: ["network", "secrets"]
const token = await ctx.secrets.get('apiToken');
const response = await ctx.net.fetch('https://api.example.com/item', {
  headers: {
    'user-agent': ctx.userAgent,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
});
```

Always expose only a boolean (`{ hasToken: Boolean(token) }`) to renderer RPC—never return secret values over RPC or write them to logs.
