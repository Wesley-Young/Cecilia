# Renderer Process API Reference (`@acidify/cecilia-plugin-sdk/renderer`)

Renderer-process entrypoints run inside Cecilia's sandboxed Electron renderer window (no Node.js or Electron APIs). Export a default object wrapped with `defineRendererPlugin`:

```tsx
import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';

export default defineRendererPlugin({
  activate(ctx) {
    // Register UI slots, composer tools, menus, commands, panels, message hooks, etc.
  },
  deactivate() {
    // Optional teardown; all registrations attached to `ctx.subscriptions` dispose automatically.
  },
});
```

## `RendererExtensionContext` Overview

### RPC, Config & Settings

- `ctx.rpc.query<TOutput>(method, payload?)` — calls a `main` RPC handler (for TanStack `useQuery`)
- `ctx.rpc.mutate<TOutput>(method, payload?)` — calls a `main` RPC handler (for mutations)
- `ctx.rpc.queryKey(method?, payload?)` — returns a stable TanStack Query key scoped to this plugin
- `ctx.rpc.invalidate(method?)` — invalidates cached queries for one method or the entire plugin
- `ctx.rpc.onEvent<TPayload>(event, listener)` — subscribes to events pushed from `main` via `ctx.rpc.emit(event, payload)`
- `ctx.config.get<T>()` — synchronous read of current persisted config merged with `defaultConfig`
- `ctx.config.useConfig<T>()` — React hook subscribing reactively to config changes
- `ctx.config.update(patch)` — persists config patch through the main process
- `ctx.config.onChange(listener)` — imperative config change subscription
- `ctx.settings.registerPanel(({ config, updateConfig }) => ReactNode)` — registers a custom settings panel shown when the user clicks the gear button on this plugin in **设置 → 插件** (overrides any auto-generated `configSchema` form)

### Storage & Managed Cache

- `ctx.storage.global` / `ctx.storage.profile` (`storage` permission): `get<T>(key)`, `set(key, value)`, `delete(key)`, `keys(prefix?)`, `clear()`. `profile` is isolated per signed-in account (`uin-<qq>` / `mock`).
- `ctx.cache` (`cache` permission): `get<T>(key, category?)`, `set(key, value, { category?, ttlMs? })`, `delete(key, category?)`, `clear(category?)` with categories `'previews' | 'media' | 'data'`.

### Account, Workspace, Chat, Contacts & Domain Events

- `ctx.account`: `getSelf(): SelfInfo | null`, `isOnline(): boolean`, `useAccount(): { online: boolean; self: SelfInfo | null }`
- `ctx.workspace`:
  - `getActiveChat(): ActiveChatSnapshot | null`, `useActiveChat()`, `onActiveChatChange(listener)`
  - `openChat(peer)`, `jumpToMessage(peer, seq): Promise<boolean>`
  - `openSidePanel(id)`, `toggleSidePanel(id)`, `closeSidePanel()`
- `ctx.chat`:
  - `chat:read`: `listConversations()`, `getConversation(peer)`, `getMessages(peer, { cursor? })`
  - `chat:write`: `send(peer, content, { reply?, source? })`, `toggleReaction(peer, seq, code, type, isAdd)`, `recall(peer, seq)`
- `ctx.contacts` (`contacts:read`): `listFriends()`, `getFriend(uin)`, `listGroups()`, `getGroup(uin)`, `getGroupMembers(groupUin)`
- `ctx.events.on(event, listener)`:
  - `'account:changed'` (`ExtensionAccountSnapshot` — no extra permission required)
  - `'message:received'`, `'message:sent'`, `'message:recalled'` (`{ peer, message }` — requires `chat:read`)
  - `'message:reaction'` (`{ peer, seq, reactions }` — requires `chat:read`)
  - `'conversation:updated'` (`{ conversation }`), `'conversation:deleted'` (`{ peer }`) — requires `chat:read`

### Named UI Slots (`ctx.slots.register(slot, { id, priority?, when?, render })`)

Higher `priority` renders first (defaults to `0`).

| Slot Name                       | Key Props                                                                                               | Use Case                                                                                                                                                              |
| :------------------------------ | :------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'message.header.badges'`       | `{ message, outgoing }`                                                                                 | Compact inline badges next to the sender name in group chats                                                                                                          |
| `'message.beside'`              | `{ message, outgoing, selecting, recalling, resolveSenderName? }`                                       | Compact status tags/controls beside the outer bottom edge of a bubble (right side for incoming, left side for outgoing; stays 100% opaque even when bubble is dimmed) |
| `'message.below'`               | `{ message?, segments, outgoing?, standalone?, selecting?, recalling?, resolveSenderName?, onResize? }` | Inline link preview cards, reaction bars, translation cards below messages                                                                                            |
| `'context-menu.message-header'` | `{ message, at, onClose }`                                                                              | Custom header bar above message context menu                                                                                                                          |
| `'chat.header.actions'`         | `{ conversation, online, activeSidePanel, openSidePanel, toggleSidePanel, closeSidePanel }`             | Action buttons in the chat top bar (automatically wrapped in `app-no-drag`)                                                                                           |
| `'chat.title.card-body'`        | `{ conversation, closePopover, openSidePanel }`                                                         | Extra info inside the chat title popover card                                                                                                                         |
| `'chat.title.card-actions'`     | `{ conversation, closePopover, openSidePanel }`                                                         | Extra action buttons inside the chat title popover card                                                                                                               |
| `'composer.above'`              | `{ peer, online }`                                                                                      | Banner or strip rendered directly above the message input box                                                                                                         |
| `'conversation.item.badges'`    | `{ conversation, active }`                                                                              | Compact status indicators on conversation list items                                                                                                                  |

### Composer (`ctx.composer.*`)

- `registerToolbarButton({ id, label, defaultSide: 'left' | 'right', priority?, renderIcon, render })`:
  - `ComposerToolbarContext` gives `peer`, `disabled`, `placement`, `insert(items, { focus? })`, `insertText(text, { focus? })`, `sendContent(content, { source?, consumeReply?, focus? })`, `setError(msg?)`, `notifySent()`, `focus()`.
- `registerTrigger({ id, trigger, priority?, getSuggestions(query, { peer }) })`:
  - Registers a typed prefix trigger popup (e.g. `'/qr'`, `'::'`, `'!'`) with keyboard navigation (`↑`/`↓`/`Enter`/`Esc`). Each suggestion can provide `insert?: string | ComposerInlineItem[]` and/or `onSelect?: () => void | Promise<void>`.
- `onPaste(handler, { priority? })` / `onDrop(handler, { priority? })`:
  - Intercept paste (`{ peer, text, html, files }`) or drag-drop (`{ peer, files, text }`) into the composer. Return `undefined` to fall through, `{ action: 'handled' }`, or `{ action: 'insert', items }`.
- Imperative active-composer controller:
  - `getDraftText(): string`, `focus(): void`
  - `chat:write`: `insert(items, { focus? })`, `insertText(text, { focus? })`, `setReply(message | undefined)`

### Context Menus (`ctx.menus.register(location, item)`)

- `'menu.message'` context: `{ message?, peer?, selectedText?, linkHref? }`
- `'menu.conversation'` context: `{ conversation, online }`
- `'menu.composer'` context: `{ peer, selectedText?, draftText }`
- Item fields: `{ id, command?, label, icon?, variant?: 'default' | 'danger', group?, priority?, when?, onAction? }` (`label` and `icon` may be functions of the menu context).

### Panels & Navigation Views (`ctx.panels.*`)

- `registerChatSidePanel({ id, title, priority?, when?, render })`:
  - Right-side collapsible panel inside a chat pane. The host automatically unmounts closed extension panels; `render` receives `{ conversation, isOpen, close }`. Open/toggle via `toggleSidePanel(id)` or `ctx.workspace.toggleSidePanel(id)`.
- `registerNavView({ id, title, icon, priority?, renderSidebar?, renderMain })`:
  - Registers a top-level tab in Cecilia's main sidebar alongside Chats / Contacts / Settings.

### Commands, Shortcuts, Links, Media & Overlays

- `ctx.commands.register({ id, title, description?, category?, icon?, defaultShortcut?, when?, run })`:
  - Commands automatically appear in Cecilia's Command Palette (`Mod+K`) when `when?.()` is not `false`. `defaultShortcut` (e.g. `'Mod+Shift+K'`) binds a global window shortcut when no input is focused.
- `ctx.commands.execute(id, ...args)`
- `ctx.links.registerHandler({ id, priority?, resolve(url, { peer?, message? }) })` — intercept URL clicks (`{ kind: 'handle', label, icon?, open }` or `{ kind: 'block', reason }`)
- `ctx.links.open(url)` — open a URL through Cecilia's external link confirmation flow
- `ctx.media.openImage(image)` / `ctx.media.openVideo(segment, posterSrc?)` — open Cecilia's built-in media viewer
- `ctx.media.resolveUrl(segment, { peer, outgoing? }?)` (`media:read`) — resolves a temporary CDN/local URL for an `image`, `video`, `record`, or `file` segment
- `ctx.overlays.open(key, ({ close }) => ReactNode)` / `ctx.overlays.close(key)` — mount custom modal/overlay portals

### Message Pipelines & Composable Renderers (`ctx.messages.*`)

All four content renderers form priority-ordered **onion chains**—each renderer receives `renderDefault()` to delegate to lower-priority plugins or Cecilia's built-in renderer instead of blindly overwriting them.

- `onBeforeSend(hook, { priority? })`: inspect, rewrite, or cancel outgoing messages (`OutgoingMessageDraft` → `{ action: 'continue', content? }` or `{ action: 'cancel', reason? }`).
- `onAfterSend(hook, { priority? })`: observe sent messages (`{ peer, source, content, reply?, message? }`).
- `registerInlineRule({ id, priority?, transformText?, render? })`:
  - `transformText(text, ctx)`: synchronous plain-text formatting across bubbles, quotes, and Markdown.
  - `render(text, ctx)`: split a plain-text run into `InlineTextToken[]` (`string | ReactNode`) with `{ message?, peer?, outgoing? }` context.
- `registerRowRenderer({ id, priority?, match?, render })`:
  - Wraps or replaces an entire message row (including recall/notice grey tips). Context provides `{ message, outgoing, selecting, recalling, highlighted, resolveSenderName?, renderDefault, renderBubble }`.
  - Call `renderBubble({ message?, dimmed? })` to render Cecilia's standard bubble row bypassing recall/notice grey-tip short-circuits; `dimmed: true` dims the avatar, sender header, bubble, and below-bubble area while keeping `message.beside` crisp.
- `registerNoticeRenderer({ id, noticeType, priority?, match?, render })`: composable grey-tip notice renderer with `renderDefault()`.
- `registerStandaloneRenderer({ id, segmentType, priority?, match?, render })`: composable standalone (bubble-less) card renderer with `renderDefault()`.
- `registerSegmentRenderer({ id, segmentType, priority?, match?, render })`: composable inline segment renderer with `renderDefault()`.
- `registerGalleryExtractor({ id, segmentType, priority?, extract })`: extract zoomable images into the message gallery viewer.

## Shared Domain Models (`@acidify/cecilia-plugin-sdk/model`)

Import pure data types directly from `@acidify/cecilia-plugin-sdk/model`:

- `Peer` (`{ scene: 'friend' | 'group'; uin: number }`)
- `Conversation` (`{ peer, name, summary, time, unread, pinned, muted, assistant, shielded, ... }`)
- `ChatMessage` (`{ id, peer, seq, time, sender, segments, status, outgoing, recalledBy, reactions }`)
- `MessagePage` (`{ messages, hasMore, nextCursor }`), `RecallOperator`, `MessageReaction`
- `Friend`, `Group`, `GroupMember`, `SelfInfo`
- `Segment` discriminated union (`text`, `mention`, `face`, `reply`, `image`, `record`, `video`, `file`, `forward`, `market-face`, `light-app`, `markdown`, notice types, `unknown`)
- `OutgoingContentSegment` (`text`, `mention`, `face`, `image`, `market-face`)
- `MessageAlert`, `AccountStatus`, `ImageFormat`, `ImageSubType`

## Host Runtime Bridge (`globalThis.__CECILIA_SDK__`)

When using `@acidify/cecilia-plugin-sdk/vite`, `react`, `react/jsx-runtime`, and `@tanstack/react-query` automatically resolve to Cecilia's single host runtime (`globalThis.__CECILIA_SDK__`). For zero-build `.mjs` plugins or accessing host utilities, call `getCeciliaSdk()`:

- `version` (`1`), `React`, `h`, `Fragment`, `jsxRuntime: { jsx, jsxs, Fragment }`
- `query: { useQuery, useMutation, useInfiniteQuery, useQueryClient }`
- `ui` (backing `@acidify/cecilia-plugin-sdk/ui`), `toast`, `openExternalLink`
- `env: { getTheme(): 'light' | 'dark', onThemeChange(listener), platform: 'darwin' | 'win32' | 'linux' | 'unknown' }`
- `clipboard: { writeText(text): Promise<void> }`
