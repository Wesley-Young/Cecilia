import type { Peer } from '@acidify/cecilia-core/model/peer';
import { isDatalineSupportedFaceId } from '@acidify/cecilia-core/model/segment';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { LexicalTypeaheadMenuPlugin, MenuOption, type TriggerFn } from '@lexical/react/LexicalTypeaheadMenuPlugin';
import { $createLineBreakNode, $createTextNode, $insertNodes, type LexicalNode, type TextNode } from 'lexical';
import { type RefObject, useCallback, useEffect, useMemo, useState } from 'react';

import { $createFaceNode } from '@/components/FaceNode';
import { $createImageNode, imagesOf } from '@/components/ImageNode';
import { $createMentionNode } from '@/components/MentionNode';
import type { ComposerImages } from '@/lib/composer-images';
import { type RegisteredComposerTrigger, useComposerTriggers } from '@/lib/extensions/registry';
import type { ComposerInlineItem, ComposerTriggerMatch, ComposerTriggerSuggestion } from '@/lib/extensions/types';

class TriggerOption extends MenuOption {
  readonly suggestion: ComposerTriggerSuggestion;
  readonly extensionId: string;

  constructor(extensionId: string, suggestion: ComposerTriggerSuggestion) {
    super(`${extensionId}:${suggestion.id}`);
    this.extensionId = extensionId;
    this.suggestion = suggestion;
  }
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toLexicalNodes(
  insert: string | readonly ComposerInlineItem[],
  isDataline: boolean,
  store: ComposerImages,
): LexicalNode[] {
  const items: readonly ComposerInlineItem[] = typeof insert === 'string' ? [{ type: 'text', text: insert }] : insert;
  const nodes: LexicalNode[] = [];
  for (const item of items) {
    if (item.type === 'text') {
      const lines = item.text.split('\n');
      for (const [index, line] of lines.entries()) {
        if (index > 0) nodes.push($createLineBreakNode());
        if (line) nodes.push($createTextNode(line));
      }
    } else if (item.type === 'face') {
      if (isDataline && !isDatalineSupportedFaceId(item.faceId)) {
        nodes.push($createTextNode(item.summary || '[表情]'));
      } else {
        nodes.push($createFaceNode(item.faceId, item.summary));
      }
    } else if (item.type === 'mention') {
      const name = item.name.startsWith('@') ? item.name : `@${item.name}`;
      nodes.push(isDataline ? $createTextNode(name) : $createMentionNode(item.uin, name));
    } else if (item.type === 'image' && !isDataline) {
      nodes.push(
        $createImageNode(
          store.add({
            file: item.file,
            format: item.format,
            width: item.width,
            height: item.height,
            ...(item.subType ? { subType: item.subType } : {}),
          }),
        ),
      );
    }
  }
  return nodes;
}

function TriggerList({
  options,
  selectedIndex,
  onSelect,
  onHighlight,
}: {
  options: TriggerOption[];
  selectedIndex: number | null;
  onSelect: (option: TriggerOption) => void;
  onHighlight: (index: number) => void;
}) {
  useEffect(() => {
    if (selectedIndex !== null) options[selectedIndex]?.ref?.current?.scrollIntoView({ block: 'nearest' });
  }, [options, selectedIndex]);

  return (
    <div
      role="listbox"
      aria-label="插件快捷建议"
      className="app-no-drag absolute bottom-full left-3 z-20 mb-2 max-h-72 w-72 origin-bottom-left motion-safe:animate-rise-in overflow-y-auto rounded-xl bg-overlay p-1 text-overlay-foreground shadow-overlay"
    >
      {options.map((option, index) => (
        <div
          key={option.key}
          ref={(element) => option.setRefElement(element)}
          role="option"
          tabIndex={-1}
          aria-selected={selectedIndex === index}
          onMouseEnter={() => onHighlight(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(option)}
          className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors duration-100 ${
            selectedIndex === index ? 'bg-default' : ''
          }`}
        >
          {option.suggestion.icon && (
            <span className="flex size-5 shrink-0 items-center justify-center text-muted">
              {option.suggestion.icon}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{option.suggestion.label}</span>
            {option.suggestion.description && (
              <span className="block truncate text-muted text-xs">{option.suggestion.description}</span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Floating typeahead popup for composer input triggers registered via `ctx.composer.registerTrigger(...)`. */
export default function ExtensionTriggerMenu({
  peer,
  active,
  onActiveChange,
}: {
  peer: Peer;
  active: RefObject<boolean>;
  onActiveChange?: (open: boolean) => void;
}) {
  const triggers = useComposerTriggers();
  const [editor] = useLexicalComposerContext();
  const store = imagesOf(editor);
  const isDataline = peer.scene === 'dataline';
  const [matched, setMatched] = useState<{ entry: RegisteredComposerTrigger; query: string } | null>(null);
  const [options, setOptions] = useState<TriggerOption[]>([]);

  const triggerFn = useCallback<TriggerFn>(
    (text) => {
      if (triggers.length === 0) return null;
      for (const entry of triggers) {
        if (entry.trigger.match) {
          let customMatch: ComposerTriggerMatch | null = null;
          try {
            customMatch = entry.trigger.match(text);
          } catch (error) {
            console.error(`[extension:${entry.extensionId}] composer trigger "${entry.id}" match failed`, error);
          }
          if (!customMatch) continue;
          return {
            leadOffset: customMatch.leadOffset,
            matchingString: `${entry.extensionId}\0${entry.id}\0${customMatch.matchingString}`,
            replaceableString: customMatch.replaceableString,
          };
        }
        const prefix = entry.trigger.trigger;
        if (!prefix) continue;
        const regex = new RegExp(`(?:^|(\\s))(${escapeRegExp(prefix)}([^\\s]{0,64}))$`);
        const match = regex.exec(text);
        if (!match) continue;
        const leadingSpace = match[1] ?? '';
        const replaceableString = match[2] ?? '';
        const matchingString = match[3] ?? '';
        return {
          leadOffset: match.index + leadingSpace.length,
          matchingString: `${entry.extensionId}\0${entry.id}\0${matchingString}`,
          replaceableString,
        };
      }
      return null;
    },
    [triggers],
  );

  const onQueryChange = useCallback(
    (encoded: string | null) => {
      if (encoded === null) {
        setMatched(null);
        return;
      }
      const firstSep = encoded.indexOf('\0');
      const secondSep = firstSep === -1 ? -1 : encoded.indexOf('\0', firstSep + 1);
      if (firstSep === -1 || secondSep === -1) {
        setMatched(null);
        return;
      }
      const extensionId = encoded.slice(0, firstSep);
      const id = encoded.slice(firstSep + 1, secondSep);
      const query = encoded.slice(secondSep + 1);
      const entry = triggers.find((item) => item.extensionId === extensionId && item.id === id) ?? null;
      setMatched(entry ? { entry, query } : null);
    },
    [triggers],
  );

  const peerRef = useMemo(() => ({ scene: peer.scene, uin: peer.uin }), [peer.scene, peer.uin]);

  useEffect(() => {
    if (!matched) {
      setOptions([]);
      return;
    }
    let cancelled = false;
    const { entry, query } = matched;
    const apply = (suggestions: readonly ComposerTriggerSuggestion[]) => {
      setOptions(suggestions.slice(0, 30).map((suggestion) => new TriggerOption(entry.extensionId, suggestion)));
    };
    try {
      const result = entry.trigger.getSuggestions(query, { peer: peerRef });
      if (Array.isArray(result)) {
        apply(result);
        return;
      }
      void Promise.resolve(result)
        .then((suggestions) => {
          if (cancelled) return;
          apply(suggestions);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          console.error(`[extension:${entry.extensionId}] composer trigger "${entry.id}" failed`, error);
          setOptions([]);
        });
    } catch (error: unknown) {
      console.error(`[extension:${entry.extensionId}] composer trigger "${entry.id}" failed`, error);
      setOptions([]);
    }
    return () => {
      cancelled = true;
    };
  }, [matched, peerRef]);

  const onSelectOption = useCallback(
    (option: TriggerOption, nodeToReplace: TextNode | null, closeMenu: () => void) => {
      editor.update(() => {
        if (option.suggestion.insert !== undefined) {
          const nodes = toLexicalNodes(option.suggestion.insert, isDataline, store);
          if (nodeToReplace) {
            if (nodes.length === 1 && nodes[0]) {
              nodeToReplace.replace(nodes[0]);
              nodes[0].selectEnd();
            } else if (nodes.length > 0) {
              nodeToReplace.select();
              $insertNodes(nodes);
            } else {
              nodeToReplace.remove();
            }
          } else if (nodes.length > 0) {
            $insertNodes(nodes);
          }
        } else if (nodeToReplace) {
          nodeToReplace.remove();
        }
      });
      closeMenu();
      setMatched(null);
      if (option.suggestion.onSelect) {
        void Promise.resolve(option.suggestion.onSelect()).catch((error: unknown) => {
          console.error(`[extension:${option.extensionId}] composer trigger suggestion failed`, error);
        });
      }
    },
    [editor, isDataline, store],
  );

  const isOpen = matched !== null && options.length > 0;
  active.current = isOpen;

  useEffect(() => {
    onActiveChange?.(isOpen);
    return () => {
      onActiveChange?.(false);
    };
  }, [isOpen, onActiveChange]);

  if (triggers.length === 0) return null;

  return (
    <LexicalTypeaheadMenuPlugin<TriggerOption>
      onQueryChange={onQueryChange}
      onSelectOption={onSelectOption}
      triggerFn={triggerFn}
      options={options}
      onClose={() => setMatched(null)}
      menuRenderFn={(_, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }) =>
        options.length === 0 ? null : (
          <TriggerList
            options={options}
            selectedIndex={selectedIndex}
            onSelect={selectOptionAndCleanUp}
            onHighlight={setHighlightedIndex}
          />
        )
      }
    />
  );
}
