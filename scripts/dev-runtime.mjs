import electron from 'electron';
import electronPackage from 'electron/package.json' with { type: 'json' };

import manifest from '../package.json' with { type: 'json' };

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// The macOS Dock reads the bundle metadata and icon, not Electron's app.name.
if (process.platform === 'darwin' && !process.env.ELECTRON_EXEC_PATH) {
  const name = manifest.productName;
  const iconSource = resolve('build/icon.icns');
  const iconHash = existsSync(iconSource)
    ? createHash('sha256').update(readFileSync(iconSource)).digest('hex').slice(0, 8)
    : 'default';
  const cache = resolve(
    'node_modules/.cache/cecilia-runtime',
    `${electronPackage.version}-${process.arch}-${iconHash}`,
  );
  const bundle = join(cache, `${name}.app`);
  if (!existsSync(bundle)) {
    mkdirSync(cache, { recursive: true });
    const staged = mkdtempSync(join(cache, 'staging-'));
    execFileSync('cp', ['-cR', `${resolve(dirname(electron), '../..')}/.`, staged]);
    const plist = join(staged, 'Contents/Info.plist');
    for (const key of ['CFBundleDisplayName', 'CFBundleName']) {
      execFileSync('plutil', ['-replace', key, '-string', name, plist]);
    }
    execFileSync('plutil', ['-replace', 'CFBundleIdentifier', '-string', 'io.github.wesley-young.cecilia.dev', plist]);
    if (existsSync(iconSource)) {
      const resources = join(staged, 'Contents/Resources');
      rmSync(join(resources, 'electron.icns'), { force: true });
      copyFileSync(iconSource, join(resources, 'icon.icns'));
      execFileSync('plutil', ['-replace', 'CFBundleIconFile', '-string', 'icon.icns', plist]);
    }
    renameSync(staged, bundle);
  }
  process.env.ELECTRON_EXEC_PATH = join(bundle, 'Contents/MacOS/Electron');
}
