import { z } from 'zod';

const shortCodePattern = /^[A-Za-z0-9_-]{4,64}$/;
const safeQueryPattern = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;

/** Structured `qm.qq.com` target accepted by the main-process preview extension; prevents arbitrary URL fetching (SSRF). */
export const qmTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('short'),
    code: z.string().regex(shortCodePattern),
  }),
  z.object({
    kind: z.literal('qr'),
    query: z.string().min(1).max(1024).regex(safeQueryPattern),
  }),
]);

export type QmTarget = z.infer<typeof qmTargetSchema>;

export interface QmGroupPreview {
  kind: 'group';
  groupCode: number;
  name: string;
  memberCount: number | null;
  intro: string;
  avatarUrl: string | null;
}

export interface QmUserPreview {
  kind: 'user';
  uin: number | null;
  nickname: string;
  avatarUrl: string | null;
}

export type QmPreviewData = QmGroupPreview | QmUserPreview;

export type QmPreviewResult = { status: 'ok'; data: QmPreviewData } | { status: 'not-found' } | { status: 'error' };
