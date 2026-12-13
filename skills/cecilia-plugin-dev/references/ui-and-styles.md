# UI Bridge & Styles Reference (`@acidify/cecilia-plugin-sdk/ui`)

## Curated UI Primitives

Import theme-aware components from `@acidify/cecilia-plugin-sdk/ui`. They delegate to Cecilia's HeroUI v3 host bridge so plugins stay visually consistent across light mode, dark mode, and all theme accent colors without bundling any UI library.

| Component    | Key Props                                                                                                                                                                                                                 | Notes                                                                                                                                                         |
| :----------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Button`     | `variant?: 'primary' \| 'secondary' \| 'tertiary' \| 'ghost' \| 'danger' \| 'danger-soft'`, `size?: 'sm' \| 'md' \| 'lg'`, `isIconOnly?`, `isDisabled?`, `isPending?`, `type?`, `'aria-label'?`, `onPress?`, `className?` | Use at most one `primary` button per view/dialog; use `ghost` for inline icon/secondary actions, `danger`/`danger-soft` for destructive actions.              |
| `Switch`     | `isSelected`, `onChange`, `isDisabled?`, `size?`, `'aria-label'?`, `children?`, `className?`                                                                                                                              | Wraps HeroUI's `Switch.Content`/`Switch.Control`/`Switch.Thumb` automatically.                                                                                |
| `TextField`  | `label?`, `description?`, `value`, `onChange`, `placeholder?`, `type?`, `isDisabled?`, `isInvalid?`, `errorMessage?`, `monospace?`, `onKeyDown?`, `className?`                                                            | Full-width (`w-full`) by default; supports `monospace` for URLs, IDs, and tokens.                                                                             |
| `Chip`       | `color?: 'default' \| 'accent' \| 'success' \| 'warning' \| 'danger'`, `variant?: 'primary' \| 'secondary' \| 'soft'`, `size?`, `className?`                                                                              | Status badges and compact tags.                                                                                                                               |
| `Spinner`    | `size?: 'sm' \| 'md' \| 'lg'`, `className?`                                                                                                                                                                               | Loading indicator.                                                                                                                                            |
| `Card`       | `variant?: 'surface' \| 'bubble'`, `className?`                                                                                                                                                                           | `'surface'` = page/panel card (`rounded-2xl border border-separator bg-surface`); `'bubble'` = message-stream card (`rounded-xl bg-bubble-in shadow-xs`).     |
| `SettingRow` | `title`, `description?`, `children`, `className?`                                                                                                                                                                         | Standard settings row (title + optional muted description on left, control on right).                                                                         |
| `Separator`  | `className?`                                                                                                                                                                                                              | Hairline divider between sections.                                                                                                                            |
| `Stack`      | `direction?: 'vertical' \| 'horizontal'`, `gap?: 'none' \| 'xs' \| 'sm' \| 'md' \| 'lg'`, `align?: 'start' \| 'center' \| 'end' \| 'stretch'`, `justify?: 'start' \| 'center' \| 'end' \| 'between'`, `className?`        | Reliable flex layout without needing external CSS for basic spacing.                                                                                          |
| `Popover`    | `trigger`, `children`, `isOpen?`, `onOpenChange?`, `placement?`, `offset?`, `'aria-label'?`, `className?`                                                                                                                 | **Portal-mounted popover.** Required for composer toolbar panels so they are never clipped by container `overflow: hidden`. Pass a SDK `Button` as `trigger`. |
| `toast`      | `toast(message)` / `toast.danger(message)`                                                                                                                                                                                | Neutral confirmation or danger error notification.                                                                                                            |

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

### Settings Dialog Pattern (`settings.extension-config`)

```tsx
import { Button, Separator, SettingRow, Stack, Switch, TextField, toast } from '@acidify/cecilia-plugin-sdk/ui';

ctx.slots.register('settings.extension-config', {
  id: 'settings',
  when: ({ id }) => id === ctx.id,
  render: ({ config, updateConfig }) => (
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
  ),
});
```

## External Stylesheets (`styles.css`) & Theme Variables

1. Declare `"styles": "styles.css"` in `manifest.json` and import `./styles.css` from `src/renderer.tsx` (Vite emits `dist/styles.css` automatically when using `ceciliaPlugin({ entry: ... })`).
2. Namespace every class with a unique plugin prefix (e.g. `.myplug-*`) to avoid colliding with Cecilia or other plugins.
3. Use Cecilia's semantic CSS custom properties—never hardcode hex/rgb colors:

| CSS Variable                                           | Purpose                                                                                          |
| :----------------------------------------------------- | :----------------------------------------------------------------------------------------------- |
| `var(--surface)` / `var(--background)`                 | Card/panel background and page background                                                        |
| `var(--foreground)` / `var(--muted)`                   | Primary text and secondary muted text                                                            |
| `var(--separator)`                                     | Hairline borders and dividers                                                                    |
| `var(--default-hover)`                                 | Hover background for list rows and buttons                                                       |
| `var(--accent-soft)` / `var(--accent-soft-foreground)` | Soft accent highlight background + readable foreground (safe on yellow/bright accents too)       |
| `var(--danger)`                                        | Destructive/error text and icons                                                                 |
| `var(--bubble-in)` / `var(--bubble-in-foreground)`     | Standalone message card surface and text                                                         |
| `var(--overlay-shadow)`                                | Floating panel / popover elevation shadow (note: use `--overlay-shadow`, not `--shadow-overlay`) |
| `var(--font-ui)`                                       | Cecilia's default system UI font stack                                                           |

4. For machine-readable values (QQ numbers, IDs, URLs, version numbers), use monospace; for dynamic numbers/timestamps, use `font-variant-numeric: tabular-nums`.
