import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Generates platform application and tray icons from `logo.svg` and `logo-mono.svg`:
 * - `build/icon.icns` (macOS, Apple HIG 824/1024 squircle with subtle drop shadow)
 * - `build/icon.ico`  (Windows, multi-size PNG-encoded ICO: 16..256)
 * - `build/icon.png`  (Linux & runtime window icon, 512x512 rounded square)
 * - `build/tray-template*.png` (macOS menu bar template icons, 18px @1x / 36px @2x)
 * - `build/tray-win*.png`      (Windows / Linux tray icons, 16px @1x / 24px @1.5x / 32px @2x)
 *
 * Uses the installed Electron binary's Chromium engine so SVG filters and gradients match the app 1:1.
 */

const root = resolve(import.meta.dirname, '..');
const sourceSvgPath = join(root, 'logo.svg');
const monoSvgPath = join(root, 'logo-mono.svg');
const buildDir = join(root, 'build');
const rendererLogoPath = join(root, 'src/renderer/public/logo.svg');

/**
 * Apple macOS continuous squircle path for an 824x824 icon centered at (100, 100) on a 1024x1024 canvas.
 * Matches the standard macOS Big Sur+ Dock silhouette.
 */
const macSquirclePath =
  'M 100 326 C 100 227 100 177.5 119.3 139.7 C 136.2 106.5 163.2 79.5 196.4 62.6 ' +
  'C 234.2 43.3 283.7 43.3 382.7 43.3 L 641.3 43.3 C 740.3 43.3 789.8 43.3 827.6 62.6 ' +
  'C 860.8 79.5 887.8 106.5 904.7 139.7 C 924 177.5 924 227 924 326 L 924 584.6 ' +
  'C 924 683.6 924 733.1 904.7 770.9 C 887.8 804.1 860.8 831.1 827.6 848 ' +
  'C 789.8 867.3 740.3 867.3 641.3 867.3 L 382.7 867.3 C 283.7 867.3 234.2 867.3 196.4 848 ' +
  'C 163.2 831.1 136.2 804.1 119.3 770.9 C 100 733.1 100 683.6 100 584.6 Z';

/**
 * Wraps `logo.svg` in a 1024x1024 SVG template.
 * - `mac`: 824x824 continuous squircle centered at (100, 100) with subtle shadow and inner rim.
 * - `rounded`: full-bleed 1024x1024 rounded square with subtle inner rim for Windows / Linux.
 */
function buildIconSvg(rawSvg, variant) {
  const inner = rawSvg.replace(/^<svg[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
  if (variant === 'mac') {
    // Shift the squircle vertically so its bounding box is centered at y = [100, 924] (height 824).
    const dy = 56.7;
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">',
      '  <defs>',
      `    <path id="squircle" d="${macSquirclePath}" transform="translate(0 ${dy})"/>`,
      '    <clipPath id="iconClip"><use href="#squircle"/></clipPath>',
      '    <filter id="dropShadow" x="-15%" y="-15%" width="130%" height="135%">',
      '      <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000000" flood-opacity="0.28"/>',
      '    </filter>',
      '  </defs>',
      '  <g filter="url(#dropShadow)">',
      '    <g clip-path="url(#iconClip)">',
      '      <svg x="100" y="100" width="824" height="824" viewBox="0 0 1254 1254">',
      inner,
      '      </svg>',
      '    </g>',
      '    <use href="#squircle" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="2"/>',
      '  </g>',
      '</svg>',
    ].join('\n');
  }

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">',
    '  <defs>',
    '    <clipPath id="iconClip"><rect x="0" y="0" width="1024" height="1024" rx="224" ry="224"/></clipPath>',
    '  </defs>',
    '  <g clip-path="url(#iconClip)">',
    '    <svg x="0" y="0" width="1024" height="1024" viewBox="0 0 1254 1254">',
    inner,
    '    </svg>',
    '  </g>',
    '  <rect x="2" y="2" width="1020" height="1020" rx="222" ry="222" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="4"/>',
    '</svg>',
  ].join('\n');
}

/** Wraps `logo-mono.svg` into normal, unread, or offline macOS menu bar template variants (pure black + alpha). */
function buildMonoTraySvg(rawMonoSvg, state) {
  const inner = rawMonoSvg.replace(/^<svg[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
  if (state === 'normal') return rawMonoSvg;
  if (state === 'offline') {
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">',
      '  <g opacity="0.42">',
      inner,
      '  </g>',
      '</svg>',
    ].join('\n');
  }
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">',
    '  <defs>',
    '    <mask id="unreadCut">',
    '      <rect width="24" height="24" fill="#fff"/>',
    '      <circle cx="19.6" cy="4.4" r="3.9" fill="#000"/>',
    '    </mask>',
    '  </defs>',
    '  <g mask="url(#unreadCut)">',
    inner,
    '  </g>',
    '  <circle cx="19.6" cy="4.4" r="2.7" fill="#000"/>',
    '</svg>',
  ].join('\n');
}

/** Wraps `logo.svg` into normal, unread (red badge), or offline (dimmed grayscale) Windows / Linux tray variants. */
function buildColorTraySvg(rawSvg, state) {
  const inner = rawSvg.replace(/^<svg[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
  const base = [
    '    <g clip-path="url(#trayClip)">',
    '      <svg x="0" y="0" width="1024" height="1024" viewBox="0 0 1254 1254">',
    inner,
    '      </svg>',
    '    </g>',
  ].join('\n');

  if (state === 'normal') {
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">',
      '  <defs>',
      '    <clipPath id="trayClip"><rect x="0" y="0" width="1024" height="1024" rx="224" ry="224"/></clipPath>',
      '  </defs>',
      base,
      '</svg>',
    ].join('\n');
  }
  if (state === 'offline') {
    return [
      '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">',
      '  <defs>',
      '    <clipPath id="trayClip"><rect x="0" y="0" width="1024" height="1024" rx="224" ry="224"/></clipPath>',
      '    <filter id="gray"><feColorMatrix type="saturate" values="0"/></filter>',
      '  </defs>',
      '  <g filter="url(#gray)" opacity="0.58">',
      base,
      '  </g>',
      '</svg>',
    ].join('\n');
  }
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">',
    '  <defs>',
    '    <clipPath id="trayClip"><rect x="0" y="0" width="1024" height="1024" rx="224" ry="224"/></clipPath>',
    '    <mask id="unreadCut">',
    '      <rect width="1024" height="1024" fill="#fff"/>',
    '      <circle cx="828" cy="196" r="204" fill="#000"/>',
    '    </mask>',
    '  </defs>',
    '  <g mask="url(#unreadCut)">',
    base,
    '  </g>',
    '  <circle cx="828" cy="196" r="144" fill="#ef4444"/>',
    '</svg>',
  ].join('\n');
}

/** Encodes an array of `{ size, png: Buffer }` into a multi-resolution Windows `.ico` file. */
function encodeIco(entries) {
  const headerSize = 6;
  const dirEntrySize = 16;
  const header = Buffer.alloc(headerSize + dirEntrySize * entries.length);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  let offset = header.length;
  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const base = headerSize + i * dirEntrySize;
    header.writeUInt8(size >= 256 ? 0 : size, base);
    header.writeUInt8(size >= 256 ? 0 : size, base + 1);
    header.writeUInt8(0, base + 2); // color palette
    header.writeUInt8(0, base + 3); // reserved
    header.writeUInt16LE(1, base + 4); // color planes
    header.writeUInt16LE(32, base + 6); // bits per pixel
    header.writeUInt32LE(png.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return Buffer.concat([header, ...entries.map((entry) => entry.png)]);
}

/** Encodes PNG buffers into a macOS `.icns` container when `iconutil` is unavailable. */
function encodeIcns(entries) {
  // Type codes for PNG-based ICNS icons (supported since macOS 10.7+).
  const chunks = entries.map(({ type, png }) => {
    const chunk = Buffer.alloc(8 + png.length);
    chunk.write(type, 0, 4, 'ascii');
    chunk.writeUInt32BE(8 + png.length, 4);
    png.copy(chunk, 8);
    return chunk;
  });
  const totalLength = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(totalLength, 4);
  return Buffer.concat([header, ...chunks]);
}

async function runRendererMode() {
  const { app, BrowserWindow } = await import('electron');
  const jobFile = process.env.CECILIA_ICON_JOB;
  if (!jobFile) throw new Error('Missing CECILIA_ICON_JOB');
  const jobs = JSON.parse(readFileSync(jobFile, 'utf8'));

  app.dock?.hide();
  await app.whenReady();

  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    webPreferences: { offscreen: true, sandbox: true },
  });

  await win.loadURL('data:text/html;charset=utf-8,<!doctype html><html><body></body></html>');

  for (const job of jobs) {
    const dataUrl = await win.webContents.executeJavaScript(
      `new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = ${job.size};
          canvas.height = ${job.size};
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, ${job.size}, ${job.size});
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = () => reject(new Error('Failed to load SVG'));
        img.src = ${JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(job.svg).toString('base64')}`)};
      })`,
    );
    const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
    writeFileSync(job.output, png);
  }

  win.destroy();
  app.exit(0);
}

async function main() {
  if (process.versions.electron) {
    await runRendererMode();
    return;
  }

  const { default: electronBin } = await import('electron');
  const rawSvg = readFileSync(sourceSvgPath, 'utf8');
  const rawMonoSvg = readFileSync(monoSvgPath, 'utf8');
  const macSvg = buildIconSvg(rawSvg, 'mac');
  const roundedSvg = buildIconSvg(rawSvg, 'rounded');
  const trayStates = [
    { key: 'normal', suffix: '' },
    { key: 'unread', suffix: '-unread' },
    { key: 'offline', suffix: '-offline' },
  ];
  const macTraySizes = [
    { suffix: '', size: 18 },
    { suffix: '@2x', size: 36 },
  ];
  const winTraySizes = [
    { suffix: '', size: 16 },
    { suffix: '@1.5x', size: 24 },
    { suffix: '@2x', size: 32 },
  ];

  const workDir = mkdtempSync(join(tmpdir(), 'cecilia-icons-'));
  try {
    const iconsetDir = join(workDir, 'icon.iconset');
    mkdirSync(iconsetDir, { recursive: true });
    mkdirSync(buildDir, { recursive: true });
    mkdirSync(resolve(rendererLogoPath, '..'), { recursive: true });
    writeFileSync(rendererLogoPath, rawSvg);

    const macSizes = [
      { file: 'icon_16x16.png', size: 16 },
      { file: 'icon_16x16@2x.png', size: 32 },
      { file: 'icon_32x32.png', size: 32 },
      { file: 'icon_32x32@2x.png', size: 64 },
      { file: 'icon_128x128.png', size: 128 },
      { file: 'icon_128x128@2x.png', size: 256 },
      { file: 'icon_256x256.png', size: 256 },
      { file: 'icon_256x256@2x.png', size: 512 },
      { file: 'icon_512x512.png', size: 512 },
      { file: 'icon_512x512@2x.png', size: 1024 },
    ];
    const icoSizes = [16, 24, 32, 48, 64, 128, 256];

    const trayJobs = [
      ...trayStates.flatMap((state) => {
        const svg = buildMonoTraySvg(rawMonoSvg, state.key);
        return macTraySizes.map(({ suffix, size }) => ({
          svg,
          size,
          output: join(buildDir, `tray-template${state.suffix}${suffix}.png`),
        }));
      }),
      ...trayStates.flatMap((state) => {
        const svg = buildColorTraySvg(rawSvg, state.key);
        return winTraySizes.map(({ suffix, size }) => ({
          svg,
          size,
          output: join(buildDir, `tray-win${state.suffix}${suffix}.png`),
        }));
      }),
    ];

    const jobs = [
      ...macSizes.map(({ file, size }) => ({ svg: macSvg, size, output: join(iconsetDir, file) })),
      ...icoSizes.map((size) => ({ svg: roundedSvg, size, output: join(workDir, `ico-${size}.png`) })),
      { svg: roundedSvg, size: 512, output: join(buildDir, 'icon.png') },
      ...trayJobs,
    ];

    const jobFile = join(workDir, 'jobs.json');
    writeFileSync(jobFile, JSON.stringify(jobs));

    const result = spawnSync(String(electronBin), [import.meta.filename], {
      env: { ...process.env, CECILIA_ICON_JOB: jobFile, ELECTRON_RUN_AS_NODE: undefined },
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      throw new Error(`Electron icon renderer exited with status ${result.status}`);
    }

    // Windows .ico
    const icoEntries = icoSizes.map((size) => ({
      size,
      png: readFileSync(join(workDir, `ico-${size}.png`)),
    }));
    writeFileSync(join(buildDir, 'icon.ico'), encodeIco(icoEntries));

    // macOS .icns
    const icnsPath = join(buildDir, 'icon.icns');
    if (process.platform === 'darwin' && existsSync('/usr/bin/iconutil')) {
      execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', icnsPath]);
    } else {
      const icnsEntries = [
        { type: 'icp4', file: 'icon_16x16.png' },
        { type: 'icp5', file: 'icon_32x32.png' },
        { type: 'icp6', file: 'icon_32x32@2x.png' },
        { type: 'ic07', file: 'icon_128x128.png' },
        { type: 'ic08', file: 'icon_256x256.png' },
        { type: 'ic09', file: 'icon_512x512.png' },
        { type: 'ic10', file: 'icon_512x512@2x.png' },
        { type: 'ic11', file: 'icon_16x16@2x.png' },
        { type: 'ic12', file: 'icon_32x32@2x.png' },
        { type: 'ic13', file: 'icon_128x128@2x.png' },
        { type: 'ic14', file: 'icon_256x256@2x.png' },
      ].map(({ type, file }) => ({ type, png: readFileSync(join(iconsetDir, file)) }));
      writeFileSync(icnsPath, encodeIcns(icnsEntries));
    }

    console.log('Generated app icons and tray icons in build/');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
