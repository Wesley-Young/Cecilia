import { Button, Description, Input, Label, TextField } from '@heroui/react';
import { AppWindow } from 'lucide-react';
import { useRef } from 'react';

import {
  defaultWindowTitleTemplate,
  maxWindowTitleTemplateLength,
  setWindowTitleTemplate,
  useWindowTitleTemplate,
} from '@/lib/preferences';
import {
  renderTitle,
  type TitleValues,
  type TitleVariable,
  titleVariableGroups,
  titleVariableLabels,
} from '@/lib/window-title';

/** Edits the window title template, with the title it gives right now and every variable's current value. */
export default function WindowTitleCard({ values }: { values: TitleValues }) {
  const template = useWindowTitleTemplate();
  const inputRef = useRef<HTMLInputElement>(null);
  const title = renderTitle(template, values).trim() || values.app;

  const insert = (name: TitleVariable) => {
    const input = inputRef.current;
    if (!input) return;
    const token = `{${name}}`;
    const start = input.selectionStart ?? template.length;
    const end = input.selectionEnd ?? start;
    if (template.length - (end - start) + token.length > maxWindowTitleTemplateLength) return;
    // Edits the field itself, so the caret stays after the variable once the saved value comes back.
    input.setRangeText(token, start, end, 'end');
    setWindowTitleTemplate(input.value);
    input.focus();
  };

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-separator bg-surface p-5">
      <TextField
        variant="secondary"
        value={template}
        maxLength={maxWindowTitleTemplateLength}
        onChange={setWindowTitleTemplate}
      >
        {/* Fixed to the button's height so showing or hiding "恢复默认" never shifts the field. */}
        <div className="flex min-h-9 items-center justify-between gap-4 md:min-h-8">
          <Label className="font-semibold text-sm">窗口标题</Label>
          {template !== defaultWindowTitleTemplate && (
            <Button variant="ghost" size="sm" onPress={() => setWindowTitleTemplate(defaultWindowTitleTemplate)}>
              恢复默认
            </Button>
          )}
        </div>
        <Input ref={inputRef} className="font-mono" placeholder={defaultWindowTitleTemplate} spellCheck={false} />
        <Description>方括号 [ ] 里的内容，在其中有变量为空或为 0 时整段不显示</Description>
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
                  className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left text-xs outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <span className="w-32 shrink-0 font-mono">{`{${name}}`}</span>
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
