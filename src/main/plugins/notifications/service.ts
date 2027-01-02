import type { AlertMentionKind, MailAlert, MessageAlert, RequestAlert } from '@acidify/cecilia-core/model/alert';
import { type NotificationScene, type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import { type Logger, serviceToken } from '@fraqjs/kernel';
import { Notification, type NotificationConstructorOptions } from 'electron';

import type { AccountAlertEvent, AccountBackend } from '#main/plugins/accounts/service.ts';
import type { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import type { MediaCacheService } from '#main/plugins/media/service.ts';
import type { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';
import { NotificationAvatarCache } from './avatars.ts';

/** Coalescing window for bursts of normal messages in the same conversation, in ms. */
const burstWindowMs = 1_500;
/** Minimum gap between alert sounds for normal messages in the same conversation, in ms. */
const normalSoundCooldownMs = 4_000;
/** Minimum gap between alert sounds for mention/reply/@all messages in the same conversation, in ms. */
const mentionSoundCooldownMs = 2_000;
/** Minimum gap between alert sounds for normal messages across all conversations, in ms. */
const globalNormalSoundCooldownMs = 5_000;
/** Minimum gap between any two alert sounds across all conversations, so simultaneous mentions don't stack, in ms. */
const globalSoundCooldownMs = 1_000;
/** Maximum characters kept in a notification body before truncating with an ellipsis. */
const maxBodyChars = 120;
/** Maximum tracked live Notification instances kept per peer to bound memory. */
const maxActivePerPeer = 20;

const mentionLabels = {
  'at-me': '[有人@我]',
  'reply-me': '[有人回复我]',
  'at-all': '[@全体成员]',
} satisfies Record<AlertMentionKind, string>;

const supportedPlatform = process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux';

/** Short, Windows-WinRT-safe (< 64 char) group identifier shared across notifications for the same conversation. */
function groupIdOf(peer: Peer) {
  const prefix = peer.scene === 'group' ? 'g' : peer.scene === 'dataline' ? 'd' : 'f';
  return `${prefix}-${peer.uin}`;
}

/** Short, Windows-WinRT-safe (< 64 char) notification identifier for one message seq. */
function notificationIdOf(peer: Peer, seq: number) {
  return `${groupIdOf(peer)}-${seq}`;
}

/** Short, Windows-WinRT-safe group identifier for friend/group request notifications. */
function requestGroupIdOf(scene: NotificationScene): string {
  return scene === 'friend' ? 'req-f' : 'req-g';
}

/** Burst coalescing key for request notifications (per scene for friends, per group for group requests). */
function requestBurstKeyOf(alert: RequestAlert) {
  return alert.scene === 'friend' ? 'req-f' : `req-g-${alert.avatarPeer.uin}`;
}

function sanitizeOptionalComment(raw: string | undefined) {
  if (!raw) return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const chars = Array.from(collapsed);
  return chars.length > maxBodyChars ? `${chars.slice(0, maxBodyChars).join('')}…` : collapsed;
}

/**
 * Escapes markup in a Linux notification body. Electron hands the body to the freedesktop notification server verbatim,
 * and servers advertising `body-markup` (GNOME, KDE, dunst, mako, …) parse it, so a bare `&` or `<` would otherwise
 * garble or drop the notification. The summary (title) is plain text per the spec and is left untouched.
 */
function escapeBodyMarkup(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeBody(raw: string) {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '[新消息]';
  const chars = Array.from(collapsed);
  return chars.length > maxBodyChars ? `${chars.slice(0, maxBodyChars).join('')}…` : collapsed;
}

interface PendingBurst {
  timer: NodeJS.Timeout;
  profileId: string | null;
  latest: MessageAlert;
  count: number;
}

interface PendingRequestBurst {
  timer: NodeJS.Timeout;
  profileId: string | null;
  latest: RequestAlert;
  count: number;
}

export interface NotificationServiceOptions {
  cacheDir: string;
  mock: boolean;
}

/**
 * Displays native OS desktop notifications on Windows 10+, macOS and Linux (freedesktop notification server) from live
 * account alert signals. Runs entirely in the main process so notifications keep working while the macOS window is
 * closed or the Windows/Linux window is hidden in the system tray, and supports both local and remote account backends.
 */
export class NotificationService {
  static readonly token = serviceToken<NotificationService>('cecilia/NotificationService');
  private readonly accounts: AccountBackend;
  private readonly window: WindowService;
  private readonly prefs: ShellPrefsStore;
  private readonly avatars: NotificationAvatarCache;
  private readonly extensions: ExtensionHostService;
  private readonly logger: Logger;

  /** Strong references to active notifications per peer/seq so click handlers survive GC and Windows can close them. */
  private readonly active = new Map<string, Map<number, Notification>>();
  private readonly activeRequests = new Map<NotificationScene, Map<string, Notification>>();
  private readonly activeMail = new Map<string, Notification>();
  private readonly bursts = new Map<string, PendingBurst>();
  private readonly requestBursts = new Map<string, PendingRequestBurst>();
  private readonly lastNormalShownAt = new Map<string, number>();
  private readonly lastRequestShownAt = new Map<string, number>();
  private readonly lastSoundAt = new Map<string, number>();
  /** Timestamp of the most recent alert sound in any conversation. */
  private lastGlobalSoundAt = 0;
  private lastMailSoundAt = 0;
  private readonly peerDismissGen = new Map<string, number>();
  private readonly requestDismissGen = new Map<NotificationScene, number>();
  /** Tracks `${peerKey}:${seq}` currently awaiting avatar resolution so mid-flight recalls cancel delivery. */
  private readonly inFlight = new Set<string>();
  private requestNotificationSeq = 0;
  private mailNotificationSeq = 0;
  private generation = 0;
  private lastActiveProfileId: string | null = null;
  private disposed = false;

  private offAlert: (() => void) | undefined;
  private offAccounts: (() => void) | undefined;
  private offStatus: (() => void) | undefined;
  private offFocusChat: (() => void) | undefined;
  private offFocusNotifications: (() => void) | undefined;
  private offFocusMail: (() => void) | undefined;
  private offPrefs: (() => void) | undefined;

  constructor(
    options: NotificationServiceOptions,
    accounts: AccountBackend,
    window: WindowService,
    prefs: ShellPrefsStore,
    media: MediaCacheService,
    extensions: ExtensionHostService,
    logger: Logger,
  ) {
    this.accounts = accounts;
    this.window = window;
    this.prefs = prefs;
    this.avatars = new NotificationAvatarCache(options.cacheDir, options.mock, media, logger);
    this.extensions = extensions;
    this.logger = logger;
  }

  start() {
    this.lastActiveProfileId = this.accounts.getAccountsState().activeId;
    this.offAlert = this.accounts.onAlert((event) => this.handleAlertEvent(event));
    this.offAccounts = this.accounts.onAccountsChange((state) => {
      if (!state || state.activeId === this.lastActiveProfileId) return;
      this.lastActiveProfileId = state.activeId;
      this.dismissAll();
    });
    this.offStatus = this.accounts.onStatusChange((status) => {
      if (status.login === 'logged-out') this.dismissAll();
    });
    this.offFocusChat = this.window.onFocusChat((peer) => this.dismiss(peer));
    this.offFocusNotifications = this.window.onFocusNotifications((scene) => this.dismissRequests(scene));
    this.offFocusMail = this.window.onFocusMail(() => this.dismissMail());
    this.offPrefs = this.prefs.onChange((prefs) => {
      if (!prefs.notifications.enabled) this.dismissAll();
    });
  }

  private handleAlertEvent(event: AccountAlertEvent) {
    if (this.disposed || !supportedPlatform) return;
    if (event.kind === 'dismiss') {
      this.dismiss(event.dismiss.peer, event.dismiss.seq);
      return;
    }
    if (event.kind === 'dismiss-request') {
      this.dismissRequests(event.dismiss.scene);
      return;
    }
    if (event.kind === 'show-request') {
      this.enqueueRequestAlert(event.profileId, event.alert);
      return;
    }
    if (event.kind === 'show-mail') {
      this.showMailAlert(event.profileId, event.alert);
      return;
    }
    if (event.kind === 'dismiss-mail') {
      this.dismissMail();
      return;
    }
    this.enqueueAlert(event.profileId, event.alert);
  }

  private enqueueAlert(profileId: string | null, alert: MessageAlert) {
    if (!Notification.isSupported()) return;
    if (!this.prefs.get().notifications.enabled) return;
    if (this.window.isViewingChat(alert.peer)) return;

    const key = peerKey(alert.peer);
    if (alert.mention !== undefined) {
      this.clearBurst(key);
      void this.dispatch(profileId, alert, 1);
      return;
    }

    const now = Date.now();
    const existing = this.bursts.get(key);
    if (existing) {
      existing.profileId = profileId;
      existing.latest = alert;
      existing.count += 1;
      return;
    }

    const lastShown = this.lastNormalShownAt.get(key) ?? 0;
    if (now - lastShown < burstWindowMs) {
      const timer = setTimeout(() => {
        const pending = this.bursts.get(key);
        if (!pending) return;
        this.bursts.delete(key);
        this.lastNormalShownAt.set(key, Date.now());
        void this.dispatch(pending.profileId, pending.latest, pending.count);
      }, burstWindowMs);
      this.bursts.set(key, { timer, profileId, latest: alert, count: 1 });
      return;
    }

    this.lastNormalShownAt.set(key, now);
    void this.dispatch(profileId, alert, 1);
  }

  private async dispatch(profileId: string | null, alert: MessageAlert, count: number) {
    const key = peerKey(alert.peer);
    const flightKey = `${key}:${alert.seq}`;
    const generation = this.generation;
    const dismissGen = this.peerDismissGen.get(key) ?? 0;
    this.inFlight.add(flightKey);

    let icon: string | undefined;
    try {
      // On macOS, Electron turns `icon` into a `UNNotificationAttachment` (media preview with an expand chevron),
      // so only attach peer avatars on Windows, where `icon` fills the left-side logo slot, and on Linux, where it is
      // sent as the notification's `image-data`.
      if (process.platform !== 'darwin') {
        icon = await this.avatars.resolve(alert.peer);
      }
      if (
        this.disposed ||
        generation !== this.generation ||
        (this.peerDismissGen.get(key) ?? 0) !== dismissGen ||
        !this.inFlight.has(flightKey) ||
        !Notification.isSupported()
      ) {
        return;
      }
    } finally {
      this.inFlight.delete(flightKey);
    }

    const { notifications: prefs } = this.prefs.get();
    if (!prefs.enabled || this.window.isViewingChat(alert.peer)) return;

    const now = Date.now();
    const mentioned = alert.mention !== undefined;
    const peerCooldown = mentioned ? mentionSoundCooldownMs : normalSoundCooldownMs;
    const globalCooldown = mentioned ? globalSoundCooldownMs : globalNormalSoundCooldownMs;
    const lastSound = this.lastSoundAt.get(key) ?? 0;
    // Stay silent while the window is focused: the user is already looking at Cecilia.
    const playSound =
      prefs.sound &&
      !this.window.isFocused() &&
      now - lastSound >= peerCooldown &&
      now - this.lastGlobalSoundAt >= globalCooldown;
    if (playSound) {
      this.lastSoundAt.set(key, now);
      this.lastGlobalSoundAt = now;
    }

    const raw = this.buildContent(alert, count, prefs.showPreview, !playSound);
    const hooked = await this.extensions.runBeforeNotify({
      alert,
      count,
      showPreview: prefs.showPreview,
      title: raw.title,
      body: raw.body,
      silent: raw.silent,
    });
    if (!hooked || this.disposed || this.window.isViewingChat(alert.peer)) return;

    const options: NotificationConstructorOptions = {
      id: notificationIdOf(alert.peer, alert.seq),
      groupId: groupIdOf(alert.peer),
      title: hooked.title,
      body: process.platform === 'linux' ? escapeBodyMarkup(hooked.body) : hooked.body,
      silent: hooked.silent,
      ...(icon !== undefined ? { icon } : {}),
    };
    const notification = new Notification(options);

    const peerMap = this.ensurePeerMap(key);
    const existing = peerMap.get(alert.seq);
    if (existing) {
      peerMap.delete(alert.seq);
      existing.close();
    }
    peerMap.set(alert.seq, notification);
    while (peerMap.size > maxActivePerPeer) {
      const oldestSeq = peerMap.keys().next().value;
      if (oldestSeq === undefined) break;
      peerMap.delete(oldestSeq);
    }

    const removeRef = () => {
      const map = this.active.get(key);
      if (map?.get(alert.seq) === notification) {
        map.delete(alert.seq);
        if (map.size === 0) this.active.delete(key);
      }
    };

    notification.on('click', () => {
      removeRef();
      if (profileId !== null && this.accounts.getAccountsState().activeId !== profileId) return;
      this.dismiss(alert.peer);
      this.window.openChat(alert.peer);
    });
    notification.on('close', removeRef);
    notification.on('failed', (_event, error) => {
      removeRef();
      this.logger.warn(`Failed to show desktop notification for ${key}#${alert.seq}: ${error}`);
    });

    notification.show();
    this.window.flashAttention();
  }

  private buildContent(
    alert: MessageAlert,
    count: number,
    showPreview: boolean,
    silent: boolean,
  ): { title: string; body: string; silent: boolean } {
    const mentionLabel = alert.mention ? mentionLabels[alert.mention] : undefined;
    const title = alert.specialCare ? `[特别关心] ${alert.conversationName}` : alert.conversationName;
    let body: string;

    if (!showPreview) {
      body = mentionLabel ? `${mentionLabel} 收到一条新消息` : count > 1 ? `收到 ${count} 条新消息` : '收到一条新消息';
    } else {
      const cleanBody = sanitizeBody(alert.body);
      if (alert.peer.scene === 'group') {
        const prefix = mentionLabel ? `${mentionLabel} ` : count > 1 ? `[${count} 条] ` : '';
        const senderName =
          (this.prefs.get().ui.showFriendRemarkInGroup && alert.senderFriendRemark) || alert.senderName;
        body = `${prefix}${senderName}: ${cleanBody}`;
      } else {
        body = count > 1 ? `[${count} 条] ${cleanBody}` : cleanBody;
      }
    }

    return { title, body, silent };
  }

  private enqueueRequestAlert(profileId: string | null, alert: RequestAlert) {
    if (!Notification.isSupported()) return;
    if (!this.prefs.get().notifications.enabled) return;
    if (this.window.isViewingNotifications(alert.scene)) return;

    const burstKey = requestBurstKeyOf(alert);
    const existing = this.requestBursts.get(burstKey);
    if (existing) {
      existing.profileId = profileId;
      existing.latest = alert;
      existing.count += 1;
      return;
    }

    const now = Date.now();
    const lastShown = this.lastRequestShownAt.get(burstKey) ?? 0;
    if (now - lastShown < burstWindowMs) {
      const timer = setTimeout(() => {
        const pending = this.requestBursts.get(burstKey);
        if (!pending) return;
        this.requestBursts.delete(burstKey);
        this.lastRequestShownAt.set(burstKey, Date.now());
        void this.dispatchRequest(pending.profileId, pending.latest, pending.count);
      }, burstWindowMs);
      this.requestBursts.set(burstKey, { timer, profileId, latest: alert, count: 1 });
      return;
    }

    this.lastRequestShownAt.set(burstKey, now);
    void this.dispatchRequest(profileId, alert, 1);
  }

  private async dispatchRequest(profileId: string | null, alert: RequestAlert, count: number) {
    const generation = this.generation;
    const dismissGen = this.requestDismissGen.get(alert.scene) ?? 0;

    let icon: string | undefined;
    if (process.platform !== 'darwin' && alert.avatarPeer.uin > 0) {
      icon = await this.avatars.resolve(alert.avatarPeer);
      if (
        this.disposed ||
        generation !== this.generation ||
        (this.requestDismissGen.get(alert.scene) ?? 0) !== dismissGen ||
        !Notification.isSupported()
      ) {
        return;
      }
    }

    const { notifications: prefs } = this.prefs.get();
    if (!prefs.enabled || this.window.isViewingNotifications(alert.scene)) return;

    const burstKey = requestBurstKeyOf(alert);
    const now = Date.now();
    const lastSound = this.lastSoundAt.get(burstKey) ?? 0;
    const playSound =
      prefs.sound &&
      !this.window.isFocused() &&
      now - lastSound >= normalSoundCooldownMs &&
      now - this.lastGlobalSoundAt >= globalNormalSoundCooldownMs;
    if (playSound) {
      this.lastSoundAt.set(burstKey, now);
      this.lastGlobalSoundAt = now;
    }

    const content = this.buildRequestContent(alert, count, prefs.showPreview, !playSound);
    this.requestNotificationSeq += 1;
    const notificationId = `${requestGroupIdOf(alert.scene)}-${this.requestNotificationSeq}`;
    const options: NotificationConstructorOptions = {
      id: notificationId,
      groupId: requestGroupIdOf(alert.scene),
      title: content.title,
      body: process.platform === 'linux' ? escapeBodyMarkup(content.body) : content.body,
      silent: content.silent,
      ...(icon !== undefined ? { icon } : {}),
    };
    const notification = new Notification(options);

    const sceneMap = this.ensureRequestMap(alert.scene);
    sceneMap.set(notificationId, notification);
    while (sceneMap.size > maxActivePerPeer) {
      const oldestId = sceneMap.keys().next().value;
      if (oldestId === undefined) break;
      sceneMap.delete(oldestId);
    }

    const removeRef = () => {
      const map = this.activeRequests.get(alert.scene);
      if (map?.get(notificationId) === notification) {
        map.delete(notificationId);
        if (map.size === 0) this.activeRequests.delete(alert.scene);
      }
    };

    notification.on('click', () => {
      removeRef();
      if (profileId !== null && this.accounts.getAccountsState().activeId !== profileId) return;
      this.dismissRequests(alert.scene);
      this.window.openNotifications(alert.scene);
    });
    notification.on('close', removeRef);
    notification.on('failed', (_event, error) => {
      removeRef();
      this.logger.warn(`Failed to show desktop request notification (${alert.kind}): ${error}`);
    });

    notification.show();
    this.window.flashAttention();
  }

  private buildRequestContent(
    alert: RequestAlert,
    count: number,
    showPreview: boolean,
    silent: boolean,
  ): { title: string; body: string; silent: boolean } {
    if (!showPreview) {
      if (alert.scene === 'friend') {
        return {
          title: '好友通知',
          body: count > 1 ? `收到 ${count} 条新的好友申请` : '收到一条新的好友申请',
          silent,
        };
      }
      if (alert.kind === 'group-invitation') {
        return {
          title: '群通知',
          body: count > 1 ? `收到 ${count} 条新的群邀请` : '收到一条新的群邀请',
          silent,
        };
      }
      return {
        title: '群通知',
        body: count > 1 ? `收到 ${count} 条新的入群申请` : '收到一条新的入群申请',
        silent,
      };
    }

    const comment = sanitizeOptionalComment(alert.comment);
    if (alert.kind === 'friend-request') {
      return {
        title: count > 1 ? '好友通知' : '新的好友申请',
        body:
          count > 1
            ? `${alert.initiatorName} 等 ${count} 人请求添加你为好友`
            : comment
              ? `${alert.initiatorName}：${comment}`
              : `${alert.initiatorName} 请求添加你为好友`,
        silent,
      };
    }

    const title = alert.groupName || '群通知';
    if (alert.kind === 'group-join-request') {
      return {
        title,
        body:
          count > 1
            ? `${alert.initiatorName} 等 ${count} 人申请加入该群`
            : comment
              ? `${alert.initiatorName} 申请加入：${comment}`
              : `${alert.initiatorName} 申请加入该群`,
        silent,
      };
    }

    if (alert.kind === 'group-invitation') {
      return {
        title,
        body:
          count > 1
            ? `收到 ${count} 条新的群邀请`
            : comment
              ? `${alert.initiatorName} 邀请你加入：${comment}`
              : `${alert.initiatorName} 邀请你加入该群`,
        silent,
      };
    }

    return {
      title,
      body:
        count > 1
          ? `收到 ${count} 条新的入群申请`
          : `${alert.initiatorName} 邀请 ${alert.targetName ?? '新成员'} 加入该群`,
      silent,
    };
  }

  private ensureRequestMap(scene: NotificationScene) {
    let map = this.activeRequests.get(scene);
    if (!map) {
      map = new Map();
      this.activeRequests.set(scene, map);
    }
    return map;
  }

  /** Dismisses pending bursts and delivered desktop notifications for one request scene (`friend` or `group`). */
  dismissRequests(scene: NotificationScene) {
    this.requestDismissGen.set(scene, (this.requestDismissGen.get(scene) ?? 0) + 1);
    for (const [key, pending] of this.requestBursts) {
      if (pending.latest.scene === scene) {
        clearTimeout(pending.timer);
        this.requestBursts.delete(key);
      }
    }
    const map = this.activeRequests.get(scene);
    if (map) {
      this.activeRequests.delete(scene);
      for (const notification of map.values()) notification.close();
    }
    if (process.platform === 'darwin') {
      Notification.removeGroup(requestGroupIdOf(scene));
    }
  }

  private ensurePeerMap(key: string) {
    let map = this.active.get(key);
    if (!map) {
      map = new Map();
      this.active.set(key, map);
    }
    return map;
  }

  private clearBurst(key: string) {
    const pending = this.bursts.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.bursts.delete(key);
  }

  /** Dismisses delivered notifications for one recalled message seq, or the entire conversation when `seq` is omitted. */
  dismiss(peer: Peer, seq?: number) {
    const key = peerKey(peer);
    if (seq !== undefined) {
      this.inFlight.delete(`${key}:${seq}`);
      const pending = this.bursts.get(key);
      if (pending && pending.latest.seq === seq) {
        this.clearBurst(key);
      }
      const map = this.active.get(key);
      const tracked = map?.get(seq);
      if (tracked) {
        map?.delete(seq);
        if (map && map.size === 0) this.active.delete(key);
        tracked.close();
      }
      if (process.platform === 'darwin') {
        Notification.remove(notificationIdOf(peer, seq));
      }
      return;
    }

    this.peerDismissGen.set(key, (this.peerDismissGen.get(key) ?? 0) + 1);
    this.clearBurst(key);
    const map = this.active.get(key);
    if (map) {
      this.active.delete(key);
      for (const notification of map.values()) notification.close();
    }
    if (process.platform === 'darwin') {
      Notification.removeGroup(groupIdOf(peer));
    }
  }

  /** Dismisses delivered QQ Mail notifications. */
  dismissMail() {
    for (const notification of this.activeMail.values()) notification.close();
    this.activeMail.clear();
    if (process.platform === 'darwin') {
      Notification.removeGroup('mail');
    }
  }

  private showMailAlert(profileId: string | null, alert: MailAlert) {
    if (!Notification.isSupported()) return;
    const { notifications: prefs } = this.prefs.get();
    if (!prefs.enabled || this.window.isViewingMail()) return;

    const now = Date.now();
    const playSound =
      prefs.sound &&
      !this.window.isFocused() &&
      now - this.lastMailSoundAt >= normalSoundCooldownMs &&
      now - this.lastGlobalSoundAt >= globalNormalSoundCooldownMs;
    if (playSound) {
      this.lastMailSoundAt = now;
      this.lastGlobalSoundAt = now;
    }

    const sender = alert.name || alert.sender;
    const subject = alert.subject.trim() || '（无主题）';
    const preview = sanitizeOptionalComment(alert.preview);
    const body = prefs.showPreview ? [subject, preview].filter(Boolean).join('\n') : '收到一封新邮件';
    this.mailNotificationSeq += 1;
    const notificationId = `mail-${this.mailNotificationSeq}`;
    const notification = new Notification({
      id: notificationId,
      groupId: 'mail',
      title: prefs.showPreview && sender ? `QQ 邮箱：${sender}` : 'QQ 邮箱',
      body: process.platform === 'linux' ? escapeBodyMarkup(body) : body,
      silent: !playSound,
    });

    while (this.activeMail.size >= 8) {
      const oldestId = this.activeMail.keys().next().value;
      if (oldestId === undefined) break;
      const oldest = this.activeMail.get(oldestId);
      this.activeMail.delete(oldestId);
      oldest?.close();
    }
    this.activeMail.set(notificationId, notification);

    const removeRef = () => {
      if (this.activeMail.get(notificationId) === notification) {
        this.activeMail.delete(notificationId);
      }
    };
    notification.on('click', () => {
      removeRef();
      if (profileId !== null && this.accounts.getAccountsState().activeId !== profileId) return;
      this.dismissMail();
      this.window.openMail();
    });
    notification.on('close', removeRef);
    notification.on('failed', (_event, error) => {
      removeRef();
      this.logger.warn(`Failed to show desktop mail notification: ${error}`);
    });

    notification.show();
    this.window.flashAttention();
  }

  /** Clears all pending bursts and dismisses every delivered notification across all conversations. */
  dismissAll() {
    this.generation += 1;
    for (const pending of this.bursts.values()) clearTimeout(pending.timer);
    this.bursts.clear();
    for (const pending of this.requestBursts.values()) clearTimeout(pending.timer);
    this.requestBursts.clear();
    this.lastNormalShownAt.clear();
    this.lastRequestShownAt.clear();
    this.lastSoundAt.clear();
    this.lastGlobalSoundAt = 0;
    this.lastMailSoundAt = 0;
    this.peerDismissGen.clear();
    this.requestDismissGen.clear();
    this.inFlight.clear();
    for (const map of this.active.values()) {
      for (const notification of map.values()) notification.close();
    }
    this.active.clear();
    for (const map of this.activeRequests.values()) {
      for (const notification of map.values()) notification.close();
    }
    this.activeRequests.clear();
    for (const notification of this.activeMail.values()) notification.close();
    this.activeMail.clear();
    if (process.platform === 'darwin') {
      Notification.removeAll();
    }
  }

  /** Clears locally cached notification avatar images. */
  clearAvatarCache(): Promise<void> {
    return this.avatars.clear();
  }

  dispose() {
    this.disposed = true;
    this.offAlert?.();
    this.offAlert = undefined;
    this.offAccounts?.();
    this.offAccounts = undefined;
    this.offStatus?.();
    this.offStatus = undefined;
    this.offFocusChat?.();
    this.offFocusChat = undefined;
    this.offFocusNotifications?.();
    this.offFocusNotifications = undefined;
    this.offFocusMail?.();
    this.offFocusMail = undefined;
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.dismissAll();
    this.avatars.dispose();
  }
}
