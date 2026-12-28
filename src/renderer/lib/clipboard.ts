import { copyableText, type ImageSubType, type Segment, visibleSegments } from '@acidify/cecilia-core/model/segment';

import { chatImageKey } from '@/lib/image-cache';
import { queryClient, shellClient } from '@/lib/rpc';

export const clipboardWrapperAttr = 'data-cecilia-clipboard';
export const faceIdAttr = 'data-cecilia-face-id';
export const faceSummaryAttr = 'data-cecilia-face-summary';
export const mentionUinAttr = 'data-cecilia-mention-uin';
export const mentionNameAttr = 'data-cecilia-mention-name';
export const clipboardPeerAttr = 'data-cecilia-peer';
export const imageFileIdAttr = 'data-cecilia-image-file-id';
export const imageSrcAttr = 'data-cecilia-image-src';
export const imageSummaryAttr = 'data-cecilia-image-summary';
export const imageSubTypeAttr = 'data-cecilia-image-subtype';

export type ClipboardPart =
  | { type: 'text'; text: string }
  | { type: 'face'; faceId: number; summary: string }
  | { type: 'mention'; uin: number | null; name: string; peer?: string }
  | { type: 'image'; fileId?: string; src?: string; summary: string; subType?: ImageSubType; file?: Blob };

function pushText(parts: ClipboardPart[], text: string) {
  if (!text) return;
  const last = parts.at(-1);
  if (last?.type === 'text') last.text += text;
  else parts.push({ type: 'text', text });
}

/**
 * Message segments converted into copyable text, face, mention, and inline image parts, matching `copyableText`
 * spacing and line breaks.
 */
export function copyableParts(segments: readonly Segment[], peer?: string): ClipboardPart[] {
  const shown = visibleSegments(segments);
  const parts: ClipboardPart[] = [];
  for (const [index, segment] of shown.entries()) {
    if (segment.type === 'reply') continue;
    if (segment.type === 'face') {
      parts.push({ type: 'face', faceId: segment.faceId, summary: segment.summary });
      continue;
    }
    if (segment.type === 'mention') {
      parts.push({ type: 'mention', uin: segment.uin, name: segment.name, ...(peer ? { peer } : {}) });
      continue;
    }
    if (segment.type === 'image') {
      parts.push({
        type: 'image',
        fileId: segment.fileId,
        summary: segment.summary || '[图片]',
        ...(segment.subType ? { subType: segment.subType } : {}),
      });
      continue;
    }
    if (segment.type === 'market-face') {
      parts.push({ type: 'image', src: segment.url, summary: segment.summary || '[动画表情]', subType: 'sticker' });
      continue;
    }
    if (segment.type === 'text' && shown[index - 1]?.type === 'mention' && !/^\s/.test(segment.text)) {
      pushText(parts, ` ${segment.text}`);
      continue;
    }
    pushText(parts, copyableText([segment]));
  }
  return parts;
}

/** Plain-text representation of copied parts, pasted into external apps as-is. */
export function partsPlainText(parts: readonly ClipboardPart[]): string {
  return parts
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'mention') return part.name;
      return part.summary;
    })
    .join('');
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isExternalImageSrc(src: string): boolean {
  return src.startsWith('https:') || src.startsWith('data:image/');
}

/** HTML representation preserving structured face, mention, and image metadata for pasting into the composer. */
export function partsToHtml(parts: readonly ClipboardPart[]): string {
  const body = parts
    .map((part) => {
      if (part.type === 'face') {
        const summary = escapeHtml(part.summary);
        return `<span ${faceIdAttr}="${part.faceId}" ${faceSummaryAttr}="${summary}">${summary}</span>`;
      }
      if (part.type === 'mention') {
        const uin = part.uin === null ? 'all' : String(part.uin);
        const name = escapeHtml(part.name);
        const peer = part.peer ? ` ${clipboardPeerAttr}="${escapeHtml(part.peer)}"` : '';
        return `<span ${mentionUinAttr}="${uin}" ${mentionNameAttr}="${name}"${peer}>${name}</span>`;
      }
      if (part.type === 'image') {
        const summary = escapeHtml(part.summary);
        const fileId = part.fileId ? ` ${imageFileIdAttr}="${escapeHtml(part.fileId)}"` : '';
        const src = part.src ? ` ${imageSrcAttr}="${escapeHtml(part.src)}"` : '';
        const subType = part.subType ? ` ${imageSubTypeAttr}="${part.subType}"` : '';
        if (part.src && isExternalImageSrc(part.src)) {
          return `<img src="${escapeHtml(part.src)}" alt="${summary}"${fileId}${src}${subType} ${imageSummaryAttr}="${summary}">`;
        }
        return `<span${fileId}${src}${subType} ${imageSummaryAttr}="${summary}">${summary}</span>`;
      }
      return part.text.split('\n').map(escapeHtml).join('<br>');
    })
    .join('');
  return `<span ${clipboardWrapperAttr}="1">${body}</span>`;
}

const blockTags = new Set(['DIV', 'P', 'LI']);
const ignoredTags = new Set(['META', 'STYLE', 'SCRIPT', 'TITLE', 'LINK']);

function parseFaceAttr(element: Element): Extract<ClipboardPart, { type: 'face' }> | undefined {
  const raw = element.getAttribute(faceIdAttr);
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  const faceId = Number(raw);
  if (!Number.isSafeInteger(faceId)) return undefined;
  const summary = element.getAttribute(faceSummaryAttr) || element.textContent || '[表情]';
  return { type: 'face', faceId, summary };
}

function parseMentionAttr(element: Element): Extract<ClipboardPart, { type: 'mention' }> | undefined {
  const rawUin = element.getAttribute(mentionUinAttr);
  const name = element.getAttribute(mentionNameAttr);
  if (rawUin === null || !name) return undefined;
  let uin: number | null;
  if (rawUin === 'all') {
    uin = null;
  } else if (/^\d+$/.test(rawUin)) {
    const parsed = Number(rawUin);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return undefined;
    uin = parsed;
  } else {
    return undefined;
  }
  const peer = element.getAttribute(clipboardPeerAttr) || undefined;
  return { type: 'mention', uin, name, ...(peer ? { peer } : {}) };
}

function isAllowedImageSrc(src: string): boolean {
  return src.startsWith('https:') || src.startsWith('data:image/') || src.startsWith('blob:');
}

function parseImageSubType(raw: string | null): ImageSubType | undefined {
  return raw === 'normal' || raw === 'sticker' ? raw : undefined;
}

function parseImageAttr(element: Element): Extract<ClipboardPart, { type: 'image' }> | undefined {
  const fileId = element.getAttribute(imageFileIdAttr) || undefined;
  const attrSrc = element.getAttribute(imageSrcAttr) || undefined;
  // Ignore `<img src>` (which may point to a local `file://` clipboard copy) when `fileId` or `data-cecilia-image-src`
  // already identifies the authoritative source, and validate any fallback against `isAllowedImageSrc`.
  const rawSrc =
    attrSrc ?? (!fileId && element.tagName === 'IMG' ? element.getAttribute('src') || undefined : undefined);
  const src = rawSrc && isAllowedImageSrc(rawSrc) ? rawSrc : undefined;
  if (!fileId && !src) return undefined;
  const summary =
    element.getAttribute(imageSummaryAttr) ||
    (element.tagName === 'IMG' ? element.getAttribute('alt') : null) ||
    element.textContent ||
    '[图片]';
  const subType = parseImageSubType(element.getAttribute(imageSubTypeAttr));
  return {
    type: 'image',
    ...(fileId ? { fileId } : {}),
    ...(src ? { src } : {}),
    summary,
    ...(subType ? { subType } : {}),
  };
}

function collectDomParts(root: ParentNode, skipBodyWhitespace: boolean): ClipboardPart[] {
  const parts: ClipboardPart[] = [];
  const hasBlockChild =
    skipBodyWhitespace && [...root.childNodes].some((node) => node instanceof Element && blockTags.has(node.tagName));

  const endsWithNewline = () => {
    const last = parts.at(-1);
    return last?.type === 'text' && last.text.endsWith('\n');
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = node.nodeValue ?? '';
      if (hasBlockChild && node.parentNode === root && /^\s+$/.test(data)) return;
      pushText(parts, data);
      return;
    }
    if (!(node instanceof Element)) return;
    if (ignoredTags.has(node.tagName)) return;

    const face = parseFaceAttr(node);
    if (face) {
      parts.push(face);
      return;
    }
    const mention = parseMentionAttr(node);
    if (mention) {
      parts.push(mention);
      return;
    }
    const image = parseImageAttr(node);
    if (image) {
      parts.push(image);
      return;
    }
    if (node.tagName === 'BR') {
      pushText(parts, '\n');
      return;
    }
    if (blockTags.has(node.tagName) && parts.length > 0 && !endsWithNewline()) {
      pushText(parts, '\n');
    }
    for (const child of node.childNodes) walk(child);
  };

  for (const child of root.childNodes) walk(child);
  return parts;
}

/**
 * Strips Windows/Chromium CF_HTML (`<!--StartFragment-->...<!--EndFragment-->`) and unwraps a sole Cecilia clipboard
 * container so outer document formatting newlines never leak into pasted text.
 */
function extractClipboardRoot(doc: Document): ParentNode {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
  let start: Comment | null = null;
  let end: Comment | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!start && node.nodeValue === 'StartFragment') start = node as Comment;
    else if (start && node.nodeValue === 'EndFragment') end = node as Comment;
  }
  let root: ParentNode = doc.body;
  if (start && end) {
    const range = doc.createRange();
    range.setStartAfter(start);
    range.setEndBefore(end);
    root = range.cloneContents();
  }

  let wrapper: Element | undefined;
  for (const child of root.childNodes) {
    if (child.nodeType === Node.COMMENT_NODE) continue;
    if (child.nodeType === Node.TEXT_NODE) {
      if (/^\s*$/.test(child.nodeValue ?? '')) continue;
      return root;
    }
    if (child instanceof Element) {
      if (ignoredTags.has(child.tagName)) continue;
      if (!wrapper && child.getAttribute(clipboardWrapperAttr) === '1') {
        wrapper = child;
        continue;
      }
      return root;
    }
  }
  return wrapper ?? root;
}

/** Extracts the selected text, face, mention, and inline image parts when the selection lies inside `container`. */
export function selectedPartsIn(container: HTMLElement): ClipboardPart[] {
  const selection = window.getSelection();
  if (
    !selection ||
    selection.isCollapsed ||
    selection.rangeCount === 0 ||
    !selection.anchorNode ||
    !selection.focusNode
  ) {
    return [];
  }
  if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return [];
  const fragment = selection.getRangeAt(0).cloneContents();
  return collectDomParts(fragment, false);
}

/** Parses Cecilia clipboard HTML back into structured parts, or returns null when it carries no rich parts. */
export function parseClipboardHtml(html: string): ClipboardPart[] | null {
  if (
    !html.includes(clipboardWrapperAttr) &&
    !html.includes(faceIdAttr) &&
    !html.includes(mentionUinAttr) &&
    !html.includes(imageFileIdAttr) &&
    !html.includes(imageSrcAttr) &&
    !html.includes(imageSummaryAttr)
  ) {
    return null;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const root = extractClipboardRoot(doc);
  const parts = collectDomParts(root, true);
  return parts.some((part) => part.type !== 'text') ? parts : null;
}

/** Writes plain text and (when rich parts are present) structured HTML into a native `copy` event's `DataTransfer`. */
export function writePartsToDataTransfer(dataTransfer: DataTransfer, parts: readonly ClipboardPart[]): boolean {
  const plain = partsPlainText(parts);
  if (!plain) return false;
  dataTransfer.setData('text/plain', plain);
  if (parts.some((part) => part.type !== 'text')) {
    dataTransfer.setData('text/html', partsToHtml(parts));
  }
  return true;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
        resolve(reader.result);
      } else {
        reject(new Error('无法复制这种格式的图片'));
      }
    };
    reader.onerror = () => reject(new Error('无法复制这种格式的图片'));
    reader.readAsDataURL(blob);
  });
}

function cachedChatImageSrc(fileId: string): string | undefined {
  const cached = queryClient.getQueryData<string>([...chatImageKey, fileId]);
  return typeof cached === 'string' && cached ? cached : undefined;
}

/** Copies plain text and (when rich parts are present) structured HTML or staged image files to the system clipboard. */
export async function copyParts(parts: readonly ClipboardPart[]): Promise<void> {
  const plain = partsPlainText(parts);
  if (!plain) return;

  const hasImages = parts.some((part) => part.type === 'image');
  if (hasImages) {
    if (parts.length === 1 && parts[0]?.type === 'image') {
      const only = parts[0];
      const src = only.src || (only.fileId ? cachedChatImageSrc(only.fileId) : undefined);
      if (only.file || src) {
        await copyImage({
          src: src ?? '',
          ...(only.file ? { file: only.file } : {}),
          ...(only.fileId ? { fileId: only.fileId } : {}),
          summary: only.summary,
          ...(only.subType ? { subType: only.subType } : {}),
        });
        return;
      }
    }

    const payload = await Promise.all(
      parts.map(async (part) => {
        if (part.type !== 'image') return part;
        let dataUrl: string | undefined;
        if (part.file) {
          try {
            dataUrl = await blobToDataUrl(part.file);
          } catch {
            // Fall back to `src` / `fileId` if reading the in-memory file fails.
          }
        }
        const resolvedSrc = part.src || (part.fileId ? cachedChatImageSrc(part.fileId) : undefined);
        return {
          type: 'image' as const,
          ...(part.fileId ? { fileId: part.fileId } : {}),
          ...(resolvedSrc ? { src: resolvedSrc } : {}),
          ...(dataUrl ? { dataUrl } : {}),
          summary: part.summary,
          ...(part.subType ? { subType: part.subType } : {}),
        };
      }),
    );
    await shellClient.clipboard.copyParts.mutate({ parts: payload });
    return;
  }

  const hasRich = parts.some((part) => part.type !== 'text');
  if (hasRich && typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
    const html = partsToHtml(parts);
    const item = new ClipboardItem({
      'text/plain': new Blob([plain], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    });
    await navigator.clipboard.write([item]).catch(() => navigator.clipboard.writeText(plain));
    return;
  }
  await navigator.clipboard.writeText(plain);
}

export interface CopyImageInput {
  src: string;
  file?: Blob;
  fileId?: string;
  summary?: string;
  subType?: ImageSubType;
}

/** Decodes an image URL via Chromium and exports its first frame as a PNG data URL. */
async function rasterizeToPngDataUrl(src: string): Promise<string> {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
  } catch {
    throw new Error('无法复制这种格式的图片');
  }
  const { naturalWidth: width, naturalHeight: height } = image;
  if (width <= 0 || height <= 0) throw new Error('无法复制这种格式的图片');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法复制这种格式的图片');
    context.drawImage(image, 0, 0);
    const png = canvas.toDataURL('image/png');
    if (!png.startsWith('data:image/png')) throw new Error('无法复制这种格式的图片');
    return png;
  } catch {
    throw new Error('无法复制这种格式的图片');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Copies a displayed image to the system clipboard as a cached local file (`text/uri-list`) with a PNG bitmap
 * fallback. Formats Electron's `nativeImage` cannot decode (such as GIF and WebP) keep their original bytes in the
 * staged file while rasterizing a first-frame PNG fallback for bitmap-only targets.
 */
export async function copyImage(input: CopyImageInput): Promise<void> {
  const { src, file, fileId, summary, subType } = input;
  const meta = {
    ...(fileId ? { fileId } : {}),
    ...(summary ? { summary } : {}),
    ...(subType ? { subType } : {}),
  };

  let transportSrc = src;
  let blobSrc: string | undefined;
  let rasterSrc = src;

  if (file) {
    transportSrc = await blobToDataUrl(file);
    if (src.startsWith('blob:')) blobSrc = src;
    rasterSrc = src || transportSrc;
  } else if (src.startsWith('blob:')) {
    const response = await fetch(src);
    if (!response.ok) throw new Error('无法复制这种格式的图片');
    transportSrc = await blobToDataUrl(await response.blob());
    blobSrc = src;
  }

  const first = await shellClient.clipboard.copyImage.mutate({
    src: transportSrc,
    ...(blobSrc ? { blobSrc } : {}),
    ...meta,
  });
  if (first.status === 'copied') return;

  let pngDataUrl: string | undefined;
  try {
    pngDataUrl = await rasterizeToPngDataUrl(first.dataUrl ?? rasterSrc);
  } catch {
    // Still commit the original file reference even if first-frame PNG rasterization fails.
  }
  const second = await shellClient.clipboard.copyImage.mutate({
    src: transportSrc,
    ...(blobSrc ? { blobSrc } : {}),
    ...meta,
    ...(pngDataUrl ? { pngDataUrl } : { skipPngFallback: true }),
  });
  if (second.status !== 'copied') throw new Error('无法复制这种格式的图片');
}
