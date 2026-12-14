import type { AlertMentionKind, MessageAlert } from '@acidify/cecilia-core/model/alert';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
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
function groupIdOf(peer: Peer): string {
  return `${peer.scene === 'group' ? 'g' : 'f'}-${peer.uin}`;
}

/** Short, Windows-WinRT-safe (< 64 char) notification identifier for one message seq. */
function notificationIdOf(peer: Peer, seq: number): string {
  return `${groupIdOf(peer)}-${seq}`;
}

/**
 * Escapes markup in a Linux notification body. Electron hands the body to the freedesktop notification server verbatim,
 * and servers advertising `body-markup` (GNOME, KDE, dunst, mako, …) parse it, so a bare `&` or `<` would otherwise
 * garble or drop the notification. The summary (title) is plain text per the spec and is left untouched.
 */
function escapeBodyMarkup(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeBody(raw: string): string {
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
  private readonly bursts = new Map<string, PendingBurst>();
  private readonly lastNormalShownAt = new Map<string, number>();
  private readonly lastSoundAt = new Map<string, number>();
  /** Timestamp of the most recent alert sound in any conversation. */
  private lastGlobalSoundAt = 0;
  private readonly peerDismissGen = new Map<string, number>();
  /** Tracks `${peerKey}:${seq}` currently awaiting avatar resolution so mid-flight recalls cancel delivery. */
  private readonly inFlight = new Set<string>();
  private generation = 0;
  private lastActiveProfileId: string | null = null;
  private disposed = false;

  private offAlert: (() => void) | undefined;
  private offAccounts: (() => void) | undefined;
  private offStatus: (() => void) | undefined;
  private offFocusChat: (() => void) | undefined;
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
      if (alert.peer.scene === 'friend') {
        body = count > 1 ? `[${count} 条] ${cleanBody}` : cleanBody;
      } else {
        const prefix = mentionLabel ? `${mentionLabel} ` : count > 1 ? `[${count} 条] ` : '';
        body = `${prefix}${alert.senderName}: ${cleanBody}`;
      }
    }

    return { title, body, silent };
  }

  private ensurePeerMap(key: string): Map<number, Notification> {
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

  /** Clears all pending bursts and dismisses every delivered notification across all conversations. */
  dismissAll() {
    this.generation += 1;
    for (const pending of this.bursts.values()) clearTimeout(pending.timer);
    this.bursts.clear();
    this.lastNormalShownAt.clear();
    this.lastSoundAt.clear();
    this.lastGlobalSoundAt = 0;
    this.peerDismissGen.clear();
    this.inFlight.clear();
    for (const map of this.active.values()) {
      for (const notification of map.values()) notification.close();
    }
    this.active.clear();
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
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.dismissAll();
    this.avatars.dispose();
  }
}
