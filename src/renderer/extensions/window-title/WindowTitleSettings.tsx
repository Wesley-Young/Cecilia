import { defaultWindowTitleTemplate, maxWindowTitleTemplateLength } from '@acidify/cecilia-core/model/extension';
import { Button, Description, Input, Label, TextField } from '@heroui/react';
import { AppWindow } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  readWindowTitleTemplate,
  renderTitle,
  setWindowTitlePreview,
  type TitleVariable,
  titleVariableGroups,
  titleVariableLabels,
  useTitleValues,
} from './template';

const saveDebounceMs = 250;

/** Edits the window title template, showing live preview and every variable's current value. */
export default function WindowTitleSettings({
  config,
  updateConfig,
}: {
  config: Record<string, unknown>;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const savedTemplate = readWindowTitleTemplate(config);
  const values = useTitleValues();
  const [draft, setDraft] = useState(savedTemplate);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pendingRef = useRef<string | undefined>(undefined);
  const lastSubmittedRef = useRef(savedTemplate);
  const updateConfigRef = useRef(updateConfig);
  updateConfigRef.current = updateConfig;

  // Sync external config updates when no local edit is pending.
  useEffect(() => {
    if (pendingRef.current !== undefined) return;
    if (savedTemplate !== lastSubmittedRef.current) {
      lastSubmittedRef.current = savedTemplate;
      setDraft(savedTemplate);
    }
  }, [savedTemplate]);

  const flush = useCallback(() => {
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    const pending = pendingRef.current;
    if (pending === undefined) return;
    pendingRef.current = undefined;
    if (pending === lastSubmittedRef.current) return;
    lastSubmittedRef.current = pending;
    void updateConfigRef.current({ template: pending }).catch(() => {
      // Error toast is already surfaced by the settings host mutation.
    });
  }, []);

  useEffect(() => {
    return () => {
      flush();
      setWindowTitlePreview(null);
    };
  }, [flush]);

  const scheduleSave = (next: string, immediate = false) => {
    const clamped = next.length > maxWindowTitleTemplateLength ? next.slice(0, maxWindowTitleTemplateLength) : next;
    setDraft(clamped);
    setWindowTitlePreview(clamped);
    pendingRef.current = clamped;
    clearTimeout(timerRef.current);
    if (immediate) {
      flush();
    } else {
      timerRef.current = setTimeout(flush, saveDebounceMs);
    }
  };

  const insert = (name: TitleVariable) => {
    const input = inputRef.current;
    if (!input) return;
    const token = `{${name}}`;
    const start = input.selectionStart ?? draft.length;
    const end = input.selectionEnd ?? start;
    if (draft.length - (end - start) + token.length > maxWindowTitleTemplateLength) return;
    // Edits the field itself, so the caret stays after the variable once state updates.
    input.setRangeText(token, start, end, 'end');
    scheduleSave(input.value, true);
    input.focus();
  };

  const title = renderTitle(draft, values).trim() || values.app;

  return (
    <div className="flex flex-col gap-4">
      <TextField
        variant="secondary"
        value={draft}
        maxLength={maxWindowTitleTemplateLength}
        onChange={(next) => scheduleSave(next)}
      >
        {/* Fixed to the button's height so showing or hiding "恢复默认" never shifts the field. */}
        <div className="flex min-h-8 items-center justify-between gap-4">
          <Label className="font-medium text-xs">标题模板</Label>
          {draft !== defaultWindowTitleTemplate && (
            <Button variant="ghost" size="sm" onPress={() => scheduleSave(defaultWindowTitleTemplate, true)}>
              恢复默认
            </Button>
          )}
        </div>
        <Input
          ref={inputRef}
          autoFocus
          className="font-mono text-xs"
          placeholder={defaultWindowTitleTemplate}
          spellCheck={false}
          onBlur={flush}
        />
        <Description className="text-muted text-xs">
          方括号 [ ] 里的内容，在其中有变量为空或为 0 时整段不显示
        </Description>
      </TextField>

      <output aria-label="当前标题" className="flex items-center gap-2.5 rounded-xl bg-default px-3 py-2">
        <AppWindow aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate text-sm">{title}</span>
      </output>

      <div className="flex flex-col gap-3">
        {titleVariableGroups.map((group) => (
          <fieldset key={group.label} className="flex min-w-0 flex-col gap-0.5">
            <legend className="px-2 pb-1 text-muted text-xs">{group.label}</legend>
            {group.variables.map((name) => {
              const value = values[name];
              return (
                <button
                  key={name}
                  type="button"
                  title="插入到模板"
                  onClick={() => insert(name)}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <span className="w-28 shrink-0 font-mono">{`{${name}}`}</span>
                  <span className="shrink-0 text-muted">{titleVariableLabels[name]}</span>
                  <span className={`min-w-0 flex-1 truncate text-right ${value ? '' : 'text-muted'}`}>
                    {value || '空'}
                  </span>
                </button>
              );
            })}
          </fieldset>
        ))}
      </div>
    </div>
  );
}
