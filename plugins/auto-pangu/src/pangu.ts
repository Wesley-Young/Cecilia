import { splitTextLinks, type TextPart } from '@acidify/cecilia-plugin-sdk/model';
import { CJK, pangu } from 'pangu/shared';

const startsWithCjk = new RegExp(`^[${CJK}]`);
const endsWithCjk = new RegExp(`[${CJK}]$`);

/**
 * Splits `text` into plain-text and link parts while applying pangu spacing only to plain text, keeping detected
 * http(s) URLs intact and adding a single space where CJK text directly touches a link boundary.
 */
function formatPanguParts(text: string): TextPart[] {
  const parts = splitTextLinks(text);
  if (parts.length === 0) return parts;

  const formatted: TextPart[] = parts.map((part) =>
    part.type === 'text' ? { type: 'text', text: pangu.spaceText(part.text) } : part,
  );

  for (let index = 0; index < formatted.length; index++) {
    const part = formatted[index];
    if (part?.type !== 'text') continue;
    let value = part.text;
    const before = formatted[index - 1];
    const after = formatted[index + 1];
    if (before?.type === 'link' && startsWithCjk.test(value)) value = ` ${value}`;
    if (after?.type === 'link' && endsWithCjk.test(value)) value = `${value} `;
    if (value !== part.text) formatted[index] = { type: 'text', text: value };
  }

  return formatted;
}

/** Applies pangu spacing to message text while preserving detected http(s) URLs untouched. */
export function formatPanguText(text: string): string {
  if (text.length <= 1) return text;
  const parts = formatPanguParts(text);
  if (parts.length === 1 && parts[0]?.type === 'text') return parts[0].text;
  return parts.map((part) => part.text).join('');
}
