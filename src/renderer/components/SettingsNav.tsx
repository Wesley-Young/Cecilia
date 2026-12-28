import { HardDrive, Info, Keyboard, MessageSquare, Palette, Puzzle, SlidersHorizontal, UserRound } from 'lucide-react';
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';

export type SettingsSection =
  | 'general'
  | 'chat'
  | 'appearance'
  | 'shortcuts'
  | 'plugins'
  | 'storage'
  | 'account'
  | 'about';

const sections: readonly SettingsSection[] = [
  'general',
  'chat',
  'appearance',
  'shortcuts',
  'plugins',
  'storage',
  'account',
  'about',
];
export const settingsSectionLabels = {
  general: '通用',
  chat: '聊天',
  appearance: '外观',
  shortcuts: '快捷键',
  plugins: '插件',
  storage: '存储',
  account: '账号',
  about: '关于',
} satisfies Record<SettingsSection, string>;

const sectionIcons = {
  general: SlidersHorizontal,
  chat: MessageSquare,
  appearance: Palette,
  shortcuts: Keyboard,
  plugins: Puzzle,
  storage: HardDrive,
  account: UserRound,
  about: Info,
} satisfies Record<SettingsSection, typeof Info>;

interface Props {
  active: SettingsSection;
  /** Whether a newer Cecilia version is available or ready to install. */
  hasUpdate?: boolean;
  /** Whether any installed external plugin has an available update. */
  hasPluginUpdate?: boolean;
  onChange: (section: SettingsSection) => void;
}

/** Sidebar navigation list for the Settings view. */
export default function SettingsNav({ active, hasUpdate = false, hasPluginUpdate = false, onChange }: Props) {
  const refs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});
  const [indicator, setIndicator] = useState<{ top: number; height: number; animate: boolean }>();

  useLayoutEffect(() => {
    const button = refs.current[active];
    if (!button) return;
    setIndicator((prev) => ({
      top: button.offsetTop,
      height: button.offsetHeight,
      animate: prev !== undefined,
    }));
  }, [active]);

  const move = (next: SettingsSection) => {
    onChange(next);
    refs.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = sections.indexOf(active);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      const next = sections[(index + offset + sections.length) % sections.length];
      if (next) move(next);
    } else if (event.key === 'Home') {
      event.preventDefault();
      move('general');
    } else if (event.key === 'End') {
      event.preventDefault();
      move('about');
    }
  };

  return (
    <div
      role="tablist"
      aria-label="设置分类"
      aria-orientation="vertical"
      onKeyDown={onKeyDown}
      className="relative flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-2"
    >
      {indicator && (
        <span
          aria-hidden="true"
          style={{ translate: `0 ${indicator.top}px`, height: indicator.height }}
          className={`pointer-events-none absolute inset-x-3 top-0 rounded-xl bg-accent ${
            indicator.animate
              ? 'transition-[translate,height] duration-260 ease-spring-gentle motion-reduce:transition-none'
              : ''
          }`}
        />
      )}
      {sections.map((id) => {
        const selected = id === active;
        const Icon = sectionIcons[id];
        const showUpdateDot = (id === 'about' && hasUpdate) || (id === 'plugins' && hasPluginUpdate);
        return (
          <button
            key={id}
            ref={(element) => {
              refs.current[id] = element;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={showUpdateDot ? `${settingsSectionLabels[id]}，有可用更新` : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
              selected ? 'font-medium text-accent-foreground' : 'hover:bg-default-hover'
            }`}
          >
            <Icon className={`size-4 shrink-0 transition-colors ${selected ? '' : 'text-muted'}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{settingsSectionLabels[id]}</span>
            {showUpdateDot && (
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full transition-colors ${selected ? 'bg-accent-foreground' : 'bg-accent'}`}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
