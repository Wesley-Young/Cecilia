import type { KyselyService } from '@fraqjs/plugin-kysely';
import { sql, type Updateable } from 'kysely';

import type { ChatClient, SendResult } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { FaceService } from '#core/faces/service.ts';
import {
  type ChatMessage,
  compareMessages,
  isForwardableMessage,
  isRepeatableMessage,
  isSingleForwardableMessage,
} from '#core/model/message.ts';
import { isSendableDatalinePeer, type Peer, peerKey } from '#core/model/peer.ts';
import {
  hasMarketFaceMetadata,
  isDatalineSupportedFaceId,
  maxForwardMessages,
  maxForwardTargets,
  mergeAdjacentTextSegments,
  type OutgoingForwardSegment,
  type OutgoingSegment,
  type Segment,
  toLocalSegments,
} from '#core/model/segment.ts';
import {
  buildOutgoingForwardSegment,
  buildSingleForwardLocalSegments,
  buildSingleForwardSegments,
  type PreparedForwardSource,
  prepareForwardSource,
} from './forward.ts';
import { hasLocalImage, type ImageTransfer } from './images.ts';
import type { ReactionCoordinator } from './reactions.ts';
import { hasLocalRecord, type RecordTransfer } from './records.ts';
import { type MessageRow, type MessageTable, toChatMessage } from './schema.ts';
import { hasLocalVideo, isLocalVideoSegment, type VideoTransfer } from './videos.ts';

import { randomInt } from 'node:crypto';

/** Narrow read/enrichment callbacks provided by `ChatStore` so `OutgoingCoordinator` stays acyclic. */
export interface MessageStoreAccess {
  senderName(peer: Peer, uin: number): Promise<string | undefined>;
  withSenderNames(
    peer: Peer,
    messages: ChatMessage[],
    options?: { resolveRemoteQuotes?: boolean },
  ): Promise<ChatMessage[]>;
  latestSeq(peer: Peer): Promise<number>;
  latestMessage(peer: Peer): Promise<ChatMessage | undefined>;
  syncSearchRow(row: MessageRow): Promise<void>;
  finalizeSentDataline(id: number, peer: Peer, time: number, dedupKey?: string): Promise<void>;
}

function assertDatalineSegments(segments: readonly OutgoingSegment[]) {
  for (const segment of segments) {
    if (segment.type === 'text') continue;
    if (segment.type === 'face') {
      if (segment.isLarge || !isDatalineSupportedFaceId(segment.faceId)) {
        throw new AppError('bad_request', '此设备会话暂不支持该表情');
      }
      continue;
    }
    if (segment.type === 'reply') {
      throw new AppError('bad_request', '此设备会话暂不支持引用回复');
    }
    if (segment.type === 'image') {
      throw new AppError('bad_request', '此设备会话请以文件方式发送图片');
    }
    if (segment.type === 'video') {
      throw new AppError('bad_request', '此设备会话请以文件方式发送视频');
    }
    throw new AppError('bad_request', '此设备会话仅支持发送文字、经典表情和文件');
  }
}

function canRetrySegments(peer: Peer, segments: readonly Segment[]) {
  let hasContent = false;
  for (const segment of segments) {
    if (peer.scene === 'dataline') {
      if (segment.type === 'text') {
        if (segment.text.trim()) hasContent = true;
        continue;
      }
      if (segment.type === 'face' && !segment.isLarge && isDatalineSupportedFaceId(segment.faceId)) {
        hasContent = true;
        continue;
      }
      return false;
    }
    switch (segment.type) {
      case 'reply':
        break;
      case 'text':
        if (segment.text.trim()) hasContent = true;
        break;
      case 'mention':
      case 'face':
      case 'image':
      case 'record':
        hasContent = true;
        break;
      case 'video':
        if (!isLocalVideoSegment(segment)) return false;
        hasContent = true;
        break;
      case 'market-face':
        if (!hasMarketFaceMetadata(segment)) return false;
        hasContent = true;
        break;
      default:
        return false;
    }
  }
  return hasContent;
}

/** Maximum failed/in-flight forwarded messages retained in memory for same-session retry. */
const maxPendingForwards = 50;

type PendingForwardJob =
  | { kind: 'merged'; prepared: PreparedForwardSource }
  | { kind: 'single'; sourcePeer: Peer; sourceMessage: ChatMessage; localSegments: Segment[] };

function patchForwardResId(segments: readonly Segment[], forwardResId?: string) {
  if (!forwardResId) return undefined;
  let changed = false;
  const next = segments.map((segment) => {
    if (segment.type === 'forward' && !segment.resId) {
      changed = true;
      return { ...segment, resId: forwardResId };
    }
    return segment;
  });
  return changed ? next : undefined;
}

/**
 * Coordinates the lifecycle of locally initiated outgoing messages: optimistic persistence (`sending`), background
 * delivery and echo deduplication, `+1` repeat, single and merged forward, failed-message retry/deletion, and startup
 * interruption recovery.
 */
export class OutgoingCoordinator {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly faces: FaceService;
  private readonly images: ImageTransfer;
  private readonly records: RecordTransfer;
  private readonly videos: VideoTransfer;
  private readonly reactions: ReactionCoordinator;
  private readonly messages: MessageStoreAccess;
  private readonly pendingForwards = new Map<number, PendingForwardJob>();

  constructor(
    ctx: ChatContext,
    kysely: KyselyService,
    client: ChatClient,
    contacts: ContactService,
    faces: FaceService,
    images: ImageTransfer,
    records: RecordTransfer,
    videos: VideoTransfer,
    reactions: ReactionCoordinator,
    messages: MessageStoreAccess,
  ) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
    this.faces = faces;
    this.images = images;
    this.records = records;
    this.videos = videos;
    this.reactions = reactions;
    this.messages = messages;
  }

  private get db() {
    return this.kysely.db;
  }

  /** Saves the message as sending and returns it right away; the outcome follows as a `store/message` event. */
  async send(peer: Peer, segments: OutgoingSegment[]): Promise<ChatMessage> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    if (peer.scene === 'dataline') {
      if (!isSendableDatalinePeer(peer)) throw new AppError('bad_request', '暂不支持向此设备发送消息');
      assertDatalineSegments(segments);
    }
    if (this.contacts.isDeletedFriend(peer)) throw new AppError('precondition_failed', '已不是好友，无法发送消息');
    // Friend MsgPush truncates `clientSeq` to 16 bits, so stay within uint16 (1..65535).
    const clientSeq = randomInt(1, 0x10000);
    const random = randomInt(1, 2 ** 31 - 1);
    // In a group, the message goes out under the account's group card when the member list has it.
    const name = (peer.scene === 'group' && (await this.messages.senderName(peer, self.uin))) || self.nickname;
    const reply = segments.find((segment) => segment.type === 'reply');
    const quote = reply && (await this.localQuote(peer, reply.seq));
    const pinnedImages: string[] = [];
    const pinnedRecords: string[] = [];
    let row: MessageRow;
    try {
      const local: Segment[] = [];
      for (const segment of segments) {
        if (segment.type === 'image') local.push(await this.images.save(segment, pinnedImages));
        else if (segment.type === 'record') local.push(await this.records.save(segment, pinnedRecords));
        else if (segment.type === 'face') {
          local.push({
            type: 'face',
            faceId: segment.faceId,
            summary: this.faces.summaryOf(segment.faceId),
            isLarge: segment.isLarge ?? false,
          });
        } else local.push(...toLocalSegments([segment]));
      }
      const anchorSeq = await this.messages.latestSeq(peer);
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
          inline_keyboard: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    } finally {
      for (const fileName of pinnedImages) this.images.release(fileName);
      for (const fileName of pinnedRecords) this.records.release(fileName);
    }
    const message = toChatMessage(row);
    this.ctx.emit('store/message', message);
    this.deliver(message.id, peer, segments, clientSeq, random).catch((error: unknown) =>
      this.ctx.logger.error(`Cannot save the message sent to ${peer.scene} ${peer.uin}`, error),
    );
    return message;
  }

  /**
   * Commits a chunked staged video upload, persists an optimistic `sending` message right away, and awaits Highway
   * delivery while streaming byte progress back to the caller.
   */
  async sendStagedVideo(
    uploadId: string,
    onProgress?: (uploaded: number, total: number) => void,
  ): Promise<ChatMessage> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    const committed = await this.videos.commitSession(uploadId);
    const { peer, localSegment, pinnedFiles, buildOutgoing } = committed;
    const clientSeq = randomInt(1, 0x10000);
    const random = randomInt(1, 2 ** 31 - 1);
    let row: MessageRow;
    try {
      const name = (peer.scene === 'group' && (await this.messages.senderName(peer, self.uin))) || self.nickname;
      const anchorSeq = await this.messages.latestSeq(peer);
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
          segments: JSON.stringify([localSegment]),
          status: 'sending',
          outgoing: 1,
          client_seq: clientSeq,
          random,
          recall_operator_uin: null,
          recall_operator_name: null,
          recall_by_self: null,
          inline_keyboard: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    } catch (error) {
      for (const fileName of pinnedFiles) this.videos.release(fileName);
      this.videos
        .prune()
        .catch((pruneError: unknown) => this.ctx.logger.warn('Cannot prune uncommitted video files', pruneError));
      throw error;
    }
    for (const fileName of pinnedFiles) this.videos.release(fileName);

    const initial = toChatMessage(row);
    this.ctx.emit('store/message', initial);
    const delivery = await this.deliver(initial.id, peer, [buildOutgoing(onProgress)], clientSeq, random);
    if (!delivery.ok) throw delivery.error;
    return delivery.message ?? initial;
  }

  /** Repeats a group message whose locally preserved segments can all be sent again (optional reply, text, mentions, faces, images, and market faces). */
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
    if (!isRepeatableMessage(source)) {
      throw new AppError('bad_request', '该消息不支持 +1');
    }

    const clientSeq = randomInt(1, 0x10000);
    const random = randomInt(1, 2 ** 31 - 1);
    const name = (await this.messages.senderName(peer, self.uin)) || self.nickname;
    const anchorSeq = await this.messages.latestSeq(peer);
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
        inline_keyboard: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const [named] = await this.messages.withSenderNames(peer, [toChatMessage(row)]);
    const message = named ?? toChatMessage(row);
    this.ctx.emit('store/message', message);
    this.deliver(
      message.id,
      peer,
      () => this.resolveOutgoingSegments(source.segments, '该消息不支持 +1'),
      clientSeq,
      random,
    ).catch((error: unknown) =>
      this.ctx.logger.error(`Cannot save the message sent to ${peer.scene} ${peer.uin}`, error),
    );
    return message;
  }

  /** Bundles selected messages from `sourcePeer` into a merged-forward message sent to one or more `targetPeers`. */
  async forwardMerged(
    sourcePeer: Peer,
    messageIds: readonly number[],
    targetPeers: readonly Peer[],
  ): Promise<ChatMessage[]> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');

    const uniqueIds = [...new Set(messageIds)];
    if (uniqueIds.length === 0) throw new AppError('bad_request', '请先选择要转发的消息');
    if (uniqueIds.length > maxForwardMessages) {
      throw new AppError('bad_request', `一次最多合并转发 ${maxForwardMessages} 条消息`);
    }

    const uniqueTargets: Peer[] = [];
    const seenTargets = new Set<string>();
    for (const target of targetPeers) {
      const key = peerKey(target);
      if (seenTargets.has(key)) continue;
      seenTargets.add(key);
      uniqueTargets.push({ scene: target.scene, uin: target.uin });
    }
    if (uniqueTargets.length === 0) throw new AppError('bad_request', '请选择转发目标');
    if (uniqueTargets.length > maxForwardTargets) {
      throw new AppError('bad_request', `一次最多同时转发给 ${maxForwardTargets} 个会话`);
    }
    if (uniqueTargets.some((target) => target.scene === 'dataline')) {
      throw new AppError('bad_request', '暂不支持转发到此设备');
    }
    if (uniqueTargets.some((target) => this.contacts.isDeletedFriend(target))) {
      throw new AppError('precondition_failed', '已不是好友，无法转发消息');
    }

    const sourceRows = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', sourcePeer.scene)
      .where('peer_uin', '=', sourcePeer.uin)
      .where('id', 'in', uniqueIds)
      .execute();
    if (sourceRows.length !== uniqueIds.length) {
      throw new AppError('not_found', '部分所选消息已不存在');
    }

    const namedSources = await this.messages.withSenderNames(sourcePeer, sourceRows.map(toChatMessage), {
      resolveRemoteQuotes: true,
    });
    const ordered = namedSources.toSorted(compareMessages);
    if (ordered.some((message) => !isForwardableMessage(message))) {
      throw new AppError('bad_request', '所选消息包含不支持合并转发的内容');
    }

    const prepared = prepareForwardSource(sourcePeer, ordered, this.contacts, self.uin, self.nickname);
    const { meta } = prepared;
    const localForward: Segment = {
      type: 'forward',
      resId: '',
      title: meta.title,
      preview: [...meta.preview],
      summary: meta.summary,
    };

    // Download source media at most once across all targets; each target's `sendMessage` still re-uploads freshly.
    let sharedBundle: Promise<OutgoingForwardSegment> | undefined;
    const resolveBundle = () => {
      sharedBundle ??= this.buildForwardSegment(prepared);
      return sharedBundle;
    };

    const inserted: ChatMessage[] = [];
    for (const targetPeer of uniqueTargets) {
      const clientSeq = randomInt(1, 0x10000);
      const random = randomInt(1, 2 ** 31 - 1);
      const name =
        (targetPeer.scene === 'group' && (await this.messages.senderName(targetPeer, self.uin))) || self.nickname;
      const anchorSeq = await this.messages.latestSeq(targetPeer);
      const row = await this.db
        .insertInto('cecilia_messages')
        .values({
          scene: targetPeer.scene,
          peer_uin: targetPeer.uin,
          seq: null,
          anchor_seq: anchorSeq,
          time: Math.floor(Date.now() / 1000),
          sender_uin: self.uin,
          sender_name: name,
          segments: JSON.stringify([localForward]),
          status: 'sending',
          outgoing: 1,
          client_seq: clientSeq,
          random,
          recall_operator_uin: null,
          recall_operator_name: null,
          recall_by_self: null,
          inline_keyboard: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const [named] = await this.messages.withSenderNames(targetPeer, [toChatMessage(row)]);
      const message = named ?? toChatMessage(row);
      this.rememberPendingForward(message.id, { kind: 'merged', prepared });
      this.ctx.emit('store/message', message);
      this.deliver(
        message.id,
        targetPeer,
        async () => [await resolveBundle()],
        clientSeq,
        random,
        (result) => patchForwardResId([localForward], result.forwardResId),
      ).catch((error: unknown) =>
        this.ctx.logger.error(`Cannot save the forwarded message sent to ${targetPeer.scene} ${targetPeer.uin}`, error),
      );
      inserted.push(message);
    }
    return inserted;
  }

  /** Forwards one message from `sourcePeer` to one or more `targetPeers`, re-uploading rich media per target. */
  async forwardSingle(sourcePeer: Peer, messageId: number, targetPeers: readonly Peer[]): Promise<ChatMessage[]> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');

    const uniqueTargets: Peer[] = [];
    const seenTargets = new Set<string>();
    for (const target of targetPeers) {
      const key = peerKey(target);
      if (seenTargets.has(key)) continue;
      seenTargets.add(key);
      uniqueTargets.push({ scene: target.scene, uin: target.uin });
    }
    if (uniqueTargets.length === 0) throw new AppError('bad_request', '请选择转发目标');
    if (uniqueTargets.length > maxForwardTargets) {
      throw new AppError('bad_request', `一次最多同时转发给 ${maxForwardTargets} 个会话`);
    }
    if (uniqueTargets.some((target) => target.scene === 'dataline')) {
      throw new AppError('bad_request', '暂不支持转发到此设备');
    }
    if (uniqueTargets.some((target) => this.contacts.isDeletedFriend(target))) {
      throw new AppError('precondition_failed', '已不是好友，无法转发消息');
    }

    const sourceRow = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('id', '=', messageId)
      .where('scene', '=', sourcePeer.scene)
      .where('peer_uin', '=', sourcePeer.uin)
      .executeTakeFirst();
    if (!sourceRow) throw new AppError('not_found', '消息不存在');
    const [namedSource] = await this.messages.withSenderNames(sourcePeer, [toChatMessage(sourceRow)]);
    const source = namedSource ?? toChatMessage(sourceRow);
    if (!isSingleForwardableMessage(source)) {
      throw new AppError('bad_request', '该消息不支持转发');
    }

    const localSegments = await buildSingleForwardLocalSegments(
      source.segments,
      sourcePeer.scene === 'group' ? (uin) => this.messages.senderName(sourcePeer, uin) : undefined,
    );

    // Download source media at most once across all targets; each target's `sendMessage` re-uploads freshly.
    let sharedSegments: Promise<OutgoingSegment[]> | undefined;
    const resolvePayload = () => {
      sharedSegments ??= this.buildSingleForwardPayload(sourcePeer, source);
      return sharedSegments;
    };

    const inserted: ChatMessage[] = [];
    for (const targetPeer of uniqueTargets) {
      const clientSeq = randomInt(1, 0x10000);
      const random = randomInt(1, 2 ** 31 - 1);
      const name =
        (targetPeer.scene === 'group' && (await this.messages.senderName(targetPeer, self.uin))) || self.nickname;
      const anchorSeq = await this.messages.latestSeq(targetPeer);
      const row = await this.db
        .insertInto('cecilia_messages')
        .values({
          scene: targetPeer.scene,
          peer_uin: targetPeer.uin,
          seq: null,
          anchor_seq: anchorSeq,
          time: Math.floor(Date.now() / 1000),
          sender_uin: self.uin,
          sender_name: name,
          segments: JSON.stringify(localSegments),
          status: 'sending',
          outgoing: 1,
          client_seq: clientSeq,
          random,
          recall_operator_uin: null,
          recall_operator_name: null,
          recall_by_self: null,
          inline_keyboard: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const [named] = await this.messages.withSenderNames(targetPeer, [toChatMessage(row)]);
      const message = named ?? toChatMessage(row);
      this.rememberPendingForward(message.id, {
        kind: 'single',
        sourcePeer,
        sourceMessage: source,
        localSegments,
      });
      this.ctx.emit('store/message', message);
      this.deliver(message.id, targetPeer, resolvePayload, clientSeq, random, (result) =>
        patchForwardResId(localSegments, result.forwardResId),
      ).catch((error: unknown) =>
        this.ctx.logger.error(`Cannot save the forwarded message sent to ${targetPeer.scene} ${targetPeer.uin}`, error),
      );
      inserted.push(message);
    }
    return inserted;
  }

  /** Resends a locally failed outgoing message, moving it to the current tail while delivering. */
  async retry(peer: Peer, messageId: number): Promise<ChatMessage> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    if (peer.scene === 'dataline' && !isSendableDatalinePeer(peer)) {
      throw new AppError('bad_request', '暂不支持向此设备发送消息');
    }
    if (this.contacts.isDeletedFriend(peer)) throw new AppError('precondition_failed', '已不是好友，无法发送消息');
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
    const pendingForward = this.pendingForwards.get(messageId);
    if (!pendingForward && !canRetrySegments(peer, source.segments)) {
      throw new AppError('bad_request', '该消息不支持重新发送');
    }

    const clientSeq = randomInt(1, 0x10000);
    const random = randomInt(1, 2 ** 31 - 1);
    const anchorSeq = await this.messages.latestSeq(peer);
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
    const [named] = await this.messages.withSenderNames(peer, [toChatMessage(row)]);
    const message = named ?? toChatMessage(row);
    this.ctx.emit('store/message', message);
    this.deliver(
      message.id,
      peer,
      pendingForward
        ? pendingForward.kind === 'merged'
          ? async () => [await this.buildForwardSegment(pendingForward.prepared)]
          : () => this.buildSingleForwardPayload(pendingForward.sourcePeer, pendingForward.sourceMessage)
        : () => this.resolveOutgoingSegments(source.segments, '该消息不支持重新发送'),
      clientSeq,
      random,
      pendingForward
        ? (result) =>
            pendingForward.kind === 'merged'
              ? patchForwardResId(
                  [
                    {
                      type: 'forward',
                      resId: '',
                      title: pendingForward.prepared.meta.title,
                      preview: [...pendingForward.prepared.meta.preview],
                      summary: pendingForward.prepared.meta.summary,
                    },
                  ],
                  result.forwardResId,
                )
              : patchForwardResId(pendingForward.localSegments, result.forwardResId)
        : undefined,
    ).catch((error: unknown) =>
      this.ctx.logger.error(`Cannot save the message resent to ${peer.scene} ${peer.uin}`, error),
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
    this.pendingForwards.delete(messageId);
    const latest = await this.messages.latestMessage(peer);
    this.ctx.emit('store/message-deleted', { peer, id: messageId, latest });
    if (hasLocalImage(deleted.segments)) {
      this.images
        .prune()
        .catch((error: unknown) => this.ctx.logger.warn('Cannot prune images after deleting a failed message', error));
    }
    if (hasLocalRecord(deleted.segments)) {
      this.records
        .prune()
        .catch((error: unknown) => this.ctx.logger.warn('Cannot prune records after deleting a failed message', error));
    }
    if (hasLocalVideo(deleted.segments)) {
      this.videos
        .prune()
        .catch((error: unknown) => this.ctx.logger.warn('Cannot prune videos after deleting a failed message', error));
    }
  }

  /** Marks any messages left in `sending` from a previous run as `failed`, since their network requests are gone. */
  async failInterrupted() {
    await this.db
      .updateTable('cecilia_messages')
      .set({ status: 'failed' })
      // Literal predicate matches the `cecilia_messages_sending` partial index unconditionally.
      .where(sql<boolean>`status = 'sending' and seq is null`)
      .execute();
  }

  private async resolveOutgoingSegments(segments: readonly Segment[], unsupportedMessage: string) {
    const reply: OutgoingSegment[] = [];
    const body: OutgoingSegment[] = [];
    for (const segment of segments) {
      switch (segment.type) {
        case 'reply':
          if (reply.length === 0 && Number.isInteger(segment.seq) && segment.seq > 0) {
            reply.push({ type: 'reply', seq: segment.seq });
          }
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
          body.push(await this.images.readForOutgoing(segment));
          break;
        case 'record':
          body.push(await this.records.readForOutgoing(segment));
          break;
        case 'video':
          body.push(await this.videos.readForOutgoing(segment));
          break;
        case 'market-face':
          if (!hasMarketFaceMetadata(segment)) throw new AppError('bad_request', unsupportedMessage);
          body.push({
            type: 'market-face',
            emojiId: segment.emojiId,
            emojiPackageId: segment.emojiPackageId,
            key: segment.key,
            summary: segment.summary,
          });
          break;
        default:
          throw new AppError('bad_request', unsupportedMessage);
      }
    }
    return [...reply, ...body];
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

  private rememberPendingForward(messageId: number, job: PendingForwardJob) {
    this.pendingForwards.delete(messageId);
    this.pendingForwards.set(messageId, job);
    while (this.pendingForwards.size > maxPendingForwards) {
      const oldest = this.pendingForwards.keys().next().value;
      if (oldest === undefined) break;
      this.pendingForwards.delete(oldest);
    }
  }

  private buildForwardSegment(prepared: PreparedForwardSource) {
    return buildOutgoingForwardSegment(prepared, {
      ctx: this.ctx,
      client: this.client,
      images: this.images,
      resolveMentionName:
        prepared.sourcePeer.scene === 'group' ? (uin) => this.messages.senderName(prepared.sourcePeer, uin) : undefined,
    });
  }

  private buildSingleForwardPayload(sourcePeer: Peer, message: ChatMessage) {
    return buildSingleForwardSegments(sourcePeer, message, {
      ctx: this.ctx,
      client: this.client,
      images: this.images,
      resolveMentionName: sourcePeer.scene === 'group' ? (uin) => this.messages.senderName(sourcePeer, uin) : undefined,
    });
  }

  private async deliver(
    id: number,
    peer: Peer,
    segments: OutgoingSegment[] | (() => Promise<OutgoingSegment[]>),
    clientSeq: number,
    random: number,
    patchOnSuccess?: (result: SendResult) => Segment[] | undefined,
  ): Promise<{ ok: true; message?: ChatMessage } | { ok: false; error: unknown }> {
    let outcome: Updateable<MessageTable>;
    let failure: unknown;
    let failed = false;
    try {
      const resolved = typeof segments === 'function' ? await segments() : segments;
      const result = await this.client.sendMessage(peer, resolved, clientSeq, random);
      this.pendingForwards.delete(id);
      if (peer.scene === 'dataline') {
        await this.messages.finalizeSentDataline(
          id,
          peer,
          result.time || Math.floor(Date.now() / 1000),
          result.datalineDedupKey,
        );
        return { ok: true };
      }
      const patchedSegments = patchOnSuccess?.(result);
      outcome = {
        seq: result.seq,
        anchor_seq: null,
        time: result.time,
        status: 'sent',
        ...(patchedSegments ? { segments: JSON.stringify(patchedSegments) } : {}),
      };
    } catch (error) {
      this.ctx.logger.warn(`Cannot send to ${peer.scene} ${peer.uin}`, error);
      outcome = { status: 'failed' };
      failure = error;
      failed = true;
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
          this.pendingForwards.delete(id);
          const latest = await this.messages.latestMessage(peer);
          this.ctx.emit('store/message-deleted', { peer, id, latest });
        }
        return { ok: true };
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
    let finalMessage: ChatMessage | undefined;
    if (row) {
      if (row.status === 'sent' && row.seq !== null) {
        await this.messages.syncSearchRow(row);
      }
      const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(row)]);
      const saved = hydrated ?? toChatMessage(row);
      const [named] = await this.messages.withSenderNames(peer, [saved]);
      finalMessage = named ?? saved;
      this.ctx.emit('store/message', finalMessage);
    }
    if (failed) return { ok: false, error: failure };
    return { ok: true, ...(finalMessage ? { message: finalMessage } : {}) };
  }
}
