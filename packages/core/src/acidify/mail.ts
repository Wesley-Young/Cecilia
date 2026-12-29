import type { ChatEvents } from '#core/model/events.ts';
import {
  allBytes,
  decodeProtoFields,
  firstBytes,
  firstString,
  firstVarint,
  type ProtoField,
} from '#core/model/protobuf.ts';

import { inflateSync } from 'node:zlib';

function nested(fields: ProtoField[], field: number): ProtoField[] {
  const bytes = firstBytes(fields, field);
  return (bytes && decodeProtoFields(bytes)) ?? [];
}

export function decodeMailPush(payload: Uint8Array): Omit<ChatEvents['client/mail'], 'uin'> | undefined {
  const message = nested(decodeProtoFields(payload) ?? [], 1);
  const head = nested(message, 2);
  const type = firstVarint(head, 1);
  // Only the QQ Mail service card carries the attachment count.
  if (type === 141n && firstVarint(head, 3) === 11n && firstVarint(nested(message, 1), 1) === 2010741172n) {
    const rich = nested(nested(message, 3), 1);
    for (const elem of allBytes(rich, 2)) {
      const raw = firstBytes(nested(decodeProtoFields(elem) ?? [], 51), 1);
      if (raw?.[0] !== 1) continue;
      try {
        const card = JSON.parse(inflateSync(raw.subarray(1), { maxOutputLength: 64 * 1024 }).toString('utf8'));
        if (card?.app !== 'com.tencent.template.public' || card.view !== 'mail') continue;
        const mail = card.meta?.mail;
        const url = new URL(mail?.mailUrl ?? mail?.mailUrlByCode);
        const mailId = url.searchParams.get('mailid')?.trim();
        if (url.origin !== 'https://wx.mail.qq.com' || !mailId || typeof mail.subTitle !== 'string') continue;
        return {
          mailId,
          sender: '',
          name: typeof mail.title === 'string' ? mail.title : '',
          subject: mail.subTitle,
          preview: typeof mail.content === 'string' ? mail.content : '',
          attachments: Number.isSafeInteger(mail.attach) && mail.attach > 0 ? Number(mail.attach) : null,
        };
      } catch {
        // A broken light app must not stop the push subscription.
      }
    }
    return;
  }
  if (type !== 528n || firstVarint(head, 2) !== 370n) return;

  const mail = nested(nested(message, 3), 2);
  const mailId = firstString(mail, 2)?.trim();
  if (!mailId) return;
  return {
    mailId,
    attachments: null,
    sender: firstString(mail, 7)?.trim() ?? '',
    name: firstString(mail, 5)?.trim() ?? '',
    subject: firstString(mail, 13) ?? '',
    preview: firstString(mail, 14) ?? '',
  };
}
