import {
  bindChord,
  type ChordProblem,
  chordLabel,
  chordOf,
  chordProblem,
  defaultKeybindings,
  type KeybindingAction,
  type Keybindings,
  keybindingContexts,
  keybindingOverrides,
  maxChordsPerAction,
  sameChords,
} from '@acidify/cecilia-core/model/keybinding';
import { AlertDialog, Button, Chip, CloseButton, Kbd, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, RotateCcw } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';

import { keybindingActionLabels, keybindingGroups, keyRecorderAttr, useKeybindings } from '@/lib/keybindings';
import { isMac, useUpToReeditEnabled } from '@/lib/preferences';
import { errorMessage, queryClient, shell } from '@/lib/rpc';

const defaults = defaultKeybindings(isMac);

const problemLabels = {
  reserved: '已被系统占用',
  'needs-modifier': `需要和 ${isMac ? 'Cmd、Ctrl 或 Option' : 'Ctrl 或 Alt'} 一起按`,
} satisfies Record<ChordProblem, string>;

function ActionRow({
  action,
  chords,
  failed,
  note,
  recording,
  problem,
  onRecord,
  onCancel,
  onRemove,
  onReset,
}: {
  action: KeybindingAction;
  chords: readonly string[];
  /** The chords the system refused to register. */
  failed: readonly string[];
  /** Optional muted note clarifying a prerequisite for this action. */
  note?: string;
  recording: boolean;
  problem: string | undefined;
  onRecord: () => void;
  onCancel: () => void;
  onRemove: (chord: string) => void;
  onReset: () => void;
}) {
  const label = keybindingActionLabels[action];
  return (
    <div className="flex flex-col gap-1 px-5 py-1.5">
      {/* The keys drop below the name once both no longer fit on one line. */}
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-sm">{label}</span>
          {note && <span className="truncate text-muted text-xs">{note}</span>}
        </div>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-3">
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
            {chords.length === 0 && !recording && <span className="text-muted text-xs">未设置</span>}
            {chords.map((chord) => {
              const text = chordLabel(chord, isMac);
              return (
                <span key={chord} className="inline-flex items-center gap-1">
                  <Kbd className="font-mono text-xs">{text}</Kbd>
                  {failed.includes(chord) && (
                    <Chip size="sm" variant="soft" color="danger">
                      被其他程序占用
                    </Chip>
                  )}
                  <CloseButton aria-label={`移除 ${text}`} className="size-5" onPress={() => onRemove(chord)} />
                </span>
              );
            })}
            {recording && (
              // Losing focus ends the recording, so a click elsewhere never leaves it listening.
              <button
                type="button"
                autoFocus
                {...{ [keyRecorderAttr]: '' }}
                onBlur={onCancel}
                onClick={onCancel}
                className="h-7 cursor-pointer rounded-lg bg-accent-soft px-2.5 text-accent-soft-foreground text-xs outline-none ring-2 ring-focus"
              >
                按下快捷键…
              </button>
            )}
          </div>
          {/* Always shown, so every row ends the same way whatever its keys are. */}
          <div className="flex shrink-0 items-center">
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={`为「${label}」添加快捷键`}
              onPress={onRecord}
              isDisabled={chords.length >= maxChordsPerAction}
            >
              <Plus className="size-4" aria-hidden="true" />
            </Button>
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={`恢复「${label}」的默认快捷键`}
              onPress={onReset}
              isDisabled={sameChords(chords, defaults[action])}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>
      {problem && <p className="text-right text-danger text-xs">{problem}</p>}
    </div>
  );
}

export default function KeybindingsSection() {
  const prefs = useQuery(shell.prefs.get.queryOptions());
  const bindings = useKeybindings();
  const upToReedit = useUpToReeditEnabled();
  const failed = useQuery(shell.shortcuts.failed.queryOptions()).data ?? [];
  const save = useMutation({
    ...shell.prefs.update.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.prefs.get.queryKey(), next);
      void queryClient.invalidateQueries({ queryKey: shell.shortcuts.failed.queryKey() });
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const [recording, setRecording] = useState<KeybindingAction>();
  const [problem, setProblem] = useState<{ action: KeybindingAction; text: string }>();
  const [resetOpen, setResetOpen] = useState(false);

  const apply = (next: Keybindings) => save.mutate({ keybindings: keybindingOverrides(next, isMac) });

  /** Gives `action` each of `chords`, telling which other actions lost one of them. */
  const bind = (from: Keybindings, action: KeybindingAction, chords: readonly string[]) => {
    let next = from;
    const lost = new Set<KeybindingAction>();
    for (const chord of chords) {
      const result = bindChord(next, action, chord);
      next = result.bindings;
      for (const other of result.taken) lost.add(other);
    }
    apply(next);
    if (lost.size > 0) {
      toast(`已取消「${[...lost].map((other) => keybindingActionLabels[other]).join('」「')}」的这组快捷键`);
    }
  };

  const onRecorded = useEffectEvent((action: KeybindingAction, chord: string) => {
    setRecording(undefined);
    const reason = chordProblem(chord, keybindingContexts[action], isMac);
    if (reason) {
      setProblem({ action, text: `${chordLabel(chord, isMac)} ${problemLabels[reason]}` });
      return;
    }
    bind(bindings, action, [chord]);
  });

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // The key being recorded must not do what it is bound to.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || event.isComposing) return;
      const chord = chordOf(event);
      // A modifier on its own is the start of a chord: keep listening.
      if (chord) onRecorded(recording, chord);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording]);

  if (prefs.data === undefined) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  const customized = Object.keys(prefs.data.keybindings).length > 0;

  return (
    <div className="flex flex-col gap-6">
      {keybindingGroups.map((group) => (
        <section key={group.label} className="rounded-2xl border border-separator bg-surface pb-2.5">
          <div className="flex items-baseline justify-between gap-4 px-5 pt-4 pb-1.5">
            <h3 className="font-semibold text-sm">{group.label}</h3>
            {group.hint && <span className="text-muted text-xs">{group.hint}</span>}
          </div>
          {group.actions.map((action) => (
            <ActionRow
              key={action}
              action={action}
              chords={bindings[action]}
              failed={failed}
              note={action === 'composer.reedit' && !upToReedit ? '未在「聊天」中开启' : undefined}
              recording={recording === action}
              problem={problem?.action === action ? problem.text : undefined}
              onRecord={() => {
                setProblem(undefined);
                setRecording(action);
              }}
              onCancel={() => setRecording(undefined)}
              onRemove={(chord) => {
                setProblem(undefined);
                apply({ ...bindings, [action]: bindings[action].filter((item) => item !== chord) });
              }}
              onReset={() => {
                setProblem(undefined);
                bind({ ...bindings, [action]: [] }, action, defaults[action]);
              }}
            />
          ))}
        </section>
      ))}

      {customized && (
        <div className="flex justify-end">
          <Button variant="danger-soft" size="sm" onPress={() => setResetOpen(true)}>
            全部恢复默认
          </Button>
        </div>
      )}

      <AlertDialog.Backdrop isOpen={resetOpen} onOpenChange={setResetOpen} className="app-no-drag">
        <AlertDialog.Container>
          <AlertDialog.Dialog className="w-80">
            <AlertDialog.Header>
              <AlertDialog.Heading>恢复默认快捷键？</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>所有改过的快捷键都会回到默认设置。</p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button variant="secondary" autoFocus onPress={() => setResetOpen(false)}>
                取消
              </Button>
              <Button
                variant="danger"
                onPress={() => {
                  setResetOpen(false);
                  setProblem(undefined);
                  save.mutate({ keybindings: {} }, { onSuccess: () => toast('已恢复默认快捷键') });
                }}
              >
                恢复默认
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </div>
  );
}
