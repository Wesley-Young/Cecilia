import { serviceToken } from '@fraqjs/kernel';

import type { ChatStore } from '#core/chat-store/service.ts';
import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import type { ConversationService } from '#core/conversations/service.ts';
import type { ChatMessage, RemoteDatalineMessage } from '#core/model/message.ts';
import { type Peer, peerKey } from '#core/model/peer.ts';
import type {
  FriendSyncRange,
  GroupSyncRange,
  InfoSyncSnapshot,
  SyncFriendSession,
  SyncGroupNode,
} from '#core/model/sync.ts';
import type { SettingsStore } from '#core/settings/service.ts';

/** Maximum messages pulled per peer in a post-sync gap-fill batch (matches NTQQ's 30-message window). */
const gapFillWindow = 30;
/** Default cap on how many groups are gap-filled when the server omits `groupReplenishLimit`. */
const defaultGroupReplenishLimit = 20;
/** Hard cap on gap-filled groups per login so a cold start on huge accounts stays fast. */
const maxGroupReplenishLimit = 30;
/** Number of peers per batch sync RPC to keep packet sizes bounded. */
const batchChunkSize = 15;

/**
 * Coordinates post-online RegisterProxy info sync (`SsoInfoSync` / `InfoSyncPush`), persisting synced offline
 * messages, reconciling conversation rows and cross-device read state, and advancing the saved sync cursor.
 */
export class SyncService {
  static readonly token = serviceToken<SyncService>('cecilia/SyncService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly settings: SettingsStore;
  private readonly contacts: ContactService;
  private readonly store: ChatStore;
  private readonly conversations: ConversationService;
  private generation = 0;
  private syncing = false;
  private disposed = false;

  constructor(
    ctx: ChatContext,
    client: ChatClient,
    settings: SettingsStore,
    contacts: ContactService,
    store: ChatStore,
    conversations: ConversationService,
  ) {
    this.ctx = ctx;
    this.client = client;
    this.settings = settings;
    this.contacts = contacts;
    this.store = store;
    this.conversations = conversations;
  }

  get isSyncing(): boolean {
    return this.syncing;
  }

  private setSyncing(next: boolean) {
    if (this.syncing === next) return;
    this.syncing = next;
    if (!this.disposed) this.ctx.emit('sync/state', { syncing: next });
  }

  /** Invalidates any in-flight sync from a previous connection when login state changes. */
  onLoginStateChanged(online: boolean) {
    this.generation += 1;
    if (!online) {
      this.setSyncing(false);
      return;
    }
    this.setSyncing(true);
    void this.syncOnOnline(this.generation);
  }

  private isStale(generation: number): boolean {
    return this.disposed || this.generation !== generation || this.client.loginState.kind !== 'online';
  }

  private async syncOnOnline(generation: number) {
    try {
      const cursor = await this.settings.loadSyncCursor();
      if (this.isStale(generation)) return;

      // Fetch contacts and RegisterProxy info sync concurrently so contact names/masks are ready before writing rows.
      const contactsReady = Promise.all([
        this.contacts.listFriends().catch((error: unknown) => {
          this.ctx.logger.warn('Cannot refresh friends before applying info sync', error);
        }),
        this.contacts.listGroups().catch((error: unknown) => {
          this.ctx.logger.warn('Cannot refresh groups before applying info sync', error);
        }),
      ]);

      let snapshot: InfoSyncSnapshot;
      try {
        snapshot = await this.client.syncInfo(cursor);
      } catch (error) {
        this.ctx.logger.warn('Post-online info sync failed; falling back to pinned sync', error);
        await contactsReady;
        if (!this.isStale(generation)) {
          try {
            await this.conversations.syncPinned();
          } catch (pinError) {
            this.ctx.logger.warn('Cannot sync pinned conversations after info sync failure', pinError);
          }
          await this.conversations.flushPendingReads();
        }
        return;
      }

      await contactsReady;
      if (this.isStale(generation)) return;

      await this.applyFirstView(snapshot, generation);
      if (this.isStale(generation)) return;

      await this.conversations.flushPendingReads();
      if (this.isStale(generation)) return;

      // Advance the saved cursor only after first-view messages and conversations have landed in SQLite.
      try {
        await this.settings.saveSyncCursor(snapshot.cursor);
      } catch (error) {
        this.ctx.logger.warn('Cannot persist info sync cursor', error);
      }

      await this.replenishGaps(snapshot, generation);
    } finally {
      if (this.generation === generation) this.setSyncing(false);
    }
  }

  private async applyFirstView(snapshot: InfoSyncSnapshot, generation: number) {
    const unknownPeers = new Map<string, Peer>();
    const syncedPeers = new Map<string, Peer>();
    const trackUnknown = (peer: Peer) => {
      if (peer.uin <= 0) return;
      const known = peer.scene === 'friend' ? this.contacts.friend(peer.uin) : this.contacts.group(peer.uin);
      if (!known) unknownPeers.set(peerKey(peer), peer);
    };

    const groupBatches = new Map<number, { messages: ChatMessage[]; latest: ChatMessage | undefined }>();
    for (const batch of snapshot.groupMessages) {
      if (this.isStale(generation)) return;
      if (batch.groupUin <= 0) continue;
      const peer: Peer = { scene: 'group', uin: batch.groupUin };
      trackUnknown(peer);
      const ingested = await this.store.ingestSynced(peer, batch.messages);
      if (ingested.inserted) syncedPeers.set(peerKey(peer), peer);
      groupBatches.set(batch.groupUin, ingested);
    }

    const handledGroups = new Set<number>();
    for (const node of snapshot.groupNodes) {
      if (this.isStale(generation)) return;
      if (node.groupUin <= 0) continue;
      trackUnknown({ scene: 'group', uin: node.groupUin });
      handledGroups.add(node.groupUin);
      const batch = groupBatches.get(node.groupUin);
      const latest = batch
        ? batch.latest
        : (await this.store.ingestSynced({ scene: 'group', uin: node.groupUin }, [])).latest;
      await this.conversations.applySyncGroup(node, latest, batch?.messages ?? []);
    }

    for (const [groupUin, batch] of groupBatches) {
      if (this.isStale(generation)) return;
      if (handledGroups.has(groupUin) || !batch.latest) continue;
      await this.conversations.syncHistory(batch.latest);
    }

    for (const session of snapshot.friendSessions) {
      if (this.isStale(generation)) return;
      // Temporary sessions (c2cType !== 0) are not shown in Cecilia.
      if (session.c2cType !== 0 || session.peerUin <= 0) continue;
      const peer: Peer = { scene: 'friend', uin: session.peerUin };
      trackUnknown(peer);
      const ingested = await this.store.ingestSynced(peer, session.messages);
      if (ingested.inserted) syncedPeers.set(peerKey(peer), peer);
      await this.conversations.applySyncFriend(session, ingested.latest, ingested.messages);
    }

    const datalineByPeer = new Map<string, { peer: Peer; messages: RemoteDatalineMessage[] }>();
    for (const message of snapshot.datalineMessages) {
      const key = peerKey(message.peer);
      let entry = datalineByPeer.get(key);
      if (!entry) {
        entry = { peer: message.peer, messages: [] };
        datalineByPeer.set(key, entry);
      }
      entry.messages.push(message);
    }
    for (const { peer, messages } of datalineByPeer.values()) {
      if (this.isStale(generation)) return;
      const ingested = await this.store.ingestSyncedDataline(peer, messages);
      if (ingested.inserted) syncedPeers.set(peerKey(peer), peer);
      await this.conversations.applySyncDataline(peer, ingested.insertedMessages, ingested.latest);
    }

    if (this.isStale(generation)) return;
    if (syncedPeers.size > 0) {
      this.ctx.emit('store/messages-synced', { peers: [...syncedPeers.values()] });
    }
    if (snapshot.pinnedChats !== null) {
      for (const uin of snapshot.pinnedChats.friends) trackUnknown({ scene: 'friend', uin });
      for (const uin of snapshot.pinnedChats.groups) trackUnknown({ scene: 'group', uin });
      await this.conversations.applyPinned(snapshot.pinnedChats);
    } else {
      try {
        await this.conversations.syncPinned();
      } catch (error) {
        this.ctx.logger.warn('Cannot sync pinned conversations', error);
      }
    }

    for (const peer of unknownPeers.values()) {
      void this.contacts.ensurePeer(peer);
    }
  }

  /**
   * Pulls missing tail messages for active groups and incomplete friend sessions in batches so conversation previews
   * and unread messages catch up without waiting for the user to open each chat.
   */
  private async replenishGaps(snapshot: InfoSyncSnapshot, generation: number) {
    const pinnedGroups = new Set(snapshot.pinnedChats?.groups ?? []);
    const groupCandidates: Array<{ node: SyncGroupNode; range: GroupSyncRange }> = [];

    for (const node of snapshot.groupNodes) {
      if (this.isStale(generation)) return;
      if (node.groupUin <= 0 || node.lastMsgSeq <= 0) continue;
      if (node.allMsgExpired || node.noFurtherMsgs || node.msgMask === 'shield') continue;
      const localLatest = await this.store.latestSeq({ scene: 'group', uin: node.groupUin });
      if (localLatest >= node.lastMsgSeq) continue;
      const beginSeq = Math.max(1, localLatest + 1, node.lastMsgSeq - (gapFillWindow - 1));
      groupCandidates.push({
        node,
        range: { groupUin: node.groupUin, beginSeq, endSeq: node.lastMsgSeq },
      });
    }

    const groupLimit = Math.min(
      snapshot.groupReplenishLimit > 0 ? snapshot.groupReplenishLimit : defaultGroupReplenishLimit,
      maxGroupReplenishLimit,
    );
    groupCandidates.sort((a, b) => {
      const pinDiff = Number(pinnedGroups.has(b.node.groupUin)) - Number(pinnedGroups.has(a.node.groupUin));
      return pinDiff || b.node.lastMsgTime - a.node.lastMsgTime;
    });
    const selectedGroups = groupCandidates.slice(0, groupLimit);
    const groupNodeByUin = new Map(selectedGroups.map((item) => [item.node.groupUin, item.node]));

    for (let i = 0; i < selectedGroups.length; i += batchChunkSize) {
      if (this.isStale(generation)) return;
      const chunk = selectedGroups.slice(i, i + batchChunkSize).map((item) => item.range);
      try {
        const batches = await this.client.batchSyncGroupMessages(chunk);
        if (this.isStale(generation)) return;
        const syncedPeers = new Map<string, Peer>();
        for (const batch of batches) {
          const node = groupNodeByUin.get(batch.groupUin);
          if (!node || batch.messages.length === 0) continue;
          const peer: Peer = { scene: 'group', uin: batch.groupUin };
          const ingested = await this.store.ingestSynced(peer, batch.messages);
          if (ingested.inserted) syncedPeers.set(peerKey(peer), peer);
          await this.conversations.applySyncGroup(node, ingested.latest, ingested.messages);
        }
        if (syncedPeers.size > 0 && !this.isStale(generation)) {
          this.ctx.emit('store/messages-synced', { peers: [...syncedPeers.values()] });
        }
      } catch (error) {
        this.ctx.logger.warn(`Cannot batch-sync ${chunk.length} group gap(s)`, error);
      }
    }

    const friendCandidates: Array<{ session: SyncFriendSession; range: FriendSyncRange }> = [];
    for (const session of snapshot.friendSessions) {
      if (this.isStale(generation)) return;
      if (session.c2cType !== 0 || session.peerUin <= 0 || session.isComplete || session.lastMsgSeq <= 0) continue;
      const localLatest = await this.store.latestSeq({ scene: 'friend', uin: session.peerUin });
      if (localLatest >= session.lastMsgSeq) continue;
      const beginSeq = Math.max(1, localLatest + 1, session.lastMsgSeq - (gapFillWindow - 1));
      friendCandidates.push({
        session,
        range: { friendUin: session.peerUin, beginSeq, endSeq: session.lastMsgSeq },
      });
    }

    const friendSessionByUin = new Map(friendCandidates.map((item) => [item.session.peerUin, item.session]));
    for (let i = 0; i < friendCandidates.length; i += batchChunkSize) {
      if (this.isStale(generation)) return;
      const chunk = friendCandidates.slice(i, i + batchChunkSize).map((item) => item.range);
      try {
        const batches = await this.client.batchSyncFriendMessages(chunk);
        if (this.isStale(generation)) return;
        const syncedPeers = new Map<string, Peer>();
        for (const batch of batches) {
          const session = friendSessionByUin.get(batch.peerUin);
          if (!session || batch.messages.length === 0) continue;
          const peer: Peer = { scene: 'friend', uin: batch.peerUin };
          const ingested = await this.store.ingestSynced(peer, batch.messages);
          if (ingested.inserted) syncedPeers.set(peerKey(peer), peer);
          await this.conversations.applySyncFriend(session, ingested.latest, ingested.messages);
        }
        if (syncedPeers.size > 0 && !this.isStale(generation)) {
          this.ctx.emit('store/messages-synced', { peers: [...syncedPeers.values()] });
        }
      } catch (error) {
        this.ctx.logger.warn(`Cannot batch-sync ${chunk.length} friend gap(s)`, error);
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.generation += 1;
    this.syncing = false;
  }
}
