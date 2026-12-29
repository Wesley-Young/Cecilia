import { shellClient } from './rpc.ts';

let startupSent = false;
let errorListenersInstalled = false;
const recentErrors = new Map<string, number>();

const duplicateSuppressMs = 30_000;

/** Benign Chromium spec notifications emitted when a ResizeObserver defers delivery to the next frame. */
const ignoredWindowErrors = new Set([
  'ResizeObserver loop completed with undelivered notifications.',
  'ResizeObserver loop limit exceeded',
]);

function shouldSendError(key: string): boolean {
  const now = Date.now();
  const prev = recentErrors.get(key);
  if (prev !== undefined && now - prev < duplicateSuppressMs) return false;
  recentErrors.set(key, now);
  if (recentErrors.size > 64) {
    for (const [k, ts] of recentErrors) {
      if (now - ts >= duplicateSuppressMs) recentErrors.delete(k);
    }
  }
  return true;
}

function forwardRendererError(name: string, message: string, stack?: string, code?: string) {
  const cleanName = (name || 'Error').slice(0, 160);
  const cleanMessage = (message || cleanName).slice(0, 1000);
  const key = `${cleanName}:${cleanMessage.slice(0, 120)}`;
  if (!shouldSendError(key)) return;
  void shellClient.telemetry.reportError
    .mutate({
      name: cleanName,
      message: cleanMessage,
      ...(stack ? { stack: stack.slice(0, 8000) } : {}),
      ...(code ? { code: code.slice(0, 96) } : {}),
    })
    .catch(() => undefined);
}

/** Installs global renderer error listeners that forward sanitized error summaries to the main process. */
export function installRendererTelemetry(): () => void {
  if (errorListenersInstalled) return () => undefined;
  errorListenersInstalled = true;

  const onError = (event: ErrorEvent) => {
    const err = event.error;
    if (err instanceof Error) {
      forwardRendererError(err.name, err.message, err.stack);
    } else if (event.message) {
      if (ignoredWindowErrors.has(event.message.trim())) return;
      const location = event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined;
      forwardRendererError('WindowError', event.message, location);
    }
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    if (reason instanceof Error) {
      forwardRendererError(reason.name || 'UnhandledRejection', reason.message, reason.stack);
    } else if (reason !== undefined && reason !== null) {
      forwardRendererError('UnhandledRejection', String(reason));
    }
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  return () => {
    errorListenersInstalled = false;
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}

/** Reports the first renderer-ready milestone once per window lifetime. */
export function reportRendererStartupOnce() {
  if (startupSent) return;
  startupSent = true;
  void shellClient.telemetry.reportStartup.mutate().catch(() => undefined);
}
