import { VelopackApp } from '@acidify/velopack-ts';
import { app, dialog } from 'electron';

const bootStartedAt = Date.now();

import { createShell } from './app.ts';
import { applyUserDataPath, loadConfig } from './config.ts';
import type { ShellContext } from './context.ts';
import { logError, logInfo, openLogFile, writeLog } from './logging.ts';
import { registerAppScheme } from './plugins/protocol/scheme.ts';
import { WindowService } from './plugins/window/service.ts';

// Handle Windows Velopack fast-callback CLI hooks (`--veloapp-*`) before acquiring locks or touching user data.
const velopackApp = app.isPackaged
  ? VelopackApp.build()
      .setAutoApplyOnStartup(true)
      .setLogger({
        info: (message) => logInfo(message),
        error: (message, error) => logError(message, error),
      })
  : undefined;
velopackApp?.handleFastCallbacksSync();

// Process-level lifecycle only: the single-instance lock, startup and shutdown. Everything else is a plugin.
app.setName('Cecilia');
if (process.platform === 'win32') app.setAppUserModelId('io.github.wesley-young.cecilia');
// Work around Chromium's composited background-color transition flicker (crbug.com/575916161), where a button
// transitioning out of a fill can briefly flash its previous background color on completion or rewind.
const disabledFeatures = app.commandLine.getSwitchValue('disable-features');
app.commandLine.appendSwitch(
  'disable-features',
  disabledFeatures ? `${disabledFeatures},CompositeBGColorAnimation` : 'CompositeBGColorAnimation',
);
applyUserDataPath();
registerAppScheme();

/**
 * In dev, Ctrl+C delivers SIGINT to the process group and electron-vite forwards another one right after; ignore
 * signals arriving within this window so a single Ctrl+C completes graceful shutdown, while a second one forces exit.
 */
const forceQuitGrace = 1_000;

/** The running shell; stopped before quitting. */
let shell: ShellContext | undefined;
let quitting = false;
let stopping = false;
let quitSignalAt = 0;

function showWindow() {
  shell?.tryResolve(WindowService)?.show();
}

/** Startup cannot continue. */
function fail(error: unknown) {
  dialog.showErrorBox('Cecilia 启动失败', error instanceof Error ? error.message : String(error));
  app.exit(1);
}

function onSignal(signal: NodeJS.Signals) {
  const now = Date.now();
  if (quitting) {
    if (now - quitSignalAt >= forceQuitGrace) app.exit(1);
    return;
  }
  quitting = true;
  quitSignalAt = now;
  logInfo(`Received ${signal}, shutting down`);
  app.quit();
}

async function start() {
  const config = loadConfig(bootStartedAt);
  openLogFile(config.dirs.logs);
  if (velopackApp) await velopackApp.run();
  await app.whenReady();
  // Register after ready: Chromium installs a one-shot (SA_RESETHAND) SIGINT/SIGTERM handler during startup, which
  // would let the second SIGINT forwarded by electron-vite on Ctrl+C kill Electron before `before-quit` finishes.
  // Adding the first Node listener here makes libuv replace Chromium's handler with a persistent one.
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  const ctx = createShell(config);
  ctx.logBus.on('log', writeLog);
  await ctx.start();
  if (quitting) {
    await ctx.stop().catch((error: unknown) => logError('Shutdown failed', error));
    app.quit();
    return;
  }
  shell = ctx;
  app.on('activate', showWindow);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Stop the shell before quitting: the account process goes offline and closes its database first.
  app.on('before-quit', (event) => {
    quitting = true;
    if (!quitSignalAt) quitSignalAt = Date.now();
    shell?.tryResolve(WindowService)?.markQuitting();
    if (stopping) {
      event.preventDefault();
      return;
    }
    if (!shell) return;
    event.preventDefault();
    stopping = true;
    const ctx = shell;
    shell = undefined;
    ctx
      .stop()
      .catch((error: unknown) => logError('Shutdown failed', error))
      .finally(() => {
        stopping = false;
        app.quit();
      });
  });

  start().catch((error: unknown) => {
    logError('Startup failed', error);
    fail(error);
  });
}
