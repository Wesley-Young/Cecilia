import { Info, Palette, SlidersHorizontal, Sparkles, UserRound } from 'lucide-react';
import { type KeyboardEvent, useRef } from 'react';

export type SettingsSection = 'general' | 'appearance' | 'toolbox' | 'account' | 'about';

const sections: readonly SettingsSection[] = ['general', 'appearance', 'toolbox', 'account', 'about'];
export const settingsSectionLabels = {
  general: '通用',
  appearance: '外观',
  toolbox: '百宝箱',
  account: '账号',
  about: '关于',
} satisfies Record<SettingsSection, string>;

const sectionIcons = {
  general: SlidersHorizontal,
  appearance: Palette,
  toolbox: Sparkles,
  account: UserRound,
  about: Info,
} satisfies Record<SettingsSection, typeof Info>;

interface Props {
  active: SettingsSection;
  onChange: (section: SettingsSection) => void;
}

/** Sidebar navigation list for the Settings view. */
export default function SettingsNav({ active, onChange }: Props) {
  const refs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});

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
      className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2"
    >
      {sections.map((id) => {
        const selected = id === active;
        const Icon = sectionIcons[id];
        return (
          <button
            key={id}
            ref={(element) => {
              refs.current[id] = element;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
              selected ? 'bg-accent font-medium text-accent-foreground' : 'hover:bg-default-hover'
            }`}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{settingsSectionLabels[id]}</span>
          </button>
        );
      })}
    </div>
  );
}
