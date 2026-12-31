import { Dropdown } from '@heroui/react';
import { ClipboardPaste, Copy, Scissors } from 'lucide-react';
import { useEffect, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { shellClient } from '@/lib/rpc';

const textInputTypes = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);

type EditAction = 'cut' | 'copy' | 'paste';

type EditableTarget =
  | {
      kind: 'field';
      element: HTMLInputElement | HTMLTextAreaElement;
      selectionStart: number | null;
      selectionEnd: number | null;
      selectionDirection: 'forward' | 'backward' | 'none' | null;
    }
  | {
      kind: 'contenteditable';
      element: HTMLElement;
      range: Range | null;
    };

interface InputMenuState {
  at: MenuPosition;
  target: EditableTarget;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
}

function isEditableField(node: EventTarget | null): node is HTMLInputElement | HTMLTextAreaElement {
  if (node instanceof HTMLTextAreaElement) return !node.disabled;
  if (node instanceof HTMLInputElement) return !node.disabled && textInputTypes.has(node.type);
  return false;
}

function findEditableRoot(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Node)) return null;
  const element = node instanceof HTMLElement ? node : node.parentElement;
  const editable = element?.closest<HTMLElement>('[contenteditable]');
  if (!editable?.isContentEditable) return null;
  return editable;
}

function cloneSelectionRangeWithin(root: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  return range.cloneRange();
}

function restoreEditableTarget(target: EditableTarget): boolean {
  if (!target.element.isConnected) return false;
  target.element.focus({ preventScroll: true });
  if (target.kind === 'field') {
    if (target.selectionStart !== null && target.selectionEnd !== null) {
      try {
        target.element.setSelectionRange(
          target.selectionStart,
          target.selectionEnd,
          target.selectionDirection ?? undefined,
        );
      } catch {
        // Inputs such as type="number" or type="email" do not support setSelectionRange.
      }
    }
    return true;
  }
  if (target.range) {
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(target.range);
    }
  }
  return true;
}

/**
 * Provides a unified Cut / Copy / Paste context menu for standard text inputs, textareas, and generic
 * contenteditable regions across the app (components like `Composer` that handle `contextmenu` themselves take precedence).
 */
export default function InputContextMenu() {
  const [menu, setMenu] = useState<InputMenuState>();

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;

      if (isEditableField(event.target)) {
        const element = event.target;
        const canEdit = !element.readOnly;
        const isPassword = element instanceof HTMLInputElement && element.type === 'password';
        const selectionStart = element.selectionStart;
        const selectionEnd = element.selectionEnd;
        const hasSelection =
          selectionStart !== null && selectionEnd !== null
            ? selectionStart !== selectionEnd
            : (window.getSelection()?.toString().length ?? 0) > 0;
        const canCopy = hasSelection && !isPassword;
        const canCut = hasSelection && canEdit && !isPassword;
        const canPaste = canEdit;
        if (!canCut && !canCopy && !canPaste) return;

        event.preventDefault();
        setMenu({
          at: { x: event.clientX, y: event.clientY },
          target: {
            kind: 'field',
            element,
            selectionStart,
            selectionEnd,
            selectionDirection: element.selectionDirection,
          },
          canCut,
          canCopy,
          canPaste,
        });
        return;
      }

      const editable = findEditableRoot(event.target);
      if (!editable) return;
      const range = cloneSelectionRangeWithin(editable);
      const hasSelection = Boolean(range && !range.collapsed);
      event.preventDefault();
      setMenu({
        at: { x: event.clientX, y: event.clientY },
        target: { kind: 'contenteditable', element: editable, range },
        canCut: hasSelection,
        canCopy: hasSelection,
        canPaste: true,
      });
    };

    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  const disabledKeys: EditAction[] = [];
  if (menu && !menu.canCut) disabledKeys.push('cut');
  if (menu && !menu.canCopy) disabledKeys.push('copy');
  if (menu && !menu.canPaste) disabledKeys.push('paste');

  return (
    <ContextMenu at={menu?.at} onClose={() => setMenu(undefined)} reactions={false}>
      <Dropdown.Menu
        aria-label="编辑"
        autoFocus="first"
        disabledKeys={disabledKeys.length > 0 ? disabledKeys : undefined}
        className="gap-0.5"
        onAction={(key) => {
          const current = menu;
          setMenu(undefined);
          if (!current || (key !== 'cut' && key !== 'copy' && key !== 'paste')) return;
          // Wait for React Aria's dropdown unmount to finish before restoring focus and invoking Chromium edit.
          requestAnimationFrame(() => {
            if (!restoreEditableTarget(current.target)) return;
            void shellClient.window.edit.mutate({ action: key });
          });
        }}
      >
        <ContextMenuItem id="cut" icon={<Scissors className="size-3.5" aria-hidden="true" />} label="剪切" />
        <ContextMenuItem id="copy" icon={<Copy className="size-3.5" aria-hidden="true" />} label="复制" />
        <ContextMenuItem id="paste" icon={<ClipboardPaste className="size-3.5" aria-hidden="true" />} label="粘贴" />
      </Dropdown.Menu>
    </ContextMenu>
  );
}
