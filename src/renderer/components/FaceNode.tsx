import {
  $createTextNode,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  DecoratorNode,
  type DOMExportOutput,
  defineExtension,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from 'lexical';
import type { ReactNode } from 'react';

import { FaceView } from '@/components/FaceView';
import { faceIdAttr, faceSummaryAttr } from '@/lib/clipboard';

type SerializedFaceNode = Spread<{ faceId: number; summary: string }, SerializedLexicalNode>;

/**
 * A QQ system face in the composer's text, sent as a small face segment where it stands. As an inline decorator with
 * `isKeyboardSelectable() = false`, the caret skips over it like a single character and Backspace/Delete removes it
 * in one step.
 */
export class FaceNode extends DecoratorNode<ReactNode> {
  __faceId: number;
  __summary: string;

  static getType(): string {
    return 'face';
  }

  static clone(node: FaceNode): FaceNode {
    return new FaceNode(node.__faceId, node.__summary, node.__key);
  }

  static importJSON(serialized: Record<string, unknown>): LexicalNode {
    const summary = typeof serialized.summary === 'string' && serialized.summary ? serialized.summary : '[表情]';
    if (typeof serialized.faceId === 'number' && Number.isInteger(serialized.faceId) && serialized.faceId >= 0) {
      return $createFaceNode(serialized.faceId, summary);
    }
    return $createTextNode(summary);
  }

  constructor(faceId: number, summary: string, key?: NodeKey) {
    super(key);
    this.__faceId = faceId;
    this.__summary = summary;
  }

  getFaceId(): number {
    return this.getLatest().__faceId;
  }

  getSummary(): string {
    return this.getLatest().__summary;
  }

  getTextContent(): string {
    return this.getLatest().__summary;
  }

  exportJSON(): SerializedFaceNode {
    return { ...super.exportJSON(), faceId: this.getFaceId(), summary: this.getSummary() };
  }

  exportDOM(): DOMExportOutput {
    const element = document.createElement('span');
    element.setAttribute(faceIdAttr, String(this.getFaceId()));
    element.setAttribute(faceSummaryAttr, this.getSummary());
    element.textContent = this.getSummary();
    return { element };
  }

  createDOM(): HTMLElement {
    return document.createElement('span');
  }

  updateDOM(): boolean {
    return false;
  }

  isInline(): boolean {
    return true;
  }

  isKeyboardSelectable(): boolean {
    return false;
  }

  decorate(): ReactNode {
    return <FaceView faceId={this.__faceId} summary={this.__summary} mode="preview" size="md" />;
  }
}

export const $createFaceNode = (faceId: number, summary: string) => new FaceNode(faceId, summary);

export const $isFaceNode = (node: LexicalNode | null | undefined): node is FaceNode => node instanceof FaceNode;

/** Whether a click at `x` lands past the horizontal midpoint of the face box. */
function isAfterMidpoint(dom: HTMLElement, x: number): boolean {
  const rect = dom.getBoundingClientRect();
  return x * 2 > rect.left + rect.right;
}

/**
 * Registers `FaceNode` and places the caret before or after a face when it is clicked directly. Lexical leaves clicks
 * on decorator DOM to the decorator itself, so without this a click on a face would drop the selection.
 */
export const FaceExtension = defineExtension({
  name: '@cecilia/face',
  nodes: [FaceNode],
  register(editor) {
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || !editor.isEditable() || !(event.target instanceof Node)) return;
      const target = event.target;
      const key = editor.read(() => {
        const node = $getNearestNodeFromDOMNode(target);
        return $isFaceNode(node) ? node.getKey() : null;
      });
      if (!key) return;
      event.preventDefault();
      editor.update(
        () => {
          const node = $getNodeByKey(key);
          const dom = editor.getElementByKey(key);
          if (!$isFaceNode(node) || !dom) return;
          const after = isAfterMidpoint(dom, event.clientX);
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
