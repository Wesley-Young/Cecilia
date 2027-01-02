import type {
  ImportedConversationMeta,
  ImportedIdentity,
  ImportedMessage,
  ImportedReaction,
} from '@acidify/cecilia-core/model/import';
import { datalinePeer, type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import { reactionKey, reactionTypeFace } from '@acidify/cecilia-core/model/reaction';
import {
  defaultImageSummary,
  isMarketFaceEmojiId,
  marketFaceUrl,
  mergeAdjacentTextSegments,
  type Segment,
} from '@acidify/cecilia-core/model/segment';

import { type NtMsgElementModel, NtMsgElements, NtMsgReactions, type NtReplyChildElementModel } from './proto.ts';

import { type Dirent, existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface LocalMediaJob {
  kind: 'image' | 'voice' | 'video';
  fileId: string;
  srcPath: string;
}

export interface DecryptedDbPaths {
  msgDbPath: string;
  profileDbPath?: string | undefined;
  groupDbPath?: string | undefined;
  ntDataDir?: string | undefined;
}

export interface NtqqMapOptions {
  selfUin: number;
  selfUid: string;
  selfNickname: string;
  includeFriends: boolean;
  includeGroups: boolean;
  includeDataline: boolean;
  importMedia: boolean;
  batchSize?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface NtqqIdentityData {
  identities: ImportedIdentity[];
  conversations: ImportedConversationMeta[];
  lookup: IdentityLookup;
}

export interface NtqqMappedBatch {
  messages: ImportedMessage[];
  readInBatch: number;
  unresolvedInBatch: number;
}

interface RawMsgRow {
  msgId: bigint | null;
  random: bigint | null;
  seq: bigint | null;
  clientSeq: bigint | null;
  chatType: bigint | null;
  msgType: bigint | null;
  senderUid: string | null;
  peerUid: string | null;
  peerUin: bigint | null;
  senderUin: bigint | null;
  time: bigint | null;
  sendMemberName: string | null;
  sendNickName: string | null;
  elementsBlob: Uint8Array | null;
  reactionsBlob: Uint8Array | null;
}

const md5InFilenamePattern = /([0-9a-f]{32})/i;
const thumbFilenamePattern = /(?:_thumb|[0-9a-f]{32}_\d+)(?:\.[a-z0-9]+)?$/i;
const thumbDirSegmentPattern = /(?:^|[/\\])thumb(?:temp)?(?:[/\\]|$)/i;

function isThumbImagePath(filePath: string) {
  return thumbDirSegmentPattern.test(filePath) || thumbFilenamePattern.test(basename(filePath));
}
const xmlTagPattern = (tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi');

function unescapeXml(raw: string) {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number(num);
      return Number.isInteger(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

function toSafeInt(value: bigint | number | null | undefined) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) return 0;
  return Number(value);
}

function parsePositiveUin(raw: string | bigint | number | null | undefined) {
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === 'bigint') {
    return raw > 0n && raw <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(raw) : 0;
  }
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
  }
  const trimmed = raw.trim();
  if (!/^\d{5,12}$/.test(trimmed)) return 0;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function bytesToHexLower(bytes: Uint8Array | undefined) {
  if (!bytes || bytes.byteLength === 0) return '';
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex');
}

function toSyntheticNegativeSeq(timeSec: number, msgId: bigint) {
  const clampedTime = Math.min(2_999_999_999, Math.max(0, Math.trunc(timeSec)));
  const tieBreaker = 9_999 - Number(BigInt.asUintN(32, msgId) % 10_000n);
  return -((3_000_000_000 - clampedTime) * 10_000 + tieBreaker);
}

function resolveDatalinePeer(peerUid: string, peerUin: number): Peer {
  const lower = peerUid.toLowerCase();
  if (lower.includes('ipad') || lower.includes('pad')) return datalinePeer('pad');
  if (lower.includes('pc') || lower.includes('win') || lower.includes('mac') || lower.includes('desktop')) {
    return datalinePeer('pc');
  }
  if (lower.includes('phone') || lower.includes('android') || lower.includes('ios') || lower.includes('mobile')) {
    return datalinePeer('phone');
  }
  // Classic QQ File Helper UIN (`3636666661`) or unspecified dataline target defaults to phone.
  if (peerUin === 3_636_666_661) return datalinePeer('phone');
  return datalinePeer('unknown');
}

function hasTable(db: DatabaseSync, tableName: string) {
  const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName);
  return row !== undefined;
}

export class IdentityLookup {
  private readonly uidToUin = new Map<string, number>();
  private readonly uidToName = new Map<string, string>();
  private readonly uinToName = new Map<number, string>();
  private readonly groupNames = new Map<number, string>();
  private readonly groupMemberCards = new Map<string, string>();
  private readonly selfUin: number;
  private readonly selfUid: string;

  constructor(selfUin: number, selfUid: string, selfNickname: string) {
    this.selfUin = selfUin;
    this.selfUid = selfUid;
    if (selfUid) {
      this.uidToUin.set(selfUid, selfUin);
      if (selfNickname) this.uidToName.set(selfUid, selfNickname);
    }
    if (selfNickname) this.uinToName.set(selfUin, selfNickname);
  }

  recordUidUin(uid: string | null | undefined, uin: number) {
    const cleanUid = uid?.trim();
    if (!cleanUid || !Number.isSafeInteger(uin) || uin <= 0) return;
    if (!this.uidToUin.has(cleanUid)) this.uidToUin.set(cleanUid, uin);
  }

  recordUserName(uid: string | null | undefined, uin: number, name: string | null | undefined, prefer = false) {
    const cleanName = name?.trim();
    if (!cleanName) return;
    const cleanUid = uid?.trim();
    if (cleanUid && (prefer || !this.uidToName.has(cleanUid))) {
      this.uidToName.set(cleanUid, cleanName);
    }
    if (uin > 0 && (prefer || !this.uinToName.has(uin))) {
      this.uinToName.set(uin, cleanName);
    }
  }

  recordGroupName(groupUin: number, name: string | null | undefined) {
    const cleanName = name?.trim();
    if (groupUin > 0 && cleanName && !this.groupNames.has(groupUin)) {
      this.groupNames.set(groupUin, cleanName);
    }
  }

  recordGroupMember(groupUin: number, uid: string | null | undefined, uin: number, card: string, nick: string) {
    this.recordUidUin(uid, uin);
    const display = card.trim() || nick.trim();
    if (uid?.trim() && display) {
      this.groupMemberCards.set(`${groupUin}:${uid.trim()}`, display);
    }
    this.recordUserName(uid, uin, nick);
  }

  resolveUin(uid: string | null | undefined, explicitUin?: number): number {
    if (explicitUin && Number.isSafeInteger(explicitUin) && explicitUin > 0) return explicitUin;
    const cleanUid = uid?.trim();
    if (!cleanUid) return 0;
    if (cleanUid === this.selfUid) return this.selfUin;
    const mapped = this.uidToUin.get(cleanUid);
    if (mapped) return mapped;
    return parsePositiveUin(cleanUid);
  }

  resolveSenderName(
    scene: Peer['scene'],
    peerUin: number,
    senderUid: string | null | undefined,
    senderUin: number,
    memberName?: string | null,
    nickName?: string | null,
  ): string {
    const cleanMember = memberName?.trim();
    const cleanNick = nickName?.trim();
    const cleanUid = senderUid?.trim();
    if (scene === 'group') {
      if (cleanMember) return cleanMember;
      if (cleanUid) {
        const card = this.groupMemberCards.get(`${peerUin}:${cleanUid}`);
        if (card) return card;
      }
    }
    if (cleanNick) return cleanNick;
    if (cleanUid) {
      const byUid = this.uidToName.get(cleanUid);
      if (byUid) return byUid;
    }
    if (senderUin > 0) {
      const byUin = this.uinToName.get(senderUin);
      if (byUin) return byUin;
      return String(senderUin);
    }
    return '';
  }

  resolveGroupName(groupUin: number): string {
    return this.groupNames.get(groupUin) ?? '';
  }

  resolveFriendName(uid: string | null | undefined, uin: number): string {
    const cleanUid = uid?.trim();
    if (cleanUid) {
      const byUid = this.uidToName.get(cleanUid);
      if (byUid) return byUid;
    }
    if (uin > 0) return this.uinToName.get(uin) ?? '';
    return '';
  }

  exportIdentities(): ImportedIdentity[] {
    const byUin = new Map<number, string>();
    for (const [uid, uin] of this.uidToUin) {
      if (uin > 0 && uid.startsWith('u_')) byUin.set(uin, uid);
    }
    return [...byUin.entries()].map(([uin, uid]) => ({ uin, uid }));
  }

  exportConversations(): ImportedConversationMeta[] {
    const metas = new Map<string, ImportedConversationMeta>();
    for (const [groupUin, name] of this.groupNames) {
      const peer: Peer = { scene: 'group', uin: groupUin };
      metas.set(peerKey(peer), { peer, name });
    }
    for (const [uin, name] of this.uinToName) {
      if (uin === this.selfUin) continue;
      const peer: Peer = { scene: 'friend', uin };
      if (!metas.has(peerKey(peer))) metas.set(peerKey(peer), { peer, name });
    }
    return [...metas.values()];
  }
}

/** Loads UID↔UIN and display name metadata from decrypted `profile_info.db`, `group_info.db`, and `nt_msg.db`. */
export function loadIdentityData(
  paths: DecryptedDbPaths,
  selfUin: number,
  selfUid: string,
  selfNickname: string,
): NtqqIdentityData {
  const lookup = new IdentityLookup(selfUin, selfUid, selfNickname);

  if (paths.profileDbPath && existsSync(paths.profileDbPath)) {
    const db = new DatabaseSync(paths.profileDbPath, { readOnly: true, readBigInts: true });
    try {
      if (hasTable(db, 'profile_info_v6')) {
        const stmt = db.prepare(
          'SELECT "1000" AS uid, "1002" AS uin, "20002" AS nick, "20009" AS remark FROM profile_info_v6',
        );
        for (const row of stmt.iterate() as Iterable<{
          uid: string | null;
          uin: bigint | null;
          nick: string | null;
          remark: string | null;
        }>) {
          const uin = parsePositiveUin(row.uin);
          lookup.recordUidUin(row.uid, uin);
          const display = row.remark?.trim() || row.nick?.trim() || '';
          lookup.recordUserName(row.uid, uin, display, Boolean(row.remark?.trim()));
        }
      }
      if (hasTable(db, 'buddy_list')) {
        const stmt = db.prepare('SELECT "1000" AS uid, "1002" AS uin FROM buddy_list');
        for (const row of stmt.iterate() as Iterable<{ uid: string | null; uin: bigint | null }>) {
          lookup.recordUidUin(row.uid, parsePositiveUin(row.uin));
        }
      }
    } catch {
      // Companion profile DB is optional; continue with remaining sources.
    } finally {
      db.close();
    }
  }

  if (paths.groupDbPath && existsSync(paths.groupDbPath)) {
    const db = new DatabaseSync(paths.groupDbPath, { readOnly: true, readBigInts: true });
    try {
      if (hasTable(db, 'group_list')) {
        const stmt = db.prepare('SELECT "60001" AS groupUin, "60007" AS name, "60026" AS remark FROM group_list');
        for (const row of stmt.iterate() as Iterable<{
          groupUin: bigint | null;
          name: string | null;
          remark: string | null;
        }>) {
          const groupUin = parsePositiveUin(row.groupUin);
          lookup.recordGroupName(groupUin, row.remark?.trim() || row.name?.trim());
        }
      }
      if (hasTable(db, 'group_member3')) {
        const stmt = db.prepare(
          'SELECT "60001" AS groupUin, "1000" AS uid, "1002" AS uin, "64003" AS card, "20002" AS nick FROM group_member3',
        );
        for (const row of stmt.iterate() as Iterable<{
          groupUin: bigint | null;
          uid: string | null;
          uin: bigint | null;
          card: string | null;
          nick: string | null;
        }>) {
          const groupUin = parsePositiveUin(row.groupUin);
          const uin = parsePositiveUin(row.uin);
          if (groupUin > 0) {
            lookup.recordGroupMember(groupUin, row.uid, uin, row.card ?? '', row.nick ?? '');
          }
        }
      }
    } catch {
      // Companion group DB is optional; continue with remaining sources.
    } finally {
      db.close();
    }
  }

  const msgDb = new DatabaseSync(paths.msgDbPath, { readOnly: true, readBigInts: true });
  try {
    if (hasTable(msgDb, 'nt_uid_mapping_table')) {
      const stmt = msgDb.prepare('SELECT "48902" AS uid, "1002" AS uin FROM nt_uid_mapping_table');
      for (const row of stmt.iterate() as Iterable<{ uid: string | null; uin: bigint | null }>) {
        lookup.recordUidUin(row.uid, parsePositiveUin(row.uin));
      }
    }
  } catch {
    // Optional mapping table.
  } finally {
    msgDb.close();
  }

  return {
    identities: lookup.exportIdentities(),
    conversations: lookup.exportConversations(),
    lookup,
  };
}

/**
 * Indexes offline media files under `<rootDir>/nt_data/{Pic,Emoji,Ptt,Video}` by lowercase MD5 and filename so
 * imported messages can archive local pictures, stickers, voices, and videos without hitting expired QQ CDN URLs.
 */
export class LocalMediaIndex {
  private readonly imagesByMd5 = new Map<string, { path: string; isThumb: boolean }>();
  private readonly voicesByKey = new Map<string, string>();
  private readonly videosByKey = new Map<string, string>();

  static async build(ntDataDir: string | undefined, signal?: AbortSignal): Promise<LocalMediaIndex> {
    const index = new LocalMediaIndex();
    if (!ntDataDir || !existsSync(ntDataDir)) return index;
    await Promise.all([
      index.scanDir(join(ntDataDir, 'Pic'), 'image', 0, false, signal),
      index.scanDir(join(ntDataDir, 'Emoji', 'emoji-recv'), 'image', 0, false, signal),
      index.scanDir(join(ntDataDir, 'Emoji', 'personal_emoji'), 'image', 0, false, signal),
      index.scanDir(join(ntDataDir, 'Ptt'), 'voice', 0, false, signal),
      index.scanDir(join(ntDataDir, 'Video'), 'video', 0, false, signal),
    ]);
    return index;
  }

  private async scanDir(
    dir: string,
    kind: 'image' | 'voice' | 'video',
    depth: number,
    inThumbDir: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    if (depth > 5 || signal?.aborted) return;
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (signal?.aborted) return;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        const lowerDir = entry.name.toLowerCase();
        await this.scanDir(
          fullPath,
          kind,
          depth + 1,
          inThumbDir || lowerDir === 'thumb' || lowerDir === 'thumbtemp',
          signal,
        );
        continue;
      }
      if (!entry.isFile()) continue;
      const lowerName = entry.name.toLowerCase();
      const md5Match = md5InFilenamePattern.exec(lowerName);
      const md5 = md5Match?.[1];
      if (kind === 'image') {
        if (!md5) continue;
        const isThumb = inThumbDir || lowerName.includes('_thumb') || thumbFilenamePattern.test(lowerName);
        const prev = this.imagesByMd5.get(md5);
        if (!prev || (prev.isThumb && !isThumb)) {
          this.imagesByMd5.set(md5, { path: fullPath, isThumb });
        }
      } else if (kind === 'voice') {
        const ext = extname(lowerName);
        if (ext !== '.amr' && ext !== '.slk' && ext !== '.silk' && ext !== '.wav' && ext !== '') continue;
        this.voicesByKey.set(lowerName, fullPath);
        if (md5 && !this.voicesByKey.has(md5)) this.voicesByKey.set(md5, fullPath);
      } else {
        const ext = extname(lowerName);
        if (ext !== '.mp4' && ext !== '.mov') continue;
        this.videosByKey.set(lowerName, fullPath);
        if (md5 && !this.videosByKey.has(md5)) this.videosByKey.set(md5, fullPath);
      }
    }
  }

  findImage(localPath: string | undefined, md5Hex: string): string | undefined {
    const indexed = md5Hex ? this.imagesByMd5.get(md5Hex) : undefined;
    const localExists = Boolean(localPath && existsSync(localPath));
    if (localExists && localPath && !isThumbImagePath(localPath)) return localPath;
    if (indexed && !indexed.isThumb) return indexed.path;
    if (localExists && localPath) return localPath;
    return indexed?.path;
  }

  findVoice(fileName: string | undefined, md5Hex: string): string | undefined {
    const cleanName = fileName?.trim().toLowerCase();
    if (cleanName) {
      const byName = this.voicesByKey.get(cleanName);
      if (byName) return byName;
    }
    if (md5Hex) return this.voicesByKey.get(md5Hex);
    return undefined;
  }

  findVideo(fileName: string | undefined, md5Hex: string): string | undefined {
    const cleanName = fileName?.trim().toLowerCase();
    if (cleanName) {
      const byName = this.videosByKey.get(cleanName);
      if (byName) return byName;
    }
    if (md5Hex) return this.videosByKey.get(md5Hex);
    return undefined;
  }
}

interface ElementMappingContext {
  scene: Peer['scene'];
  peerUin: number;
  selfUin: number;
  selfUid: string;
  lookup: IdentityLookup;
  mediaIndex: LocalMediaIndex | null;
  mediaJobs: Map<string, LocalMediaJob>;
}

interface MappedMessageContent {
  segments: Segment[];
  recalled: boolean;
  recallOperatorUin: number | null;
  recallOperatorName: string | null;
  recallBySelf: boolean | null;
}

function parseForwardXml(xml: string): { title: string; preview: string[]; summary: string } {
  const titles = [...xml.matchAll(xmlTagPattern('title'))].map((m) => unescapeXml(m[1] ?? '').trim()).filter(Boolean);
  const summaryMatch = xmlTagPattern('summary').exec(xml);
  const title = titles[0] || '聊天记录';
  const preview = titles.slice(1, 5);
  const summary = summaryMatch?.[1] ? unescapeXml(summaryMatch[1]).trim() : '[聊天记录]';
  return { title, preview, summary };
}

function parseArkAppName(payload: string) {
  try {
    const parsed = JSON.parse(payload) as { app?: unknown };
    return typeof parsed.app === 'string' ? parsed.app : '';
  } catch {
    return '';
  }
}

function parseJsonGrayTipText(rawJson: string | undefined) {
  if (!rawJson) return '';
  try {
    const parsed = JSON.parse(rawJson) as { items?: Array<{ txt?: unknown; type?: unknown }> };
    if (!Array.isArray(parsed.items)) return '';
    return parsed.items
      .map((item) => (typeof item?.txt === 'string' ? item.txt : ''))
      .join('')
      .trim();
  } catch {
    return '';
  }
}

function mapGrayTipElement(
  element: NtMsgElementModel,
  ctx: ElementMappingContext,
):
  | { kind: 'recall'; operatorUin: number; operatorName: string; bySelf: boolean }
  | { kind: 'segment'; segment: Segment }
  | { kind: 'skip' } {
  // subType 1 = Revoke / Recall element.
  if (element.elementSubType === 1) {
    const operatorUid = element.revokeOperatorUid?.trim() || element.revokeOrigSenderUid?.trim() || '';
    const operatorUin = ctx.lookup.resolveUin(operatorUid);
    const bySelf =
      (operatorUid !== '' && operatorUid === ctx.selfUid) || (operatorUin > 0 && operatorUin === ctx.selfUin);
    const operatorName =
      element.revokeOperatorMemRemark?.trim() ||
      element.revokeOperatorNick?.trim() ||
      ctx.lookup.resolveSenderName(ctx.scene, ctx.peerUin, operatorUid, operatorUin);
    return { kind: 'recall', operatorUin, operatorName, bySelf };
  }

  // subType 17 = JsonGrayTip (nudge, group tips, etc.).
  if (element.elementSubType === 17) {
    const kv = new Map<string, string>();
    for (const pair of element.grayTipKv) {
      if (pair.key) kv.set(pair.key, pair.value ?? '');
    }
    const uinStr1 = kv.get('uin_str1');
    const uinStr2 = kv.get('uin_str2');
    const actionStr = kv.get('action_str');
    if (actionStr !== undefined || (uinStr1 && uinStr2)) {
      const senderUin = parsePositiveUin(uinStr1) || ctx.lookup.resolveUin(kv.get('uid_str1'));
      const receiverUin = parsePositiveUin(uinStr2) || ctx.lookup.resolveUin(kv.get('uid_str2'));
      return {
        kind: 'segment',
        segment: {
          type: 'nudge',
          senderUin,
          senderName: ctx.lookup.resolveSenderName(ctx.scene, ctx.peerUin, kv.get('uid_str1'), senderUin),
          receiverUin,
          receiverName: ctx.lookup.resolveSenderName(ctx.scene, ctx.peerUin, kv.get('uid_str2'), receiverUin),
          senderSelf: senderUin > 0 && senderUin === ctx.selfUin,
          receiverSelf: receiverUin > 0 && receiverUin === ctx.selfUin,
          action: actionStr || '拍了拍',
          suffix: kv.get('suffix_str') ?? '',
          actionImgUrl: kv.get('action_img_url') ?? '',
        },
      };
    }

    const plainTip = parseJsonGrayTipText(element.grayTipJson);
    if (plainTip) {
      return { kind: 'segment', segment: { type: 'unknown', summary: `[系统消息] ${plainTip}` } };
    }
    return { kind: 'skip' };
  }

  return { kind: 'skip' };
}

function mapSingleElement(
  element: NtMsgElementModel | NtReplyChildElementModel,
  ctx: ElementMappingContext,
  depth: number,
): Segment | null {
  switch (element.elementType) {
    case 1: {
      // Text / Mention
      const atType = element.atType ?? 0;
      if (atType === 1) {
        return { type: 'mention', uin: null, name: element.text?.trim() || '@全体成员' };
      }
      if (atType === 2) {
        const atUin = ctx.lookup.resolveUin(element.atNtUid, toSafeInt(element.atUin));
        const rawText = element.text?.trim();
        const fallbackName = ctx.lookup.resolveSenderName(ctx.scene, ctx.peerUin, element.atNtUid, atUin);
        const name = rawText ? (rawText.startsWith('@') ? rawText : `@${rawText}`) : `@${fallbackName || atUin || ''}`;
        return { type: 'mention', uin: atUin > 0 ? atUin : null, name };
      }
      const text = element.text ?? '';
      return text.length > 0 ? { type: 'text', text } : null;
    }
    case 2: {
      // Picture / Sticker
      const md5Hex = bytesToHexLower(element.fileMd5);
      const fileId = element.fileUuid?.trim() || (md5Hex ? `import:pic:${md5Hex}` : '');
      if (!fileId) return { type: 'unknown', summary: '[图片]' };
      const subType = element.elementSubType === 1 ? 'sticker' : 'normal';
      const summary = element.picSummary?.trim() || defaultImageSummary(subType);
      if (ctx.mediaIndex && !ctx.mediaJobs.has(`image:${fileId}`)) {
        const srcPath = ctx.mediaIndex.findImage(element.picLocalPath, md5Hex);
        if (srcPath) {
          ctx.mediaJobs.set(`image:${fileId}`, { kind: 'image', fileId, srcPath });
        }
      }
      return {
        type: 'image',
        fileId,
        width: element.width ?? 0,
        height: element.height ?? 0,
        summary,
        subType,
      };
    }
    case 3: {
      // File
      const md5Hex = bytesToHexLower(element.fileMd5);
      return {
        type: 'file',
        fileId: element.fileUuid?.trim() || (md5Hex ? `import:file:${md5Hex}` : ''),
        name: element.fileName?.trim() || '未命名文件',
        size: Math.max(0, toSafeInt(element.fileSize)),
        hash: md5Hex || null,
      };
    }
    case 4: {
      // Voice (PTT)
      const md5Hex = bytesToHexLower(element.fileMd5);
      const fileId = element.fileUuid?.trim() || (md5Hex ? `import:ptt:${md5Hex}` : '');
      if (!fileId) return { type: 'unknown', summary: '[语音]' };
      if (ctx.mediaIndex && !ctx.mediaJobs.has(`voice:${fileId}`)) {
        const srcPath = ctx.mediaIndex.findVoice(element.fileName, md5Hex);
        if (srcPath) {
          ctx.mediaJobs.set(`voice:${fileId}`, { kind: 'voice', fileId, srcPath });
        }
      }
      const waveform =
        element.pttWaveform && element.pttWaveform.byteLength > 0 ? Array.from(element.pttWaveform) : undefined;
      return {
        type: 'record',
        fileId,
        duration: element.pttDurationSec ?? 0,
        ...(waveform ? { waveform } : {}),
      };
    }
    case 5: {
      // Video
      const md5Hex = bytesToHexLower(element.fileMd5);
      const fileId = element.fileUuid?.trim() || (md5Hex ? `import:vid:${md5Hex}` : '');
      if (!fileId) return { type: 'unknown', summary: '[视频]' };
      const thumbFileId = element.thumbFileUuid?.trim() || undefined;
      if (ctx.mediaIndex && !ctx.mediaJobs.has(`video:${fileId}`)) {
        const srcPath = ctx.mediaIndex.findVideo(element.fileName, md5Hex);
        if (srcPath) {
          ctx.mediaJobs.set(`video:${fileId}`, { kind: 'video', fileId, srcPath });
        }
      }
      return {
        type: 'video',
        fileId,
        ...(thumbFileId ? { thumbFileId } : {}),
        duration: Math.max(0, Math.round((element.videoDurationMs ?? 0) / 1000)),
        width: element.width ?? 0,
        height: element.height ?? 0,
      };
    }
    case 6: {
      // Classic / Super Face
      const faceId = element.faceIndex ?? 0;
      const summary = element.faceText?.trim() || '[表情]';
      return {
        type: 'face',
        faceId,
        summary,
        isLarge: (element.elementSubType ?? 1) >= 2,
      };
    }
    case 7: {
      // Reply
      const replySeq = toSafeInt(element.replySeq);
      const senderUid = element.replySenderUid?.trim() || element.senderUid?.trim() || '';
      const senderUin = ctx.lookup.resolveUin(senderUid, toSafeInt(element.replySenderUin));
      const senderName = ctx.lookup.resolveSenderName(ctx.scene, ctx.peerUin, senderUid, senderUin) || null;
      const nested: Segment[] = [];
      const replyChildren = 'replyElements' in element ? element.replyElements : [];
      if (depth < 2 && replyChildren.length > 0) {
        for (const child of replyChildren) {
          if (child.elementType === 7 || child.elementType === 8) continue;
          const mapped = mapSingleElement(child, ctx, depth + 1);
          if (mapped) nested.push(mapped);
        }
      }
      if (nested.length === 0 && element.replySourceText) {
        nested.push({ type: 'text', text: element.replySourceText });
      }
      return {
        type: 'reply',
        seq: replySeq,
        senderUin,
        senderName,
        time: toSafeInt(element.replyTime),
        segments: mergeAdjacentTextSegments(nested),
      };
    }
    case 10: {
      // Ark / LightApp
      const payload = element.arkJson?.trim() || '';
      if (!payload) return null;
      return {
        type: 'light-app',
        appName: parseArkAppName(payload),
        payload,
      };
    }
    case 11: {
      // MarketFace
      const emojiId = bytesToHexLower(element.emojiIdBytes);
      const summary = element.emojiSummary?.trim() || '[商城表情]';
      if (!isMarketFaceEmojiId(emojiId)) {
        return { type: 'unknown', summary };
      }
      const emojiPackageId = element.emojiPackageId ?? 0;
      const key = element.emojiKey?.trim() || '';
      return {
        type: 'market-face',
        url: marketFaceUrl(emojiId),
        summary,
        emojiId,
        ...(emojiPackageId > 0 ? { emojiPackageId } : {}),
        ...(key ? { key } : {}),
      };
    }
    case 14: {
      // Markdown
      const content = element.markdownContent ?? '';
      return content.length > 0 ? { type: 'markdown', content } : null;
    }
    case 16: {
      // MultiForward
      const resId = element.forwardResId?.trim() || '';
      const { title, preview, summary } = parseForwardXml(element.forwardXml ?? '');
      return {
        type: 'forward',
        resId,
        title,
        preview,
        summary,
      };
    }
    case 17:
      // Inline keyboard — not displayed as standalone bubble segment in Cecilia.
      return null;
    default:
      return null;
  }
}

function mapElementsBlob(blob: Uint8Array | null, ctx: ElementMappingContext): MappedMessageContent {
  if (!blob || blob.byteLength === 0) {
    return {
      segments: [],
      recalled: false,
      recallOperatorUin: null,
      recallOperatorName: null,
      recallBySelf: null,
    };
  }

  let elements: NtMsgElementModel[];
  try {
    elements = NtMsgElements.decode(Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength)).elements;
  } catch {
    return {
      segments: [{ type: 'unknown', summary: '[无法解析的消息]' }],
      recalled: false,
      recallOperatorUin: null,
      recallOperatorName: null,
      recallBySelf: null,
    };
  }

  const segments: Segment[] = [];
  let recalled = false;
  let recallOperatorUin: number | null = null;
  let recallOperatorName: string | null = null;
  let recallBySelf: boolean | null = null;

  for (const element of elements) {
    if (element.elementType === 8) {
      const tip = mapGrayTipElement(element, ctx);
      if (tip.kind === 'recall') {
        recalled = true;
        recallOperatorUin = tip.operatorUin > 0 ? tip.operatorUin : null;
        recallOperatorName = tip.operatorName || null;
        recallBySelf = tip.bySelf;
      } else if (tip.kind === 'segment') {
        segments.push(tip.segment);
      }
      continue;
    }
    const mapped = mapSingleElement(element, ctx, 0);
    if (mapped) segments.push(mapped);
  }

  return {
    segments: mergeAdjacentTextSegments(segments),
    recalled,
    recallOperatorUin,
    recallOperatorName,
    recallBySelf,
  };
}

function mapReactionsBlob(blob: Uint8Array | null): ImportedReaction[] | undefined {
  if (!blob || blob.byteLength === 0) return undefined;
  try {
    const decoded = NtMsgReactions.decode(Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength));
    const out: ImportedReaction[] = [];
    const seen = new Set<string>();
    for (const item of decoded.reactions) {
      const code = item.code?.trim();
      const type = item.type ?? reactionTypeFace;
      const count = item.count ?? 0;
      if (!code || type <= 0 || count <= 0) continue;
      const key = reactionKey(code, type);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        code,
        type,
        count,
        isAdded: Boolean(item.isClicked),
      });
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

interface TablePlan {
  tableName: string;
  scene: Peer['scene'];
  whereClause: string;
}

function buildTablePlans(db: DatabaseSync, options: NtqqMapOptions): TablePlan[] {
  const plans: TablePlan[] = [];
  if (options.includeFriends && hasTable(db, 'c2c_msg_table')) {
    plans.push({ tableName: 'c2c_msg_table', scene: 'friend', whereClause: 'WHERE "40010" = 1' });
  }
  if (options.includeGroups && hasTable(db, 'group_msg_table')) {
    plans.push({ tableName: 'group_msg_table', scene: 'group', whereClause: 'WHERE "40010" = 2' });
  }
  if (options.includeDataline && hasTable(db, 'dataline_msg_table')) {
    plans.push({ tableName: 'dataline_msg_table', scene: 'dataline', whereClause: '' });
  }
  return plans;
}

/** Counts candidate message rows across selected NTQQ tables for accurate progress reporting. */
export function countNtqqMessages(msgDbPath: string, options: NtqqMapOptions): number {
  const db = new DatabaseSync(msgDbPath, { readOnly: true, readBigInts: true });
  try {
    let total = 0;
    for (const plan of buildTablePlans(db, options)) {
      const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${plan.tableName} ${plan.whereClause}`).get() as
        | { cnt: bigint }
        | undefined;
      total += toSafeInt(row?.cnt);
    }
    return total;
  } finally {
    db.close();
  }
}

/**
 * Streams rows from decrypted `nt_msg.db` in bounded batches, mapping NT-Kernel Protobuf elements into Cecilia
 * `ImportedMessage` records and collecting deduplicated offline media archive jobs along the way.
 */
export function* streamNtqqMessageBatches(
  msgDbPath: string,
  lookup: IdentityLookup,
  mediaIndex: LocalMediaIndex | null,
  mediaJobs: Map<string, LocalMediaJob>,
  options: NtqqMapOptions,
): Generator<NtqqMappedBatch> {
  const batchSize = Math.max(50, options.batchSize ?? 500);
  const db = new DatabaseSync(msgDbPath, { readOnly: true, readBigInts: true });
  try {
    const plans = buildTablePlans(db, options);
    let batch: ImportedMessage[] = [];
    let readInBatch = 0;
    let unresolvedInBatch = 0;

    for (const plan of plans) {
      if (options.signal?.aborted) return;
      const stmt = db.prepare(
        `SELECT
           "40001" AS msgId,
           "40002" AS random,
           "40003" AS seq,
           "40005" AS clientSeq,
           "40010" AS chatType,
           "40011" AS msgType,
           "40020" AS senderUid,
           "40021" AS peerUid,
           "40030" AS peerUin,
           "40033" AS senderUin,
           "40050" AS time,
           "40090" AS sendMemberName,
           "40093" AS sendNickName,
           "40800" AS elementsBlob,
           "40062" AS reactionsBlob
         FROM ${plan.tableName}
         ${plan.whereClause}
         ORDER BY "40050" ASC, "40001" ASC`,
      );

      for (const row of stmt.iterate() as Iterable<RawMsgRow>) {
        if (options.signal?.aborted) return;
        readInBatch += 1;

        const msgType = toSafeInt(row.msgType);
        // `msgType = 1` is NTQQ's internal empty/null placeholder row.
        if (msgType === 1 && (!row.elementsBlob || row.elementsBlob.byteLength === 0)) {
          continue;
        }

        let peer: Peer;
        if (plan.scene === 'friend') {
          const peerUin = lookup.resolveUin(row.peerUid, parsePositiveUin(row.peerUin));
          if (peerUin <= 0) {
            unresolvedInBatch += 1;
            continue;
          }
          peer = { scene: 'friend', uin: peerUin };
        } else if (plan.scene === 'group') {
          const groupUin = parsePositiveUin(row.peerUin) || parsePositiveUin(row.peerUid);
          if (groupUin <= 0) {
            unresolvedInBatch += 1;
            continue;
          }
          peer = { scene: 'group', uin: groupUin };
        } else {
          peer = resolveDatalinePeer(row.peerUid ?? '', parsePositiveUin(row.peerUin));
        }

        const senderUid = row.senderUid?.trim() ?? '';
        const senderUin = lookup.resolveUin(senderUid, parsePositiveUin(row.senderUin));
        const outgoing =
          (senderUid !== '' && senderUid === options.selfUid) || (senderUin > 0 && senderUin === options.selfUin);
        const senderName = lookup.resolveSenderName(
          peer.scene,
          peer.uin,
          senderUid,
          senderUin,
          row.sendMemberName,
          row.sendNickName,
        );

        const time = toSafeInt(row.time);
        const rawSeq = toSafeInt(row.seq);
        const msgId = row.msgId ?? 0n;
        const seq = rawSeq > 0 ? rawSeq : toSyntheticNegativeSeq(time, msgId);

        const mapped = mapElementsBlob(row.elementsBlob, {
          scene: peer.scene,
          peerUin: peer.uin,
          selfUin: options.selfUin,
          selfUid: options.selfUid,
          lookup,
          mediaIndex,
          mediaJobs,
        });

        // Skip rows that have neither displayable segments nor recall status (e.g. internal system graytips).
        if (!mapped.recalled && mapped.segments.length === 0) {
          continue;
        }

        const reactions = peer.scene === 'group' ? mapReactionsBlob(row.reactionsBlob) : undefined;
        const clientSeq = toSafeInt(row.clientSeq);
        const random = toSafeInt(row.random);

        batch.push({
          peer,
          seq,
          time,
          senderUin,
          senderName: senderName || (senderUin > 0 ? String(senderUin) : ''),
          segments: mapped.segments,
          status: mapped.recalled ? 'recalled' : 'sent',
          outgoing,
          clientSeq: clientSeq > 0 ? clientSeq : null,
          random: random !== 0 ? random : null,
          recallOperatorUin: mapped.recallOperatorUin,
          recallOperatorName: mapped.recallOperatorName,
          recallBySelf: mapped.recallBySelf,
          ...(reactions ? { reactions } : {}),
        });

        if (batch.length >= batchSize) {
          yield { messages: batch, readInBatch, unresolvedInBatch };
          batch = [];
          readInBatch = 0;
          unresolvedInBatch = 0;
        }
      }
    }

    if (batch.length > 0 || readInBatch > 0 || unresolvedInBatch > 0) {
      yield { messages: batch, readInBatch, unresolvedInBatch };
    }
  } finally {
    db.close();
  }
}
