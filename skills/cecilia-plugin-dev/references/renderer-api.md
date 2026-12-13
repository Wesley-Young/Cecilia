# Renderer Process API Reference (`@acidify/cecilia-plugin-sdk/renderer`)

Renderer-process entrypoints run inside Cecilia's sandboxed Electron renderer window (no Node.js or Electron APIs). Export a default object wrapped with `defineRendererPlugin`:

```tsx
import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';

export default defineRendererPlugin({
  activate(ctx) {
    // Register UI slots, composer buttons, menus, panels, message hooks, etc.
  },
  deactivate() {
    // Optional teardown; all registrations attached to `ctx.subscriptions` dispose automatically.
  },
});
```

## `RendererExtensionContext` Overview

### RPC & Config

- `ctx.rpc.query<TOutput>(method, payload?)` — calls a `main` RPC handler (for TanStack `useQuery`)
- `ctx.rpc.mutate<TOutput>(method, payload?)` — calls a `main` RPC handler (for mutations)
- `ctx.rpc.queryKey(method?, payload?)` — returns a stable TanStack Query key scoped to this plugin
- `ctx.rpc.invalidate(method?)` — invalidates cached queries for one method or the entire plugin
- `ctx.rpc.onEvent<TPayload>(event, listener)` — subscribes to events pushed from `main` via `ctx.rpc.emit(event, payload)`
- `ctx.config.get<T>()` — synchronous read of current persisted config
- `ctx.config.useConfig<T>()` — React hook subscribing reactively to config changes
- `ctx.config.update(patch)` — persists config patch through the main process
- `ctx.config.onChange(listener)` — imperative config change subscription

### Named UI Slots (`ctx.slots.register(slot, { id, priority?, when?, render })`)

Higher `priority` renders first (defaults to `0`).

| Slot Name                       | Key Props                                                                                                                  | Use Case                                                                              |
| :------------------------------ | :------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ |
| `'message.below'`               | `{ message?, segments, outgoing?, standalone?, selecting?, recalling?, resolveSenderName?, onToggleReaction?, onResize? }` | Inline link preview cards, translation cards, metadata strips under messages          |
| `'context-menu.message-header'` | `{ message, at, onClose, onToggleReaction? }`                                                                              | Custom header bar above message context menu                                          |
| `'settings.extension-config'`   | `{ id, config, updateConfig }`                                                                                             | Plugin settings dialog body. **Always guard with `when: ({ id }) => id === ctx.id`.** |
| `'chat.header.actions'`         | `{ conversation, online, activeSidePanel, openSidePanel, toggleSidePanel, closeSidePanel, titleMotion }`                   | Action buttons in the chat top bar                                                    |
| `'chat.title.card-body'`        | `{ conversation, closePopover, openSidePanel }`                                                                            | Extra info inside the chat title popover card                                         |
| `'chat.title.card-actions'`     | `{ conversation, closePopover, openSidePanel }`                                                                            | Extra action buttons inside the chat title popover card                               |
| `'composer.above'`              | `{ peer, online }`                                                                                                         | Banner or strip rendered directly above the message input box                         |

### Composer Toolbar (`ctx.composer.registerToolbarButton`)

```tsx
ctx.composer.registerToolbarButton({
  id: 'my-button',
  label: '工具名称',
  defaultSide: 'right', // 'left' | 'right'
  priority: 40,
  renderIcon: (sizeClass) => <MyIcon className={sizeClass} />,
  render: (composer) => <MyPicker ext={ctx} composer={composer} />,
});
```

`ComposerToolbarContext` gives:
- `peer: Peer`, `disabled: boolean`, `placement: 'top start' | 'top end'`
- `insert(items: readonly ComposerInlineItem[], options?: { focus?: boolean })` — insert text, face, or mention nodes
- `insertText(text, options?: { focus?: boolean })` — insert plain text at caret
- `sendContent(content: OutgoingContentSegment[], options?: ComposerSendOptions)` — send immediately (runs `beforeSend` hooks)
- `setError(message?)`, `notifySent()`, `focus()`

### Context Menus (`ctx.menus.register(location, item)`)

- `'menu.message'` context: `{ message?, peer?, selectedText?, linkHref? }`
- `'menu.conversation'` context: `{ conversation, online }`
- Item fields: `{ id, command?, label, icon?, variant?: 'default' | 'danger', group?, priority?, when?, onAction? }`

### Chat Side Panels (`ctx.panels.registerChatSidePanel`)

```tsx
ctx.panels.registerChatSidePanel({
  id: 'my-panel',
  title: '侧栏标题',
  priority: 50,
  when: ({ conversation, online }) => conversation.peer.scene === 'group' && online,
  render: ({ conversation, isOpen, close }) => <MyPanel conversation={conversation} onClose={close} />,
});
```

Open it from a `'chat.header.actions'` button via `toggleSidePanel('my-panel')`.

### Commands, Links, Media & Overlays

- `ctx.commands.register({ id, title, icon?, run })` / `ctx.commands.execute(id, ...args)`
- `ctx.links.registerHandler({ id, priority?, resolve(url) })` — intercept URL clicks (`{ kind: 'handle', label, icon?, open }` or `{ kind: 'block', reason }`)
- `ctx.links.open(url)` — open a URL through Cecilia's external link confirmation flow
- `ctx.media.openImage(image)` / `ctx.media.openVideo(segment, posterSrc?)` — open Cecilia's built-in media viewer
- `ctx.overlays.open(key, ({ close }) => ReactNode)` / `ctx.overlays.close(key)` — mount custom modal/overlay portals

### Message Pipelines & Content Renderers (`ctx.messages.*`)

- `onBeforeSend(hook, { priority? })`: inspect, rewrite, or cancel outgoing messages:
  - Input `OutgoingMessageDraft`: `{ peer, source, content: OutgoingContentSegment[], reply? }`
  - Return `{ action: 'continue', content? }` or `{ action: 'cancel', reason? }`
- `registerTextTransform(fn, { priority? })`: transform displayed plain text segments `(text: string) => string`
- `registerNoticeRenderer({ id, noticeType, priority?, match?, render })`: custom grey-tip notice rendering
- `registerStandaloneRenderer({ id, segmentType, priority?, match?, render })`: custom standalone (bubble-less) segment card rendering
- `registerSegmentRenderer({ id, segmentType, priority?, match?, render })`: custom inline segment rendering
- `registerGalleryExtractor({ id, segmentType, priority?, extract })`: extract zoomable images into the message gallery viewer

## Shared Domain Models (`@acidify/cecilia-plugin-sdk/model`)

Import pure data types directly from `@acidify/cecilia-plugin-sdk/model`:

- `Peer` (`{ scene: 'friend' | 'group'; uin: number }`)
- `Conversation` (`{ peer, name, summary, time, unread, pinned, muted, assistant, shielded, ... }`)
- `ChatMessage` (`{ id, peer, seq, time, sender, segments, status, outgoing, recalledBy, reactions }`)
- `Segment` discriminated union (`text`, `mention`, `face`, `reply`, `image`, `record`, `video`, `file`, `forward`, `market-face`, `light-app`, `markdown`, notice types, `unknown`)
- `OutgoingContentSegment` (`text`, `mention`, `face`, `image`, `market-face`)
- `MessageAlert`, `AccountStatus`, `MessageReaction`, `ImageFormat`, `ImageSubType`

## Host Runtime Bridge (`globalThis.__CECILIA_SDK__`)

When using `@acidify/cecilia-plugin-sdk/vite`, `react`, `react/jsx-runtime`, and `@tanstack/react-query` automatically resolve to Cecilia's single host runtime (`globalThis.__CECILIA_SDK__`). For zero-build `.mjs` plugins, call `getCeciliaSdk()` (or read `globalThis.__CECILIA_SDK__`) which exposes:
- `version` (`1`), `React`, `h`, `Fragment`, `jsxRuntime: { jsx, jsxs, Fragment }`
- `query: { useQuery, useMutation, useInfiniteQuery, useQueryClient }`
- `ui` (backing `@acidify/cecilia-plugin-sdk/ui`), `toast`, `openExternalLink`
