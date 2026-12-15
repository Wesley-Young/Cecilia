import type { QzoneInlineNode } from '#core/model/qzone.ts';

/** Plain-text portions can still contain Qzone face, mention and topic markers. */
export function parseInlineNodes(raw: string): QzoneInlineNode[] {
  const text = raw.replace(/\r\n?/g, '\n');
  const tokenPattern =
    /\[em\]([eE]\d+)\[\/em\]|@\{uin:(\d+),nick:([^,}]+)(?:,[^}]*)?\}|(https?:\/\/[^\s<>"'`\u3000]+)|#([^#\n]{1,40})#/g;
  const nodes: QzoneInlineNode[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(tokenPattern)) {
    if (match.index > lastIndex) nodes.push({ type: 'text', text: text.slice(lastIndex, match.index) });
    if (match[1]) {
      const code = match[1].toLowerCase();
      nodes.push({ type: 'face', code, url: `https://qzonestyle.gtimg.cn/qzone/em/${code}.gif` });
    } else if (match[2] && match[3]) {
      nodes.push({ type: 'mention', uin: Number(match[2]), name: match[3].trim() });
    } else if (match[4]) {
      const url = match[4].replace(/[),.;!?，。！？；：]+$/, '');
      const trailing = match[4].slice(url.length);
      nodes.push({ type: 'link', url, label: url });
      if (trailing) nodes.push({ type: 'text', text: trailing });
    } else if (match[5]) {
      nodes.push({ type: 'topic', label: match[5].trim() });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push({ type: 'text', text: text.slice(lastIndex) });
  return nodes;
}
