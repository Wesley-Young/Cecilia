import { z } from 'zod';

export const noticeSchemaVersion = 1;

export const noticeSeverities = ['info', 'warning', 'critical'] as const;
export type NoticeSeverity = (typeof noticeSeverities)[number];

export const noticePlatforms = ['darwin', 'win32', 'linux'] as const;
export type NoticePlatform = (typeof noticePlatforms)[number];

export const noticeChannels = ['stable', 'prerelease', 'dev'] as const;
export type NoticeChannel = (typeof noticeChannels)[number];

export const noticeBackendModes = ['local', 'remote'] as const;
export type NoticeBackendMode = (typeof noticeBackendModes)[number];

export const noticeSettingsSections = ['general', 'account', 'plugins', 'about'] as const;
export type NoticeSettingsSection = (typeof noticeSettingsSections)[number];

const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const noticeIdPattern = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

const httpsUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((raw) => {
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  });

export const noticeActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('open-updater'),
    label: z.string().trim().min(1).max(32),
  }),
  z.object({
    kind: z.literal('open-url'),
    label: z.string().trim().min(1).max(32),
    url: httpsUrlSchema,
  }),
  z.object({
    kind: z.literal('open-settings'),
    label: z.string().trim().min(1).max(32),
    section: z.enum(noticeSettingsSections),
  }),
]);

export type NoticeAction = z.infer<typeof noticeActionSchema>;

export const noticeTargetSchema = z.object({
  minVersion: z.string().trim().regex(semverPattern).optional(),
  beforeVersion: z.string().trim().regex(semverPattern).optional(),
  platforms: z.array(z.enum(noticePlatforms)).max(3).optional(),
  channels: z.array(z.enum(noticeChannels)).max(3).optional(),
  backendModes: z.array(z.enum(noticeBackendModes)).max(2).optional(),
});

export type NoticeTarget = z.infer<typeof noticeTargetSchema>;

export const noticeItemSchema = z.object({
  id: z.string().trim().regex(noticeIdPattern),
  revision: z.number().int().min(1).max(100_000),
  severity: z.enum(noticeSeverities),
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(280).optional(),
  action: noticeActionSchema.optional(),
  target: noticeTargetSchema.optional(),
  dismissible: z.boolean(),
  startsAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive().nullable(),
});

export type NoticeItem = z.infer<typeof noticeItemSchema>;

export const noticesFeedSchema = z.object({
  schemaVersion: z.literal(noticeSchemaVersion),
  generatedAt: z.number().int().nonnegative(),
  notices: z.array(noticeItemSchema).max(20),
});

export interface NoticesState {
  /** Highest-priority active notice matching this client, or `null` when none apply. */
  active: NoticeItem | null;
  /** All currently active, non-dismissed notices matching this client. */
  notices: NoticeItem[];
}

export interface NoticesOptions {
  stateFile: string;
  endpoint: string;
  endpointOverridden: boolean;
  appVersion: string;
  packaged: boolean;
  mock: boolean;
}

export function noticeDismissKey(id: string, revision: number): string {
  return `${id}@${revision}`;
}
