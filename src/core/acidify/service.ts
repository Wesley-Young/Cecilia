import {
  type AppInfo,
  Bot,
  type BotFaceDetail,
  BotFriendSyncRange,
  BotGroupSyncRange,
  BotOnlineException,
  type BotOutgoingMessageBuilder,
  CoroutineScope,
  LagrangeUrlSignProvider,
  LogHandler,
  LogLevel,
  ServiceException,
  SessionRenewalException,
  SessionStore,
  StreamMediaSource,
  UnexpectedUinException,
} from '@acidify/core';
import type { Logger } from '@fraqjs/kernel';

import {
  ChatClient,
  type FileDownloadTarget,
  type FileUploadTarget,
  type LogoutOptions,
  type PinnedPeers,
  type SendResult,
} from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  type Friend,
  type Group,
  type GroupAnnouncement,
  type GroupMember,
  type GroupMsgMask,
  isValidMuteDuration,
  maxMemberTitleBytes,
  type UserProfile,
  utf8ByteLength,
} from '#core/model/contact.ts';
import type { GroupEssencePage } from '#core/model/essence.ts';
import type { FaceDetail, MarketFace, MarketFacePackage } from '#core/model/face.ts';
import type { GroupFileList } from '#core/model/group-file.ts';
import type { LoginState } from '#core/model/login.ts';
import type { ForwardedMessage, RemoteMessage } from '#core/model/message.ts';
import type { FriendNotification, GroupNotificationPage, GroupRequestType } from '#core/model/notification.ts';
import type { Peer } from '#core/model/peer.ts';
import type { ReactionUser } from '#core/model/reaction.ts';
import { defaultImageSummary, type OutgoingSegment } from '#core/model/segment.ts';
import { type AccountSettings, isComplete } from '#core/model/settings.ts';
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
import { bundledAppInfo } from './app-info.ts';
import {
  fromGroupMsgMask,
  fromGroupRequestType,
  fromImageFormat,
  fromImageSubType,
  fromSyncCursor,
  toDataUrl,
  toFaceDetail,
  toForwardedMessage,
  toFriend,
  toFriendNotification,
  toFriendNudgeEvent,
  toGroup,
  toGroupAnnouncement,
  toGroupEssencePage,
  toGroupFileList,
  toGroupMember,
  toGroupMsgMask,
  toGroupNotificationPage,
  toGroupNudgeEvent,
  toInfoSyncSnapshot,
  toMarketFace,
  toMarketFacePackage,
  toPeer,
  toQrCodeState,
  toReactionUser,
  toRemoteMessage,
  toSyncFriendMessages,
  toSyncGroupMessages,
  toUinList,
  toUserProfile,
} from './mapper.ts';

const sessionKey = 'session';
/** Poll interval for QR code state queries (1s, the minimum accepted by acidify). */
const qrQueryInterval = 1_000n;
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

const mismatchMessage = (actualUin: bigint, expectedUin: number | bigint) =>
  `登录的账号 ${actualUin} 与设置的 ${expectedUin} 不一致`;

function qua(appInfo: AppInfo): string {
  const os = appInfo.os === 'Mac' ? 'MAC' : appInfo.os === 'Windows' ? 'WIN' : 'LNX';
  return `V1_${os}_NQ_${appInfo.currentVersion.replace('-', '_')}_GW_B`;
}

function logHandler(logger: Logger): LogHandler {
  return {
    handleLog(level, tag, message, throwable) {
      const line = `[${tag}] ${message}`;
      switch (level.name) {
        case 'VERBOSE':
        case 'DEBUG':
          return logger.debug(line);
        case 'INFO':
          return logger.info(line);
        case 'WARN':
          return logger.warn(line, throwable ?? undefined);
        case 'ERROR':
          return logger.error(line, throwable ?? undefined);
      }
    },
    [LogHandler.Symbol]: true,
  };
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

function hasCredentials(session: SessionStore): boolean {
  return session.a2.length > 0 || session.encryptedA1.length > 0;
}

function hasUsableSession(session: SessionStore | undefined, uin: number): boolean {
  return session !== undefined && Number(session.uin) === uin && hasCredentials(session);
}

const toInt8Array = (data: Uint8Array) => new Int8Array(data.buffer, data.byteOffset, data.byteLength);

function buildOutgoingSegments(builder: BotOutgoingMessageBuilder, segments: readonly OutgoingSegment[]) {
  for (const segment of segments) {
    switch (segment.type) {
      case 'text':
        builder.text(segment.text);
        break;
      case 'mention':
        builder.mention(segment.uin == null ? null : BigInt(segment.uin), segment.name);
        break;
      case 'face':
        builder.face(segment.faceId, segment.isLarge ?? false);
        break;
      case 'reply':
        builder.reply(BigInt(segment.seq));
        break;
      case 'image': {
        const subType = segment.subType ?? 'normal';
        const summary = segment.summary?.trim() || defaultImageSummary(subType);
        builder.image(
          toInt8Array(segment.data),
          fromImageFormat(segment.format),
          segment.width,
          segment.height,
          fromImageSubType(subType),
          summary,
        );
        break;
      }
      case 'record':
        builder.record(toInt8Array(segment.data), BigInt(Math.max(1, Math.round(segment.duration))));
        break;
      case 'video':
        builder.video(
          toInt8Array(segment.data),
          Math.max(1, Math.round(segment.width)),
          Math.max(1, Math.round(segment.height)),
          BigInt(Math.max(1, Math.round(segment.duration))),
          toInt8Array(segment.thumb),
          fromImageFormat(segment.thumbFormat),
        );
        break;
      case 'market-face':
        builder.marketFace(segment.emojiId, segment.emojiPackageId, segment.key, segment.summary?.trim() || undefined);
        break;
      case 'light-app':
        builder.lightApp(segment.payload);
        break;
      case 'forward':
        builder.forward((forward) => {
          forward.title = segment.title;
          forward.preview = [...segment.preview];
          forward.summary = segment.summary;
          forward.prompt = segment.prompt;
          for (const node of segment.nodes) {
            forward.node(
              BigInt(node.senderUin),
              node.senderName,
              (inner) => buildOutgoingSegments(inner, node.segments),
              BigInt(node.timestamp),
              node.senderUid ?? null,
              node.avatarUrl ?? null,
              node.sourceGroupUin != null ? BigInt(node.sourceGroupUin) : null,
            );
          }
        });
        break;
    }
  }
}

/** Validated settings needed to construct a fresh single-use Bot for each login attempt. */
interface BotConfig {
  uin: number;
  signUrl: string;
  signToken: string;
  appInfo: AppInfo;
}

/** One single-use bot and the coroutine scope it runs in; torn down whenever it goes offline or fails to log in. */
interface Connection {
  bot: Bot;
  scope: CoroutineScope;
  sessionStore: SessionStore;
  uin: number;
}

export interface AcidifyOptions {
  /** Optional local bridge URL forwarding Sign API calls through the host's configured proxy session. */
  signBridgeUrl?: string | undefined;
}

/**
 * ChatClient backed by an acidify PC protocol bot. A fresh Bot is created for each login attempt and destroyed on
 * logout, offline, failure, or settings change; callbacks from a replaced bot are ignored.
 */
export class AcidifyClient extends ChatClient {
  private state: LoginState = { kind: 'unconfigured', message: '请先完成账号设置' };
  private config: BotConfig | undefined;
  private connection: Connection | undefined;
  private hasSession = false;
  private loggingIn: Promise<void> | undefined;
  private generation = 0;
  private retries = 0;
  private retryTimer: NodeJS.Timeout | undefined;
  private disposed = false;
  private readonly ctx: ChatContext;
  private readonly secrets: Secrets;
  private readonly settings: SettingsStore;
  private readonly signBridgeUrl: string | undefined;

  constructor(ctx: ChatContext, secrets: Secrets, settings: SettingsStore, options: AcidifyOptions = {}) {
    super();
    this.ctx = ctx;
    this.secrets = secrets;
    this.settings = settings;
    this.signBridgeUrl = options.signBridgeUrl;
  }

  get loginState(): LoginState {
    return this.state;
  }

  async applySettings(settings: AccountSettings) {
    this.generation += 1;
    this.loggingIn = undefined;
    const generation = this.generation;
    await this.disconnect();
    if (this.disposed || this.generation !== generation) return;

    const appInfo = bundledAppInfo(settings.appInfo);
    if (!isComplete(settings) || settings.uin === null) {
      this.config = undefined;
      this.hasSession = false;
      this.setState({ kind: 'unconfigured', message: '请先完成账号设置' });
      return;
    }
    if (!appInfo) {
      this.config = undefined;
      this.hasSession = false;
      this.setState({ kind: 'unconfigured', message: '所选的协议版本已不可用，请重新选择' });
      return;
    }

    this.config = {
      uin: settings.uin,
      signUrl: settings.signUrl,
      signToken: settings.signToken,
      appInfo,
    };
    const saved = await this.loadSessionStore(settings.uin);
    const autoLogin = await this.settings.isAutoLogin();
    if (this.disposed || this.generation !== generation) return;
    this.hasSession = hasUsableSession(saved, settings.uin);
    this.retries = 0;
    this.setState({ kind: 'idle', withSession: this.hasSession });
    // A saved session logs in by itself unless the user explicitly logged out.
    if (this.hasSession && autoLogin) void this.login();
  }

  private async readRawSession(): Promise<SessionStore | undefined> {
    const saved = await this.secrets.get(sessionKey);
    if (!saved) return undefined;
    try {
      return SessionStore.fromJson(saved);
    } catch (error) {
      this.ctx.logger.warn('Cannot parse the saved session; dropping it', error);
      await this.secrets.delete(sessionKey);
      return undefined;
    }
  }

  /**
   * Loads the profile's stored SessionStore, preserving its device identity (`guid` and `deviceName`). If saved
   * credentials belong to another UIN, clears only the credentials so the device identity remains stable.
   */
  private async loadSessionStore(uin: number): Promise<SessionStore | undefined> {
    const session = await this.readRawSession();
    if (!session) return undefined;
    if (session.uin !== 0n && Number(session.uin) !== uin) {
      await this.clearSavedCredentials(session);
    }
    return session;
  }

  /** Clears login tickets from the stored SessionStore while keeping the profile's device `guid` and `deviceName`. */
  private async clearSavedCredentials(existing?: SessionStore): Promise<void> {
    const session = existing ?? (await this.readRawSession());
    if (!session) return;
    session.clear();
    session.uin = 0n;
    session.uid = '';
    await this.secrets.set(sessionKey, session.toJson());
  }

  private createConnection(config: BotConfig, sessionStore: SessionStore): Connection {
    const scope = new CoroutineScope(true);
    const guid = Buffer.from(sessionStore.guid.buffer, sessionStore.guid.byteOffset, sessionStore.guid.byteLength);
    const signUrl = this.signBridgeUrl
      ? `${this.signBridgeUrl}/${Buffer.from(config.signUrl, 'utf8').toString('base64url')}`
      : config.signUrl;
    const signProvider = new LagrangeUrlSignProvider(
      scope,
      signUrl,
      config.signToken,
      BigInt(config.uin),
      guid.toString('hex'),
      qua(config.appInfo),
    );
    const bot = Bot.create(
      config.appInfo,
      sessionStore,
      signProvider,
      scope,
      LogLevel.INFO,
      logHandler(this.ctx.logger),
    );
    const connection: Connection = { bot, scope, sessionStore, uin: config.uin };
    const current = () => this.connection === connection;

    bot.onQRCodeGenerated((event) => {
      if (current()) {
        this.setState({
          kind: 'qrcode',
          image: toDataUrl(event.png),
          url: event.url || undefined,
          state: 'waiting',
        });
      }
    });
    bot.onQRCodeStateQuery((event) => {
      if (!current()) return;
      // Do not advance to "scanned" if the scanning account already mismatches; acidify will abort the login next.
      if (event.uin != null && event.uin > 0n && event.uin !== BigInt(connection.uin)) return;
      const qrState = toQrCodeState(event.state);
      if (qrState && this.state.kind === 'qrcode' && this.state.state !== qrState) {
        this.setState({ ...this.state, state: qrState });
      }
    });
    bot.onSessionStoreUpdated((event) => {
      if (!current() || Number(event.sessionStore.uin) !== connection.uin) return;
      this.hasSession = hasCredentials(event.sessionStore);
      this.secrets
        .set(sessionKey, event.sessionStore.toJson())
        .catch((error: unknown) => this.ctx.logger.error('Cannot save the session', error));
    });
    bot.onBotOffline((event) => {
      if (!current() || this.state.kind !== 'online') return;
      // Tear down the single-use bot right away; the scheduled retry builds a fresh instance.
      void this.destroyConnection(connection, false);
      this.scheduleRetry(event.reason);
    });
    bot.onMessageReceive((event) => {
      const message = current() ? toRemoteMessage(event.message) : undefined;
      if (message) this.ctx.emit('client/message', message);
    });
    bot.onMessageRecall((event) => {
      const peer = current() ? toPeer(event.scene, event.peerUin) : undefined;
      if (peer) {
        this.ctx.emit('client/recall', {
          peer,
          seq: Number(event.messageSeq),
          operatorUin: Number(event.operatorUin) || undefined,
        });
      }
    });
    bot.onFriendMessageRead((event) => {
      if (!current()) return;
      const uin = Number(event.userUin);
      const readSeq = Number(event.readSeq);
      const readTime = Number(event.readTime);
      if (uin > 0 && (readSeq > 0 || readTime > 0)) {
        this.ctx.emit('client/read', { peer: { scene: 'friend', uin }, readSeq, readTime });
      }
    });
    bot.onGroupMessageRead((event) => {
      if (!current()) return;
      const uin = Number(event.groupUin);
      const readSeq = Number(event.readSeq);
      if (uin > 0 && readSeq > 0) {
        this.ctx.emit('client/read', { peer: { scene: 'group', uin }, readSeq, readTime: 0 });
      }
    });
    bot.onPinChanged((event) => {
      const peer = current() ? toPeer(event.scene, event.peerUin) : undefined;
      if (peer) this.ctx.emit('client/pin', { peer, pinned: event.isPinned });
    });
    bot.onFriendDoNotDisturbChange((event) => {
      if (!current()) return;
      this.ctx.emit('client/friend-dnd', {
        uin: Number(event.userUin),
        doNotDisturb: event.isDoNotDisturb,
      });
    });
    bot.onFriendRequest(() => {
      if (current()) this.ctx.emit('client/friend-request', undefined);
    });
    bot.onGroupJoinRequest(() => {
      if (current()) this.ctx.emit('client/group-notification', undefined);
    });
    bot.onGroupInvitedJoinRequest(() => {
      if (current()) this.ctx.emit('client/group-notification', undefined);
    });
    bot.onGroupAdminChange((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-admin', {
        group: Number(event.groupUin),
        uin: Number(event.userUin),
        role: event.isSet ? 'admin' : 'member',
      });
    });
    bot.onGroupSpecialTitleGrant((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-title', {
        group: Number(event.groupUin),
        uin: Number(event.userUin),
        title: event.specialTitle,
      });
    });
    bot.onGroupMemberIncrease((event) => {
      if (!current()) return;
      const operatorUin = event.operatorUin != null ? Number(event.operatorUin) || undefined : undefined;
      const invitorUin = event.invitorUin != null ? Number(event.invitorUin) || undefined : undefined;
      this.ctx.emit('client/group-member-increase', {
        group: Number(event.groupUin),
        uin: Number(event.userUin),
        operatorUin,
        invitorUin,
      });
    });
    bot.onGroupMemberDecrease((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-member-decrease', {
        group: Number(event.groupUin),
        uin: Number(event.userUin),
      });
    });
    bot.onGroupMute((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-mute', {
        group: Number(event.groupUin),
        userUin: Number(event.userUin),
        operatorUin: Number(event.operatorUin),
        duration: event.duration,
      });
    });
    bot.onGroupWholeMute((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-whole-mute', {
        group: Number(event.groupUin),
        operatorUin: Number(event.operatorUin),
        isMute: event.isMute,
      });
    });
    bot.onGroupNameChange((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-name', {
        group: Number(event.groupUin),
        name: event.newGroupName,
      });
    });
    bot.onGroupMsgMaskChange((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-msg-mask', {
        group: Number(event.groupUin),
        msgMask: toGroupMsgMask(event.msgMask),
      });
    });
    bot.onGroupMessageReaction((event) => {
      if (!current() || !event.faceId) return;
      this.ctx.emit('client/group-reaction', {
        group: Number(event.groupUin),
        seq: Number(event.messageSeq),
        userUin: Number(event.userUin),
        code: event.faceId,
        type: event.type,
        isAdd: event.isAdd,
      });
    });
    bot.onGroupEssenceMessageChange((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-essence', {
        group: Number(event.groupUin),
        seq: Number(event.messageSeq),
        operatorUin: Number(event.operatorUin),
        isSet: event.isSet,
      });
    });
    bot.onGroupFileUpload((event) => {
      if (!current()) return;
      this.ctx.emit('client/group-files', { group: Number(event.groupUin) });
    });
    bot.onFriendNudge((event) => {
      const self = current() ? this.self : undefined;
      if (self) this.ctx.emit('client/nudge', toFriendNudgeEvent(event, self.uin));
    });
    bot.onGroupNudge((event) => {
      const self = current() ? this.self : undefined;
      if (self) this.ctx.emit('client/nudge', toGroupNudgeEvent(event, self.uin));
    });

    return connection;
  }

  /** Goes offline (when requested) and cancels a bot's coroutine scope; nothing it does afterwards reaches the context. */
  private async destroyConnection(connection: Connection, sendOffline = true) {
    if (this.connection === connection) this.connection = undefined;
    try {
      if (sendOffline && connection.bot.isLoggedIn) await connection.bot.offline();
    } catch (error) {
      this.ctx.logger.warn('Cannot go offline cleanly', error);
    } finally {
      connection.scope.cancel();
    }
  }

  /** Detaches and stops the active bot connection, cancelling any scheduled reconnect. */
  private async disconnect(sendOffline = true) {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const connection = this.connection;
    if (!connection) return;
    await this.destroyConnection(connection, sendOffline);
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

  private reconnect(sendOfflineOnDisconnect = false): Promise<void> {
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
      this.ctx.logger.info('System resumed while offline; retrying login immediately');
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retries = 0;
      void this.reconnect(false);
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

  /**
   * Re-authenticates a saved session without falling back to an unsolicited QR code on transient network errors (such
   * as Wi-Fi still associating after system wake-up). Only explicit server ticket rejections advance to EasyLogin or
   * fail permanently.
   */
  private async authenticateSession(bot: Bot, sessionStore: SessionStore): Promise<void> {
    if (sessionStore.a2.length > 0) {
      try {
        await bot.online(false);
        return;
      } catch (error) {
        if (!(error instanceof BotOnlineException) && !(error instanceof ServiceException)) {
          throw error;
        }
        this.ctx.logger.warn('Saved session rejected during reconnect; attempting EasyLogin', error);
      }
    }
    if (sessionStore.encryptedA1.length > 0) {
      await bot.renewSession();
      return;
    }
    throw new SessionExpiredError();
  }

  private async doLogin(autoReconnect = false, sendOfflineOnDisconnect = true) {
    const config = this.config;
    if (!config || this.disposed) return;
    const generation = this.generation;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    await this.disconnect(sendOfflineOnDisconnect);
    if (this.disposed || this.generation !== generation) return;

    const saved = await this.loadSessionStore(config.uin);
    if (this.disposed || this.generation !== generation) return;
    this.hasSession = hasUsableSession(saved, config.uin);
    if (autoReconnect && !this.hasSession) {
      this.retries = 0;
      this.setState({ kind: 'idle', withSession: false });
      return;
    }
    this.setState({ kind: 'logging-in', withSession: this.hasSession });

    const connection = this.createConnection(config, saved ?? SessionStore.empty());
    this.connection = connection;
    const { bot, uin } = connection;

    try {
      const expectedUin = BigInt(uin);
      if (autoReconnect) await this.authenticateSession(bot, connection.sessionStore);
      else if (this.hasSession) await bot.login(qrQueryInterval, false, expectedUin);
      else await bot.qrCodeLogin(qrQueryInterval, false, expectedUin);
      if (Number(bot.uin) !== uin) {
        const actualUin = bot.uin;
        await this.destroyConnection(connection);
        this.hasSession = false;
        this.retries = 0;
        await this.clearSavedCredentials(connection.sessionStore);
        if (this.disposed || this.generation !== generation) return;
        this.setState({
          kind: 'failed',
          message: mismatchMessage(actualUin, uin),
          withSession: false,
          mismatch: { expectedUin: uin, actualUin: Number(actualUin) },
        });
        return;
      }
      const info = await bot.fetchUserInfoByUin(bot.uin);
      if (this.disposed || this.connection !== connection) return;
      await this.settings.setAutoLogin(true);
      if (this.disposed || this.connection !== connection) return;
      this.retries = 0;
      this.setState({ kind: 'online', self: { uin, nickname: info.nickname } });
    } catch (error) {
      // Tear down the single-use bot instance before reporting failure or scheduling a retry.
      if (this.connection === connection) await this.destroyConnection(connection, !autoReconnect);
      else connection.scope.cancel();
      // The settings changed, logout ran, or the client stopped meanwhile; the newer flow owns the state now.
      if (this.disposed || this.generation !== generation) return;
      this.ctx.logger.warn('Login failed', error);
      if (error instanceof UnexpectedUinException) {
        this.retries = 0;
        if (this.hasSession && Number(connection.sessionStore.uin) !== uin) {
          this.hasSession = false;
          await this.clearSavedCredentials(connection.sessionStore);
        }
        if (this.disposed || this.generation !== generation) return;
        this.setState({
          kind: 'failed',
          message: mismatchMessage(error.actualUin, error.expectedUin),
          withSession: this.hasSession,
          mismatch: { expectedUin: Number(error.expectedUin), actualUin: Number(error.actualUin) },
        });
        return;
      }
      if (error instanceof SessionRenewalException || error instanceof SessionExpiredError) {
        this.retries = 0;
        this.setState({
          kind: 'failed',
          message: error.message || '登录态已过期，请重新登录',
          withSession: this.hasSession,
        });
        return;
      }
      // A dropped connection with a valid session is worth retrying; anything else needs the user.
      if (this.hasSession && (autoReconnect || this.retries > 0)) this.scheduleRetry(describe(error));
      else this.setState({ kind: 'failed', message: describe(error), withSession: this.hasSession });
    }
  }

  private scheduleRetry(reason: string) {
    if (this.disposed) return;
    const delay = retryDelays[Math.min(this.retries, retryDelays.length - 1)] ?? 60_000;
    this.retries += 1;
    this.setState({ kind: 'offline', reason, retryAt: Date.now() + delay });
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.reconnect(false), delay);
  }

  async logout(options: LogoutOptions = {}) {
    this.generation += 1;
    const generation = this.generation;
    this.loggingIn = undefined;
    const activeSession = this.connection?.sessionStore;
    await this.disconnect();
    await this.settings.setAutoLogin(false);
    if (options.clearCredentials) {
      await this.clearSavedCredentials(activeSession);
      this.hasSession = false;
    } else if (this.config) {
      const saved = await this.loadSessionStore(this.config.uin);
      this.hasSession = hasUsableSession(saved, this.config.uin);
    }
    this.retries = 0;
    if (!this.disposed && this.generation === generation && this.config) {
      this.setState({ kind: 'idle', withSession: this.hasSession });
    }
  }

  private online(): Bot {
    const bot = this.connection?.bot;
    if (!bot || this.state.kind !== 'online') throw new AppError('precondition_failed', '尚未登录');
    return bot;
  }

  async getFriends(forceUpdate = false): Promise<Friend[]> {
    const friends = (await this.online().getFriends(forceUpdate)).map(toFriend);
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

  async getGroups(forceUpdate = false): Promise<Group[]> {
    return (await this.online().getGroups(forceUpdate)).map(toGroup);
  }

  async getGroupMembers(group: number, forceUpdate = false): Promise<GroupMember[]> {
    return ((await this.online().getGroupMembers(BigInt(group), forceUpdate)) ?? []).map(toGroupMember);
  }

  async getGroupAnnouncements(group: number): Promise<GroupAnnouncement[]> {
    const bot = this.online();
    try {
      return (await bot.getGroupAnnouncements(BigInt(group))).map(toGroupAnnouncement);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch announcements of group ${group}`, error);
      throw new AppError('bad_gateway', '无法获取群公告');
    }
  }

  async getFriendRequests(isFiltered = false, limit = 80): Promise<FriendNotification[]> {
    const bot = this.online();
    try {
      return (await bot.getFriendRequests(isFiltered, limit)).map(toFriendNotification);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch friend requests (filtered=${isFiltered}, limit=${limit})`, error);
      throw new AppError('bad_gateway', '无法获取好友通知');
    }
  }

  async setFriendRequest(initiatorUid: string, accept: boolean, isFiltered = false): Promise<void> {
    const bot = this.online();
    if (isFiltered && !accept) {
      throw new AppError('bad_request', '已过滤的好友申请仅支持同意');
    }
    try {
      await bot.setFriendRequest(initiatorUid, accept, isFiltered);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot ${accept ? 'accept' : 'reject'} friend request from ${initiatorUid}`, error);
      throw new AppError('bad_gateway', accept ? '无法同意好友申请' : '无法拒绝好友申请');
    }
  }

  async setFriendRemark(uin: number, remark: string): Promise<void> {
    const bot = this.online();
    try {
      await bot.setFriendRemark(BigInt(uin), remark);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set remark for friend ${uin}`, error);
      throw new AppError('bad_gateway', '无法设置好友备注');
    }
  }

  async setFriendCategory(uin: number, categoryId: number): Promise<void> {
    const bot = this.online();
    try {
      await bot.setFriendCategory(BigInt(uin), categoryId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set category ${categoryId} for friend ${uin}`, error);
      throw new AppError('bad_gateway', '无法设置好友分组');
    }
  }

  async getGroupNotifications(startSequence?: string, isFiltered = false, count = 20): Promise<GroupNotificationPage> {
    const bot = this.online();
    const start = startSequence ? BigInt(startSequence) : null;
    try {
      const page = toGroupNotificationPage(await bot.getGroupNotifications(start, isFiltered, count), isFiltered);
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
    const bot = this.online();
    try {
      await bot.setGroupRequest(BigInt(group), BigInt(seq), fromGroupRequestType(type), accept, isFiltered, reason);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(
        `Cannot ${accept ? 'accept' : 'reject'} group ${type} ${group}#${seq} (filtered=${isFiltered})`,
        error,
      );
      throw new AppError('bad_gateway', accept ? '无法同意入群申请' : '无法拒绝入群申请');
    }
  }

  async getUserProfile(uin: number): Promise<UserProfile> {
    return toUserProfile(await this.online().fetchUserInfoByUin(BigInt(uin)));
  }

  async setMemberCard(group: number, uin: number, card: string) {
    await this.online().setGroupMemberCard(BigInt(group), BigInt(uin), card);
  }

  async setMemberTitle(group: number, uin: number, title: string) {
    const bot = this.online();
    if (utf8ByteLength(title) > maxMemberTitleBytes) {
      throw new AppError('bad_request', `群头衔不能超过 ${maxMemberTitleBytes} 个字节`);
    }
    try {
      await bot.setGroupMemberSpecialTitle(BigInt(group), BigInt(uin), title);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set special title of ${uin} in group ${group}`, error);
      throw new AppError('bad_gateway', '无法设置群头衔');
    }
  }

  async setMemberMute(group: number, uin: number, duration: number) {
    const bot = this.online();
    if (!isValidMuteDuration(duration)) {
      throw new AppError('bad_request', '禁言时长须在 1 分钟至 30 天之间');
    }
    try {
      await bot.setGroupMemberMute(BigInt(group), BigInt(uin), duration);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot set mute=${duration}s of ${uin} in group ${group}`, error);
      throw new AppError('bad_gateway', duration > 0 ? '无法禁言该成员' : '无法解除禁言');
    }
  }

  async setGroupMsgMask(group: number, msgMask: GroupMsgMask): Promise<void> {
    try {
      await this.online().setGroupMsgMask(BigInt(group), fromGroupMsgMask(msgMask));
    } catch (error) {
      this.ctx.logger.warn(`Cannot set message mask ${msgMask} for group ${group}`, error);
      throw new AppError('bad_gateway', '无法修改消息提醒方式');
    }
  }

  async getPinned(): Promise<PinnedPeers> {
    const pins = await this.online().getPins();
    return { friends: toUinList(pins.friendUins), groups: toUinList(pins.groupUins) };
  }

  async setPinned(peer: Peer, pinned: boolean): Promise<void> {
    const bot = this.online();
    try {
      if (peer.scene === 'friend') await bot.setFriendPin(BigInt(peer.uin), pinned);
      else await bot.setGroupPin(BigInt(peer.uin), pinned);
    } catch (error) {
      this.ctx.logger.warn(`Cannot set pin=${pinned} for ${peer.scene} ${peer.uin}`, error);
      throw new AppError('bad_gateway', pinned ? '无法置顶会话' : '无法取消置顶');
    }
  }

  async syncInfo(cursor?: SyncCursor): Promise<InfoSyncSnapshot> {
    const result = await this.online().syncInfo(cursor ? fromSyncCursor(cursor) : undefined);
    return toInfoSyncSnapshot(result);
  }

  async batchSyncGroupMessages(ranges: GroupSyncRange[]): Promise<SyncGroupMessages[]> {
    if (ranges.length === 0) return [];
    const items = ranges.map(
      (range) => new BotGroupSyncRange(BigInt(range.groupUin), BigInt(range.beginSeq), BigInt(range.endSeq)),
    );
    return (await this.online().batchSyncGroupMessages(items)).map(toSyncGroupMessages);
  }

  async batchSyncFriendMessages(ranges: FriendSyncRange[]): Promise<SyncFriendMessages[]> {
    if (ranges.length === 0) return [];
    const items = ranges.map(
      (range) => new BotFriendSyncRange(BigInt(range.friendUin), BigInt(range.beginSeq), BigInt(range.endSeq)),
    );
    return (await this.online().batchSyncFriendMessages(items)).map(toSyncFriendMessages);
  }

  async sendMessage(peer: Peer, segments: OutgoingSegment[], clientSeq: number, random: number): Promise<SendResult> {
    const bot = this.online();
    const uin = BigInt(peer.uin);
    const build = (builder: BotOutgoingMessageBuilder) => buildOutgoingSegments(builder, segments);
    const result =
      peer.scene === 'friend'
        ? await bot.sendFriendMessageRich(uin, BigInt(clientSeq), random, build)
        : await bot.sendGroupMessageRich(uin, BigInt(clientSeq), random, build);
    return {
      seq: Number(result.sequence),
      time: Number(result.sendTime),
      ...(result.forwardResId ? { forwardResId: result.forwardResId } : {}),
    };
  }

  async getHistory(peer: Peer, limit: number, startSeq?: number): Promise<RemoteMessage[]> {
    const bot = this.online();
    const uin = BigInt(peer.uin);
    const start = startSeq === undefined ? null : BigInt(startSeq);
    const history =
      peer.scene === 'friend'
        ? await bot.getFriendHistoryMessages(uin, limit, start)
        : await bot.getGroupHistoryMessages(uin, limit, start);
    return history.messages
      .asJsReadonlyArrayView()
      .flatMap((message) => toRemoteMessage(message) ?? [])
      .sort((a, b) => a.seq - b.seq);
  }

  async markRead(peer: Peer, seq: number, time: number) {
    const bot = this.online();
    if (peer.scene === 'friend') await bot.markFriendMessagesAsRead(BigInt(peer.uin), BigInt(seq), BigInt(time));
    else await bot.markGroupMessagesAsRead(BigInt(peer.uin), BigInt(seq));
  }

  async recallMessage(peer: Peer, seq: number) {
    const bot = this.online();
    if (peer.scene === 'friend') await bot.recallFriendMessage(BigInt(peer.uin), BigInt(seq));
    else await bot.recallGroupMessage(BigInt(peer.uin), BigInt(seq));
  }

  async sendNudge(peer: Peer, targetUin: number) {
    const bot = this.online();
    const self = this.self;
    try {
      if (peer.scene === 'friend') {
        await bot.sendFriendNudge(BigInt(peer.uin), self !== undefined && targetUin === self.uin);
      } else {
        await bot.sendGroupNudge(BigInt(peer.uin), BigInt(targetUin));
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot nudge ${targetUin} in ${peer.scene} ${peer.uin}`, error);
      throw new AppError('bad_gateway', '戳一戳发送失败');
    }
  }

  async setGroupMessageReaction(group: number, seq: number, code: string, type: number, isAdd: boolean) {
    const bot = this.online();
    try {
      await bot.setGroupMessageReaction(BigInt(group), BigInt(seq), code, type, isAdd);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot ${isAdd ? 'add' : 'remove'} reaction ${type}:${code} on ${group}#${seq}`, error);
      throw new AppError('bad_gateway', isAdd ? '无法添加表情回应' : '无法取消表情回应');
    }
  }

  async getGroupMessageReactionUsers(group: number, seq: number, code: string, type: number): Promise<ReactionUser[]> {
    const bot = this.online();
    try {
      return (await bot.getGroupMessageReactionUsers(BigInt(group), BigInt(seq), code, type)).map(toReactionUser);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch reaction users for ${type}:${code} on ${group}#${seq}`, error);
      throw new AppError('bad_gateway', '无法获取回应成员列表');
    }
  }

  async getImageUrl(fileId: string): Promise<string> {
    return this.online().getDownloadUrl(fileId);
  }

  async getVideoThumbnailUrl(fileId: string, thumbFileId?: string): Promise<string> {
    const bot = this.online();
    if (thumbFileId && thumbFileId !== fileId) {
      try {
        return await bot.getVideoThumbnailDownloadUrl(thumbFileId);
      } catch (error) {
        this.ctx.logger.warn('Cannot fetch video thumbnail via thumbFileId, falling back to fileId', error);
      }
    }
    return bot.getVideoThumbnailDownloadUrl(fileId);
  }

  async getVideoUrl(fileId: string): Promise<string> {
    return this.online().getDownloadUrl(fileId);
  }

  async getRecordUrl(fileId: string): Promise<string> {
    const url = await this.online().getDownloadUrl(fileId);
    try {
      const parsed = new URL(url);
      // NTQQ RichMedia download URLs carry `format=amr`, which makes the CDN transcode to 8 kHz AMR-NB;
      // dropping it returns the original 24 kHz Tencent SILK V3 stream.
      if (parsed.searchParams.get('format') === 'amr') {
        parsed.searchParams.delete('format');
        return parsed.href;
      }
    } catch {
      // Let VoiceService handle invalid URLs uniformly.
    }
    return url;
  }

  async getFileUrl(target: FileDownloadTarget): Promise<string> {
    const bot = this.online();
    const validUrl = (raw: string): string | null => {
      try {
        const parsed = new URL(raw);
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname) return parsed.href;
      } catch {
        // Fall through.
      }
      return null;
    };

    if (target.peer.scene === 'friend') {
      if (!target.hash) {
        throw new AppError('bad_request', '文件缺少校验信息，无法下载');
      }
      let url: string;
      try {
        url = await bot.getPrivateFileDownloadUrl(BigInt(target.peer.uin), target.fileId, target.hash, target.outgoing);
      } catch (error) {
        if (error instanceof AppError) throw error;
        this.ctx.logger.warn(`Cannot resolve file download URL for friend ${target.peer.uin}`, error);
        throw new AppError('bad_gateway', '无法获取文件，可能已过期');
      }
      const parsed = validUrl(url);
      if (parsed) return parsed;
      throw new AppError('bad_gateway', '无法获取文件，可能已过期');
    }

    let groupError: unknown;
    try {
      const parsed = validUrl(await bot.getGroupFileDownloadUrl(BigInt(target.peer.uin), target.fileId));
      if (parsed) return parsed;
    } catch (error) {
      if (error instanceof AppError) throw error;
      groupError = error;
    }

    // Forwarded bundles in a group chat may still contain C2C offline files that carry `hash` (`fileSubId`).
    if (target.hash) {
      try {
        const parsed = validUrl(
          await bot.getPrivateFileDownloadUrl(BigInt(target.peer.uin), target.fileId, target.hash, target.outgoing),
        );
        if (parsed) return parsed;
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

  async uploadFile(target: FileUploadTarget): Promise<string> {
    const bot = this.online();
    const fileName = target.fileName.trim();
    if (!fileName) throw new AppError('bad_request', '文件名不能为空');
    if (!Number.isSafeInteger(target.size) || target.size <= 0) {
      throw new AppError('bad_request', '不能发送空文件');
    }
    const source = new StreamMediaSource(BigInt(target.size), () => target.openStream());
    const onProgress = target.onProgress
      ? (uploadedBytes: bigint, totalBytes: bigint) => {
          const parsedTotal = Number(totalBytes);
          const total = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : target.size;
          const parsedUploaded = Number(uploadedBytes);
          const uploaded = Number.isFinite(parsedUploaded) ? Math.min(total, Math.max(0, parsedUploaded)) : 0;
          target.onProgress?.(uploaded, total);
        }
      : undefined;
    try {
      if (target.peer.scene === 'friend') {
        return await bot.uploadPrivateFileFromSource(BigInt(target.peer.uin), fileName, source, onProgress);
      }
      return await bot.uploadGroupFileFromSource(
        BigInt(target.peer.uin),
        fileName,
        source,
        target.folderId ?? '/',
        onProgress,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot upload file "${fileName}" to ${target.peer.scene} ${target.peer.uin}`, error);
      throw new AppError('bad_gateway', '文件上传失败');
    } finally {
      source.dispose();
    }
  }

  async getGroupFiles(group: number, folderId = '/', startIndex = 0, limit = 100): Promise<GroupFileList> {
    const bot = this.online();
    try {
      const result = await bot.getGroupFileList(BigInt(group), folderId, startIndex, limit);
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

  async getGroupEssenceMessages(group: number, pageIndex: number, pageSize: number): Promise<GroupEssencePage> {
    const bot = this.online();
    try {
      const result = await bot.getGroupEssenceMessages(BigInt(group), pageIndex, pageSize);
      return toGroupEssencePage(result);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot fetch essence messages of group ${group} (page ${pageIndex})`, error);
      throw new AppError('bad_gateway', '无法获取群精华');
    }
  }

  async getForwardedMessages(resId: string): Promise<ForwardedMessage[]> {
    return (await this.online().getForwardedMessages(resId)).map(toForwardedMessage);
  }

  async getFaceDetails(): Promise<FaceDetail[]> {
    const bot = this.online();
    let entries: BotFaceDetail[] = [];
    try {
      entries = [...bot.faceDetailMap.asJsReadonlyMapView().values()];
    } catch {
      // `faceDetailMap` stays uninitialized when the login-time refresh failed; retry below.
    }
    if (entries.length === 0) {
      await bot.refreshFaceDetailsMap();
      try {
        entries = [...bot.faceDetailMap.asJsReadonlyMapView().values()];
      } catch {
        return [];
      }
    }
    return entries.map(toFaceDetail);
  }

  async getFaceDetail(faceId: string): Promise<FaceDetail | null> {
    const detail = await this.online().getFaceDetail(faceId);
    return detail ? toFaceDetail(detail) : null;
  }

  async getCustomFaceUrls(): Promise<string[]> {
    return this.online().getCustomFaceUrl();
  }

  async getMarketFacePackages(): Promise<MarketFacePackage[]> {
    const packages = await this.online().getMarketFacePackages();
    return packages.map(toMarketFacePackage);
  }

  async getMarketFaces(emojiPackageId: number, fetchKeys = true): Promise<MarketFace[]> {
    const faces = await this.online().getMarketFaces(emojiPackageId, fetchKeys);
    return faces.map(toMarketFace);
  }

  private setState(state: LoginState) {
    this.state = state;
    this.ctx.emit('client/login', state);
  }

  async dispose() {
    this.disposed = true;
    this.generation += 1;
    this.loggingIn = undefined;
    await this.disconnect();
  }
}
