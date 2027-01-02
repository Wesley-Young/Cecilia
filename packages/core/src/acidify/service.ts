import {
  AcidifyClient as AcidifyProtocolClient,
  ConnectionStateDisconnected,
  ConnectionStateOnline,
  CoroutineScope,
  classifyError,
  type FriendSyncRangeInput,
  type GroupSyncRangeInput,
  LagrangeUrlSignProvider,
  PeerFriend,
  type ProtocolEvent,
  ProtocolEventDatalineMessageReceived,
  ProtocolEventDisconnected,
  ProtocolEventFriendCategoriesChanged,
  ProtocolEventFriendDeleted,
  ProtocolEventFriendDoNotDisturbChanged,
  ProtocolEventFriendNudge,
  ProtocolEventFriendRequestReceived,
  ProtocolEventFriendSpecialCareChanged,
  ProtocolEventGroupAdminChanged,
  ProtocolEventGroupDisbanded,
  ProtocolEventGroupEssenceMessageChanged,
  ProtocolEventGroupFileUploaded,
  ProtocolEventGroupInvitationPush,
  ProtocolEventGroupInvitedJoinRequestPush,
  ProtocolEventGroupJoinRequestPush,
  ProtocolEventGroupMemberDecreased,
  ProtocolEventGroupMemberIncreased,
  ProtocolEventGroupMsgMaskChanged,
  ProtocolEventGroupMuted,
  ProtocolEventGroupNameChanged,
  ProtocolEventGroupNudge,
  ProtocolEventGroupReactionChanged,
  ProtocolEventGroupSpecialTitleGranted,
  ProtocolEventGroupWholeMuted,
  ProtocolEventMailNotificationReceived,
  ProtocolEventMessageRecalled,
  ProtocolEventMessageReceived,
  ProtocolEventPinChanged,
  ProtocolEventReadReceipt,
  ProtocolEventSessionUpdated,
  ProtocolEventVoiceTranscribed,
  QrCodePollResultConfirmed,
  QrCodePollResultPending,
  QrCodeStatus,
  RecordFormat,
  type SignProvider,
  TicketRenewalResultRejected,
  TicketRenewalResultSuccess,
  TicketRenewalResultUnusualDevice,
  type VoiceTranscriptionRequestResult,
} from '@acidify/core';

import {
  ChatClient,
  type FaceDetailLookup,
  type FileDownloadLink,
  type FileDownloadTarget,
  type FileUploadResult,
  type FileUploadTarget,
  type LogoutOptions,
  type MediaUrlOptions,
  type PinnedPeers,
  type RecallReceipt,
  type SendResult,
} from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  type CollectionContent,
  type CollectionCreateResult,
  type CollectionCustomGroupList,
  type CollectionDeleteResult,
  type CollectionEditResult,
  type CollectionEmbeddedMediaUpload,
  type CollectionFileDownloadInfo,
  type CollectionFileInfo,
  type CollectionFullItem,
  type CollectionGroupMappingPage,
  type CollectionItem,
  type CollectionListOptions,
  type CollectionPage,
  type CollectionUserInfo,
  type CreateMediaCollectionInput,
  type CreateTextCollectionInput,
  collectionKindToRawType,
} from '#core/model/collection.ts';
import {
  type Friend,
  type FriendCategory,
  type Group,
  type GroupAnnouncement,
  type GroupAnnouncementImageInput,
  type GroupMember,
  type GroupMemberLevelInfo,
  type GroupMsgMask,
  isValidMuteDuration,
  maxMemberTitleBytes,
  type SendGroupAnnouncementInput,
  type UserProfile,
  utf8ByteLength,
} from '#core/model/contact.ts';
import type { GroupEssencePage } from '#core/model/essence.ts';
import type {
  AddCustomFaceResult,
  CustomFace,
  FaceDetailResult,
  MarketFace,
  MarketFacePackage,
  SystemFaceCatalog,
} from '#core/model/face.ts';
import type { GroupAlbumMediaPage, GroupAlbumPage } from '#core/model/group-album.ts';
import type { GroupFileList } from '#core/model/group-file.ts';
import type { DisconnectNotice, LoginState, QuickLoginCredentials } from '#core/model/login.ts';
import type { MailNotifySnapshot } from '#core/model/mail.ts';
import {
  datalineSessionDedupKey,
  type ForwardedMessage,
  type InlineKeyboardClickResult,
  type RemoteMessage,
} from '#core/model/message.ts';
import type { FriendNotification, GroupNotificationPage, GroupRequestType } from '#core/model/notification.ts';
import type { Peer } from '#core/model/peer.ts';
import {
  encodeSsoGetC2cMsgReq,
  encodeSsoGetGroupMsgReq,
  extractC2cRawMessages,
  extractGroupRawMessages,
  selectRawMessageBySeq,
} from '#core/model/protobuf.ts';
import type { ProtocolContextSnapshot, RawSsoPushPacket, RawSsoResponse } from '#core/model/protocol.ts';
import type {
  QzoneCommentPage,
  QzoneCommentRef,
  QzoneFeedCursor,
  QzoneFeedDetail,
  QzoneFeedPage,
  QzoneFeedRef,
  QzoneFeedTarget,
  QzoneReplyPage,
} from '#core/model/qzone.ts';
import type { ReactionUser } from '#core/model/reaction.ts';
import { maxImageSize, type OutgoingSegment, sniffImageFormat } from '#core/model/segment.ts';
import { type AccountSettings, isComplete, isFileSignUrl } from '#core/model/settings.ts';
import type {
  FriendSyncRange,
  GroupSyncRange,
  InfoSyncSnapshot,
  SyncCursor,
  SyncFriendMessages,
  SyncGroupMessages,
} from '#core/model/sync.ts';
import type { Secrets } from '#core/secrets/service.ts';
import type { SettingsStore } from '#core/settings/service.ts';
import { parsePcAppInfoProtocolFields, parsePcAppInfoSummary, resolveAppInfoJson } from './app-info.ts';
import { type DeferredFileSignProvider, type FileSignerIdentity, FileSignHost } from './file-sign.ts';
import type { IdentityCache } from './identities.ts';
import {
  fromCollectionContent,
  fromCollectionFileInfo,
  fromCollectionItem,
  fromCollectionMediaUpload,
  fromCollectionOrder,
  toCollectionContent,
  toCollectionCreateResult,
  toCollectionCustomGroupList,
  toCollectionDeleteResult,
  toCollectionEditResult,
  toCollectionFileDownloadInfo,
  toCollectionFullItem,
  toCollectionGroupMappingPage,
  toCollectionPage,
  toCollectionUserInfo,
} from './mapper/collection.ts';
import { toPeerFromModel, toPeerInput, toUinList } from './mapper/common.ts';
import {
  fromGroupMsgMask,
  toFriend,
  toFriendCategory,
  toGroup,
  toGroupAnnouncement,
  toGroupMember,
  toGroupMemberLevelInfo,
  toGroupMsgMask,
  toUserProfile,
} from './mapper/contact.ts';
import { toGroupEssencePage } from './mapper/essence.ts';
import {
  toCustomFace,
  toFaceDetailResult,
  toMarketFace,
  toMarketFacePackage,
  toSystemFaceCatalog,
} from './mapper/face.ts';
import { toGroupAlbumMediaPage, toGroupAlbumPage } from './mapper/group-album.ts';
import { toGroupFileList } from './mapper/group-file.ts';
import { toDataUrl, toDisconnectNotice, toQrCodeState } from './mapper/login.ts';
import { toIncomingMail, toMailNotifySnapshot } from './mapper/mail.ts';
import {
  fromRecallReceipt,
  toDatalineDeviceType,
  toDatalineMessage,
  toForwardedMessage,
  toFriendNudgeEvent,
  toGroupNudgeEvent,
  toInlineKeyboardClickResult,
  toReactionUser,
  toRemoteMessage,
} from './mapper/message.ts';
import { fromGroupRequestType, toFriendNotification, toGroupNotificationPage } from './mapper/notification.ts';
import {
  fromQzoneCommentRef,
  fromQzoneFeedRef,
  toQzoneCommentPage,
  toQzoneFeed,
  toQzoneFeedDetail,
  toQzoneReplyPage,
} from './mapper/qzone.ts';
import { fromImageFormat, toDatalineOutgoingSegments, toOutgoingSegments } from './mapper/segment.ts';
import { fromSyncCursor, toInfoSyncSnapshot, toSyncFriendMessages, toSyncGroupMessages } from './mapper/sync.ts';
import { MediaRKeyCache } from './rkey-cache.ts';
import {
  createFaceDetailProvider,
  createIdentityResolver,
  createLogCallback,
  createStreamMediaSource,
  toInt8Array,
} from './spi.ts';

import { join } from 'node:path';

const ssoGetC2cMsgCmd = 'trpc.msg.register_proxy.RegisterProxy.SsoGetC2cMsg';
const ssoGetGroupMsgCmd = 'trpc.msg.register_proxy.RegisterProxy.SsoGetGroupMsg';
const rawMessageFetchTimeoutMs = 10_000;
const announcementImageDownloadTimeoutMs = 15_000;

const sessionKey = 'session';
/** `ImgStore.BDHExpressionRoam` error code returned when the image is already in the account's favorite faces. */
const customFaceAlreadyExistsCode = -400005;
/** Poll interval for QR code state queries (1s). */
const qrQueryIntervalMs = 1_000;
/** Delays between reconnect attempts after going offline; the last one repeats. */
const retryDelays = [2_000, 5_000, 15_000, 60_000, 300_000];
/**
 * Minimum sleep duration before forcing a full session reconnect on wake-up. Exceeds acidify's 10s heartbeat interval
 * so brief screen locks do not churn an intact socket, while real sleep cycles always rebuild the connection and run
 * `InfoSync`.
 */
const resumeReconnectThresholdMs = 15_000;

class SessionExpiredError extends Error {
  constructor(message = '登录态已过期，请重新登录') {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

class UnexpectedUinError extends Error {
  readonly expectedUin: number;
  readonly actualUin: number;

  constructor(expectedUin: number, actualUin: number) {
    super(mismatchMessage(actualUin, expectedUin));
    this.name = 'UnexpectedUinError';
    this.expectedUin = expectedUin;
    this.actualUin = actualUin;
  }
}

const mismatchMessage = (actualUin: number | bigint, expectedUin: number | bigint) =>
  `登录的账号 ${actualUin} 与设置的 ${expectedUin} 不一致`;

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Subset of acidify's `PcSessionStore` JSON inspected locally without crossing into Kotlin objects. */
interface StoredPcSession {
  uin?: number;
  uid?: string;
  a2?: number[];
  d2?: number[];
  d2Key?: number[];
  tgtgt?: number[];
  encryptedA1?: number[];
  noPicSig?: number[];
  qrSig?: number[];
  guid?: number[];
  deviceName?: string;
  credentialsUpdatedAtEpochSeconds?: number | null;
}

interface ParsedSession {
  raw: string;
  data: StoredPcSession;
}

function parseSessionJson(raw: string): StoredPcSession | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    return parsed as StoredPcSession;
  } catch {
    return undefined;
  }
}

function extractSessionGuidHex(raw: string) {
  const parsed = parseSessionJson(raw);
  if (!Array.isArray(parsed?.guid) || parsed.guid.length === 0) return '';
  return Buffer.from(parsed.guid.map((byte) => byte & 0xff)).toString('hex');
}

function hasA2(session: StoredPcSession | undefined) {
  return Array.isArray(session?.a2) && session.a2.length > 0;
}

function hasA1(session: StoredPcSession | undefined) {
  return Array.isArray(session?.encryptedA1) && session.encryptedA1.length > 0;
}

function hasCredentials(session: StoredPcSession | undefined) {
  return hasA2(session) || hasA1(session);
}

function hasUsableSession(session: StoredPcSession | undefined, uin: number) {
  return session !== undefined && session.uin === uin && hasCredentials(session);
}

function clearSessionCredentialsJson(session: StoredPcSession) {
  const cleared: StoredPcSession = {
    ...session,
    uin: 0,
    uid: '',
    a2: [],
    d2: [],
    d2Key: Array<number>(16).fill(0),
    tgtgt: [],
    encryptedA1: [],
    noPicSig: [],
    qrSig: [],
    credentialsUpdatedAtEpochSeconds: null,
  };
  return JSON.stringify(cleared);
}

/** Validated settings needed to construct a fresh single-use `AcidifyClient` for each login attempt. */
interface ClientOptionsConfig {
  uin: number;
  signUrl: string;
  signToken: string;
  appInfoJson: string;
}

const voiceTranscriptionTimeoutMs = 30_000;

interface PendingVoiceTranscription {
  requestId: bigint;
  fileId: string | undefined;
  settled: boolean;
  timer: NodeJS.Timeout | undefined;
  resolve: (text: string) => void;
  reject: (error: AppError) => void;
}

/** One single-use protocol client and the coroutine scope it runs in; torn down on logout, offline, or settings change. */
interface Connection {
  client: AcidifyProtocolClient;
  scope: CoroutineScope;
  uin: number;
  unsubscribeEvents: () => void;
  unsubscribePushes: Map<string, () => void>;
  abortController: AbortController;
  terminalDisconnect?: DisconnectNotice;
  pendingTranscriptions: Set<PendingVoiceTranscription>;
  recentTranscriptions: Map<string, { text: string; at: number }>;
}

export interface AcidifyOptions {
  /** Optional local bridge URL forwarding Sign API calls through the host's configured proxy session. */
  signBridgeUrl?: string | undefined;
  /** Per-account profile directory for isolated persistent signer storage, or `null` when running in-memory. */
  profileDir?: string | null | undefined;
}

/**
 * ChatClient backed by `@acidify/core` v2's stateless PC protocol client. A fresh client is created for each login
 * attempt and destroyed on logout, offline, failure, or settings change; events from a replaced client are ignored.
 */
export class AcidifyClient extends ChatClient {
  private state: LoginState = { kind: 'unconfigured', message: '请先完成账号设置' };
  private config: ClientOptionsConfig | undefined;
  private connection: Connection | undefined;
  private hasSession = false;
  private loggingIn: Promise<void> | undefined;
  private generation = 0;
  private retries = 0;
  private readonly lastCustomFaceDescs = new Map<string, string>();
  private readonly rkeys = new MediaRKeyCache();
  private readonly pushListeners = new Map<string, Set<(packet: RawSsoPushPacket) => void>>();
  private retryTimer: NodeJS.Timeout | undefined;
  private lastDisconnectNoticeAt = 0;
  private transcriptionRequestSeq = Math.floor(Math.random() * 0x7fff_0000);
  private disposed = false;
  private faceDetailLookup: FaceDetailLookup | undefined;
  private readonly ctx: ChatContext;
  private readonly secrets: Secrets;
  private readonly settings: SettingsStore;
  private readonly identities: IdentityCache;
  private readonly signBridgeUrl: string | undefined;
  private readonly fileSign: FileSignHost;

  constructor(
    ctx: ChatContext,
    secrets: Secrets,
    settings: SettingsStore,
    identities: IdentityCache,
    options: AcidifyOptions = {},
  ) {
    super();
    this.ctx = ctx;
    this.secrets = secrets;
    this.settings = settings;
    this.identities = identities;
    this.signBridgeUrl = options.signBridgeUrl;
    this.fileSign = new FileSignHost({
      logger: ctx.logger,
      getClient: () => this.connection?.client,
      dataDir: options.profileDir ? join(options.profileDir, 'signer') : null,
    });
  }

  get loginState(): LoginState {
    return this.state;
  }

  override get selfUid(): string | undefined {
    const client = this.connection?.client;
    if (!client || this.state.kind !== 'online') return undefined;
    try {
      return client.uid || undefined;
    } catch {
      return undefined;
    }
  }

  override recordIdentities(entries: readonly { uin: number; uid: string }[]): void {
    for (const entry of entries) {
      this.identities.record(entry.uin, entry.uid);
    }
  }

  override setFaceDetailLookup(lookup: FaceDetailLookup): void {
    this.faceDetailLookup = lookup;
  }

  /** Preloads the persisted uin <-> uid cache into memory after database migrations finish. */
  async loadIdentities(): Promise<void> {
    await this.identities.load();
  }

  async applySettings(settings: AccountSettings) {
    this.generation += 1;
    this.loggingIn = undefined;
    const generation = this.generation;
    await this.disconnect();
    if (this.disposed || this.generation !== generation) return;

    const appInfoJson = resolveAppInfoJson(settings.appInfo, settings.customAppInfo);
    if (!isComplete(settings) || settings.uin === null) {
      await this.fileSign.clear();
      if (this.disposed || this.generation !== generation) return;
      this.config = undefined;
      this.hasSession = false;
      this.setState({ kind: 'unconfigured', message: '请先完成账号设置' });
      return;
    }
    if (!appInfoJson) {
      await this.fileSign.clear();
      if (this.disposed || this.generation !== generation) return;
      this.config = undefined;
      this.hasSession = false;
      this.setState({ kind: 'unconfigured', message: '所选的协议版本已不可用，请重新选择' });
      return;
    }

    await this.fileSign.syncSettings(settings.signUrl, parsePcAppInfoSummary(appInfoJson));
    if (this.disposed || this.generation !== generation) return;

    this.config = {
      uin: settings.uin,
      signUrl: settings.signUrl,
      signToken: settings.signToken,
      appInfoJson,
    };
    const saved = await this.loadSession(settings.uin);
    const autoLogin = await this.settings.isAutoLogin();
    if (this.disposed || this.generation !== generation) return;
    this.hasSession = hasUsableSession(saved?.data, settings.uin);
    this.retries = 0;
    this.setState({ kind: 'idle', withSession: this.hasSession });
    // A saved session logs in by itself unless the user explicitly logged out.
    if (this.hasSession && autoLogin) void this.login();
  }

  private async readRawSession(): Promise<ParsedSession | undefined> {
    const saved = await this.secrets.get(sessionKey);
    if (!saved) return undefined;
    const parsed = parseSessionJson(saved);
    if (!parsed) {
      this.ctx.logger.warn('Cannot parse the saved session; dropping it');
      await this.secrets.delete(sessionKey);
      return undefined;
    }
    return { raw: saved, data: parsed };
  }

  /**
   * Loads the profile's stored session JSON, preserving its device identity (`guid` and `deviceName`). If saved
   * credentials belong to another UIN, clears only the credentials so the device identity remains stable.
   */
  private async loadSession(uin: number): Promise<ParsedSession | undefined> {
    const session = await this.readRawSession();
    if (!session) return undefined;
    if (session.data.uin && session.data.uin !== uin) {
      const clearedRaw = clearSessionCredentialsJson(session.data);
      await this.secrets.set(sessionKey, clearedRaw);
      const clearedData = parseSessionJson(clearedRaw);
      return clearedData ? { raw: clearedRaw, data: clearedData } : undefined;
    }
    return session;
  }

  /** Clears login tickets from the stored session while keeping the profile's device `guid` and `deviceName`. */
  private async clearSavedCredentials(existingJson?: string) {
    const existing = existingJson ? parseSessionJson(existingJson) : (await this.readRawSession())?.data;
    if (!existing) return;
    await this.secrets.set(sessionKey, clearSessionCredentialsJson(existing));
  }

  private async createConnection(config: ClientOptionsConfig, sessionJson?: string): Promise<Connection> {
    const scope = new CoroutineScope(true);
    let signProvider: SignProvider;
    let fileSignHandle: DeferredFileSignProvider | undefined;
    if (isFileSignUrl(config.signUrl)) {
      fileSignHandle = this.fileSign.createDeferredProvider(config.uin);
      signProvider = fileSignHandle.provider;
    } else {
      const signUrl = this.signBridgeUrl
        ? `${this.signBridgeUrl}/${Buffer.from(config.signUrl, 'utf8').toString('base64url')}`
        : config.signUrl;
      signProvider = new LagrangeUrlSignProvider(scope, signUrl, config.signToken, BigInt(config.uin));
    }
    const client = AcidifyProtocolClient.createPc({
      appInfoJson: config.appInfoJson,
      sessionJson: sessionJson ?? null,
      signProvider,
      scope,
      identityResolver: createIdentityResolver(this.identities),
      faceDetailProvider: createFaceDetailProvider(() => this.faceDetailLookup),
      minLogLevel: 'INFO',
      onLog: createLogCallback(this.ctx.logger),
    });

    if (fileSignHandle) {
      const appInfo = parsePcAppInfoSummary(config.appInfoJson);
      const identity: FileSignerIdentity = {
        uin: config.uin,
        guid: extractSessionGuidHex(client.sessionJson()),
        qua: appInfo.qua,
        version: appInfo.version,
        subAppId: appInfo.subAppId,
        qimei36: null,
      };
      try {
        await fileSignHandle.ready(config.signUrl, identity, client);
      } catch (error) {
        await client.close().catch(() => {});
        scope.cancel();
        throw error;
      }
    }

    const abortController = new AbortController();
    const connection: Connection = {
      client,
      scope,
      uin: config.uin,
      unsubscribeEvents: () => {},
      unsubscribePushes: new Map(),
      abortController,
      pendingTranscriptions: new Set(),
      recentTranscriptions: new Map(),
    };

    connection.unsubscribeEvents = client.onEvent((event) => {
      if (this.connection !== connection || this.disposed) return;
      void this.handleProtocolEvent(connection, event).catch((error: unknown) => {
        this.ctx.logger.warn(`Error handling protocol event ${event.type}`, error);
      });
    });

    for (const command of this.pushListeners.keys()) {
      this.attachPushCommand(connection, command);
    }

    return connection;
  }

  private async resolveEventUin(
    connection: Connection,
    uin: bigint | null | undefined,
    uid: string | null | undefined,
  ) {
    if (uin != null && uin > 0n) {
      const value = Number(uin);
      if (uid) this.identities.record(value, uid);
      return value;
    }
    if (!uid) return undefined;
    const cached = this.identities.getUin(uid);
    if (cached !== undefined) return cached;
    try {
      const info = await connection.client.contacts.fetchUserInfoByUid(uid);
      if (this.connection !== connection || this.disposed) return undefined;
      if (info.uin > 0n) {
        const resolved = Number(info.uin);
        this.identities.record(resolved, uid);
        return resolved;
      }
    } catch (error) {
      this.ctx.logger.debug(`Cannot resolve uin for uid ${uid}: ${describe(error)}`);
    }
    return undefined;
  }

  private async resolvePeer(
    connection: Connection,
    rawPeer: ProtocolEventPinChanged['peer'],
  ): Promise<Peer | undefined> {
    const mapped = toPeerFromModel(rawPeer);
    if (!mapped) return undefined;
    if (mapped.uin > 0) return mapped;
    if (rawPeer instanceof PeerFriend && rawPeer.uid) {
      const resolved = await this.resolveEventUin(connection, null, rawPeer.uid);
      if (resolved) return { scene: 'friend', uin: resolved };
    }
    return undefined;
  }

  private async handleProtocolEvent(connection: Connection, event: ProtocolEvent) {
    const current = () => this.connection === connection && !this.disposed;

    if (event instanceof ProtocolEventSessionUpdated) {
      const parsed = parseSessionJson(event.session);
      if (!parsed || parsed.uin !== connection.uin) return;
      this.hasSession = hasCredentials(parsed);
      await this.secrets
        .set(sessionKey, event.session)
        .catch((error: unknown) => this.ctx.logger.error('Cannot save the session', error));
      return;
    }

    if (event instanceof ProtocolEventDisconnected) {
      if (!current()) return;
      if (!event.reconnectable) {
        const notice = toDisconnectNotice(event, this.nextDisconnectNoticeAt());
        connection.terminalDisconnect = notice;
        if (this.state.kind === 'online') {
          this.handleTerminalDisconnect(connection, notice);
        }
        return;
      }
      if (this.state.kind !== 'online') return;
      // Tear down the single-use client right away; the scheduled retry builds a fresh instance.
      void this.destroyConnection(connection, false);
      this.scheduleRetry(event.reason);
      return;
    }

    if (event instanceof ProtocolEventMessageReceived) {
      const message = toRemoteMessage(event.message);
      if (message) this.ctx.emit('client/message', message);
      return;
    }

    if (event instanceof ProtocolEventDatalineMessageReceived) {
      const message = toDatalineMessage(event.message);
      if (message) this.ctx.emit('client/dataline-message', message);
      return;
    }

    if (event instanceof ProtocolEventMessageRecalled) {
      const peer = await this.resolvePeer(connection, event.peer);
      if (!peer || !current()) return;
      const operatorUin = await this.resolveEventUin(connection, event.operatorUin, event.operatorUid);
      if (!current()) return;
      this.ctx.emit('client/recall', {
        peer,
        seq: Number(event.sequence),
        operatorUin,
      });
      return;
    }

    if (event instanceof ProtocolEventReadReceipt) {
      const peer = await this.resolvePeer(connection, event.peer);
      if (!peer || !current()) return;
      const readSeq = Number(event.readSequence);
      const readTime = Number(event.readTime);
      if (peer.scene === 'friend' && (readSeq > 0 || readTime > 0)) {
        this.ctx.emit('client/read', { peer, readSeq, readTime });
      } else if (peer.scene === 'group' && readSeq > 0) {
        this.ctx.emit('client/read', { peer, readSeq, readTime: 0 });
      }
      return;
    }

    if (event instanceof ProtocolEventPinChanged) {
      const peer = await this.resolvePeer(connection, event.peer);
      if (peer && current()) this.ctx.emit('client/pin', { peer, pinned: event.isPinned });
      return;
    }

    if (event instanceof ProtocolEventFriendDoNotDisturbChanged) {
      const uin = await this.resolveEventUin(connection, event.friendUin, event.friendUid);
      if (uin && current()) {
        this.ctx.emit('client/friend-dnd', { uin, doNotDisturb: event.enabled });
      }
      return;
    }

    if (event instanceof ProtocolEventFriendSpecialCareChanged) {
      if (typeof event.isSpecialCare === 'boolean') {
        const uin = await this.resolveEventUin(connection, event.friendUin, event.friendUid);
        if (uin && current()) {
          this.ctx.emit('client/friend-special-care', { uin, specialCare: event.isSpecialCare });
        }
      }
      return;
    }

    if (event instanceof ProtocolEventFriendCategoriesChanged) {
      this.ctx.emit('client/friend-categories-changed', undefined);
      return;
    }

    if (event instanceof ProtocolEventFriendDeleted) {
      const uin = await this.resolveEventUin(connection, event.friendUin, event.friendUid);
      if (uin && current()) {
        this.ctx.emit('client/friend-deleted', { uin });
      }
      return;
    }

    if (event instanceof ProtocolEventFriendRequestReceived) {
      this.ctx.emit('client/friend-request', undefined);
      return;
    }

    if (event instanceof ProtocolEventGroupJoinRequestPush) {
      this.ctx.emit('client/group-notification', { kind: 'join-request' });
      return;
    }

    if (event instanceof ProtocolEventGroupInvitedJoinRequestPush) {
      this.ctx.emit('client/group-notification', { kind: 'invited-join-request' });
      return;
    }

    if (event instanceof ProtocolEventGroupInvitationPush) {
      this.ctx.emit('client/group-notification', { kind: 'invitation' });
      return;
    }

    if (event instanceof ProtocolEventGroupDisbanded) {
      this.ctx.emit('client/group-notification', { kind: 'disband' });
      return;
    }

    if (event instanceof ProtocolEventGroupAdminChanged) {
      const uin = await this.resolveEventUin(connection, event.userUin, event.userUid);
      if (uin && current()) {
        this.ctx.emit('client/group-admin', {
          group: Number(event.groupUin),
          uin,
          role: event.isSet ? 'admin' : 'member',
        });
      }
      return;
    }

    if (event instanceof ProtocolEventGroupSpecialTitleGranted) {
      this.ctx.emit('client/group-title', {
        group: Number(event.groupUin),
        uin: Number(event.userUin),
        title: event.specialTitle,
      });
      return;
    }

    if (event instanceof ProtocolEventGroupMemberIncreased) {
      const [userUin, operatorUin, invitorUin] = await Promise.all([
        this.resolveEventUin(connection, event.userUin, event.userUid),
        this.resolveEventUin(connection, event.operatorUin, event.operatorUid),
        this.resolveEventUin(connection, event.invitorUin, event.invitorUid),
      ]);
      if (userUin && current()) {
        this.ctx.emit('client/group-member-increase', {
          group: Number(event.groupUin),
          uin: userUin,
          operatorUin,
          invitorUin,
        });
      }
      return;
    }

    if (event instanceof ProtocolEventGroupMemberDecreased) {
      const uin = await this.resolveEventUin(connection, event.userUin, event.userUid);
      if (uin && current()) {
        this.ctx.emit('client/group-member-decrease', {
          group: Number(event.groupUin),
          uin,
        });
      }
      return;
    }

    if (event instanceof ProtocolEventGroupMuted) {
      const [userUin, operatorUin] = await Promise.all([
        this.resolveEventUin(connection, event.userUin, event.userUid),
        this.resolveEventUin(connection, event.operatorUin, event.operatorUid),
      ]);
      if (userUin && current()) {
        this.ctx.emit('client/group-mute', {
          group: Number(event.groupUin),
          userUin,
          operatorUin: operatorUin ?? 0,
          duration: event.durationSeconds,
        });
      }
      return;
    }

    if (event instanceof ProtocolEventGroupWholeMuted) {
      const operatorUin = await this.resolveEventUin(connection, event.operatorUin, event.operatorUid);
      if (!current()) return;
      this.ctx.emit('client/group-whole-mute', {
        group: Number(event.groupUin),
        operatorUin: operatorUin ?? 0,
        isMute: event.isMute,
      });
      return;
    }

    if (event instanceof ProtocolEventGroupNameChanged) {
      this.ctx.emit('client/group-name', {
        group: Number(event.groupUin),
        name: event.name,
      });
      return;
    }

    if (event instanceof ProtocolEventGroupMsgMaskChanged) {
      const groupUin = Number(event.groupUin);
      if (event.msgMask != null) {
        this.ctx.emit('client/group-msg-mask', { group: groupUin, msgMask: toGroupMsgMask(event.msgMask) });
        return;
      }
      // Server 0x2DC type 17 notifications omit the new mask value; fetch the authoritative group list to read it.
      const groups = await connection.client.groups.fetchGroups();
      if (!current()) return;
      const updated = groups.find((item) => Number(item.uin) === groupUin);
      if (updated) {
        this.ctx.emit('client/group-msg-mask', { group: groupUin, msgMask: toGroupMsgMask(updated.msgMask) });
      }
      return;
    }

    if (event instanceof ProtocolEventGroupReactionChanged) {
      if (!event.code) return;
      const userUin = await this.resolveEventUin(connection, event.userUin, event.userUid);
      if (!current()) return;
      this.ctx.emit('client/group-reaction', {
        group: Number(event.groupUin),
        seq: Number(event.sequence),
        userUin: userUin ?? 0,
        code: event.code,
        type: event.reactionType,
        isAdd: event.isAdd,
      });
      return;
    }

    if (event instanceof ProtocolEventGroupEssenceMessageChanged) {
      this.ctx.emit('client/group-essence', {
        group: Number(event.groupUin),
        seq: Number(event.sequence),
        operatorUin: Number(event.operatorUin),
        isSet: event.isSet,
      });
      return;
    }

    if (event instanceof ProtocolEventGroupFileUploaded) {
      this.ctx.emit('client/group-files', { group: Number(event.groupUin) });
      return;
    }

    if (event instanceof ProtocolEventFriendNudge) {
      const self = this.self;
      if (self) this.ctx.emit('client/nudge', toFriendNudgeEvent(event, self.uin));
      return;
    }

    if (event instanceof ProtocolEventGroupNudge) {
      const self = this.self;
      if (self) this.ctx.emit('client/nudge', toGroupNudgeEvent(event, self.uin));
      return;
    }

    if (event instanceof ProtocolEventVoiceTranscribed) {
      this.handleVoiceTranscribed(connection, event);
      return;
    }

    if (event instanceof ProtocolEventMailNotificationReceived) {
      const mail = toIncomingMail(event.notification, connection.uin);
      if (mail) this.ctx.emit('client/mail', mail);
    }
  }

  private nextTranscriptionRequestId() {
    this.transcriptionRequestSeq = (this.transcriptionRequestSeq % 0x7fff_fffe) + 1;
    return BigInt(this.transcriptionRequestSeq);
  }

  private pruneRecentTranscriptions(connection: Connection, now: number) {
    for (const [fileId, entry] of connection.recentTranscriptions) {
      if (now - entry.at > voiceTranscriptionTimeoutMs) connection.recentTranscriptions.delete(fileId);
    }
  }

  private takeRecentTranscription(connection: Connection, fileId: string) {
    const now = Date.now();
    this.pruneRecentTranscriptions(connection, now);
    const entry = connection.recentTranscriptions.get(fileId);
    if (!entry) return undefined;
    connection.recentTranscriptions.delete(fileId);
    return entry.text;
  }

  private handleVoiceTranscribed(connection: Connection, event: ProtocolEventVoiceTranscribed) {
    const text = event.text.trim();
    let matched = false;
    for (const pending of [...connection.pendingTranscriptions]) {
      const sameRequest = event.requestId > 0n && pending.requestId === event.requestId;
      const sameFile = event.fileId !== '' && pending.fileId === event.fileId;
      if (sameRequest || sameFile) {
        pending.resolve(text);
        matched = true;
      }
    }
    if (!matched && event.fileId) {
      const now = Date.now();
      this.pruneRecentTranscriptions(connection, now);
      connection.recentTranscriptions.set(event.fileId, { text, at: now });
    }
  }

  /** Goes offline (when requested), closes transport/HTTP resources, and cancels the coroutine scope. */
  private async destroyConnection(connection: Connection, sendOffline = true) {
    if (this.connection === connection) {
      this.connection = undefined;
      this.rkeys.clear();
      this.fileSign.setOnline(false);
    }
    connection.abortController.abort();
    connection.unsubscribeEvents();
    for (const unsub of connection.unsubscribePushes.values()) unsub();
    connection.unsubscribePushes.clear();
    const disconnectError = new AppError('precondition_failed', '连接已断开');
    for (const pending of [...connection.pendingTranscriptions]) {
      pending.reject(disconnectError);
    }
    connection.pendingTranscriptions.clear();
    connection.recentTranscriptions.clear();
    try {
      if (sendOffline && connection.client.connectionState instanceof ConnectionStateOnline) {
        await connection.client.auth.offline();
      }
    } catch (error) {
      this.ctx.logger.warn('Cannot go offline cleanly', error);
    }
    try {
      await connection.client.close();
    } catch (error) {
      this.ctx.logger.debug(`Cannot close acidify client cleanly: ${describe(error)}`);
    } finally {
      connection.scope.cancel();
    }
  }

  /** Detaches the active connection without waiting for network teardown, so a hung attempt cannot block a new one. */
  private abandonConnection() {
    const connection = this.connection;
    if (!connection) return;
    this.connection = undefined;
    this.rkeys.clear();
    this.fileSign.setOnline(false);
    connection.abortController.abort();
    connection.unsubscribeEvents();
    for (const unsub of connection.unsubscribePushes.values()) unsub();
    connection.unsubscribePushes.clear();
    const disconnectError = new AppError('precondition_failed', '连接已断开');
    for (const pending of [...connection.pendingTranscriptions]) {
      pending.reject(disconnectError);
    }
    connection.pendingTranscriptions.clear();
    connection.recentTranscriptions.clear();
    void connection.client
      .close()
      .catch((error: unknown) => this.ctx.logger.debug(`Cannot close acidify client cleanly: ${describe(error)}`))
      .finally(() => connection.scope.cancel());
  }

  /** Detaches and stops the active client connection, cancelling any scheduled reconnect. */
  private async disconnect(sendOffline = true) {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const connection = this.connection;
    if (!connection) return;
    await this.destroyConnection(connection, sendOffline);
  }

  override reconnect(): Promise<void> {
    if (this.disposed || !this.config || !this.hasSession) return Promise.resolve();
    if (this.state.kind !== 'offline' && this.state.kind !== 'logging-in') return Promise.resolve();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retries = 0;
    if (this.loggingIn) {
      this.generation += 1;
      this.loggingIn = undefined;
      this.abandonConnection();
    }
    return this.retryLogin(false);
  }

  login(): Promise<void> {
    if (this.disposed || !this.config || this.state.kind === 'online') return Promise.resolve();
    if (!this.loggingIn) {
      const attempt = this.doLogin(false).finally(() => {
        if (this.loggingIn === attempt) this.loggingIn = undefined;
      });
      this.loggingIn = attempt;
    }
    return this.loggingIn;
  }

  private retryLogin(sendOfflineOnDisconnect = false) {
    if (this.disposed || !this.config || this.state.kind === 'online') return Promise.resolve();
    if (!this.loggingIn) {
      const attempt = this.doLogin(true, sendOfflineOnDisconnect).finally(() => {
        if (this.loggingIn === attempt) this.loggingIn = undefined;
      });
      this.loggingIn = attempt;
    }
    return this.loggingIn;
  }

  override handleSystemResume(sleepMs?: number): void {
    if (this.disposed || !this.config) return;
    if (this.state.kind === 'offline') {
      if (this.state.retryAt === null) return;
      this.ctx.logger.info('System resumed while offline; retrying login immediately');
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retries = 0;
      void this.retryLogin(false);
      return;
    }
    const longSleep = sleepMs === undefined || sleepMs >= resumeReconnectThresholdMs;
    if (!longSleep) return;
    if (this.state.kind === 'online' || (this.state.kind === 'logging-in' && this.state.withSession)) {
      const duration = sleepMs === undefined ? 'unknown duration' : `${Math.round(sleepMs / 1000)}s`;
      this.ctx.logger.info(`System resumed after ${duration}; reconnecting session to sync missed messages`);
      this.generation += 1;
      this.loggingIn = undefined;
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retries = 0;
      const attempt = this.doLogin(true, false).finally(() => {
        if (this.loggingIn === attempt) this.loggingIn = undefined;
      });
      this.loggingIn = attempt;
    }
  }

  private sleep(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve(true);
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async ensureConnected(client: AcidifyProtocolClient) {
    if (client.connectionState instanceof ConnectionStateDisconnected) {
      await client.connect();
    }
  }

  private async qrCodeLogin(connection: Connection, unusualSig?: Int8Array) {
    const pcAuth = connection.client.pcAuth;
    if (!pcAuth) throw new Error('PC authentication is unavailable');
    const current = () => this.connection === connection && !this.disposed;

    await this.ensureConnected(connection.client);
    if (!current()) return;

    const session = await pcAuth.fetchQrCode(unusualSig ?? null);
    if (!current()) return;

    this.setState({
      kind: 'qrcode',
      image: toDataUrl(session.png),
      url: session.url || undefined,
      state: 'waiting',
    });

    const expectedUin = BigInt(connection.uin);
    while (current()) {
      const waited = await this.sleep(qrQueryIntervalMs, connection.abortController.signal);
      if (!waited || !current()) return;

      const poll = await pcAuth.queryQrCodeState(session, true);
      if (!current()) return;

      if (poll instanceof QrCodePollResultConfirmed) {
        if (poll.uin !== expectedUin) {
          throw new UnexpectedUinError(connection.uin, Number(poll.uin));
        }
        await pcAuth.completeQrLogin(poll, unusualSig ?? null);
        if (!current()) return;
        await pcAuth.online();
        return;
      }

      if (poll instanceof QrCodePollResultPending) {
        if (poll.scannedUin != null && poll.scannedUin > 0n && poll.scannedUin !== expectedUin) {
          throw new UnexpectedUinError(connection.uin, Number(poll.scannedUin));
        }
        const qrState = toQrCodeState(poll.status);
        if (qrState && this.state.kind === 'qrcode' && this.state.state !== qrState) {
          this.setState({ ...this.state, state: qrState });
        }
        if (poll.status === QrCodeStatus.EXPIRED) {
          throw new Error('二维码已过期，请重新登录');
        }
        if (poll.status === QrCodeStatus.CANCELLED) {
          throw new Error('已取消扫码登录');
        }
      }
    }
  }

  /**
   * Authenticates using saved tickets without falling back to an unsolicited QR code on transient network errors
   * (such as Wi-Fi still associating after system wake-up). Only explicit server ticket rejections advance to
   * EasyLogin or (on user-initiated login) QR code login.
   */
  private async authenticateSession(
    connection: Connection,
    saved: StoredPcSession | undefined,
    autoReconnect: boolean,
  ) {
    const pcAuth = connection.client.pcAuth;
    if (!pcAuth) throw new Error('PC authentication is unavailable');

    await this.ensureConnected(connection.client);
    if (this.connection !== connection || this.disposed) return;

    if (hasA2(saved)) {
      try {
        await pcAuth.online();
        return;
      } catch (error) {
        const info = classifyError(error);
        if (info.kind !== 'online' && info.kind !== 'service') {
          throw error;
        }
        this.ctx.logger.warn('Saved session rejected; attempting ticket renewal', error);
      }
    }

    if (hasA1(saved)) {
      const renewal = await pcAuth.renewTickets();
      if (this.connection !== connection || this.disposed) return;
      if (renewal instanceof TicketRenewalResultSuccess) {
        await pcAuth.online();
        return;
      }
      if (renewal instanceof TicketRenewalResultUnusualDevice) {
        if (autoReconnect) {
          throw new SessionExpiredError('检测到异常设备，请重新扫码登录');
        }
        await this.qrCodeLogin(connection, renewal.unusualSig);
        return;
      }
      if (renewal instanceof TicketRenewalResultRejected) {
        if (autoReconnect) {
          throw new SessionExpiredError(renewal.message || '登录态已过期，请重新登录');
        }
        this.ctx.logger.warn(`Ticket renewal rejected (${renewal.code}: ${renewal.message}); falling back to QR login`);
        await this.qrCodeLogin(connection);
        return;
      }
    }

    if (autoReconnect) {
      throw new SessionExpiredError();
    }
    await this.qrCodeLogin(connection);
  }

  private async doLogin(autoReconnect = false, sendOfflineOnDisconnect = true) {
    const config = this.config;
    if (!config || this.disposed) return;
    const generation = this.generation;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    await this.disconnect(sendOfflineOnDisconnect);
    if (this.disposed || this.generation !== generation) return;

    const saved = await this.loadSession(config.uin);
    if (this.disposed || this.generation !== generation) return;
    this.hasSession = hasUsableSession(saved?.data, config.uin);
    if (autoReconnect && !this.hasSession) {
      this.retries = 0;
      this.setState({ kind: 'idle', withSession: false });
      return;
    }
    this.setState({ kind: 'logging-in', withSession: this.hasSession });

    let connection: Connection;
    try {
      connection = await this.createConnection(config, saved?.raw);
    } catch (error) {
      if (this.disposed || this.generation !== generation) return;
      this.ctx.logger.warn('Login failed', error);
      this.retries = 0;
      this.setState({ kind: 'failed', message: describe(error), withSession: this.hasSession });
      return;
    }
    if (this.disposed || this.generation !== generation) {
      await this.destroyConnection(connection, false);
      return;
    }
    this.connection = connection;
    const { client, uin } = connection;

    try {
      if (autoReconnect || this.hasSession) {
        await this.authenticateSession(connection, saved?.data, autoReconnect);
      } else {
        await this.qrCodeLogin(connection);
      }
      if (this.disposed || this.connection !== connection) return;

      if (Number(client.uin) !== uin) {
        const actualUin = Number(client.uin);
        const rawSession = client.sessionJson();
        await this.destroyConnection(connection);
        this.hasSession = false;
        this.retries = 0;
        await this.clearSavedCredentials(rawSession);
        if (this.disposed || this.generation !== generation) return;
        this.setState({
          kind: 'failed',
          message: mismatchMessage(actualUin, uin),
          withSession: false,
          mismatch: { expectedUin: uin, actualUin },
        });
        return;
      }

      if (client.uid) this.identities.record(uin, client.uid);
      const info = await client.contacts.fetchUserInfoByUin(client.uin);
      if (this.disposed || this.connection !== connection) return;
      await this.settings.setAutoLogin(true);
      if (this.disposed || this.connection !== connection) return;
      if (connection.terminalDisconnect) {
        this.handleTerminalDisconnect(connection, connection.terminalDisconnect);
        return;
      }
      this.retries = 0;
      this.setState({ kind: 'online', self: { uin, nickname: info.nickname } });
    } catch (error) {
      // Tear down the single-use client instance before reporting failure or scheduling a retry.
      const sessionSnapshot = this.safeSessionJson(client);
      if (this.connection === connection) {
        await this.destroyConnection(connection, !autoReconnect && !connection.terminalDisconnect);
      } else {
        connection.scope.cancel();
      }
      // The settings changed, logout ran, or the client stopped meanwhile; the newer flow owns the state now.
      if (this.disposed || this.generation !== generation) return;

      if (connection.terminalDisconnect) {
        this.ctx.logger.warn(
          `Disconnected without auto-reconnect (${connection.terminalDisconnect.title}): ${connection.terminalDisconnect.message}`,
        );
        this.retries = 0;
        this.setState({
          kind: 'idle',
          withSession: this.hasSession,
          disconnect: connection.terminalDisconnect,
        });
        return;
      }

      this.ctx.logger.warn('Login failed', error);

      if (error instanceof UnexpectedUinError) {
        this.retries = 0;
        const parsedSnapshot = sessionSnapshot ? parseSessionJson(sessionSnapshot) : undefined;
        if (this.hasSession && parsedSnapshot?.uin !== uin) {
          this.hasSession = false;
          await this.clearSavedCredentials(sessionSnapshot);
        }
        if (this.disposed || this.generation !== generation) return;
        this.setState({
          kind: 'failed',
          message: error.message,
          withSession: this.hasSession,
          mismatch: { expectedUin: error.expectedUin, actualUin: error.actualUin },
        });
        return;
      }

      if (error instanceof SessionExpiredError) {
        this.retries = 0;
        this.setState({
          kind: 'failed',
          message: error.message,
          withSession: this.hasSession,
        });
        return;
      }

      // A dropped connection with a valid session is worth retrying; anything else needs the user.
      if (this.hasSession && (autoReconnect || this.retries > 0)) this.scheduleRetry(describe(error));
      else this.setState({ kind: 'failed', message: describe(error), withSession: this.hasSession });
    }
  }

  private safeSessionJson(client: AcidifyProtocolClient) {
    try {
      return client.sessionJson();
    } catch {
      return undefined;
    }
  }

  private nextDisconnectNoticeAt() {
    const next = Math.max(Date.now(), this.lastDisconnectNoticeAt + 1);
    this.lastDisconnectNoticeAt = next;
    return next;
  }

  /**
   * Stops reconnects for a non-reconnectable server disconnect (such as `KickNT`) and returns to `idle` with the
   * server's reason, while leaving persisted `autoLogin` intact so the next app launch still logs in automatically.
   */
  private handleTerminalDisconnect(connection: Connection, notice: DisconnectNotice) {
    this.ctx.logger.warn(`Disconnected without auto-reconnect (${notice.title}): ${notice.message}`);
    this.generation += 1;
    this.loggingIn = undefined;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retries = 0;
    void this.destroyConnection(connection, false);
    this.setState({ kind: 'idle', withSession: this.hasSession, disconnect: notice });
  }

  private scheduleRetry(reason: string) {
    if (this.disposed) return;
    const delay = retryDelays[Math.min(this.retries, retryDelays.length - 1)] ?? 60_000;
    this.retries += 1;
    this.setState({ kind: 'offline', reason, retryAt: Date.now() + delay });
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.retryLogin(false), delay);
  }

  async logout(options: LogoutOptions = {}) {
    this.generation += 1;
    const generation = this.generation;
    this.loggingIn = undefined;
    const activeSession = this.connection ? this.safeSessionJson(this.connection.client) : undefined;
    await this.disconnect();
    await this.settings.setAutoLogin(false);
    if (options.clearCredentials) {
      await this.clearSavedCredentials(activeSession);
      this.hasSession = false;
    } else if (this.config) {
      const saved = await this.loadSession(this.config.uin);
      this.hasSession = hasUsableSession(saved?.data, this.config.uin);
    }
    this.retries = 0;
    if (!this.disposed && this.generation === generation && this.config) {
      this.setState({ kind: 'idle', withSession: this.hasSession });
    }
  }

  private onlineConnection() {
    const connection = this.connection;
    if (!connection || this.state.kind !== 'online') throw new AppError('precondition_failed', '尚未登录');
    return connection;
  }

  private online() {
    return this.onlineConnection().client;
  }

  async getFriends(): Promise<Friend[]> {
    const friends = (await this.online().contacts.fetchFriends()).map(toFriend);
    // acidify maps categoryName per 300-friend IncPull page; later pages can omit category metadata even though
    // categoryId is present, so backfill missing names from any friend sharing the same categoryId.
    const categoryNames = new Map<number, string>();
    for (const friend of friends) {
      if (friend.category) categoryNames.set(friend.categoryId, friend.category);
    }
    return friends.map((friend) =>
      friend.category ? friend : { ...friend, category: categoryNames.get(friend.categoryId) ?? '' },
    );
  }

  async getFriendCategories(): Promise<FriendCategory[]> {
    const client = this.online();
    try {
      return (await client.contacts.fetchFriendCategories()).map(toFriendCategory);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn('Cannot fetch friend categories', error);
      throw new AppError('bad_gateway', '无法获取好友分组');
    }
  }

  async createFriendCategory(name: string, sortId?: number): Promise<FriendCategory> {
    const client = this.online();
    try {
      return toFriendCategory(await client.contacts.createFriendCategory(name, sortId ?? null));
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot create friend category "${name}"`, error);
      throw new AppError('bad_gateway', '无法新建好友分组');
    }
  }

  async renameFriendCategory(categoryId: number, name: string): Promise<void> {
    const client = this.online();
    try {
      await client.contacts.renameFriendCategory(categoryId, name);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot rename friend category ${categoryId}`, error);
      throw new AppError('bad_gateway', '无法重命名好友分组');
    }
  }

  async deleteFriendCategory(categoryId: number): Promise<void> {
    const client = this.online();
    try {
      await client.contacts.deleteFriendCategory(categoryId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot delete friend category ${categoryId}`, error);
      throw new AppError('bad_gateway', '无法删除好友分组');
    }
  }

  async reorderFriendCategories(categoryIds: number[]): Promise<void> {
    const client = this.online();
    try {
      await client.contacts.reorderFriendCategories(categoryIds);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn('Cannot reorder friend categories', error);
      throw new AppError('bad_gateway', '无法保存分组顺序');
    }
  }

  async getGroups(): Promise<Group[]> {
    return (await this.online().groups.fetchGroups()).map(toGroup);
  }

  async getGroupWholeMute(group: number): Promise<boolean> {
    return this.online().groups.fetchWholeMute(BigInt(group));
  }

  async getGroupMembers(group: number): Promise<GroupMember[]> {
    return (await this.online().groups.fetchMembers(BigInt(group))).map(toGroupMember);
  }

  async getGroupMemberLevelInfo(group: number): Promise<GroupMemberLevelInfo> {
    return toGroupMemberLevelInfo(await this.online().groups.fetchMemberLevelInfo(BigInt(group)));
  }

  async getGroupAnnouncements(group: number): Promise<GroupAnnouncement[]> {
    const client = this.online();
    try {
      return (await client.groups.fetchAnnouncements(BigInt(group))).map(toGroupAnnouncement);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch announcements of group ${group}`, error);
      throw new AppError('bad_gateway', '无法获取群公告');
    }
  }

  async prepareGroupAnnouncementImage(url: string): Promise<GroupAnnouncementImageInput> {
    this.online();
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new AppError('bad_request', '无效的公告图片地址');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new AppError('bad_request', '无效的公告图片地址');
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, announcementImageDownloadTimeoutMs);
    let data: Uint8Array;
    try {
      let response: Response;
      try {
        response = await fetch(parsed.toString(), { signal: controller.signal });
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Group announcement image download timed out');
          throw new AppError('bad_gateway', '原公告图片下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot download existing group announcement image', error);
        throw new AppError('bad_gateway', '无法获取原公告图片');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_gateway', '无法获取原公告图片');
      }
      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      if (Number.isFinite(headerLength) && headerLength > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_request', '公告图片不能超过 30 MB');
      }
      let buffer: ArrayBuffer;
      try {
        buffer = await response.arrayBuffer();
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Group announcement image download timed out while reading body');
          throw new AppError('bad_gateway', '原公告图片下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot read existing group announcement image', error);
        throw new AppError('bad_gateway', '无法获取原公告图片');
      }
      if (buffer.byteLength === 0) throw new AppError('bad_gateway', '原公告图片为空');
      if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '公告图片不能超过 30 MB');
      data = new Uint8Array(buffer);
    } finally {
      clearTimeout(timer);
    }

    const format = sniffImageFormat(data);
    if (!format) throw new AppError('bad_request', '不支持这种图片格式');
    return { kind: 'bytes', data, format };
  }

  async sendGroupAnnouncement(group: number, input: SendGroupAnnouncementInput): Promise<string> {
    const client = this.online();
    try {
      const image =
        input.image?.kind === 'url' ? await this.prepareGroupAnnouncementImage(input.image.url) : input.image;
      if (image?.kind === 'bytes') {
        return await client.groups.sendAnnouncementByImageData(
          BigInt(group),
          input.content,
          toInt8Array(image.data),
          fromImageFormat(image.format),
          input.showEditCard,
          input.showTipWindow,
          input.confirmRequired,
          input.isPinned,
        );
      }
      return await client.groups.sendAnnouncementByImage(
        BigInt(group),
        input.content,
        null,
        null,
        input.showEditCard,
        input.showTipWindow,
        input.confirmRequired,
        input.isPinned,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot send announcement to group ${group}`, error);
      throw new AppError('bad_gateway', '无法发布群公告');
    }
  }

  async deleteGroupAnnouncement(group: number, announcementId: string): Promise<void> {
    const client = this.online();
    try {
      await client.groups.deleteAnnouncement(BigInt(group), announcementId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot delete announcement ${announcementId} of group ${group}`, error);
      throw new AppError('bad_gateway', '无法删除群公告');
    }
  }

  async getFriendRequests(isFiltered = false, limit = 80): Promise<FriendNotification[]> {
    const client = this.online();
    try {
      return (await client.contacts.fetchFriendRequests(isFiltered, limit)).map(toFriendNotification);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch friend requests (filtered=${isFiltered}, limit=${limit})`, error);
      throw new AppError('bad_gateway', '无法获取好友通知');
    }
  }

  async setFriendRequest(initiatorUid: string, accept: boolean, isFiltered = false): Promise<void> {
    const client = this.online();
    if (isFiltered && !accept) {
      throw new AppError('bad_request', '已过滤的好友申请仅支持同意');
    }
    try {
      if (accept) await client.contacts.acceptFriendRequest(initiatorUid, isFiltered);
      else await client.contacts.rejectFriendRequest(initiatorUid, isFiltered);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot ${accept ? 'accept' : 'reject'} friend request from ${initiatorUid}`, error);
      throw new AppError('bad_gateway', accept ? '无法同意好友申请' : '无法拒绝好友申请');
    }
  }

  async setFriendRemark(uin: number, remark: string): Promise<void> {
    const client = this.online();
    try {
      await client.contacts.setFriendRemarkByFriendUin(BigInt(uin), remark);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set remark for friend ${uin}`, error);
      throw new AppError('bad_gateway', '无法设置好友备注');
    }
  }

  async setFriendCategory(uin: number, categoryId: number): Promise<void> {
    const client = this.online();
    try {
      await client.contacts.setFriendCategoryByFriendUin(BigInt(uin), categoryId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set category ${categoryId} for friend ${uin}`, error);
      throw new AppError('bad_gateway', '无法设置好友分组');
    }
  }

  async getGroupNotifications(startSequence?: string, isFiltered = false, count = 20): Promise<GroupNotificationPage> {
    const client = this.online();
    const start = startSequence ? BigInt(startSequence) : null;
    try {
      const page = toGroupNotificationPage(
        await client.groups.fetchNotifications(isFiltered, start, count),
        isFiltered,
      );
      if (page.nextSequence && page.nextSequence === startSequence) {
        return { ...page, nextSequence: null };
      }
      return page;
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(
        `Cannot fetch group notifications (start=${startSequence ?? 'latest'}, filtered=${isFiltered})`,
        error,
      );
      throw new AppError('bad_gateway', '无法获取群通知');
    }
  }

  async setGroupRequest(
    group: number,
    seq: string,
    type: GroupRequestType,
    accept: boolean,
    isFiltered = false,
    reason = '',
  ): Promise<void> {
    const client = this.online();
    try {
      await client.groups.setGroupRequest(
        BigInt(group),
        BigInt(seq),
        fromGroupRequestType(type),
        accept,
        isFiltered,
        reason,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(
        `Cannot ${accept ? 'accept' : 'reject'} group ${type} ${group}#${seq} (filtered=${isFiltered})`,
        error,
      );
      throw new AppError('bad_gateway', accept ? '无法同意入群申请' : '无法拒绝入群申请');
    }
  }

  async setGroupInvitation(group: number, seq: string, accept: boolean): Promise<void> {
    const client = this.online();
    try {
      await client.groups.setGroupInvitation(BigInt(group), BigInt(seq), accept);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot ${accept ? 'accept' : 'reject'} group invitation ${group}#${seq}`, error);
      throw new AppError('bad_gateway', accept ? '无法同意群邀请' : '无法拒绝群邀请');
    }
  }

  async getUserProfile(uin: number): Promise<UserProfile> {
    return toUserProfile(await this.online().contacts.fetchUserInfoByUin(BigInt(uin)));
  }

  async getUserProfileByUid(uid: string): Promise<UserProfile> {
    const info = await this.online().contacts.fetchUserInfoByUid(uid);
    const profile = toUserProfile(info);
    if (profile.uin > 0) this.identities.record(profile.uin, uid);
    return profile;
  }

  async setMemberCard(group: number, uin: number, card: string) {
    await this.online().groups.setMemberCard(BigInt(group), BigInt(uin), card);
  }

  async setMemberTitle(group: number, uin: number, title: string) {
    const client = this.online();
    if (utf8ByteLength(title) > maxMemberTitleBytes) {
      throw new AppError('bad_request', `群头衔不能超过 ${maxMemberTitleBytes} 个字节`);
    }
    try {
      await client.groups.setMemberSpecialTitle(BigInt(group), BigInt(uin), title);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set special title of ${uin} in group ${group}`, error);
      throw new AppError('bad_gateway', '无法设置群头衔');
    }
  }

  async setMemberMute(group: number, uin: number, duration: number) {
    const client = this.online();
    if (!isValidMuteDuration(duration)) {
      throw new AppError('bad_request', '禁言时长须在 1 分钟至 30 天之间');
    }
    try {
      await client.groups.setMemberMute(BigInt(group), BigInt(uin), duration);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set mute=${duration}s of ${uin} in group ${group}`, error);
      throw new AppError('bad_gateway', duration > 0 ? '无法禁言该成员' : '无法解除禁言');
    }
  }

  async setGroupMsgMask(group: number, msgMask: GroupMsgMask): Promise<void> {
    try {
      await this.online().groups.setMsgMask(BigInt(group), fromGroupMsgMask(msgMask));
    } catch (error) {
      this.ctx.logger.warn(`Cannot set message mask ${msgMask} for group ${group}`, error);
      throw new AppError('bad_gateway', '无法修改消息提醒方式');
    }
  }

  async getPinned(): Promise<PinnedPeers> {
    const pins = await this.online().contacts.fetchPins();
    return { friends: toUinList(pins.friendUins), groups: toUinList(pins.groupUins) };
  }

  async setPinned(peer: Peer, pinned: boolean): Promise<void> {
    const client = this.online();
    try {
      await client.contacts.setPinned(toPeerInput(peer), pinned);
    } catch (error) {
      this.ctx.logger.warn(`Cannot set pin=${pinned} for ${peer.scene} ${peer.uin}`, error);
      throw new AppError('bad_gateway', pinned ? '无法置顶会话' : '无法取消置顶');
    }
  }

  async syncInfo(cursor?: SyncCursor): Promise<InfoSyncSnapshot> {
    const result = await this.online().sync.syncInfo(cursor ? fromSyncCursor(cursor) : null);
    return toInfoSyncSnapshot(result);
  }

  async batchSyncGroupMessages(ranges: GroupSyncRange[]): Promise<SyncGroupMessages[]> {
    if (ranges.length === 0) return [];
    const items: GroupSyncRangeInput[] = ranges.map((range) => ({
      groupUin: BigInt(range.groupUin),
      beginSeq: BigInt(range.beginSeq),
      endSeq: BigInt(range.endSeq),
    }));
    return (await this.online().sync.batchSyncGroupMessages(items)).map(toSyncGroupMessages);
  }

  async batchSyncFriendMessages(ranges: FriendSyncRange[]): Promise<SyncFriendMessages[]> {
    if (ranges.length === 0) return [];
    const items: FriendSyncRangeInput[] = ranges.map((range) => ({
      friendUin: BigInt(range.friendUin),
      beginSeq: BigInt(range.beginSeq),
      endSeq: BigInt(range.endSeq),
    }));
    return (await this.online().sync.batchSyncFriendMessages(items)).map(toSyncFriendMessages);
  }

  async sendMessage(peer: Peer, segments: OutgoingSegment[], clientSeq: number, random: number): Promise<SendResult> {
    const client = this.online();
    if (peer.scene === 'dataline') {
      const target = toDatalineDeviceType(peer.uin);
      const outgoing = toDatalineOutgoingSegments(segments);
      const result = await client.dataline.sendMessage(target, outgoing);
      return {
        seq: Number(result.sequence),
        time: Number(result.sendTime) || Math.floor(Date.now() / 1000),
        datalineDedupKey: datalineSessionDedupKey(4, result.sessionId),
      };
    }
    const disposers: Array<() => Promise<void>> = [];
    try {
      const result = await client.messages.send(toPeerInput(peer), toOutgoingSegments(segments, disposers), {
        clientSequence: BigInt(clientSeq),
        random,
      });
      return {
        seq: Number(result.sequence),
        time: Number(result.sendTime),
        ...(result.forwardResId ? { forwardResId: result.forwardResId } : {}),
      };
    } finally {
      if (disposers.length > 0) {
        await Promise.allSettled(disposers.map((dispose) => dispose()));
      }
    }
  }

  async getHistory(peer: Peer, limit: number, startSeq?: number): Promise<RemoteMessage[]> {
    const client = this.online();
    const start = startSeq === undefined ? null : BigInt(startSeq);
    const history = await client.messages.fetchHistory(toPeerInput(peer), limit, start);
    return history.messages.flatMap((message) => toRemoteMessage(message) ?? []).sort((a, b) => a.seq - b.seq);
  }

  async markRead(peer: Peer, seq: number, time: number) {
    const client = this.online();
    if (peer.scene === 'dataline') {
      await client.dataline.markRead(toDatalineDeviceType(peer.uin), BigInt(time));
      return;
    }
    await client.messages.markRead(toPeerInput(peer), BigInt(seq), peer.scene === 'friend' ? BigInt(time) : null);
  }

  async recallMessage(peer: Peer, seq: number, receipt?: RecallReceipt) {
    const client = this.online();
    await client.messages.recall(toPeerInput(peer), BigInt(seq), receipt ? fromRecallReceipt(receipt) : null);
  }

  async sendNudge(peer: Peer, targetUin: number) {
    if (peer.scene === 'dataline') throw new AppError('bad_request', '此设备会话暂不支持戳一戳');
    const client = this.online();
    const self = this.self;
    try {
      if (peer.scene === 'friend') {
        await client.contacts.sendFriendNudge(BigInt(peer.uin), self !== undefined && targetUin === self.uin);
      } else {
        await client.groups.sendNudge(BigInt(peer.uin), BigInt(targetUin));
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot nudge ${targetUin} in ${peer.scene} ${peer.uin}`, error);
      throw new AppError('bad_gateway', '戳一戳发送失败');
    }
  }

  async setGroupMessageReaction(group: number, seq: number, code: string, type: number, isAdd: boolean) {
    const client = this.online();
    try {
      await client.groups.setReaction(BigInt(group), BigInt(seq), code, type, isAdd);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot ${isAdd ? 'add' : 'remove'} reaction ${type}:${code} on ${group}#${seq}`, error);
      throw new AppError('bad_gateway', isAdd ? '无法添加表情回应' : '无法取消表情回应');
    }
  }

  async getGroupMessageReactionUsers(group: number, seq: number, code: string, type: number): Promise<ReactionUser[]> {
    const client = this.online();
    try {
      return (await client.groups.fetchReactionUsers(BigInt(group), BigInt(seq), code, type)).map(toReactionUser);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch reaction users for ${type}:${code} on ${group}#${seq}`, error);
      throw new AppError('bad_gateway', '无法获取回应成员列表');
    }
  }

  async clickInlineKeyboardButton(
    peer: Peer,
    botAppId: string,
    seq: number,
    buttonId: string,
    callbackData?: string,
  ): Promise<InlineKeyboardClickResult> {
    if (peer.scene === 'dataline') throw new AppError('bad_request', '此设备会话暂不支持按钮回调');
    const client = this.online();
    try {
      const result = await client.messages.clickInlineKeyboardButtonByPeer(
        toPeerInput(peer),
        BigInt(botAppId),
        BigInt(seq),
        buttonId,
        callbackData ?? null,
      );
      return toInlineKeyboardClickResult(result);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(
        `Cannot click inline keyboard button ${buttonId} (botAppId=${botAppId}) on ${peer.scene} ${peer.uin}#${seq}`,
        error,
      );
      throw new AppError('bad_gateway', '按钮回调失败');
    }
  }

  async getImageUrl(fileId: string, options?: MediaUrlOptions): Promise<string> {
    const client = this.online();
    return this.rkeys.resolve('image', fileId, () => client.media.getDownloadUrl(fileId), options);
  }

  async getVideoThumbnailUrl(fileId: string, thumbFileId?: string, options?: MediaUrlOptions): Promise<string> {
    const client = this.online();
    if (thumbFileId && thumbFileId !== fileId) {
      try {
        return await this.rkeys.resolve(
          'video-thumb',
          thumbFileId,
          () => client.media.getVideoThumbnailUrl(thumbFileId),
          options,
        );
      } catch (error) {
        this.ctx.logger.warn('Cannot fetch video thumbnail via thumbFileId, falling back to fileId', error);
      }
    }
    return this.rkeys.resolve('video-thumb', fileId, () => client.media.getVideoThumbnailUrl(fileId), options);
  }

  async getVideoUrl(fileId: string, options?: MediaUrlOptions): Promise<string> {
    const client = this.online();
    return this.rkeys.resolve('video', fileId, () => client.media.getDownloadUrl(fileId), options);
  }

  async getRecordUrl(fileId: string, options?: MediaUrlOptions): Promise<string> {
    const client = this.online();
    return this.rkeys.resolve(
      'record',
      fileId,
      () => client.media.getRecordDownloadUrl(fileId, RecordFormat.ORIGINAL_SILK),
      options,
    );
  }

  async transcribeVoice(peer: Peer, seq: number): Promise<string> {
    const connection = this.onlineConnection();
    const requestId = this.nextTranscriptionRequestId();
    let resolvePending!: (text: string) => void;
    let rejectPending!: (error: AppError) => void;
    const waitPromise = new Promise<string>((resolve, reject) => {
      resolvePending = resolve;
      rejectPending = reject;
    });
    // Avoid unhandled rejection if the connection drops while requestVoiceTranscription is still awaiting.
    waitPromise.catch(() => {});

    const pending: PendingVoiceTranscription = {
      requestId,
      fileId: undefined,
      settled: false,
      timer: undefined,
      resolve: (text) => {
        if (pending.settled) return;
        pending.settled = true;
        clearTimeout(pending.timer);
        connection.pendingTranscriptions.delete(pending);
        resolvePending(text);
      },
      reject: (error) => {
        if (pending.settled) return;
        pending.settled = true;
        clearTimeout(pending.timer);
        connection.pendingTranscriptions.delete(pending);
        rejectPending(error);
      },
    };
    connection.pendingTranscriptions.add(pending);

    let result: VoiceTranscriptionRequestResult;
    try {
      result = await connection.client.messages.requestVoiceTranscription(toPeerInput(peer), BigInt(seq), requestId);
    } catch (error) {
      pending.settled = true;
      clearTimeout(pending.timer);
      connection.pendingTranscriptions.delete(pending);
      if (error instanceof AppError) throw error;
      const { code } = classifyError(error);
      this.ctx.logger.warn(`Cannot transcribe voice ${peer.scene}:${peer.uin}#${seq}`, error);
      throw new AppError('bad_gateway', code == null ? '语音转文字失败' : `语音转文字失败（${code}）`, {
        cause: error,
      });
    }

    if (result.text != null) {
      const text = result.text.trim();
      pending.resolve(text);
      return text;
    }

    if (pending.settled) return waitPromise;

    if (this.connection !== connection || this.disposed) {
      const error = new AppError('precondition_failed', '连接已断开');
      pending.reject(error);
      throw error;
    }

    const recent = this.takeRecentTranscription(connection, result.fileId);
    if (recent !== undefined) {
      pending.resolve(recent);
      return recent;
    }

    pending.fileId = result.fileId;
    pending.timer = setTimeout(() => {
      pending.reject(new AppError('bad_gateway', '语音转文字超时，请稍后重试'));
    }, voiceTranscriptionTimeoutMs);

    return waitPromise;
  }

  async getFileUrl(target: FileDownloadTarget): Promise<string> {
    return (await this.getFileDownload(target)).url;
  }

  override async getFileDownload(target: FileDownloadTarget): Promise<FileDownloadLink> {
    const client = this.online();
    const validUrl = (raw: string) => {
      try {
        const parsed = new URL(raw);
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname) return parsed.href;
      } catch {
        // Fall through.
      }
      return null;
    };

    if (target.peer.scene === 'dataline') {
      const ownerTypes = target.outgoing ? [1, 2] : [2, 1];
      let lastError: unknown;
      for (const ownerType of ownerTypes) {
        try {
          const info = await client.files.getDatalineFileDownloadInfo(target.fileId, ownerType);
          const parsed = validUrl(info.url);
          if (parsed) {
            return { url: parsed, ...(info.cookie ? { cookie: info.cookie } : {}) };
          }
        } catch (error) {
          if (error instanceof AppError) throw error;
          lastError = error;
        }
      }
      if (lastError !== undefined) {
        this.ctx.logger.warn(`Cannot resolve dataline file download URL for ${target.fileId}`, lastError);
      }
      throw new AppError('bad_gateway', '无法获取文件，可能已过期');
    }

    if (target.peer.scene === 'friend') {
      if (!target.hash) {
        throw new AppError('bad_request', '文件缺少校验信息，无法下载');
      }
      let url: string;
      try {
        url = await client.files.getPrivateFileDownloadUrlByFriendUin(
          BigInt(target.peer.uin),
          target.fileId,
          target.hash,
        );
      } catch (error) {
        if (error instanceof AppError) throw error;
        this.ctx.logger.warn(`Cannot resolve file download URL for friend ${target.peer.uin}`, error);
        throw new AppError('bad_gateway', '无法获取文件，可能已过期');
      }
      const parsed = validUrl(url);
      if (parsed) return { url: parsed };
      throw new AppError('bad_gateway', '无法获取文件，可能已过期');
    }

    let groupError: unknown;
    try {
      const parsed = validUrl(await client.files.getGroupFileDownloadUrl(BigInt(target.peer.uin), target.fileId));
      if (parsed) return { url: parsed };
    } catch (error) {
      if (error instanceof AppError) throw error;
      groupError = error;
    }

    // Forwarded bundles in a group chat may still contain C2C offline files that carry `hash` (`fileSubId`).
    if (target.hash) {
      try {
        const parsed = validUrl(
          await client.files.getPrivateFileDownloadUrlByFriendUin(BigInt(target.peer.uin), target.fileId, target.hash),
        );
        if (parsed) return { url: parsed };
      } catch (error) {
        if (error instanceof AppError) throw error;
        groupError = error;
      }
    }

    if (groupError !== undefined) {
      this.ctx.logger.warn(`Cannot resolve file download URL for group ${target.peer.uin}`, groupError);
    }
    throw new AppError('bad_gateway', '无法获取文件，可能已过期');
  }

  async uploadFile(target: FileUploadTarget): Promise<FileUploadResult> {
    const client = this.online();
    const fileName = target.fileName.trim();
    if (!fileName) throw new AppError('bad_request', '文件名不能为空');
    if (!Number.isSafeInteger(target.size) || target.size <= 0) {
      throw new AppError('bad_request', '不能发送空文件');
    }
    const { source, dispose } = createStreamMediaSource(target.size, () => target.openStream());
    const onProgress = target.onProgress
      ? (uploadedBytes: bigint, totalBytes: bigint) => {
          const parsedTotal = Number(totalBytes);
          const total = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : target.size;
          const parsedUploaded = Number(uploadedBytes);
          const uploaded = Number.isFinite(parsedUploaded) ? Math.min(total, Math.max(0, parsedUploaded)) : 0;
          target.onProgress?.(uploaded, total);
        }
      : null;
    try {
      if (target.peer.scene === 'dataline') {
        const device = toDatalineDeviceType(target.peer.uin);
        const result = await client.dataline.sendFileBySource(device, fileName, source, onProgress);
        const dedupKey = datalineSessionDedupKey(1, result.sessionId);
        return {
          fileId: result.fileId,
          datalineMessage: {
            peer: { scene: 'dataline', uin: target.peer.uin },
            dedupKey,
            sessionDedupKey: dedupKey,
            time: Number(result.sendTime) || Math.floor(Date.now() / 1000),
            outgoing: true,
            segments: [
              {
                type: 'file',
                fileId: result.fileId,
                name: result.fileName || fileName,
                size: Number(result.fileSize) || target.size,
                hash: result.fileMd5 || null,
              },
            ],
          },
        };
      }
      if (target.peer.scene === 'friend') {
        const fileId = await client.files.uploadPrivateFileByFriendUinAndSource(
          BigInt(target.peer.uin),
          fileName,
          source,
          onProgress,
        );
        return { fileId };
      }
      const fileId = await client.files.uploadGroupFileBySource(
        BigInt(target.peer.uin),
        fileName,
        source,
        target.folderId ?? '/',
        onProgress,
      );
      return { fileId };
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot upload file "${fileName}" to ${target.peer.scene} ${target.peer.uin}`, error);
      throw new AppError('bad_gateway', '文件上传失败');
    } finally {
      await dispose();
    }
  }

  async getGroupFiles(group: number, folderId = '/', startIndex = 0, limit = 100): Promise<GroupFileList> {
    const client = this.online();
    try {
      const result = await client.files.listGroupFiles(BigInt(group), folderId, startIndex, limit);
      return toGroupFileList(folderId, result);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(
        `Cannot fetch files of group ${group} in ${folderId} (startIndex=${startIndex}, limit=${limit})`,
        error,
      );
      throw new AppError('bad_gateway', '无法获取群文件列表');
    }
  }

  async getGroupAlbums(group: number, attachInfo?: string): Promise<GroupAlbumPage> {
    const client = this.online();
    try {
      const result = await client.groupAlbum.fetchAlbums(BigInt(group), attachInfo ?? null);
      return toGroupAlbumPage(result, this.qzoneIdentityHooks());
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch albums of group ${group}`, error);
      throw new AppError('bad_gateway', '无法获取群相册列表');
    }
  }

  async getGroupAlbumMedia(group: number, albumId: string, attachInfo?: string): Promise<GroupAlbumMediaPage> {
    const client = this.online();
    try {
      const result = await client.groupAlbum.fetchMediaList(BigInt(group), albumId, attachInfo ?? null);
      return toGroupAlbumMediaPage(result, this.qzoneIdentityHooks());
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch media of group ${group} album ${albumId}`, error);
      throw new AppError('bad_gateway', '无法获取相册内容');
    }
  }

  async getGroupEssenceMessages(group: number, pageIndex: number, pageSize: number): Promise<GroupEssencePage> {
    const client = this.online();
    try {
      const result = await client.groups.fetchEssenceMessages(BigInt(group), pageIndex, pageSize);
      return toGroupEssencePage(result);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch essence messages of group ${group} (page ${pageIndex})`, error);
      throw new AppError('bad_gateway', '无法获取群精华');
    }
  }

  async getForwardedMessages(resId: string): Promise<ForwardedMessage[]> {
    return (await this.online().messages.fetchForwardedMessages(resId)).map(toForwardedMessage);
  }

  async getSystemFaceCatalog(): Promise<SystemFaceCatalog> {
    return toSystemFaceCatalog(await this.online().faces.fetchSystemFaceCatalog());
  }

  async getFaceDetail(faceId: string): Promise<FaceDetailResult> {
    return toFaceDetailResult(await this.online().faces.fetchSystemFaceDetail(faceId));
  }

  async getCustomFaces(): Promise<CustomFace[]> {
    const client = this.online();
    const faces = (await client.faces.fetchCustomFaces(false)).map(toCustomFace).filter((face) => Boolean(face.url));
    const resIds = faces.map((face) => face.resId).filter(Boolean);
    if (resIds.length === 0) return faces;
    try {
      const entries = await client.faces.fetchCustomFaceDescs(resIds);
      const descByResId = new Map<string, string>();
      for (const entry of entries) {
        if (entry.key) descByResId.set(entry.key, entry.value);
      }
      this.lastCustomFaceDescs.clear();
      for (const face of faces) {
        const desc = descByResId.get(face.resId) ?? '';
        face.desc = desc;
        if (face.resId) this.lastCustomFaceDescs.set(face.resId, desc);
      }
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch custom face descriptions', error);
      for (const face of faces) {
        if (face.resId) face.desc = this.lastCustomFaceDescs.get(face.resId) ?? '';
      }
    }
    return faces;
  }

  async addCustomFace(data: Uint8Array): Promise<AddCustomFaceResult> {
    const client = this.online();
    try {
      const result = await client.faces.addCustomFaceByData(toInt8Array(data));
      return { resId: result.resId, alreadyExists: result.alreadyExists };
    } catch (error) {
      if (error instanceof AppError) throw error;
      const info = classifyError(error);
      if (info.kind === 'service_internal' && info.code === customFaceAlreadyExistsCode) {
        return { resId: '', alreadyExists: true };
      }
      this.ctx.logger.warn('Cannot add custom face', error);
      const reason = info.serviceMessage || '添加收藏表情失败';
      throw new AppError('bad_gateway', info.code == null ? reason : `${reason}（${info.code}）`, { cause: error });
    }
  }

  async setCustomFaceDesc(resId: string, desc: string, md5?: string): Promise<void> {
    const client = this.online();
    try {
      await client.faces.modifyCustomFaceDesc(resId, desc, md5 || null);
      this.lastCustomFaceDescs.set(resId, desc);
    } catch (error) {
      if (error instanceof AppError) throw error;
      const info = classifyError(error);
      this.ctx.logger.warn('Cannot modify custom face description', error);
      const reason = info.serviceMessage || '修改表情备注失败';
      throw new AppError('bad_gateway', info.code == null ? reason : `${reason}（${info.code}）`, { cause: error });
    }
  }

  async deleteCustomFaces(resIds: string[]): Promise<void> {
    if (resIds.length === 0) return;
    const client = this.online();
    try {
      await client.faces.deleteCustomFaces(resIds);
      for (const resId of resIds) this.lastCustomFaceDescs.delete(resId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      const info = classifyError(error);
      this.ctx.logger.warn('Cannot delete custom faces', error);
      const reason = info.serviceMessage || '删除收藏表情失败';
      throw new AppError('bad_gateway', info.code == null ? reason : `${reason}（${info.code}）`, { cause: error });
    }
  }

  async getMarketFacePackages(): Promise<MarketFacePackage[]> {
    return (await this.online().faces.fetchMarketFacePackages()).map(toMarketFacePackage);
  }

  async getMarketFaces(emojiPackageId: number, fetchKeys = true): Promise<MarketFace[]> {
    return (await this.online().faces.fetchMarketFaces(emojiPackageId, fetchKeys)).map(toMarketFace);
  }

  async getMarketFaceKeys(emojiPackageId: number, emojiIds: string[]): Promise<string[]> {
    if (emojiIds.length === 0) return [];
    return this.online().faces.fetchMarketFaceKeys(emojiPackageId, emojiIds);
  }

  private qzoneError(error: unknown, fallback: string) {
    if (error instanceof AppError) return error;
    const info = classifyError(error);
    const reason = info.serviceMessage || fallback;
    return new AppError('bad_gateway', info.code == null ? reason : `${reason}（${info.code}）`);
  }

  private qzoneIdentityHooks() {
    return {
      resolveUin: (uid: string) => this.identities.getUin(uid),
      recordIdentity: (uin: number, uid: string) => this.identities.record(uin, uid),
    };
  }

  async getQzoneFeeds(target: QzoneFeedTarget, cursor?: QzoneFeedCursor): Promise<QzoneFeedPage> {
    const { qzone } = this.online();
    try {
      const page = await (target === 'friends'
        ? qzone.fetchFriendFeeds(cursor)
        : target === 'recommended'
          ? qzone.fetchPublicRecomFeeds(cursor)
          : qzone.fetchMainPageFeeds(BigInt(target), cursor));
      const identities = this.qzoneIdentityHooks();
      return {
        items: page.feeds.map((feed) => toQzoneFeed(feed, identities)),
        nextCursor: page.nextCursor
          ? { attachInfo: page.nextCursor.attachInfo, refreshId: page.nextCursor.refreshId ?? null }
          : null,
      };
    } catch (error) {
      throw this.qzoneError(error, '加载 QQ 空间动态失败');
    }
  }

  async getQzoneFeedDetail(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneFeedDetail> {
    const { qzone } = this.online();
    try {
      const detail = await qzone.fetchFeedDetail(fromQzoneFeedRef(feed), null, null, null, attachInfo ?? null);
      return toQzoneFeedDetail(detail, this.qzoneIdentityHooks());
    } catch (error) {
      throw this.qzoneError(error, '加载动态详情失败');
    }
  }

  async getQzoneComments(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneCommentPage> {
    const { qzone } = this.online();
    try {
      const page = await qzone.fetchComments(fromQzoneFeedRef(feed), attachInfo ?? null);
      return toQzoneCommentPage(page, this.qzoneIdentityHooks());
    } catch (error) {
      throw this.qzoneError(error, '加载评论失败');
    }
  }

  async getQzoneReplies(
    feed: QzoneFeedRef,
    comment: QzoneCommentRef,
    attachInfo?: string,
    commentAttachInfo?: string,
  ): Promise<QzoneReplyPage> {
    const { qzone } = this.online();
    try {
      const page = await qzone.fetchReplies(
        fromQzoneFeedRef(feed),
        fromQzoneCommentRef(comment),
        attachInfo ?? null,
        commentAttachInfo ?? null,
      );
      return toQzoneReplyPage(page, this.qzoneIdentityHooks());
    } catch (error) {
      throw this.qzoneError(error, '加载回复失败');
    }
  }

  private collectionError(error: unknown, fallback: string) {
    if (error instanceof AppError) return error;
    const info = classifyError(error);
    const reason = info.serviceMessage || fallback;
    return new AppError('bad_gateway', info.code == null ? reason : `${reason}（${info.code}）`, { cause: error });
  }

  async getCollectionUserInfo(): Promise<CollectionUserInfo> {
    const { collections } = this.online();
    try {
      return toCollectionUserInfo(await collections.fetchUserInfo());
    } catch (error) {
      throw this.collectionError(error, '获取收藏空间信息失败');
    }
  }

  async getCollectionCustomGroups(
    modifyGroupIdTime?: number,
    modifyGroupTime?: number,
  ): Promise<CollectionCustomGroupList> {
    const { collections } = this.online();
    try {
      return toCollectionCustomGroupList(
        await collections.fetchCustomGroups(modifyGroupIdTime ?? null, modifyGroupTime ?? null),
      );
    } catch (error) {
      throw this.collectionError(error, '加载收藏分组失败');
    }
  }

  async getCollectionGroupMappings(startTime?: number, count?: number): Promise<CollectionGroupMappingPage> {
    const { collections } = this.online();
    try {
      return toCollectionGroupMappingPage(await collections.fetchItemGroupMappings(startTime ?? null, count ?? null));
    } catch (error) {
      throw this.collectionError(error, '加载收藏分组关联失败');
    }
  }

  async getCollectionItems(options?: CollectionListOptions): Promise<CollectionPage> {
    const { collections } = this.online();
    try {
      const startTime = options?.startTime === undefined ? null : BigInt(Math.trunc(options.startTime));
      const count = options?.count ?? 30;
      const orderType = fromCollectionOrder(options?.order);
      const rawType = options?.type ? collectionKindToRawType[options.type] : 0;
      const category = options?.category ?? 0;
      const page = await collections.fetchItems(startTime, count, orderType, rawType, category, null);
      return toCollectionPage(page);
    } catch (error) {
      throw this.collectionError(error, '加载 QQ 收藏列表失败');
    }
  }

  async getCollectionContents(cids: string[]): Promise<CollectionContent[]> {
    const { collections } = this.online();
    try {
      const contents = await collections.fetchContents(cids);
      return contents.map(toCollectionContent);
    } catch (error) {
      throw this.collectionError(error, '加载收藏正文失败');
    }
  }

  async getCollectionFullItems(cids: string[]): Promise<CollectionFullItem[]> {
    const { collections } = this.online();
    try {
      const items = await collections.fetchFullItems(cids);
      return items.map(toCollectionFullItem);
    } catch (error) {
      throw this.collectionError(error, '加载收藏详情失败');
    }
  }

  async applyCollectionFileDownload(
    cid: string,
    fileInfo: CollectionFileInfo,
    options?: { needThumb?: boolean; thumbSize?: number },
  ): Promise<CollectionFileDownloadInfo> {
    const { collections } = this.online();
    try {
      const info = await collections.applyFileDownload(
        cid,
        fromCollectionFileInfo(fileInfo),
        options?.needThumb ?? false,
        options?.thumbSize ?? 0,
      );
      return toCollectionFileDownloadInfo(info);
    } catch (error) {
      throw this.collectionError(error, '获取收藏文件下载地址失败');
    }
  }

  async createTextCollection(input: CreateTextCollectionInput): Promise<CollectionCreateResult> {
    const { collections } = this.online();
    try {
      const uploads =
        input.mediaUploads && input.mediaUploads.length > 0 ? input.mediaUploads.map(fromCollectionMediaUpload) : null;
      const result = await collections.createTextItem(
        input.text,
        input.title ?? '',
        input.customGroupId ?? 0,
        input.needShareUrl ?? false,
        uploads,
      );
      return toCollectionCreateResult(result);
    } catch (error) {
      throw this.collectionError(error, '创建收藏失败');
    }
  }

  async createMediaCollection(input: CreateMediaCollectionInput): Promise<CollectionCreateResult> {
    const { collections } = this.online();
    try {
      const result = await collections.createMediaItem(
        fromCollectionMediaUpload(input.media),
        input.customGroupId ?? 0,
      );
      return toCollectionCreateResult(result);
    } catch (error) {
      throw this.collectionError(error, '上传媒体收藏失败');
    }
  }

  async editCollectionItem(
    item: CollectionItem,
    content: CollectionContent,
    mediaUploads?: readonly CollectionEmbeddedMediaUpload[],
  ): Promise<CollectionEditResult> {
    const { collections } = this.online();
    try {
      const uploads = mediaUploads && mediaUploads.length > 0 ? mediaUploads.map(fromCollectionMediaUpload) : null;
      const result = await collections.editItem(fromCollectionItem(item), fromCollectionContent(content), uploads);
      return toCollectionEditResult(result);
    } catch (error) {
      throw this.collectionError(error, '编辑收藏失败');
    }
  }

  async deleteCollectionItems(cids: string[]): Promise<CollectionDeleteResult> {
    const { collections } = this.online();
    try {
      const result = await collections.deleteItems(cids);
      return toCollectionDeleteResult(result);
    } catch (error) {
      throw this.collectionError(error, '删除收藏失败');
    }
  }

  async getQuickLoginCredentials(): Promise<QuickLoginCredentials> {
    const client = this.online();
    const self = this.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    try {
      const [cipher, keyInfo] = await Promise.all([client.web.getPtloginCipher(), client.web.getClientKeyInfo()]);
      const aesKey = new Uint8Array(cipher.aesKey.buffer, cipher.aesKey.byteOffset, cipher.aesKey.byteLength).slice();
      const cipherTicket = new Uint8Array(
        cipher.cipherTicket.buffer,
        cipher.cipherTicket.byteOffset,
        cipher.cipherTicket.byteLength,
      ).slice();
      const expireSeconds = Number(keyInfo.expireTime);
      return {
        uin: self.uin,
        nickname: self.nickname || String(self.uin),
        clientKey: keyInfo.clientKey,
        keyIndex: keyInfo.keyIndex > 0 ? keyInfo.keyIndex : 19,
        clientKeyExpireSeconds: Number.isFinite(expireSeconds) && expireSeconds > 0 ? expireSeconds : 1800,
        aesKey,
        cipherTicket,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn('Cannot fetch quick-login credentials', error);
      throw new AppError('bad_gateway', '无法获取快捷登录凭据');
    }
  }

  async requestDbDecryptKey(meta: Uint8Array): Promise<Uint8Array> {
    const client = this.online();
    try {
      const int8Meta = new Int8Array(meta.buffer, meta.byteOffset, meta.byteLength);
      const rawKey = await client.database.requestDecryptKey(int8Meta);
      return new Uint8Array(rawKey.buffer, rawKey.byteOffset, rawKey.byteLength).slice();
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn('Cannot fetch NTQQ database decrypt key', error);
      throw new AppError('bad_gateway', '无法获取原版 QQ 数据库解密密钥');
    }
  }

  private async resolveFriendUid(client: AcidifyProtocolClient, uin: number) {
    const cached = this.identities.getUid(uin);
    if (cached) return cached;
    if (this.self?.uin === uin && this.selfUid) return this.selfUid;

    const friends = await client.contacts.fetchFriends();
    for (const friend of friends) {
      const friendUin = Number(friend.uin);
      if (friendUin > 0 && friend.uid) {
        this.identities.record(friendUin, friend.uid);
      }
    }
    const resolved = this.identities.getUid(uin);
    if (!resolved) {
      throw new AppError('not_found', `无法解析好友 ${uin} 的 UID`);
    }
    return resolved;
  }

  async getRawMessageProtobuf(peer: Peer, seq: number): Promise<Uint8Array | null> {
    if (peer.scene === 'dataline') {
      throw new AppError('bad_request', '暂不支持获取文件传输助手消息的 Protobuf');
    }
    const client = this.online();

    try {
      const isFriend = peer.scene === 'friend';
      const cmd = isFriend ? ssoGetC2cMsgCmd : ssoGetGroupMsgCmd;
      const reqBytes = isFriend
        ? encodeSsoGetC2cMsgReq(await this.resolveFriendUid(client, peer.uin), seq, seq)
        : encodeSsoGetGroupMsgReq(peer.uin, seq, seq);

      const ssoResponse = await client.sendPacket(cmd, toInt8Array(reqBytes), {
        timeoutMillis: rawMessageFetchTimeoutMs,
      });
      if (ssoResponse.retCode !== 0) {
        const detail = ssoResponse.extra?.trim();
        throw new AppError(
          'bad_gateway',
          detail ? `协议返回错误（${ssoResponse.retCode}）：${detail}` : `协议返回错误（${ssoResponse.retCode}）`,
        );
      }

      const rawResp = new Uint8Array(
        ssoResponse.response.buffer,
        ssoResponse.response.byteOffset,
        ssoResponse.response.byteLength,
      );
      const envelope = isFriend ? extractC2cRawMessages(rawResp) : extractGroupRawMessages(rawResp);
      if (envelope.retcode !== 0) {
        const detail = envelope.errorMsg.trim();
        throw new AppError(
          'bad_gateway',
          detail ? `拉取原始消息失败（${envelope.retcode}）：${detail}` : `拉取原始消息失败（${envelope.retcode}）`,
        );
      }

      return selectRawMessageBySeq(envelope.messages, peer.scene, seq);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch raw protobuf for ${peer.scene} ${peer.uin}#${seq}`, error);
      throw new AppError('bad_gateway', '拉取原始消息 Protobuf 失败');
    }
  }

  getProtocolContext(): ProtocolContextSnapshot | null {
    const self = this.self;
    const selfUid = this.selfUid;
    const config = this.config;
    const connection = this.connection;
    if (!self || !selfUid || !config || !connection) return null;
    const fields = parsePcAppInfoProtocolFields(config.appInfoJson);
    const kindName = String(connection.client.capabilities.kind).toLowerCase();
    return {
      self: { uin: self.uin, uid: selfUid },
      protocol: {
        kind: kindName.includes('android') ? 'android' : 'pc',
        ssoVersion: fields.ssoVersion,
      },
      app: {
        os: fields.os,
        vendorOs: fields.vendorOs,
        kernel: fields.kernel,
        currentVersion: fields.currentVersion,
        buildVersion: fields.buildVersion,
        appId: fields.appId,
        subAppId: fields.subAppId,
        packageName: fields.packageName,
        qua: fields.qua,
      },
    };
  }

  async sendRawPacket(cmd: string, payload: Uint8Array, options?: { timeoutMs?: number }): Promise<RawSsoResponse> {
    const client = this.online();
    try {
      const ssoResponse = await client.sendPacket(
        cmd,
        toInt8Array(payload),
        options?.timeoutMs !== undefined ? { timeoutMillis: options.timeoutMs } : undefined,
      );
      const response = new Uint8Array(
        ssoResponse.response.buffer,
        ssoResponse.response.byteOffset,
        ssoResponse.response.byteLength,
      ).slice();
      return {
        retCode: ssoResponse.retCode,
        command: ssoResponse.command,
        response,
        sequence: ssoResponse.sequence,
        extra: ssoResponse.extra ?? null,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Raw SSO packet failed for ${cmd}`, error);
      throw new AppError('bad_gateway', `发送协议包 ${cmd} 失败`);
    }
  }

  onPushPacket(command: string, listener: (packet: RawSsoPushPacket) => void): () => void {
    let listeners = this.pushListeners.get(command);
    if (!listeners) {
      listeners = new Set();
      this.pushListeners.set(command, listeners);
      if (this.connection) {
        this.attachPushCommand(this.connection, command);
      }
    }
    listeners.add(listener);

    return () => {
      const current = this.pushListeners.get(command);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.pushListeners.delete(command);
        const unsub = this.connection?.unsubscribePushes.get(command);
        if (unsub) {
          unsub();
          this.connection?.unsubscribePushes.delete(command);
        }
      }
    };
  }

  private attachPushCommand(connection: Connection, command: string) {
    if (connection.unsubscribePushes.has(command)) return;
    const unsub = connection.client.onPush((raw) => {
      if (this.connection !== connection || this.disposed) return;
      const listeners = this.pushListeners.get(command);
      if (!listeners || listeners.size === 0) return;
      const payload = new Uint8Array(raw.payload.buffer, raw.payload.byteOffset, raw.payload.byteLength).slice();
      const packet: RawSsoPushPacket = {
        command: raw.command,
        sequence: raw.sequence,
        payload,
        handledInternally: raw.handledInternally,
      };
      for (const listener of [...listeners]) {
        try {
          listener(packet);
        } catch (error) {
          this.ctx.logger.warn(`Error in protocol push listener for ${command}`, error);
        }
      }
    }, command);
    connection.unsubscribePushes.set(command, unsub);
  }

  async resolveUid(uin: number, options?: { groupHint?: number; cacheOnly?: boolean }): Promise<string | null> {
    if (this.self?.uin === uin && this.selfUid) return this.selfUid;
    const cached = this.identities.getUid(uin);
    if (cached) return cached;
    if (options?.cacheOnly) return null;

    const client = this.online();
    if (options?.groupHint !== undefined && Number.isSafeInteger(options.groupHint) && options.groupHint > 0) {
      try {
        const members = await client.groups.fetchMembers(BigInt(options.groupHint));
        for (const member of members) {
          const memberUin = Number(member.uin);
          if (memberUin > 0 && member.uid) {
            this.identities.record(memberUin, member.uid);
          }
        }
        const resolved = this.identities.getUid(uin);
        if (resolved) return resolved;
      } catch (error) {
        this.ctx.logger.debug(`Cannot resolve uid for ${uin} via group ${options.groupHint}: ${describe(error)}`);
      }
    }

    try {
      const friends = await client.contacts.fetchFriends();
      for (const friend of friends) {
        const friendUin = Number(friend.uin);
        if (friendUin > 0 && friend.uid) {
          this.identities.record(friendUin, friend.uid);
        }
      }
    } catch (error) {
      this.ctx.logger.debug(`Cannot resolve uid for ${uin} via friends: ${describe(error)}`);
    }
    return this.identities.getUid(uin) ?? null;
  }

  async resolveUin(uid: string, options?: { cacheOnly?: boolean }): Promise<number | null> {
    if (this.selfUid === uid && this.self) return this.self.uin;
    const cached = this.identities.getUin(uid);
    if (cached !== undefined) return cached;
    if (options?.cacheOnly) return null;

    const client = this.online();
    try {
      const info = await client.contacts.fetchUserInfoByUid(uid);
      if (info.uin > 0n) {
        const resolved = Number(info.uin);
        this.identities.record(resolved, uid);
        return resolved;
      }
    } catch (error) {
      this.ctx.logger.debug(`Cannot resolve uin for uid ${uid}: ${describe(error)}`);
    }
    return null;
  }

  private mailError(error: unknown, fallback: string) {
    if (error instanceof AppError) return error;
    const info = classifyError(error);
    const reason = info.serviceMessage || fallback;
    return new AppError('bad_gateway', info.code == null ? reason : `${reason}（${info.code}）`, { cause: error });
  }

  async fetchMailNotifyInfo(): Promise<MailNotifySnapshot> {
    const client = this.online();
    try {
      const info = await client.mail.fetchNotifyInfo();
      return toMailNotifySnapshot(info, Number(client.uin));
    } catch (error) {
      throw this.mailError(error, '获取 QQ 邮箱通知失败');
    }
  }

  async markMailsNotified(mailIds: string[]): Promise<void> {
    if (mailIds.length === 0) return;
    const client = this.online();
    try {
      await client.mail.markNotified(mailIds);
    } catch (error) {
      throw this.mailError(error, '标记邮件已通知失败');
    }
  }

  async deleteMails(mailIds: string[]): Promise<void> {
    if (mailIds.length === 0) return;
    const client = this.online();
    try {
      await client.mail.deleteMails(mailIds);
    } catch (error) {
      throw this.mailError(error, '删除邮件失败');
    }
  }

  private setState(state: LoginState) {
    this.state = state;
    this.fileSign.setOnline(state.kind === 'online');
    this.ctx.emit('client/login', state);
  }

  async dispose() {
    this.disposed = true;
    this.generation += 1;
    this.loggingIn = undefined;
    this.pushListeners.clear();
    await this.disconnect();
    await this.fileSign.dispose();
    await this.identities.dispose();
  }
}
