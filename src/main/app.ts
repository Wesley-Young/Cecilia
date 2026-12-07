import type { AppConfig } from './config.ts';
import { ShellContext } from './context.ts';
import { AccountsPlugin } from './plugins/accounts/service.ts';
import { CustomCssPlugin } from './plugins/custom-css/service.ts';
import { GitHubPreviewPlugin } from './plugins/github/service.ts';
import { NetworkPlugin } from './plugins/network/service.ts';
import { ShellPrefsPlugin } from './plugins/prefs/service.ts';
import { ProtocolPlugin } from './plugins/protocol/service.ts';
import { SecretsPlugin } from './plugins/secrets/service.ts';
import { TrayPlugin } from './plugins/tray/service.ts';
import { isPrereleaseVersion } from './plugins/updater/schema.ts';
import { UpdaterPlugin } from './plugins/updater/service.ts';
import { WindowPlugin } from './plugins/window/service.ts';

import { join } from 'node:path';

const releaseRepoUrl = 'https://github.com/Wesley-Young/Cecilia';

/**
 * The composition root of the main process: every plugin gets exactly the configuration it needs here. The kernel
 * orders them by what they inject, so the order below does not matter.
 */
export function createShell(config: AppConfig): ShellContext {
  // Real accounts live in per-uin folders under `profiles/`; mock keeps its made-up data under `profiles/mock/`.
  const profilesDir = join(config.dirs.data, 'profiles');
  // System face assets are global across accounts and modes.
  const facesDir = join(config.dirs.data, 'faces');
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
    repoUrl: releaseRepoUrl,
    currentVersion: config.version,
    packaged: config.packaged,
    mock: config.account.mock,
  });
  ctx.install(SecretsPlugin, {
    dir: config.account.mock ? join(profilesDir, 'mock', 'secrets') : join(config.dirs.data, 'secrets'),
    legacyDir: config.account.mock ? undefined : join(profilesDir, 'default', 'secrets'),
  });
  ctx.install(GitHubPreviewPlugin, {
    cacheFile: join(config.dirs.data, 'cache', 'github-previews.json'),
    userAgent: `Cecilia/${config.version}`,
  });
  ctx.install(AccountsPlugin, {
    entry: config.accountEntry,
    profilesDir,
    facesDir,
    downloadsDir: config.dirs.downloads,
    mock: config.account.mock,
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
  ctx.install(WindowPlugin);
  ctx.install(TrayPlugin);
  return ctx;
}
