import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';
import { sql, type Updateable } from 'kysely';

import type { ChatClient, FileDownloadTarget } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { FaceService } from '#core/faces/service.ts';
import type { GroupEssencePage } from '#core/model/essence.ts';
import type { GroupFileList } from '#core/model/group-file.ts';
import {
  type ChatMessage,
  compareMessages,
  type ForwardedMessage,
  type NudgeEvent,
  type RemoteMessage,
} from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import type { GroupReactionEvent, ReactionUser } from '#core/model/reaction.ts';
import {
  type FileDownloadState,
  fileDownloadKey,
  type ImageFormat,
  isRepeatableSegments,
  maxImageSize,
  mergeAdjacentTextSegments,
  type NudgeSegment,
  type OutgoingSegment,
  type Segment,
  sniffImageFormat,
  toLocalSegments,
} from '#core/model/segment.ts';
import { ReactionCoordinator } from './reactions.ts';
import { type MessageRow, type MessageTable, toChatMessage } from './schema.ts';

import { createHash, randomInt } from 'node:crypto';
import { access, type FileHandle, mkdir, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

/** The server returns at most this many messages per history request. */
export const historyPageSize = 30;

export interface HistoryPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /** Whether older messages may exist. */
  hasMore: boolean;
}

/** Live byte progress and final bytes of an image streamed for the composer. */
export type ImageDownloadEvent =
  | { type: 'progress'; received: number; total: number }
  | { type: 'done'; data: Uint8Array; mimeType: string };

/** Starts the file id of an image sent from here, which is a file in the store's media directory. */
const localImage = 'local:';

const mimeTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
} satisfies Record<ImageFormat, string>;

/** Minimum interval between progress events for a single download, in ms. */
const progressIntervalMs = 80;

/** Maximum idle time waiting for response headers or incoming bytes during an image download, in ms. */
const imageDownloadTimeoutMs = 20_000;

const reservedDeviceName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** Strips directory separators and unsafe characters so a remote file name stays a single file in Downloads. */
function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .replace(/[/\\]+/g, ' ')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from remote file names
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return 'file';
  const safe = reservedDeviceName.test(cleaned) ? `_${cleaned}` : cleaned;
  if (safe.length <= 200) return safe;
  const ext = extname(safe);
  if (ext && ext.length < 24) return `${safe.slice(0, 200 - ext.length)}${ext}`;
  return safe.slice(0, 200);
}

/** Atomically creates a new file in `dir`, appending ` (1)`, ` (2)`, ... when the name is already taken. */
async function reserveFile(dir: string, fileName: string) {
  await mkdir(dir, { recursive: true });
  const ext = extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  for (let index = 0; index < 1000; index++) {
    const candidateName = index === 0 ? fileName : `${stem} (${index})${ext}`;
    const candidatePath = join(dir, candidateName);
    try {
      const handle = await open(candidatePath, 'wx');
      return { handle, path: candidatePath, fileName: candidateName };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new AppError('conflict', '下载目录中存在过多同名文件');
}

async function writeAll(handle: FileHandle, chunk: Uint8Array) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) throw new Error('Short write');
    offset += bytesWritten;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function collectLocalImages(segments: readonly Segment[], kept: Set<string>) {
  for (const segment of segments) {
    if (segment.type === 'image' && segment.fileId.startsWith(localImage)) {
      kept.add(segment.fileId.slice(localImage.length));
    } else if (segment.type === 'reply') {
      collectLocalImages(segment.segments, kept);
    }
  }
}

interface ActiveDownload {
  promise: Promise<{ path: string; fileName: string }>;
  state: Extract<FileDownloadState, { status: 'downloading' }>;
  controller: AbortController;
}

export interface FileDownloadRequest extends FileDownloadTarget {
  name: string;
  size: number;
}

/**
 * The local message database. Messages from the server and messages sent from here end up as one row each: a sent
 * message is saved before it goes out, and the server's echo is matched to it by `random` (and `clientSeq`, which
 * group echoes leave at 0).
 */
export class ChatStore {
  static readonly token = serviceToken<ChatStore>('cecilia/ChatStore');
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly faces: FaceService;
  private readonly reactions: ReactionCoordinator;

  /** Holds the images of messages sent from here until the server has them. */
  private readonly mediaDir: string;
  /** Default destination for downloaded chat files. */
  private readonly downloadsDir: string;
  private readonly activeDownloads = new Map<string, ActiveDownload>();
  /** Local image filenames currently being saved by in-flight `send()` calls before their DB row is inserted. */
  private readonly pendingLocalImages = new Map<string, number>();

  constructor(
    ctx: ChatContext,
    kysely: KyselyService,
    client: ChatClient,
    contacts: ContactService,
    faces: FaceService,
    mediaDir: string,
    downloadsDir: string,
  ) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
    this.faces = faces;
    this.reactions = new ReactionCoordinator(ctx, kysely, client, contacts);
    this.mediaDir = mediaDir;
    this.downloadsDir = downloadsDir;
  }

  private get db() {
    return this.kysely.db;
  }

  /**
   * Saves a message from the server. Returns the row when it is new or changed; `live` messages are also announced,
   * while history the caller asked for is not.
   */
  async receive(message: RemoteMessage, live: boolean, snapshotRev?: number): Promise<ChatMessage | undefined> {
    const { peer } = message;
    const segments = mergeAdjacentTextSegments(message.segments);
    const where = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin);
    const existing = await where.where('seq', '=', message.seq).executeTakeFirst();
    if (existing) {
      // `deliver` may have filled `seq` before the server's copy arrived, leaving local image fileIds behind.
      if (existing.segments.includes(`"${localImage}`)) {
        const updated = await this.db
          .updateTable('cecilia_messages')
          .set({ segments: JSON.stringify(segments) })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirst();
        if (updated && live) {
          const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(updated)]);
          const saved = hydrated ?? toChatMessage(updated);
          const [named] = await this.withSenderNames(peer, [saved]);
          this.ctx.emit('store/message', named ?? saved);
        }
      }
      if (!live && peer.scene === 'group' && existing.status !== 'recalled' && snapshotRev !== undefined) {
        await this.reactions.applySnapshot(peer.uin, message.seq, message.reactions, snapshotRev, true);
      }
      return undefined;
    }

    const self = this.client.self;
    const outgoing = message.sender.uin === self?.uin;
    let row: MessageRow | undefined;
    if (outgoing && message.random !== 0) {
      let pending = where.where('seq', 'is', null).where('random', '=', message.random);
      if (message.clientSeq !== 0) pending = pending.where('client_seq', '=', message.clientSeq);
      const match = await pending.executeTakeFirst();
      if (match) {
        row = await this.db
          .updateTable('cecilia_messages')
          .set({
            seq: message.seq,
            anchor_seq: null,
            time: message.time,
            segments: JSON.stringify(segments),
            status: 'sent',
            client_seq: message.clientSeq,
          })
          .where('id', '=', match.id)
          .where('seq', 'is', null)
          .returningAll()
          .executeTakeFirst();
      }
    }
    row ??= await this.db
      .insertInto('cecilia_messages')
      .values({
        scene: peer.scene,
        peer_uin: peer.uin,
        seq: message.seq,
        anchor_seq: null,
        time: message.time,
        sender_uin: message.sender.uin,
        sender_name:
          (await this.senderName(peer, message.sender.uin)) ||
          message.sender.name ||
          (outgoing ? self?.nickname : undefined) ||
          String(message.sender.uin),
        segments: JSON.stringify(segments),
        status: 'sent',
        outgoing: outgoing ? 1 : 0,
        client_seq: message.clientSeq,
        random: message.random,
        recall_operator_uin: null,
        recall_operator_name: null,
        recall_by_self: null,
      })
      .onConflict((conflict) => conflict.columns(['scene', 'peer_uin', 'seq']).doNothing())
      .returningAll()
      .executeTakeFirst();
    if (!row) return undefined;
    if (!live && peer.scene === 'group' && row.status !== 'recalled' && snapshotRev !== undefined) {
      await this.reactions.applySnapshot(peer.uin, message.seq, message.reactions, snapshotRev, false);
    }
    const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(row)]);
    const saved = hydrated ?? toChatMessage(row);
    if (live) {
      const [named] = await this.withSenderNames(peer, [saved]);
      this.ctx.emit('store/message', named ?? saved);
    }
    return saved;
  }

  /**
   * The sender's current name in this conversation. In groups it comes from the member list (when the group's has
   * been loaded) rather than the message, which acidify leaves without a name when it has a reply.
   */
  private async senderName(peer: Peer, uin: number): Promise<string | undefined> {
    // Recalled messages fetched from the server come from uin 0; looking it up would refetch the member list.
    if (uin === 0) return undefined;
    if (peer.scene === 'group') return this.contacts.memberName(peer.uin, uin);
    return this.contacts.nameOf({ scene: 'friend', uin });
  }

  /**
   * Shows group members under their current names, with the name saved with a message as the fallback, and names
   * the sender of each quoted message: by the current name, then the name the server sent with the reply, the name
   * saved with the quoted message, and the uin.
   */
  private async withSenderNames(peer: Peer, messages: ChatMessage[]): Promise<ChatMessage[]> {
    const names = new Map<number, string | undefined>();
    // One at a time, so a missing member refetches the member list once.
    const nameOf = async (uin: number) => {
      if (!names.has(uin)) names.set(uin, await this.senderName(peer, uin));
      return names.get(uin);
    };
    const quoted = messages.flatMap((message) =>
      message.segments.flatMap((segment) => (segment.type === 'reply' ? [segment.seq] : [])),
    );
    const saved = await this.savedSenderNames(peer, quoted);
    const self = this.client.self;
    const named: ChatMessage[] = [];
    for (const message of messages) {
      let { sender, segments, recalledBy } = message;
      if (peer.scene === 'group') {
        const name = await nameOf(sender.uin);
        if (name) sender = { ...sender, name };
        if (recalledBy) {
          const operatorName = await nameOf(recalledBy.uin);
          if (operatorName) recalledBy = { ...recalledBy, name: operatorName };
        }
      }
      if (segments.some((segment) => segment.type === 'reply' || segment.type === 'nudge')) {
        segments = [];
        for (const segment of message.segments) {
          if (segment.type === 'nudge') {
            const senderName =
              (await nameOf(segment.senderUin)) ||
              segment.senderName ||
              (segment.senderSelf && self ? self.nickname : '') ||
              String(segment.senderUin);
            const receiverName =
              (await nameOf(segment.receiverUin)) ||
              segment.receiverName ||
              (segment.receiverSelf && self ? self.nickname : '') ||
              String(segment.receiverUin);
            segments.push({ ...segment, senderName, receiverName });
            continue;
          }
          if (segment.type !== 'reply') {
            segments.push(segment);
            continue;
          }
          const senderName =
            (await nameOf(segment.senderUin)) ||
            segment.senderName ||
            saved.get(segment.seq) ||
            (segment.senderUin === self?.uin ? self.nickname : '') ||
            String(segment.senderUin);
          segments.push({ ...segment, senderName });
        }
      }
      named.push({ ...message, sender, segments, recalledBy });
    }
    return named;
  }

  /** The names saved with the messages of these seqs, by seq. */
  private async savedSenderNames(peer: Peer, seqs: number[]): Promise<Map<number, string>> {
    if (seqs.length === 0) return new Map();
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select(['seq', 'sender_name'])
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'in', seqs)
      .execute();
    return new Map(rows.flatMap((row) => (row.seq === null ? [] : [[row.seq, row.sender_name] as const])));
  }

  /** Saves the message as sending and returns it right away; the outcome follows as a `store/message` event. */
  async send(peer: Peer, segments: OutgoingSegment[]): Promise<ChatMessage> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    // Friend MsgPush truncates `clientSeq` to 16 bits, so stay within uint16 (1..65535).
    const clientSeq = randomInt(1, 0x10000);
    const random = randomInt(1, 2 ** 31 - 1);
    // In a group, the message goes out under the account's group card when the member list has it.
    const name = (peer.scene === 'group' && (await this.senderName(peer, self.uin))) || self.nickname;
    const reply = segments.find((segment) => segment.type === 'reply');
    const quote = reply && (await this.localQuote(peer, reply.seq));
    const pinnedImages: string[] = [];
    let row: MessageRow;
    try {
      const local: Segment[] = [];
      for (const segment of segments) {
        if (segment.type === 'image') local.push(await this.saveImage(segment, pinnedImages));
        else if (segment.type === 'face') {
          local.push({
            type: 'face',
            faceId: segment.faceId,
            summary: this.faces.summaryOf(segment.faceId),
            isLarge: segment.isLarge ?? false,
          });
        } else local.push(...toLocalSegments([segment]));
      }
      const anchorSeq = await this.latestSeq(peer);
      row = await this.db
        .insertInto('cecilia_messages')
        .values({
          scene: peer.scene,
          peer_uin: peer.uin,
          seq: null,
          anchor_seq: anchorSeq,
          time: Math.floor(Date.now() / 1000),
          sender_uin: self.uin,
          sender_name: name,
          segments: JSON.stringify(mergeAdjacentTextSegments(quote ? [quote, ...local] : local)),
          status: 'sending',
          outgoing: 1,
          client_seq: clientSeq,
          random,
          recall_operator_uin: null,
          recall_operator_name: null,
          recall_by_self: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    } finally {
      for (const fileName of pinnedImages) this.releaseLocalImage(fileName);
    }
    const message = toChatMessage(row);
    this.ctx.emit('store/message', message);
    this.deliver(message.id, peer, segments, clientSeq, random).catch((error: unknown) =>
      this.ctx.logger.error(`Cannot save the message sent to ${peer.scene} ${peer.uin}`, error),
    );
    return message;
  }

  /** Repeats a sent group message whose segments can all be composed (text, mentions, normal faces, and images). */
  async repeat(peer: Peer, messageId: number): Promise<ChatMessage> {
    if (peer.scene !== 'group') throw new AppError('bad_request', '仅支持群聊消息 +1');
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    const sourceRow = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('id', '=', messageId)
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .executeTakeFirst();
    if (!sourceRow) throw new AppError('not_found', '消息不存在');
    const source = toChatMessage(sourceRow);
    if (source.status !== 'sent' || !isRepeatableSegments(source.segments)) {
      throw new AppError('bad_request', '该消息不支持 +1');
    }

    const clientSeq = randomInt(1, 0x10000);
    const random = randomInt(1, 2 ** 31 - 1);
    const name = (await this.senderName(peer, self.uin)) || self.nickname;
    const anchorSeq = await this.latestSeq(peer);
    const row = await this.db
      .insertInto('cecilia_messages')
      .values({
        scene: peer.scene,
        peer_uin: peer.uin,
        seq: null,
        anchor_seq: anchorSeq,
        time: Math.floor(Date.now() / 1000),
        sender_uin: self.uin,
        sender_name: name,
        segments: JSON.stringify(source.segments),
        status: 'sending',
        outgoing: 1,
        client_seq: clientSeq,
        random,
        recall_operator_uin: null,
        recall_operator_name: null,
        recall_by_self: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const message = toChatMessage(row);
    this.ctx.emit('store/message', message);
    this.deliver(message.id, peer, () => this.resolveRepeatSegments(source.segments), clientSeq, random).catch(
      (error: unknown) => this.ctx.logger.error(`Cannot save the message sent to ${peer.scene} ${peer.uin}`, error),
    );
    return message;
  }

  /** Resends a locally failed outgoing message, moving it to the current tail while delivering. */
  async retry(peer: Peer, messageId: number): Promise<ChatMessage> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    const sourceRow = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('id', '=', messageId)
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .executeTakeFirst();
    if (!sourceRow) throw new AppError('not_found', '消息不存在');
    const source = toChatMessage(sourceRow);
    if (!source.outgoing || source.status !== 'failed' || source.seq !== null) {
      throw new AppError('bad_request', '仅支持重发发送失败的消息');
    }
    if (!this.canRetrySegments(source.segments)) {
      throw new AppError('bad_request', '该消息不支持重新发送');
    }

    const clientSeq = randomInt(1, 0x10000);
    const random = randomInt(1, 2 ** 31 - 1);
    const anchorSeq = await this.latestSeq(peer);
    const row = await this.db
      .updateTable('cecilia_messages')
      .set({
        status: 'sending',
        time: Math.floor(Date.now() / 1000),
        anchor_seq: anchorSeq,
        client_seq: clientSeq,
        random,
      })
      .where('id', '=', messageId)
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('status', '=', 'failed')
      .where('seq', 'is', null)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new AppError('conflict', '消息状态已变更');
    const [named] = await this.withSenderNames(peer, [toChatMessage(row)]);
    const message = named ?? toChatMessage(row);
    this.ctx.emit('store/message', message);
    this.deliver(message.id, peer, () => this.resolveRetrySegments(source.segments), clientSeq, random).catch(
      (error: unknown) => this.ctx.logger.error(`Cannot save the message resent to ${peer.scene} ${peer.uin}`, error),
    );
    return message;
  }

  /** Deletes a locally failed outgoing message and prunes any unreferenced local image files. */
  async deleteFailed(peer: Peer, messageId: number): Promise<void> {
    const deleted = await this.db
      .deleteFrom('cecilia_messages')
      .where('id', '=', messageId)
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('outgoing', '=', 1)
      .where('status', '=', 'failed')
      .where('seq', 'is', null)
      .returningAll()
      .executeTakeFirst();
    if (!deleted) {
      const existing = await this.db
        .selectFrom('cecilia_messages')
        .select('id')
        .where('id', '=', messageId)
        .where('scene', '=', peer.scene)
        .where('peer_uin', '=', peer.uin)
        .executeTakeFirst();
      if (!existing) return;
      throw new AppError('bad_request', '仅支持删除发送失败的消息');
    }
    const latest = await this.latestMessage(peer);
    this.ctx.emit('store/message-deleted', { peer, id: messageId, latest });
    if (deleted.segments.includes(`"${localImage}`)) {
      this.pruneImages().catch((error: unknown) =>
        this.ctx.logger.warn('Cannot prune images after deleting a failed message', error),
      );
    }
  }

  private canRetrySegments(segments: readonly Segment[]): boolean {
    let hasContent = false;
    for (const segment of segments) {
      switch (segment.type) {
        case 'reply':
          break;
        case 'text':
          if (segment.text.trim()) hasContent = true;
          break;
        case 'mention':
        case 'face':
        case 'image':
          hasContent = true;
          break;
        default:
          return false;
      }
    }
    return hasContent;
  }

  private async resolveRetrySegments(segments: readonly Segment[]): Promise<OutgoingSegment[]> {
    const reply: OutgoingSegment[] = [];
    const body: OutgoingSegment[] = [];
    for (const segment of segments) {
      switch (segment.type) {
        case 'reply':
          if (reply.length === 0) reply.push({ type: 'reply', seq: segment.seq });
          break;
        case 'text':
          if (segment.text) body.push({ type: 'text', text: segment.text });
          break;
        case 'mention':
          body.push({
            type: 'mention',
            uin: segment.uin,
            name: segment.name.replace(/^@/, '') || (segment.uin === null ? '全体成员' : String(segment.uin)),
          });
          break;
        case 'face':
          body.push({ type: 'face', faceId: segment.faceId, isLarge: segment.isLarge });
          break;
        case 'image':
          body.push(await this.readImageForRepeat(segment));
          break;
        default:
          throw new AppError('bad_request', '该消息不支持重新发送');
      }
    }
    return [...reply, ...body];
  }

  private async resolveRepeatSegments(segments: readonly Segment[]): Promise<OutgoingSegment[]> {
    const resolved: OutgoingSegment[] = [];
    for (const segment of segments) {
      switch (segment.type) {
        case 'text':
          if (segment.text) resolved.push({ type: 'text', text: segment.text });
          break;
        case 'mention':
          resolved.push({
            type: 'mention',
            uin: segment.uin,
            name: segment.name.replace(/^@/, '') || (segment.uin === null ? '全体成员' : String(segment.uin)),
          });
          break;
        case 'face':
          if (segment.isLarge) throw new AppError('bad_request', '该消息不支持 +1');
          resolved.push({ type: 'face', faceId: segment.faceId, isLarge: false });
          break;
        case 'image':
          resolved.push(await this.readImageForRepeat(segment));
          break;
        default:
          throw new AppError('bad_request', '该消息不支持 +1');
      }
    }
    return resolved;
  }

  private async readImageForRepeat(
    segment: Extract<Segment, { type: 'image' }>,
  ): Promise<Extract<OutgoingSegment, { type: 'image' }>> {
    let data: Uint8Array | undefined;
    let fallbackFormat: ImageFormat | undefined;
    if (segment.fileId.startsWith(localImage)) {
      const name = segment.fileId.slice(localImage.length);
      const ext = extname(name).slice(1);
      if (basename(name) !== name || !(ext in mimeTypes)) throw new AppError('bad_request', '无效的图片');
      let buffer: Buffer;
      try {
        buffer = await readFile(join(this.mediaDir, name));
      } catch {
        throw new AppError('not_found', '图片已不存在');
      }
      if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
      data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      fallbackFormat = ext as ImageFormat;
    } else {
      const src = await this.client.getImageUrl(segment.fileId);
      for await (const event of this.downloadImage(src)) {
        if (event.type === 'done') data = event.data;
      }
      if (!data) throw new AppError('bad_gateway', '图片下载失败');
    }
    const format = sniffImageFormat(data) ?? fallbackFormat;
    if (!format) throw new AppError('bad_request', '不支持这种图片格式');
    return {
      type: 'image',
      data,
      format,
      width: Math.max(1, Math.round(segment.width)),
      height: Math.max(1, Math.round(segment.height)),
      ...(segment.subType ? { subType: segment.subType } : {}),
    };
  }

  /** Keeps an image being sent, so the message can show it before the server has it. */
  private async saveImage(segment: Extract<OutgoingSegment, { type: 'image' }>, pinned: string[]): Promise<Segment> {
    // Named by content: the same picture sent twice is one file.
    const name = `${createHash('sha256').update(segment.data).digest('hex')}.${segment.format}`;
    this.pendingLocalImages.set(name, (this.pendingLocalImages.get(name) ?? 0) + 1);
    pinned.push(name);
    await mkdir(this.mediaDir, { recursive: true });
    await writeFile(join(this.mediaDir, name), segment.data);
    const { width, height } = segment;
    const subType = segment.subType ?? 'normal';
    return {
      type: 'image',
      fileId: `${localImage}${name}`,
      width,
      height,
      summary: subType === 'sticker' ? '[动画表情]' : '[图片]',
      subType,
    };
  }

  private releaseLocalImage(name: string) {
    const remaining = (this.pendingLocalImages.get(name) ?? 1) - 1;
    if (remaining <= 0) this.pendingLocalImages.delete(name);
    else this.pendingLocalImages.set(name, remaining);
  }

  /** Where to load an image from: its saved file when it was sent from here, the server otherwise. */
  async imageUrl(fileId: string): Promise<string> {
    if (!fileId.startsWith(localImage)) return this.client.getImageUrl(fileId);
    const name = fileId.slice(localImage.length);
    const format = extname(name).slice(1);
    if (basename(name) !== name || !(format in mimeTypes)) throw new AppError('bad_request', '无效的图片');
    let data: Buffer;
    try {
      data = await readFile(join(this.mediaDir, name));
    } catch {
      throw new AppError('not_found', '图片已不存在');
    }
    return `data:${mimeTypes[format as ImageFormat]};base64,${data.toString('base64')}`;
  }

  /** Loads the messages inside a forwarded bundle from the server. */
  forwarded(resId: string): Promise<ForwardedMessage[]> {
    return this.client.getForwardedMessages(resId);
  }

  /** Lists folders and files in one directory of a group's shared file system. */
  groupFiles(group: number, folderId = '/'): Promise<GroupFileList> {
    return this.client.getGroupFiles(group, folderId);
  }

  /** Lists one 0-based page of a group's essence messages, filling in system face summaries from the local catalog. */
  async groupEssenceMessages(group: number, pageIndex: number, pageSize: number): Promise<GroupEssencePage> {
    const page = await this.client.getGroupEssenceMessages(group, pageIndex, pageSize);
    return {
      isEnd: page.isEnd,
      messages: page.messages.map((message) => ({
        ...message,
        segments: message.segments.map((segment) =>
          segment.type === 'face' ? { ...segment, summary: this.faces.summaryOf(segment.faceId) } : segment,
        ),
      })),
    };
  }

  /**
   * All known downloaded files plus any in-flight downloads. Persisted records whose files are no longer on disk are
   * rolled back from the database right away.
   */
  async downloadedFiles(): Promise<Record<string, FileDownloadState>> {
    const rows = await this.db.selectFrom('cecilia_downloaded_files').selectAll().execute();
    const checks = await Promise.all(rows.map(async (row) => ({ row, exists: await fileExists(row.path) })));
    const result: Record<string, FileDownloadState> = {};
    const missing: typeof rows = [];
    for (const { row, exists } of checks) {
      if (!exists) {
        missing.push(row);
        continue;
      }
      const key = fileDownloadKey({ scene: row.scene, uin: row.peer_uin }, row.file_id);
      result[key] = { status: 'downloaded', path: row.path, fileName: row.file_name };
    }
    if (missing.length > 0) {
      await Promise.all(
        missing.map((row) =>
          this.db
            .deleteFrom('cecilia_downloaded_files')
            .where('scene', '=', row.scene)
            .where('peer_uin', '=', row.peer_uin)
            .where('file_id', '=', row.file_id)
            .execute(),
        ),
      );
    }
    for (const [key, active] of this.activeDownloads) result[key] = active.state;
    return result;
  }

  /** Drops a persisted download record when the file is missing on disk, reverting the UI to undownloaded. */
  async forgetDownload(peer: Peer, fileId: string) {
    await this.db
      .deleteFrom('cecilia_downloaded_files')
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('file_id', '=', fileId)
      .execute();
    const key = fileDownloadKey(peer, fileId);
    if (!this.activeDownloads.has(key)) this.ctx.emit('store/download', { key, state: null });
  }

  /** Downloads a file segment into `downloadsDir`, emitting progress updates and persisting the completed path. */
  downloadFile(request: FileDownloadRequest): Promise<{ path: string; fileName: string }> {
    const key = fileDownloadKey(request.peer, request.fileId);
    const existing = this.activeDownloads.get(key);
    if (existing) return existing.promise;

    const controller = new AbortController();
    const initial: Extract<FileDownloadState, { status: 'downloading' }> = {
      status: 'downloading',
      received: 0,
      total: Math.max(0, request.size),
    };
    const active: ActiveDownload = {
      promise: Promise.resolve({ path: '', fileName: '' }),
      state: initial,
      controller,
    };
    this.activeDownloads.set(key, active);
    this.ctx.emit('store/download', { key, state: initial });

    const promise = this.runFileDownload(key, request, active);
    active.promise = promise;
    return promise;
  }

  private async runFileDownload(
    key: string,
    request: FileDownloadRequest,
    active: ActiveDownload,
  ): Promise<{ path: string; fileName: string }> {
    let lastEmitted = Date.now();
    const report = (received: number, total: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastEmitted < progressIntervalMs) return;
      lastEmitted = now;
      const next: Extract<FileDownloadState, { status: 'downloading' }> = { status: 'downloading', received, total };
      active.state = next;
      this.ctx.emit('store/download', { key, state: next });
    };

    let handle: FileHandle | undefined;
    let savedPath: string | undefined;
    try {
      const url = await this.client.getFileUrl(request);
      if (active.controller.signal.aborted) throw new AppError('bad_gateway', '下载已取消');

      const safeName = sanitizeFileName(request.name);
      let fileName: string;
      let received = 0;

      if (url.startsWith('data:')) {
        const match = /^data:[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(url);
        if (!match) throw new AppError('bad_request', '无效的下载地址');
        const bytes = Buffer.from(match[1] ?? '', 'base64');
        const reserved = await reserveFile(this.downloadsDir, safeName);
        handle = reserved.handle;
        savedPath = reserved.path;
        fileName = reserved.fileName;
        // Simulate progressive transfer for mock files so the progress UI can be exercised.
        const total = Math.max(bytes.byteLength, request.size);
        const steps = 12;
        for (let step = 1; step <= steps; step++) {
          await sleep(110, active.controller.signal);
          report(Math.round((total * step) / steps), total, true);
        }
        await writeAll(handle, bytes);
        received = total;
      } else {
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          throw new AppError('bad_request', '无效的下载地址');
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new AppError('bad_request', '无效的下载地址');
        }

        let response: Response;
        try {
          response = await fetch(parsed.href, { signal: active.controller.signal });
        } catch {
          throw new AppError('bad_gateway', '文件下载失败，请检查网络连接');
        }
        if (!response.ok || !response.body) {
          throw new AppError('bad_gateway', '文件下载失败，文件可能已过期');
        }

        const headerLength = Number(response.headers.get('content-length'));
        const contentLength = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : undefined;
        const total = contentLength ?? Math.max(0, request.size);
        if (total !== active.state.total) report(0, total, true);

        const reserved = await reserveFile(this.downloadsDir, safeName);
        handle = reserved.handle;
        savedPath = reserved.path;
        fileName = reserved.fileName;

        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value.byteLength === 0) continue;
            await writeAll(handle, value);
            received += value.byteLength;
            report(received, total);
          }
        } finally {
          reader.releaseLock();
        }

        if (contentLength !== undefined && received !== contentLength) {
          throw new AppError('bad_gateway', '文件下载不完整，请重试');
        }
      }

      await handle.close();
      handle = undefined;

      const downloadedAt = Math.floor(Date.now() / 1000);
      await this.db
        .insertInto('cecilia_downloaded_files')
        .values({
          scene: request.peer.scene,
          peer_uin: request.peer.uin,
          file_id: request.fileId,
          path: savedPath,
          file_name: fileName,
          size: received || request.size,
          downloaded_at: downloadedAt,
        })
        .onConflict((conflict) =>
          conflict.columns(['scene', 'peer_uin', 'file_id']).doUpdateSet({
            path: savedPath,
            file_name: fileName,
            size: received || request.size,
            downloaded_at: downloadedAt,
          }),
        )
        .execute();

      this.activeDownloads.delete(key);
      this.ctx.emit('store/download', { key, state: { status: 'downloaded', path: savedPath, fileName } });
      return { path: savedPath, fileName };
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      if (savedPath) await rm(savedPath, { force: true }).catch(() => undefined);
      this.activeDownloads.delete(key);
      if (!active.controller.signal.aborted) {
        await this.restoreDownloadState(key, request.peer, request.fileId).catch(() => undefined);
      }
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot download file ${request.fileId}`, error);
      throw new AppError('bad_gateway', '文件下载失败，请稍后重试');
    }
  }

  /** Restores any still-valid persisted record after a failed re-download, or rolls back to null. */
  private async restoreDownloadState(key: string, peer: Peer, fileId: string) {
    const row = await this.db
      .selectFrom('cecilia_downloaded_files')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('file_id', '=', fileId)
      .executeTakeFirst();
    if (row && (await fileExists(row.path))) {
      this.ctx.emit('store/download', {
        key,
        state: { status: 'downloaded', path: row.path, fileName: row.file_name },
      });
      return;
    }
    if (row) {
      await this.db
        .deleteFrom('cecilia_downloaded_files')
        .where('scene', '=', peer.scene)
        .where('peer_uin', '=', peer.uin)
        .where('file_id', '=', fileId)
        .execute();
    }
    this.ctx.emit('store/download', { key, state: null });
  }

  /**
   * Streams the bytes of an image the window shows, by the address it shows it from (from `imageUrl`, or a market
   * face's), so it can be sent again. Yields throttled byte progress before the final payload; the type is read from
   * the bytes, as the server's label is not always right.
   */
  async *downloadImage(src: string, signal?: AbortSignal): AsyncGenerator<ImageDownloadEvent> {
    if (signal?.aborted) return;
    const timeoutController = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        timeoutController.abort();
      }, imageDownloadTimeoutMs);
    };
    const fetchSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;

    try {
      let response: Response;
      armTimeout();
      try {
        response = await fetch(src, { signal: fetchSignal });
      } catch (error) {
        if (signal?.aborted) return;
        if (timedOut) {
          this.ctx.logger.warn('Image download timed out while waiting for headers');
          throw new AppError('bad_gateway', '图片下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot download image', error);
        throw new AppError('bad_gateway', '图片下载失败');
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_gateway', '图片下载失败');
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
      if (total > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_request', '图片不能超过 30 MB');
      }

      let data: Uint8Array;
      if (!response.body || src.startsWith('data:')) {
        let buffer: ArrayBuffer;
        armTimeout();
        try {
          buffer = await response.arrayBuffer();
        } catch (error) {
          if (signal?.aborted) return;
          if (timedOut) {
            this.ctx.logger.warn('Image download timed out while reading body');
            throw new AppError('bad_gateway', '图片下载超时，请重试');
          }
          this.ctx.logger.warn('Cannot read downloaded image', error);
          throw new AppError('bad_gateway', '图片下载失败');
        } finally {
          clearTimeout(timer);
        }
        if (signal?.aborted) return;
        if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
        data = new Uint8Array(buffer);
      } else {
        let lastEmitted = Date.now();
        let received = 0;
        const chunks: Uint8Array[] = [];
        if (total > 0) yield { type: 'progress', received: 0, total };

        const reader = response.body.getReader();
        try {
          while (true) {
            let read: ReadableStreamReadResult<Uint8Array>;
            armTimeout();
            try {
              read = await reader.read();
            } catch (error) {
              if (signal?.aborted) return;
              if (timedOut) {
                this.ctx.logger.warn(`Image download timed out after ${received} bytes`);
                throw new AppError('bad_gateway', '图片下载超时，请重试');
              }
              this.ctx.logger.warn('Cannot read downloaded image stream', error);
              throw new AppError('bad_gateway', '图片下载失败');
            } finally {
              clearTimeout(timer);
            }
            if (read.done) break;
            const chunk = read.value;
            if (chunk.byteLength === 0) continue;
            received += chunk.byteLength;
            if (received > maxImageSize) {
              await reader.cancel().catch(() => undefined);
              throw new AppError('bad_request', '图片不能超过 30 MB');
            }
            chunks.push(chunk);
            const now = Date.now();
            if (now - lastEmitted >= progressIntervalMs) {
              lastEmitted = now;
              yield { type: 'progress', received, total };
            }
          }
        } finally {
          reader.releaseLock();
        }
        if (signal?.aborted) return;

        if (chunks.length === 1 && chunks[0]) {
          data = chunks[0];
        } else {
          data = new Uint8Array(received);
          let offset = 0;
          for (const chunk of chunks) {
            data.set(chunk, offset);
            offset += chunk.byteLength;
          }
        }
      }

      const format = sniffImageFormat(data);
      const mimeType = format ? mimeTypes[format] : (response.headers.get('content-type') ?? '');
      yield { type: 'done', data, mimeType };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Marks any messages left in `sending` from a previous run as `failed`, since their network requests are gone. */
  async failInterrupted() {
    await this.db
      .updateTable('cecilia_messages')
      .set({ status: 'failed' })
      .where('status', '=', 'sending')
      .where('seq', 'is', null)
      .execute();
  }

  /** Deletes saved images that no stored message or in-flight send references any more; the server has the rest. */
  async pruneImages() {
    if (!this.mediaDir) return;
    let names: string[];
    try {
      names = await readdir(this.mediaDir);
    } catch {
      return;
    }
    const kept = new Set<string>(this.pendingLocalImages.keys());
    // Include sent rows too: `deliver()` can fill `seq` before the server echo replaces `local:` fileIds.
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select('segments')
      .where('segments', 'like', `%"${localImage}%`)
      .execute();
    for (const row of rows) {
      collectLocalImages(JSON.parse(row.segments) as Segment[], kept);
    }
    for (const name of this.pendingLocalImages.keys()) kept.add(name);
    await Promise.all(
      names.filter((name) => !kept.has(name)).map((name) => rm(join(this.mediaDir, name), { force: true })),
    );
  }

  /** The reply segment for a message sent from here, built from the quoted message saved locally. */
  private async localQuote(peer: Peer, seq: number): Promise<Segment | undefined> {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', '=', seq)
      .executeTakeFirst();
    if (!row) return undefined;
    const quoted = toChatMessage(row);
    return {
      type: 'reply',
      seq,
      senderUin: quoted.sender.uin,
      senderName: quoted.sender.name,
      time: quoted.time,
      // A quote shows what the message says, not what it quoted in turn.
      segments: quoted.segments.filter((segment) => segment.type !== 'reply'),
    };
  }

  private async deliver(
    id: number,
    peer: Peer,
    segments: OutgoingSegment[] | (() => Promise<OutgoingSegment[]>),
    clientSeq: number,
    random: number,
  ) {
    let outcome: Updateable<MessageTable>;
    try {
      const resolved = typeof segments === 'function' ? await segments() : segments;
      const result = await this.client.sendMessage(peer, resolved, clientSeq, random);
      outcome = { seq: result.seq, anchor_seq: null, time: result.time, status: 'sent' };
    } catch (error) {
      this.ctx.logger.warn(`Cannot send to ${peer.scene} ${peer.uin}`, error);
      outcome = { status: 'failed' };
    }
    // If the server's push arrived first and saved a separate row for this seq, drop the pending copy instead of
    // colliding on the unique `(scene, peer_uin, seq)` index.
    if (outcome.seq != null) {
      const existing = await this.db
        .selectFrom('cecilia_messages')
        .select('id')
        .where('scene', '=', peer.scene)
        .where('peer_uin', '=', peer.uin)
        .where('seq', '=', outcome.seq)
        .where('id', '!=', id)
        .executeTakeFirst();
      if (existing) {
        const deleted = await this.db
          .deleteFrom('cecilia_messages')
          .where('id', '=', id)
          .where('seq', 'is', null)
          .returning('id')
          .executeTakeFirst();
        if (deleted) {
          const latest = await this.latestMessage(peer);
          this.ctx.emit('store/message-deleted', { peer, id, latest });
        }
        return;
      }
    }
    // Nothing to do when the echo has already filled the row in.
    const row = await this.db
      .updateTable('cecilia_messages')
      .set(outcome)
      .where('id', '=', id)
      .where('seq', 'is', null)
      .returningAll()
      .executeTakeFirst();
    if (row) {
      const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(row)]);
      const saved = hydrated ?? toChatMessage(row);
      const [named] = await this.withSenderNames(peer, [saved]);
      this.ctx.emit('store/message', named ?? saved);
    }
  }

  async recall(peer: Peer, seq: number, operatorUin?: number) {
    const self = this.client.self;
    const bySelf = operatorUin !== undefined && operatorUin === self?.uin;
    const operatorName =
      operatorUin === undefined
        ? null
        : (await this.senderName(peer, operatorUin)) || (bySelf ? self?.nickname : undefined) || String(operatorUin);
    const row = await this.db
      .updateTable('cecilia_messages')
      .set({
        status: 'recalled',
        recall_operator_uin: operatorUin ?? null,
        recall_operator_name: operatorName,
        recall_by_self: operatorUin === undefined ? null : bySelf ? 1 : 0,
      })
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', '=', seq)
      .where('status', '!=', 'recalled')
      .returningAll()
      .executeTakeFirst();
    if (!row) return;
    if (peer.scene === 'group') await this.reactions.clearMessage(peer.uin, seq);
    const saved = toChatMessage(row);
    const [named] = await this.withSenderNames(peer, [saved]);
    this.ctx.emit('store/message', named ?? saved);
  }

  /** Asks the server to recall a sent message, then marks the local copy recalled. */
  async recallMessage(peer: Peer, seq: number) {
    await this.client.recallMessage(peer, seq);
    await this.recall(peer, seq, this.client.self?.uin);
  }

  /** Saves a server-pushed poke / nudge grey-tip anchored after the conversation's latest server seq. */
  async recordNudge(event: NudgeEvent): Promise<ChatMessage> {
    const self = this.client.self;
    const senderName =
      (await this.senderName(event.peer, event.senderUin)) ||
      (event.senderSelf ? self?.nickname : undefined) ||
      String(event.senderUin);
    const receiverName =
      (await this.senderName(event.peer, event.receiverUin)) ||
      (event.receiverSelf ? self?.nickname : undefined) ||
      String(event.receiverUin);
    const segment: NudgeSegment = {
      type: 'nudge',
      senderUin: event.senderUin,
      senderName,
      receiverUin: event.receiverUin,
      receiverName,
      senderSelf: event.senderSelf,
      receiverSelf: event.receiverSelf,
      action: event.action,
      suffix: event.suffix,
      actionImgUrl: event.actionImgUrl,
    };
    const anchorSeq = await this.latestSeq(event.peer);
    const row = await this.db
      .insertInto('cecilia_messages')
      .values({
        scene: event.peer.scene,
        peer_uin: event.peer.uin,
        seq: null,
        anchor_seq: anchorSeq,
        time: Math.floor(Date.now() / 1000),
        sender_uin: event.senderUin,
        sender_name: senderName,
        segments: JSON.stringify([segment]),
        status: 'sent',
        outgoing: event.senderSelf ? 1 : 0,
        client_seq: null,
        random: null,
        recall_operator_uin: null,
        recall_operator_name: null,
        recall_by_self: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const message = toChatMessage(row);
    this.ctx.emit('store/message', message);
    return message;
  }

  /** Sends a poke / nudge in a friend or group chat; the server pushes the resulting grey-tip as `client/nudge`. */
  async sendNudge(peer: Peer, targetUin: number): Promise<void> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    if (peer.scene === 'friend' && targetUin !== peer.uin && targetUin !== self.uin) {
      throw new AppError('bad_request', '只能戳一戳当前好友或自己');
    }
    await this.client.sendNudge(peer, targetUin);
  }

  /** Applies a server-pushed group message reaction delta. */
  applyReactionEvent(event: GroupReactionEvent): Promise<void> {
    return this.reactions.applyPushEvent(event);
  }

  /** Adds or removes this account's emoji reaction on a group message. */
  setReaction(peer: Peer, seq: number, code: string, type: number, isAdd: boolean): Promise<void> {
    if (peer.scene !== 'group') throw new AppError('bad_request', '仅支持群聊消息表情回应');
    return this.reactions.toggleReaction(peer.uin, seq, code, type, isAdd);
  }

  /** Lists the group members who reacted to a message with `(code, type)`, reconciling local summary counts. */
  reactionUsers(peer: Peer, seq: number, code: string, type: number): Promise<ReactionUser[]> {
    if (peer.scene !== 'group') throw new AppError('bad_request', '仅支持群聊消息表情回应');
    return this.reactions.getReactionUsers(peer.uin, seq, code, type);
  }

  dispose() {
    for (const active of this.activeDownloads.values()) active.controller.abort();
    this.activeDownloads.clear();
  }

  /**
   * A page of history before `before` (the newest when omitted). Local rows come first; the server is asked when
   * online and the newest page is requested (to catch up on what arrived while offline), when the local page is
   * short, or when a group's page has a hole in its seqs.
   */
  async history(peer: Peer, before?: number): Promise<HistoryPage> {
    const online = this.client.loginState.kind === 'online';
    // Fetched alongside the history; the names looked up below wait for it.
    if (online && peer.scene === 'group') void this.contacts.loadMembers(peer.uin);
    let sent = await this.localSentPage(peer, before);
    let remoteCount: number | undefined;
    if (online && (before === undefined || this.incomplete(peer, sent, before))) {
      const snapshotRev = this.reactions.beginSnapshot();
      try {
        const remote = await this.client.getHistory(
          peer,
          historyPageSize,
          before === undefined ? undefined : before - 1,
        );
        remoteCount = remote.length;
        for (const message of remote) await this.receive(message, false, snapshotRev);
        sent = await this.localSentPage(peer, before);
      } catch (error) {
        this.ctx.logger.warn(`Cannot fetch history of ${peer.scene} ${peer.uin}`, error);
      }
    }
    const oldest = sent[0]?.seq ?? undefined;
    // Without an answer from the server, only a full local page suggests there is more.
    const more = remoteCount === undefined ? sent.length === historyPageSize : remoteCount > 0;
    const hasMore = more && oldest !== undefined && oldest > 1;
    // Each unsent row falls into the unique page whose [oldest, before) range covers its anchor_seq; the oldest page
    // (`!hasMore`) omits the lower bound so rows anchored before the first sent message are always included.
    const unsent = await this.localUnsentRange(peer, hasMore ? oldest : undefined, before);
    const local = unsent.length > 0 ? [...sent, ...unsent].sort(compareMessages) : sent;
    const hydrated = await this.reactions.hydrate(peer, local);
    const messages = await this.withSenderNames(peer, hydrated);
    if (before === undefined) {
      const latest = messages.findLast((message) => message.seq !== null);
      if (latest) this.ctx.emit('store/history-latest', latest);
    }
    return { messages, hasMore };
  }

  private incomplete(peer: Peer, sent: ChatMessage[], before: number): boolean {
    if (sent.length < historyPageSize) return true;
    if (peer.scene !== 'group') return false;
    // Group seqs have no gaps, so a full page must cover a contiguous range ending right before `before`.
    const oldest = sent[0]?.seq ?? before;
    return before - oldest !== sent.length;
  }

  private async latestSeq(peer: Peer): Promise<number> {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .select('seq')
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row?.seq ?? 0;
  }

  private async latestMessage(peer: Peer): Promise<ChatMessage | undefined> {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .orderBy(sql`coalesce(seq, anchor_seq, 0)`, 'desc')
      .orderBy(sql`case when seq is null then 1 else 0 end`, 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) return undefined;
    const [named] = await this.withSenderNames(peer, [toChatMessage(row)]);
    return named ?? toChatMessage(row);
  }

  private async localSentPage(peer: Peer, before?: number): Promise<ChatMessage[]> {
    let query = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null);
    if (before !== undefined) query = query.where('seq', '<', before);
    const rows = await query.orderBy('seq', 'desc').limit(historyPageSize).execute();
    return rows.reverse().map(toChatMessage);
  }

  private async localUnsentRange(peer: Peer, lower?: number, upper?: number): Promise<ChatMessage[]> {
    let query = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is', null);
    if (lower !== undefined) query = query.where('anchor_seq', '>=', lower);
    if (upper !== undefined) query = query.where('anchor_seq', '<', upper);
    const rows = await query.orderBy('anchor_seq', 'asc').orderBy('id', 'asc').execute();
    return rows.map(toChatMessage);
  }
}
