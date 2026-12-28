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

| Property                                                         | Signature / Purpose                                                                                                                                                                                                                                                                                                                                                             | Required Permission |
| :--------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------ |
| `ctx.id`                                                         | `string` — plugin ID from `manifest.json`                                                                                                                                                                                                                                                                                                                                       | —                   |
| `ctx.manifest`                                                   | `ExtensionManifest` — normalized runtime manifest                                                                                                                                                                                                                                                                                                                               | —                   |
| `ctx.logger`                                                     | `ExtensionLogger` (`debug`, `info`, `warn`, `error`) — forwarded to Cecilia's log file                                                                                                                                                                                                                                                                                          | —                   |
| `ctx.userAgent`                                                  | `string` — Cecilia's default HTTP User-Agent                                                                                                                                                                                                                                                                                                                                    | —                   |
| `ctx.subscriptions`                                              | `DisposableBag` — collects cleanup callbacks; auto-disposed on deactivation in reverse order                                                                                                                                                                                                                                                                                    | —                   |
| `ctx.rpc.handle(method, handler)`                                | Registers an RPC handler invoked from renderer via `ctx.rpc.query` / `ctx.rpc.mutate`. Method name must match `/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/`. Receives `(input, signal: AbortSignal)`.                                                                                                                                                                                  | —                   |
| `ctx.rpc.emit(event, payload?)`                                  | Pushes a live event to the plugin's renderer entrypoint (`ctx.rpc.onEvent`).                                                                                                                                                                                                                                                                                                    | —                   |
| `ctx.config.get<T>()`                                            | Returns a shallow copy of the plugin's persisted config merged with `defaultConfig`.                                                                                                                                                                                                                                                                                            | —                   |
| `ctx.config.update(patch)`                                       | Persists a partial patch to disk, notifies listeners, and syncs state to the renderer.                                                                                                                                                                                                                                                                                          | —                   |
| `ctx.config.onChange(listener)`                                  | Subscribes to config updates. Returns `Disposable`.                                                                                                                                                                                                                                                                                                                             | —                   |
| `ctx.storage.global` / `ctx.storage.profile`                     | Dual-scope JSON key-value store (`get`, `set`, `delete`, `keys(prefix?)`, `clear`). `global` spans all accounts; `profile` isolates per active account (`uin-<qq>` / `mock`).                                                                                                                                                                                                   | `storage`           |
| `ctx.net.fetch(url, init?)`                                      | Proxy-aware outbound HTTP `fetch` via Cecilia's `NetworkService`.                                                                                                                                                                                                                                                                                                               | `network`           |
| `ctx.secrets.get(key)` / `set(key, value)` / `delete(key)`       | Encrypted per-plugin key-value store backed by Electron `safeStorage`. Also reads secrets saved via `configSchema` `type: "secret"` fields. Never log secret values or return raw tokens to renderer queries.                                                                                                                                                                   | `secrets`           |
| `ctx.cache.get/set/delete/clear`                                 | Managed JSON-serializable cache with categories `'previews' \| 'media' \| 'data'` and optional `ttlMs`. Automatically accounted for in Cecilia's Storage Settings.                                                                                                                                                                                                              | `cache`             |
| `ctx.cache.dir` / `registerCleaner(category, cleaner, getPaths)` | Absolute path to this plugin's isolated cache directory, plus hook into Cecilia's Storage Settings cache size reporting and clearing for custom binary/file caches.                                                                                                                                                                                                             | `cache`             |
| `ctx.notifications.onBeforeNotify(hook)`                         | Intercepts desktop notifications before display. Can rewrite `title`/`body`/`silent` or return `{ cancel: true }` to suppress.                                                                                                                                                                                                                                                  | `notifications`     |
| `ctx.menu.addItem(item)`                                         | Appends an `ExtensionMenuItemInput` item under Cecilia's application menu. Auto-removed on disposal.                                                                                                                                                                                                                                                                            | `shell:ui`          |
| `ctx.tray.addMenuItem(item)`                                     | Appends an `ExtensionMenuItemInput` item to Cecilia's system tray menu. Auto-removed on disposal.                                                                                                                                                                                                                                                                               | `shell:ui`          |
| `ctx.window.insertCSS(css)`                                      | Injects CSS directly into the main window (`cssOrigin: 'author'`). Auto-removed on disposal.                                                                                                                                                                                                                                                                                    | `shell:ui`          |
| `ctx.window.focus()`                                             | Shows and focuses Cecilia's main window (useful from tray/menu actions).                                                                                                                                                                                                                                                                                                        | `shell:ui`          |
| `ctx.account.getStatus()`                                        | Returns current `AccountStatus` (`{ login, nickname?, uin?, unread }`). Also `getActiveProfileId()` and `getSnapshot()`.                                                                                                                                                                                                                                                        | —                   |
| `ctx.account.onStatusChange(listener)`                           | Subscribes to login state and unread count changes. Returns `Disposable`.                                                                                                                                                                                                                                                                                                       | —                   |
| `ctx.chat.*`                                                     | Account-backend chat facade: `listConversations`, `getConversation`, `getMessages`, `getMessagesAround`, `searchMessages` (`chat:read`); `send`, `repeat`, `toggleReaction`, `recall` (`chat:write`); `getRawMessage` (`chat:raw`).                                                                                                                                             | `chat:*`            |
| `ctx.contacts.*` / `ctx.media.*` / `ctx.events.on`               | Read contacts/groups (`contacts:read`); `ctx.media.resolveUrl` resolves temporary media URLs and `ctx.media.read(target, { maxBytes?, signal? }?)` reads bounded binary media (`{ data: Uint8Array; mimeType; fileName? }`) reusing local host caches (`media:read`); subscribe to live domain events (`account:changed` needs no permission; chat events require `chat:read`). | per method          |

### `ExtensionMenuItemInput`

```ts
interface ExtensionMenuItemInput {
  id: string;
  type?: 'normal' | 'checkbox' | 'separator';
  label?: string;
  enabled?: boolean;
  checked?: boolean;
  accelerator?: string;
  submenu?: readonly ExtensionMenuItemInput[];
  click?: () => void | Promise<void>;
}
```

## Common Main-Process Patterns

### 1. Notification Filter / Focus Mode (Pure Main Plugin)

```ts
// manifest.json permissions: ["notifications", "shell:ui"]
import { defineMainPlugin } from '@acidify/cecilia-plugin-sdk/main';

export default defineMainPlugin({
  activate(ctx) {
    let mutedUntil = 0;

    ctx.tray.addMenuItem({
      id: 'focus-menu',
      label: '专注模式',
      submenu: [
        {
          id: 'mute-30m',
          label: '静音 30 分钟',
          click: () => {
            mutedUntil = Date.now() + 30 * 60 * 1000;
            ctx.logger.info('Notifications muted for 30 minutes');
          },
        },
        { type: 'separator', id: 'sep' },
        {
          id: 'show-window',
          label: '显示主窗口',
          click: () => ctx.window.focus(),
        },
      ],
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

### 2. Main RPC + Push Events + Managed Cache

```ts
// manifest.json permissions: ["network", "secrets", "cache"]
import { defineMainPlugin } from '@acidify/cecilia-plugin-sdk/main';

export default defineMainPlugin({
  activate(ctx) {
    ctx.rpc.handle<{ id: string }, { summary: string }>('fetchSummary', async (input, signal) => {
      const cached = await ctx.cache.get<{ summary: string }>(`item:${input.id}`, 'previews');
      if (cached) return cached;

      const token = await ctx.secrets.get('apiToken');
      const res = await ctx.net.fetch(`https://api.example.com/items/${encodeURIComponent(input.id)}`, {
        signal,
        headers: {
          'user-agent': ctx.userAgent,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { summary: string };
      await ctx.cache.set(`item:${input.id}`, data, { category: 'previews', ttlMs: 10 * 60 * 1000 });
      return data;
    });
  },
});
```

Always expose only a boolean (`{ hasToken: Boolean(token) }`) to renderer RPC—never return secret values over RPC or write them to logs. For API tokens configured by the user, declare a `type: "secret"` field in `manifest.json`'s `configSchema` so Cecilia handles the masked input, save, and clear UX automatically.
