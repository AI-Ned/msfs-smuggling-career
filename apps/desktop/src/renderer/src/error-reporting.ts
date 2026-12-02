/**
 * Sends the renderer's uncaught errors and unhandled promise rejections to
 * main for the log file (BUILD_PLAN §6 M8 "crash/error logging to file").
 * Main validates, shortens and masks them; console errors and warnings reach
 * the file separately (main listens to the window's console messages).
 */
import type { RendererErrorReport, SmugglerApi } from '@smuggler/shared';

/** An ErrorEvent or a rejection reason as a report (pure). */
export function reportOf(kind: RendererErrorReport['kind'], value: unknown, source: string | null = null): RendererErrorReport {
  if (value instanceof Error) return { kind, message: `${value.name}: ${value.message}`, stack: value.stack ?? null, source };
  let message: string;
  try {
    message = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  } catch {
    message = String(value);
  }
  return { kind, message, stack: null, source };
}

/** Installs the window listeners; returns the undo function. */
export function installErrorReporting(api: Pick<SmugglerApi, 'reportRendererError'>, target: Window): () => void {
  const send = (report: RendererErrorReport): void => {
    // A failed report must not raise another one.
    api.reportRendererError(report).catch(() => {});
  };
  const onError = (e: ErrorEvent): void => {
    const source = e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : null;
    send(reportOf('error', e.error ?? e.message, source));
  };
  const onRejection = (e: PromiseRejectionEvent): void => send(reportOf('unhandledrejection', e.reason));
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
