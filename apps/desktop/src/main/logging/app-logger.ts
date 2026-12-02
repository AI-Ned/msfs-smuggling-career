/**
 * The app's log file writer (BUILD_PLAN §6 M8 "crash/error logging to
 * file"). Everything the main process prints (console.*), uncaught
 * exceptions, unhandled rejections and the renderer's errors end up in
 * `<userData>/logs/main.log` (rotated; see rotating-log.ts), each line masked
 * by the redactor first.
 *
 * Plain Node (no Electron import), so it is unit-tested directly; the Electron
 * hooks are in electron-logging.ts.
 */
import { format } from 'node:util';
import type { RendererErrorReport } from '@smuggler/shared';
import { MIN_IDENTITY_LENGTH, type Redactor } from './redact';
import type { RotatingLog } from './rotating-log';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** [D] One logged message is cut at 16 KiB (a runaway dump must not fill the file). */
export const LOG_MESSAGE_MAX_CHARS = 16 * 1024;

export interface AppLogger {
  /** The folder holding the log files. */
  readonly dir: string;
  write(level: LogLevel, scope: string, message: string): void;
  /** Mask this identity value (pilot name, callsign) as a whole word from now on, from 2 characters. */
  addSensitive(value: string | null | undefined, label: string): void;
}

export interface AppLoggerDeps {
  file: RotatingLog;
  redactor: Redactor;
  now: () => number;
}

function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [${text.length - max} more chars cut]`;
}

/** "2026-12-02T10:00:00.000Z [error] [main] message"; continuation lines (stacks) are indented. */
export function formatLogLine(atMs: number, level: LogLevel, scope: string, message: string): string {
  const body = shorten(message, LOG_MESSAGE_MAX_CHARS).replace(/\r?\n/g, '\n    ');
  return `${new Date(atMs).toISOString()} [${level}] [${scope}] ${body}\n`;
}

export function createAppLogger(deps: AppLoggerDeps): AppLogger {
  return {
    dir: deps.file.dir,
    write: (level, scope, message) => deps.file.write(deps.redactor.apply(formatLogLine(deps.now(), level, scope, message))),
    addSensitive: (value, label) => deps.redactor.addWord(value, label, MIN_IDENTITY_LENGTH),
  };
}

/** An Error as "message\nstack"; anything else as util.format would print it. */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.stack && err.stack.includes(err.message) ? err.stack : `${err.name}: ${err.message}\n${err.stack ?? ''}`.trim();
  return format('%O', err);
}

type ConsoleMethod = 'debug' | 'log' | 'info' | 'warn' | 'error';
const CONSOLE_LEVELS: Readonly<Record<ConsoleMethod, LogLevel>> = { debug: 'debug', log: 'info', info: 'info', warn: 'warn', error: 'error' };

/** The part of `console` that is teed (tests pass a stand-in). */
export type ConsoleLike = Record<ConsoleMethod, (...args: unknown[]) => void>;

/**
 * Tees console.log/info/warn/error/debug into the log file (the terminal
 * output is unchanged). Debug lines are not written to the file. Returns the
 * undo function.
 */
export function teeConsole(logger: AppLogger, target: ConsoleLike, scope = 'main'): () => void {
  const originals = { ...target };
  for (const method of Object.keys(CONSOLE_LEVELS) as ConsoleMethod[]) {
    const original = originals[method];
    const level = CONSOLE_LEVELS[method];
    target[method] = (...args: unknown[]) => {
      original.apply(target, args);
      if (level === 'debug') return;
      try {
        logger.write(level, scope, format(...args));
      } catch {
        // Never let logging break the caller.
      }
    };
  }
  return () => Object.assign(target, originals);
}

/** The part of `process` used for crash capture (tests pass an EventEmitter). */
export interface ProcessLike {
  on(event: 'uncaughtExceptionMonitor', listener: (err: Error, origin: string) => void): unknown;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
  off(event: 'uncaughtExceptionMonitor', listener: (err: Error, origin: string) => void): unknown;
  off(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
}

/**
 * Logs uncaught exceptions and unhandled promise rejections of the main process.
 *
 * - `uncaughtExceptionMonitor` observes without changing what happens next:
 *   Electron still shows its error dialog
 *   (https://nodejs.org/api/process.html#event-uncaughtexceptionmonitor).
 * - An `unhandledRejection` listener replaces Node's default handling, so the
 *   rejection is logged as an error and the app keeps running
 *   (https://nodejs.org/api/process.html#event-unhandledrejection).
 */
export function captureProcessErrors(logger: AppLogger, proc: ProcessLike): () => void {
  const onException = (err: Error, origin: string): void => logger.write('error', 'main', `Uncaught exception (${origin}): ${describeError(err)}`);
  const onRejection = (reason: unknown): void => logger.write('error', 'main', `Unhandled promise rejection: ${describeError(reason)}`);
  proc.on('uncaughtExceptionMonitor', onException);
  proc.on('unhandledRejection', onRejection);
  return () => {
    proc.off('uncaughtExceptionMonitor', onException);
    proc.off('unhandledRejection', onRejection);
  };
}

/** [D] Renderer reports: the message is cut at 2,000 chars, the stack at 8,000, the source at 500. */
export const RENDERER_REPORT_LIMITS = { message: 2000, stack: 8000, source: 500 } as const;

/** Validates a renderer error report from IPC; null when it isn't one. Long fields are cut. */
export function parseRendererErrorReport(raw: unknown): RendererErrorReport | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r['kind'] !== 'error' && r['kind'] !== 'unhandledrejection') return null;
  if (typeof r['message'] !== 'string') return null;
  const optional = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null);
  return {
    kind: r['kind'],
    message: r['message'].slice(0, RENDERER_REPORT_LIMITS.message),
    stack: optional(r['stack'], RENDERER_REPORT_LIMITS.stack),
    source: optional(r['source'], RENDERER_REPORT_LIMITS.source),
  };
}

/** The log text of a renderer report. */
export function rendererReportText(report: RendererErrorReport): string {
  const head = report.kind === 'error' ? 'Uncaught error' : 'Unhandled promise rejection';
  const source = report.source ? ` at ${report.source}` : '';
  // A stack usually starts with "Error: <message>"; then the message isn't repeated.
  if (report.stack && report.stack.includes(report.message)) return `${head}${source}:\n${report.stack}`;
  return `${head}${source}: ${report.message}${report.stack ? `\n${report.stack}` : ''}`;
}

/** [D] At most 20 renderer reports per minute reach the file (an error loop must not flood it). */
export const RENDERER_REPORTS_PER_MINUTE = 20;

/**
 * A fixed-window limit: `take()` is true while fewer than `max` were taken in
 * the current window. `dropped()` returns (and resets) how many were refused
 * since the last call.
 */
export function createRateLimit(max: number, windowMs: number, now: () => number): { take(): boolean; dropped(): number } {
  let windowStart = Number.NEGATIVE_INFINITY;
  let count = 0;
  let dropped = 0;
  return {
    take: () => {
      const t = now();
      if (t - windowStart >= windowMs) {
        windowStart = t;
        count = 0;
      }
      if (count >= max) {
        dropped += 1;
        return false;
      }
      count += 1;
      return true;
    },
    dropped: () => {
      const d = dropped;
      dropped = 0;
      return d;
    },
  };
}
