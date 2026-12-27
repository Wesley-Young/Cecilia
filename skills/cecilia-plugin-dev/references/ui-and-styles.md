# UI Bridge & Styles Reference (`@acidify/cecilia-plugin-sdk/ui`)

## Curated UI Primitives

Import theme-aware components from `@acidify/cecilia-plugin-sdk/ui`. They delegate to Cecilia's HeroUI v3 host bridge so plugins stay visually consistent across light mode, dark mode, and all theme accent colors without bundling any UI library.

| Component         | Key Props                                                                                                                                                                                                                                         | Notes                                                                                                                                                                           |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Button`          | `variant?: 'primary' \| 'secondary' \| 'tertiary' \| 'ghost' \| 'danger' \| 'danger-soft'`, `size?: 'sm' \| 'md' \| 'lg'`, `isIconOnly?`, `isDisabled?`, `isPending?`, `type?`, `'aria-label'?`, `onPress?`, `className?`                         | Use at most one `primary` button per view/dialog; use `secondary` for dialog cancel, `ghost` for inline icon/secondary actions, `danger`/`danger-soft` for destructive actions. |
| `Switch`          | `isSelected`, `onChange`, `isDisabled?`, `size?`, `'aria-label'?`, `children?`, `className?`                                                                                                                                                      | Wraps HeroUI's `Switch.Content`/`Switch.Control`/`Switch.Thumb` automatically.                                                                                                  |
| `Checkbox`        | `isSelected`, `onChange`, `isDisabled?`, `label?`, `description?`, `className?`                                                                                                                                                                   | Standard multi-option checkbox with optional label and description.                                                                                                             |
| `TextField`       | `label?`, `labelAction?`, `description?`, `value`, `onChange`, `placeholder?`, `type?`, `maxLength?`, `autoFocus?`, `spellCheck?`, `isDisabled?`, `isInvalid?`, `errorMessage?`, `monospace?`, `inputRef?`, `onBlur?`, `onKeyDown?`, `className?` | Full-width (`w-full`) by default; supports `monospace` for URLs/IDs/tokens and `labelAction` for an inline trailing action (e.g. reset).                                        |
| `TextArea`        | `label?`, `description?`, `value`, `onChange`, `placeholder?`, `rows?`, `isDisabled?`, `isInvalid?`, `errorMessage?`, `monospace?`, `className?`                                                                                                  | Multi-line text input.                                                                                                                                                          |
| `Select`          | `label?`, `description?`, `value`, `onChange`, `options: { value, label }[]`, `placeholder?`, `isDisabled?`, `className?`                                                                                                                         | Dropdown selector backed by HeroUI `Select` + `ListBox`.                                                                                                                        |
| `Tabs`            | `selectedKey`, `onSelectionChange`, `items: { id, label, content? }[]`, `size?: 'sm' \| 'md'`, `'aria-label'?`, `className?`                                                                                                                      | Segmented tab switcher (`size="sm"` renders compact toolbar tabs).                                                                                                              |
| `Chip`            | `color?: 'default' \| 'accent' \| 'success' \| 'warning' \| 'danger'`, `variant?: 'primary' \| 'secondary' \| 'soft'`, `size?`, `title?`, `className?`                                                                                            | Status badges and compact tags.                                                                                                                                                 |
| `Avatar`          | `src?`, `name?`, `fallback?`, `size?`, `className?`                                                                                                                                                                                               | Circular user/group avatar with automatic initial fallback.                                                                                                                     |
| `Skeleton`        | `className?`                                                                                                                                                                                                                                      | Loading placeholder block.                                                                                                                                                      |
| `Spinner`         | `size?: 'sm' \| 'md' \| 'lg'`, `className?`                                                                                                                                                                                                       | Loading indicator.                                                                                                                                                              |
| `Card`            | `variant?: 'surface' \| 'bubble'`, `className?`                                                                                                                                                                                                   | `'surface'` = page/panel card (`rounded-2xl border border-separator bg-surface`); `'bubble'` = message-stream card (`rounded-xl bg-bubble-in shadow-xs`).                       |
| `SettingRow`      | `title`, `description?`, `children`, `className?`                                                                                                                                                                                                 | Standard settings row (title + optional muted description on left, control on right).                                                                                           |
| `Separator`       | `className?`                                                                                                                                                                                                                                      | Hairline divider between sections.                                                                                                                                              |
| `Stack`           | `direction?: 'vertical' \| 'horizontal'`, `gap?: 'none' \| 'xs' \| 'sm' \| 'md' \| 'lg'`, `align?: 'start' \| 'center' \| 'end' \| 'stretch'`, `justify?: 'start' \| 'center' \| 'end' \| 'between'`, `className?`                                | Reliable flex layout without needing external CSS for basic spacing.                                                                                                            |
| `Popover`         | `trigger`, `children`, `isOpen?`, `onOpenChange?`, `placement?`, `offset?`, `'aria-label'?`, `className?`                                                                                                                                         | **Portal-mounted popover.** Required for composer toolbar panels so they are never clipped by container `overflow: hidden`. Pass an SDK `Button` as `trigger`.                  |
| `Tooltip`         | `content`, `children`, `placement?`                                                                                                                                                                                                               | Hover tooltip for icon buttons and compact controls.                                                                                                                            |
| `Dialog`          | `isOpen`, `onClose`, `title?`, `children?`, `footer?`, `isDismissable?`, `scroll?: 'inside' \| 'outside'`, `chrome?: 'default' \| 'none'`, `className?`                                                                                           | Standard modal dialog (render inside `ctx.overlays.open(...)` or controlled state). Use `chrome="none"` for custom full-bleed headers/toolbars.                                 |
| `AlertDialog`     | `isOpen`, `title`, `description?`, `confirmLabel?`, `cancelLabel?`, `danger?`, `isPending?`, `onCancel`, `onConfirm`                                                                                                                              | Confirmation dialog for destructive or irreversible actions.                                                                                                                    |
| `ContextMenu`     | `at: { x, y } \| undefined`, `onClose`, `items: PluginContextMenuItem[]`, `'aria-label'?`, `onAction?`, `includeMessageHeader?`, `className?`                                                                                                     | Data-driven pointer-anchored desktop context menu (supports separators, disabled items, per-item or shared `onAction`).                                                         |
| `QrCode`          | `value`, `moduleStyle?: 'rounded' \| 'dots' \| 'square'`, `finderStyle?`, `ecc?: 'L' \| 'M' \| 'Q' \| 'H'`, `quietZone?`, `center?`, `label?`, `className?`                                                                                       | Styled local SVG QR code rendered in-app (wrap in a white container for dark-mode scan contrast).                                                                               |
| `FaceView`        | `faceId`, `summary?`, `mode?: 'animated' \| 'preview'`, `size?: 'sm' \| 'md' \| 'lg'`                                                                                                                                                             | Renders a QQ system face using Cecilia's cached face assets.                                                                                                                    |
| `MessageSegments` | `segments`, `peer?`, `outgoing?`, `className?`                                                                                                                                                                                                    | Renders `Segment[]` (text, faces, mentions, images, files, cards, Markdown) with Cecilia's native message renderer inside plugin dialogs, panels, or previews.                  |
| `toast`           | `toast(message)` / `toast.danger(message)`                                                                                                                                                                                                        | Neutral confirmation or danger error notification.                                                                                                                              |

### Composer Popover Pattern (No Clipping)

```tsx
import { Button, Popover } from '@acidify/cecilia-plugin-sdk/ui';

<Popover
  isOpen={open}
  onOpenChange={setOpen}
  placement={composer.placement}
  offset={10}
  aria-label="面板标题"
  trigger={
    <Button
      variant="ghost"
      size="sm"
      isIconOnly
      isDisabled={composer.disabled}
      aria-label="按钮名称"
      className={`size-8 rounded-full ${open ? 'bg-default text-foreground' : 'text-muted hover:text-foreground'}`}
    >
      <MyIcon className="size-4" />
    </Button>
  }
>
  <div className="my-plugin-panel">{/* content */}</div>
</Popover>;
```

### Settings UI: `configSchema` vs `ctx.settings.registerPanel`

Prefer declarative `configSchema` in `manifest.json` whenever your settings are standard toggles, text/number/enum fields, secrets, or string lists. Only call `ctx.settings.registerPanel` when you need custom interactive UI (for example, drag/reorder lists or multi-field editors):

```tsx
import { Button, Separator, SettingRow, Stack, Switch, TextField, toast } from '@acidify/cecilia-plugin-sdk/ui';

ctx.settings.registerPanel(({ config, updateConfig }) => (
  <Stack gap="md">
    <SettingRow title="启用功能" description="简短说明，仅在必要时补充">
      <Switch
        isSelected={Boolean(config.enabled)}
        onChange={(selected) => void updateConfig({ enabled: selected })}
        aria-label="启用功能"
      />
    </SettingRow>
    <Separator />
    <Stack gap="sm">
      <TextField label="配置项" value={value} onChange={setValue} />
      <Stack direction="horizontal" justify="end">
        <Button variant="primary" size="sm" onPress={save}>
          保存
        </Button>
      </Stack>
    </Stack>
  </Stack>
));
```

### Rendering Native Message Content in Overlays (`Dialog` + `MessageSegments`)

```tsx
import { Button, Chip, Dialog, MessageSegments, Stack } from '@acidify/cecilia-plugin-sdk/ui';

ctx.overlays.open(`preview:${message.id}`, ({ close }) => (
  <Dialog
    isOpen
    onClose={close}
    title="消息原文"
    footer={
      <Stack direction="horizontal" justify="end">
        <Button variant="secondary" size="sm" onPress={close}>
          关闭
        </Button>
      </Stack>
    }
  >
    <Stack gap="sm">
      <MessageSegments segments={message.segments} peer={message.peer} outgoing={message.outgoing} />
      <Chip size="sm" variant="soft" color="warning">
        已撤回
      </Chip>
    </Stack>
  </Dialog>
));
```

## External Stylesheets (`styles.css`) & Theme Variables

1. Declare `"styles": "styles.css"` in `manifest.json` and import `./styles.css` from `src/renderer.tsx` (Vite emits `dist/styles.css` automatically when using `ceciliaPlugin({ entry: ... })`).
2. Namespace every class with a unique plugin prefix (e.g. `.myplug-*`) to avoid colliding with Cecilia or other plugins.
3. Use Cecilia's semantic CSS custom properties—never hardcode hex/rgb colors:

| CSS Variable                                                             | Purpose                                                                                    |
| :----------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| `var(--surface)` / `var(--background)`                                   | Card/panel background and page background                                                  |
| `var(--foreground)` / `var(--muted)`                                     | Primary text and secondary muted text                                                      |
| `var(--separator)`                                                       | Hairline borders and dividers                                                              |
| `var(--default)` / `var(--default-hover)`                                | Neutral control/chip fill and hover background for list rows/buttons                       |
| `var(--accent-soft)` / `var(--accent-soft-foreground)`                   | Soft accent highlight background + readable foreground (safe on yellow/bright accents too) |
| `var(--danger)` / `var(--danger-soft)` / `var(--danger-soft-foreground)` | Destructive/error accents and soft banners                                                 |
| `var(--bubble-in)` / `var(--bubble-in-foreground)`                       | Standalone message card surface and text                                                   |
| `var(--overlay-shadow)`                                                  | Floating panel / popover elevation shadow (use `--overlay-shadow`, not `--shadow-overlay`) |
| `var(--font-ui)`                                                         | Cecilia's default system UI font stack                                                     |

4. For machine-readable values (QQ numbers, IDs, URLs, version numbers), use monospace; for dynamic numbers/timestamps, use `font-variant-numeric: tabular-nums`.
