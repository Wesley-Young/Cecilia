import type { AppConfig } from './config.ts';
import { ShellContext } from './context.ts';
import { bundledMainExtensions } from './extensions/index.ts';
import { AccountsPlugin } from './plugins/accounts/index.ts';
import { AppearancePlugin } from './plugins/appearance/index.ts';
import { CustomCssPlugin } from './plugins/custom-css/index.ts';
import { DownloadsPlugin } from './plugins/downloads/index.ts';
import { ExtensionHostPlugin } from './plugins/extensions/index.ts';
import { MediaCachePlugin } from './plugins/media/index.ts';
import { MenuPlugin } from './plugins/menu/index.ts';
import { NetworkPlugin } from './plugins/network/index.ts';
import { NoticesPlugin } from './plugins/notices/index.ts';
import { NotificationsPlugin } from './plugins/notifications/index.ts';
import { NtqqImportPlugin } from './plugins/ntqq-import/index.ts';
import { ShellPrefsPlugin } from './plugins/prefs/index.ts';
import { ProtocolPlugin } from './plugins/protocol/index.ts';
import { SecretsPlugin } from './plugins/secrets/index.ts';
import { GlobalShortcutPlugin } from './plugins/shortcuts/index.ts';
import { StoragePlugin } from './plugins/storage/index.ts';
import { TelemetryPlugin } from './plugins/telemetry/index.ts';
import { TrayPlugin } from './plugins/tray/index.ts';
import { UpdaterPlugin } from './plugins/updater/index.ts';
import { isPrereleaseVersion } from './plugins/updater/schema.ts';
import { UploadsPlugin } from './plugins/uploads/index.ts';
import { WindowPlugin } from './plugins/window/index.ts';

import { join } from 'node:path';

const releaseFeedBaseUrl = 'https://cecilia-releases.ntqqrev.org';
const releaseRepoUrl = 'https://github.com/Wesley-Young/Cecilia';
const defaultTelemetryBaseUrl = 'https://lawrence.ntqqrev.org';

/**
 * The composition root of the main process: every plugin gets exactly the configuration it needs here. The kernel
 * orders them by what they inject, so the order below does not matter.
 */
export function createShell(config: AppConfig): ShellContext {
  // Real accounts live in per-uin folders under `profiles/`; mock keeps its made-up data under `profiles/mock/`.
  const profilesDir = join(config.dirs.data, 'profiles');
  // System face assets are global across accounts and modes.
  const facesDir = join(config.dirs.data, 'faces');
  const secretsDir = config.account.mock ? join(profilesDir, 'mock', 'secrets') : join(config.dirs.data, 'secrets');
  const avatarsDir = join(config.dirs.data, 'cache', 'avatars');
  const clipboardDir = join(config.dirs.data, 'cache', 'clipboard');
  const notificationAvatarsDir = join(config.dirs.data, 'cache', 'notification-avatars');
  const ctx = ShellContext.create(undefined);
  ctx.install(ShellPrefsPlugin, {
    file: join(config.dirs.data, 'shell-prefs.json'),
    defaultAllowPrerelease: isPrereleaseVersion(config.version),
  });
  ctx.install(CustomCssPlugin, {
    file: join(config.dirs.data, 'custom.css'),
    noCustomCss: config.noCustomCss,
  });
  ctx.install(NetworkPlugin);
  ctx.install(UpdaterPlugin, {
    feedBaseUrl: releaseFeedBaseUrl,
    repoUrl: releaseRepoUrl,
    currentVersion: config.version,
    packaged: config.packaged,
    mock: config.account.mock,
  });
  const noticesEndpointOverride = config.telemetry.noticesEndpointOverride ?? config.telemetry.endpointOverride;
  ctx.install(NoticesPlugin, {
    stateFile: join(config.dirs.data, 'notices.json'),
    endpoint: noticesEndpointOverride ?? defaultTelemetryBaseUrl,
    endpointOverridden: Boolean(noticesEndpointOverride),
    appVersion: config.version,
    packaged: config.packaged,
    mock: config.account.mock,
  });
  ctx.install(TelemetryPlugin, {
    stateFile: join(config.dirs.data, 'telemetry.json'),
    endpoint: config.telemetry.endpointOverride ?? defaultTelemetryBaseUrl,
    endpointOverridden: Boolean(config.telemetry.endpointOverride),
    disabledByEnv: config.telemetry.disabledByEnv,
    appVersion: config.version,
    bootStartedAt: config.bootStartedAt,
    packaged: config.packaged,
    portable: config.portable,
    isAppImage: config.isAppImage,
    displayServer: config.displayServer,
    mock: config.account.mock,
  });
  ctx.install(SecretsPlugin, { dir: secretsDir });
  ctx.install(ExtensionHostPlugin, {
    stateFile: join(config.dirs.data, 'extensions.json'),
    crashGuardFile: join(config.dirs.data, 'plugin-guard.json'),
    updatesFile: join(config.dirs.data, 'plugin-updates.json'),
    pluginsDir: join(config.dirs.data, 'plugins'),
    dataDir: join(config.dirs.data, 'plugin-data'),
    profilesDir,
    cacheDir: join(config.dirs.data, 'cache', 'plugins'),
    secretsDir,
    appVersion: config.version,
    userAgent: `Cecilia/${config.version}`,
    mock: config.account.mock,
    noPlugins: config.noPlugins,
    bundled: bundledMainExtensions,
  });
  ctx.install(MediaCachePlugin, {
    facesDir,
    avatarsDir,
    clipboardDir,
    profilesDir,
    downloadsDir: config.dirs.downloads,
    mock: config.account.mock,
  });
  ctx.install(DownloadsPlugin, {
    downloadsDir: config.dirs.downloads,
    profilesDir,
  });
  ctx.install(UploadsPlugin);
  ctx.install(NtqqImportPlugin, {
    mock: config.account.mock,
  });
  ctx.install(AccountsPlugin, {
    appVersion: config.version,
    entry: config.accountEntry,
    serverEntry: config.serverEntry,
    profilesDir,
    devServerDataDir: join(config.dirs.data, 'remote-dev-server'),
    logsDir: config.dirs.logs,
    mock: config.account.mock,
    mockQuiet: config.account.mockQuiet,
    remoteOverride: config.remote,
  });
  ctx.install(ProtocolPlugin, {
    rendererDir: config.rendererDir,
    rendererDevUrl: config.rendererDevUrl,
    facesDir,
    profilesDir,
    info: {
      name: 'Cecilia',
      version: config.version,
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      mock: config.account.mock,
    },
  });
  ctx.install(AppearancePlugin);
  ctx.install(WindowPlugin);
  ctx.install(GlobalShortcutPlugin);
  ctx.install(MenuPlugin, {
    packaged: config.packaged,
    logsDir: config.dirs.logs,
    repoUrl: releaseRepoUrl,
  });
  ctx.install(TrayPlugin);
  ctx.install(NotificationsPlugin, {
    cacheDir: notificationAvatarsDir,
    mock: config.account.mock,
  });
  ctx.install(StoragePlugin, {
    dataDir: config.dirs.data,
    logsDir: config.dirs.logs,
    downloadsDir: config.dirs.downloads,
    facesDir,
    avatarsDir,
    profilesDir,
    notificationAvatarsDir,
    mock: config.account.mock,
  });
  return ctx;
}
