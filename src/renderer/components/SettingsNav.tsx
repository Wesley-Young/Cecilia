import {
  ChevronRight,
  HardDrive,
  Info,
  Keyboard,
  MessageSquare,
  Palette,
  Puzzle,
  SlidersHorizontal,
  UserRound,
} from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useConfigurableExternalPlugins } from '@/components/PluginConfigPane';
import { PluginIcon } from '@/components/PluginIcon';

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

type NavKey = SettingsSection | `plugin:${string}`;

type NavTarget =
  | { kind: 'section'; section: SettingsSection; key: SettingsSection }
  | { kind: 'plugin'; pluginId: string; key: `plugin:${string}` };

function pluginNavKey(pluginId: string): `plugin:${string}` {
  return `plugin:${pluginId}`;
}

interface IndicatorRect {
  top: number;
  left: number;
  width: number;
  height: number;
  animate: boolean;
}

interface Props {
  active: SettingsSection;
  /** Currently selected external plugin settings page when `active === 'plugins'`. */
  activePluginId?: string;
  /** Whether the secondary external plugin settings list is expanded. */
  pluginsExpanded: boolean;
  /** Whether a newer Cecilia version is available or ready to install. */
  hasUpdate?: boolean;
  /** Whether any installed external plugin has an available update. */
  hasPluginUpdate?: boolean;
  onChange: (section: SettingsSection) => void;
  onSelectPlugin: (pluginId: string) => void;
  onTogglePluginsExpanded: () => void;
}

/** Sidebar navigation list for the Settings view. */
export default function SettingsNav({
  active,
  activePluginId,
  pluginsExpanded,
  hasUpdate = false,
  hasPluginUpdate = false,
  onChange,
  onSelectPlugin,
  onTogglePluginsExpanded,
}: Props) {
  const configurablePlugins = useConfigurableExternalPlugins();
  const hasPlugins = configurablePlugins.length > 0;
  const showSubmenu = hasPlugins && pluginsExpanded;

  const activePluginExists =
    active === 'plugins' &&
    activePluginId !== undefined &&
    configurablePlugins.some((item) => item.manifest.id === activePluginId);

  // When a child plugin is active while the submenu is collapsed, keep the indicator anchored on the "插件" parent row.
  const activeKey: NavKey = activePluginExists && showSubmenu && activePluginId ? pluginNavKey(activePluginId) : active;

  const visibleTargets = useMemo<readonly NavTarget[]>(() => {
    const result: NavTarget[] = [];
    for (const id of sections) {
      result.push({ kind: 'section', section: id, key: id });
      if (id === 'plugins' && showSubmenu) {
        for (const plugin of configurablePlugins) {
          result.push({ kind: 'plugin', pluginId: plugin.manifest.id, key: pluginNavKey(plugin.manifest.id) });
        }
      }
    }
    return result;
  }, [configurablePlugins, showSubmenu]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const [submenuEl, setSubmenuEl] = useState<HTMLDivElement | null>(null);
  const itemRefs = useRef<Partial<Record<NavKey, HTMLElement | null>>>({});
  const focusRefs = useRef<Partial<Record<NavKey, HTMLButtonElement | null>>>({});
  const [indicator, setIndicator] = useState<IndicatorRect>();

  const syncIndicator = useCallback((key: NavKey, animate: boolean) => {
    const element = itemRefs.current[key];
    if (!element) return;
    const nextTop = element.offsetTop;
    const nextLeft = element.offsetLeft;
    const nextWidth = element.offsetWidth;
    const nextHeight = element.offsetHeight;
    setIndicator((prev) => {
      if (
        prev &&
        prev.top === nextTop &&
        prev.left === nextLeft &&
        prev.width === nextWidth &&
        prev.height === nextHeight
      ) {
        return prev;
      }
      return {
        top: nextTop,
        left: nextLeft,
        width: nextWidth,
        height: nextHeight,
        animate: animate && prev !== undefined,
      };
    });
  }, []);

  const prevActiveKeyRef = useRef<NavKey>(activeKey);
  useLayoutEffect(() => {
    if (visibleTargets.length === 0) return;
    const keyChanged = prevActiveKeyRef.current !== activeKey;
    prevActiveKeyRef.current = activeKey;
    syncIndicator(activeKey, keyChanged);
  }, [activeKey, syncIndicator, visibleTargets]);

  // Keep the indicator glued to the active row while the submenu expands/collapses or the sidebar resizes.
  useEffect(() => {
    const list = listRef.current;
    if (!list && !submenuEl) return;
    const observer = new ResizeObserver(() => {
      syncIndicator(activeKey, false);
    });
    if (list) observer.observe(list);
    if (submenuEl) observer.observe(submenuEl);
    return () => observer.disconnect();
  }, [activeKey, submenuEl, syncIndicator]);

  // Ensure a plugin item activated from the overview page's gear button scrolls into view.
  useEffect(() => {
    if (!activePluginExists || !showSubmenu || !activePluginId) return;
    itemRefs.current[pluginNavKey(activePluginId)]?.scrollIntoView({ block: 'nearest' });
  }, [activePluginExists, activePluginId, showSubmenu]);

  const move = (target: NavTarget) => {
    if (target.kind === 'section') {
      onChange(target.section);
    } else {
      onSelectPlugin(target.pluginId);
    }
    focusRefs.current[target.key]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = visibleTargets.findIndex((target) => target.key === activeKey);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (visibleTargets.length === 0) return;
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      const base = index === -1 ? 0 : index;
      const next = visibleTargets[(base + offset + visibleTargets.length) % visibleTargets.length];
      if (next) move(next);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const first = visibleTargets[0];
      if (first) move(first);
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = visibleTargets[visibleTargets.length - 1];
      if (last) move(last);
    } else if (event.key === 'ArrowRight' && activeKey === 'plugins' && hasPlugins) {
      event.preventDefault();
      if (!pluginsExpanded) {
        onTogglePluginsExpanded();
      } else {
        const firstPlugin = configurablePlugins[0];
        if (firstPlugin) {
          move({ kind: 'plugin', pluginId: firstPlugin.manifest.id, key: pluginNavKey(firstPlugin.manifest.id) });
        }
      }
    } else if (event.key === 'ArrowLeft') {
      if (activeKey === 'plugins' && showSubmenu) {
        event.preventDefault();
        onTogglePluginsExpanded();
      } else if (activeKey.startsWith('plugin:')) {
        event.preventDefault();
        move({ kind: 'section', section: 'plugins', key: 'plugins' });
      }
    }
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="设置分类"
      aria-orientation="vertical"
      onKeyDown={onKeyDown}
      className="relative flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-2"
    >
      {indicator && (
        <span
          aria-hidden="true"
          style={{
            translate: `${indicator.left}px ${indicator.top}px`,
            width: indicator.width,
            height: indicator.height,
          }}
          className={`pointer-events-none absolute top-0 left-0 rounded-xl bg-accent ${
            indicator.animate
              ? 'transition-[translate,width,height] duration-260 ease-spring-gentle motion-reduce:transition-none'
              : ''
          }`}
        />
      )}
      {sections.map((id) => {
        const selected = activeKey === id;
        const Icon = sectionIcons[id];
        const showUpdateDot = (id === 'about' && hasUpdate) || (id === 'plugins' && hasPluginUpdate);

        if (id === 'plugins') {
          const handlePluginsClick = () => {
            if (active === 'plugins' && !activePluginExists) {
              if (hasPlugins) onTogglePluginsExpanded();
              return;
            }
            onChange('plugins');
            if (hasPlugins && !pluginsExpanded) {
              onTogglePluginsExpanded();
            }
          };

          return (
            <div key={id} className="flex flex-col">
              <button
                ref={(element) => {
                  itemRefs.current.plugins = element;
                  focusRefs.current.plugins = element;
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-expanded={hasPlugins ? pluginsExpanded : undefined}
                aria-label={showUpdateDot ? `${settingsSectionLabels[id]}，有可用更新` : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={handlePluginsClick}
                className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                  selected ? 'font-medium text-accent-foreground' : 'hover:bg-default-hover'
                }`}
              >
                <Icon
                  className={`size-4 shrink-0 transition-colors ${selected ? '' : 'text-muted'}`}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">{settingsSectionLabels[id]}</span>
                {showUpdateDot && (
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full transition-colors ${selected ? 'bg-accent-foreground' : 'bg-accent'}`}
                  />
                )}
                {hasPlugins && (
                  <ChevronRight
                    className={`size-3.5 shrink-0 transition-[transform,color] duration-200 ease-spring-gentle motion-reduce:transition-none ${
                      pluginsExpanded ? 'rotate-90' : ''
                    } ${selected ? 'text-accent-foreground/80' : 'text-muted'}`}
                    aria-hidden="true"
                  />
                )}
              </button>

              {hasPlugins && (
                <div
                  ref={setSubmenuEl}
                  inert={!showSubmenu}
                  className={`grid transition-[grid-template-rows,opacity] ${
                    showSubmenu
                      ? 'grid-rows-[1fr] opacity-100 duration-220 ease-spring-gentle'
                      : 'pointer-events-none grid-rows-[0fr] opacity-0 duration-160 ease-exit'
                  } motion-reduce:transition-none`}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div className="mt-0.5 ml-5 flex flex-col gap-0.5 border-separator border-l py-0.5 pl-2">
                      {configurablePlugins.map((plugin) => {
                        const key = pluginNavKey(plugin.manifest.id);
                        const childSelected = activeKey === key;
                        return (
                          <button
                            key={plugin.manifest.id}
                            ref={(element) => {
                              itemRefs.current[key] = element;
                              focusRefs.current[key] = element;
                            }}
                            type="button"
                            role="tab"
                            aria-selected={childSelected}
                            tabIndex={childSelected ? 0 : -1}
                            onClick={() => onSelectPlugin(plugin.manifest.id)}
                            className={`relative z-1 flex w-full cursor-pointer items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px] outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                              childSelected
                                ? 'font-medium text-accent-foreground'
                                : 'text-muted hover:bg-default-hover hover:text-foreground'
                            }`}
                          >
                            <PluginIcon manifest={plugin.manifest} className="size-3.5 transition-colors" />
                            <span className="min-w-0 flex-1 truncate">{plugin.manifest.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        }

        return (
          <button
            key={id}
            ref={(element) => {
              itemRefs.current[id] = element;
              focusRefs.current[id] = element;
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
