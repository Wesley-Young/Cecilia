import {
  $createTextNode,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  DecoratorNode,
  type DOMExportOutput,
  defineExtension,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from 'lexical';

import { clipboardPeerAttr, mentionNameAttr, mentionUinAttr } from '@/lib/clipboard';

type SerializedMentionNode = Spread<{ text: string }, SerializedLexicalNode>;

/**
 * An @mention in the composer's text, sent as a mention segment. As an inline decorator it is atomic: the caret skips
 * over it rather than entering it, and Backspace/Delete removes it as a whole.
 */
export class MentionNode extends DecoratorNode<null> {
  /** Null for @全体成员. */
  __uin: number | null;
  __text: string;

  static getType(): string {
    return 'mention';
  }

  static clone(node: MentionNode): MentionNode {
    return new MentionNode(node.__uin, node.__text, node.__key);
  }

  // Copied out of the composer, a mention comes back as plain text: the member it names is not part of the copy.
  static importJSON(serialized: Record<string, unknown>): LexicalNode {
    return $createTextNode(typeof serialized.text === 'string' ? serialized.text : '');
  }

  constructor(uin: number | null, text: string, key?: NodeKey) {
    super(key);
    this.__uin = uin;
    this.__text = text;
  }

  getUin(): number | null {
    return this.getLatest().__uin;
  }

  /** The name without the '@' it shows with, as a mention is sent. */
  getName(): string {
    return this.getTextContent().replace(/^@/, '');
  }

  getTextContent(): string {
    return this.getLatest().__text;
  }

  exportJSON(): SerializedMentionNode {
    return { ...super.exportJSON(), text: this.getTextContent() };
  }

  exportDOM(editor: LexicalEditor): DOMExportOutput {
    const element = document.createElement('span');
    const uin = this.getUin();
    const text = this.getTextContent();
    element.setAttribute(mentionUinAttr, uin === null ? 'all' : String(uin));
    element.setAttribute(mentionNameAttr, text);
    const peer = editor.getRootElement()?.getAttribute(clipboardPeerAttr);
    if (peer) element.setAttribute(clipboardPeerAttr, peer);
    element.textContent = text;
    return { element };
  }

  createDOM(): HTMLElement {
    const element = document.createElement('span');
    element.className = 'text-accent';
    element.textContent = this.__text;
    return element;
  }

  updateDOM(prevNode: MentionNode, dom: HTMLElement): boolean {
    if (prevNode.__text !== this.__text) dom.textContent = this.__text;
    return false;
  }

  isInline(): boolean {
    return true;
  }

  isKeyboardSelectable(): boolean {
    return false;
  }

  decorate(): null {
    return null;
  }
}

/** A mention of a member, or of everyone when `uin` is null; `name` starts with '@'. */
export const $createMentionNode = (uin: number | null, name: string) => new MentionNode(uin, name);

export const $isMentionNode = (node: LexicalNode | null | undefined): node is MentionNode =>
  node instanceof MentionNode;

/** Whether a click at `(x, y)` lands past the horizontal midpoint of the line box it hit. */
function isAfterMidpoint(dom: HTMLElement, x: number, y: number): boolean {
  const rects = [...dom.getClientRects()];
  const rect = rects.find((box) => y >= box.top && y <= box.bottom) ?? dom.getBoundingClientRect();
  return x * 2 > rect.left + rect.right;
}

/**
 * Registers `MentionNode` and moves the caret before or after a mention when it is clicked directly. Lexical leaves
 * clicks on decorator DOM to the decorator itself, so without this a click on a mention would drop the selection.
 */
export const MentionExtension = defineExtension({
  name: '@cecilia/mention',
  nodes: [MentionNode],
  register(editor) {
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || !editor.isEditable() || !(event.target instanceof Node)) return;
      const target = event.target;
      const key = editor.read(() => {
        const node = $getNearestNodeFromDOMNode(target);
        return $isMentionNode(node) ? node.getKey() : null;
      });
      if (!key) return;
      event.preventDefault();
      editor.update(
        () => {
          const node = $getNodeByKey(key);
          const dom = editor.getElementByKey(key);
          if (!$isMentionNode(node) || !dom) return;
          const after = isAfterMidpoint(dom, event.clientX, event.clientY);
          const selection = $getSelection();
          const parent = node.getParent();
          if (event.shiftKey && $isRangeSelection(selection) && parent) {
            selection.focus.set(parent.getKey(), node.getIndexWithinParent() + (after ? 1 : 0), 'element');
            return;
          }
          if (after) node.selectEnd();
          else node.selectStart();
        },
        { discrete: true },
      );
      if (document.activeElement !== editor.getRootElement()) editor.focus();
    };
    return editor.registerRootListener((root, prevRoot) => {
      prevRoot?.removeEventListener('mousedown', onMouseDown);
      root?.addEventListener('mousedown', onMouseDown);
    });
  },
});
