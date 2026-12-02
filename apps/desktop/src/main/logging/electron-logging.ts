/**
 * Wires the log file into Electron (BUILD_PLAN §6 M8 "crash/error logging to
 * file"): main-process console output and crashes, renderer and child process
 * crashes, the renderer's console errors and warnings, and the renderer's
 * uncaught errors (logs:reportError). Files: `<userData>/logs/main*.log`.
 */
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { app, type BrowserWindow } from 'electron';
import { captureProcessErrors, createAppLogger, teeConsole, type AppLogger } from './app-logger';
import { createRedactor } from './redact';
import { createRotatingLog } from './rotating-log';

/** The logs folder under the app's userData folder. */
export function logsDirOf(userDataPath: string): string {
  return join(userDataPath, 'logs');
}

function safeUserName(): string | null {
  try {
    return userInfo().username;
  } catch {
    return null;
  }
}

/**
 * Starts file logging for this process. Call once, as early as possible (the
 * single-instance winner only, so two processes never rotate the same file).
 */
export function installAppLogging(): AppLogger {
  const dir = logsDirOf(app.getPath('userData'));
  const errorToTerminal = console.error.bind(console);
  const redactor = createRedactor({ homeDir: homedir(), userName: safeUserName(), hostName: hostname(), env: process.env });
  const file = createRotatingLog({ dir, name: 'main', onError: (err) => errorToTerminal('[log] could not write the log file:', err) });
  const logger = createAppLogger({ file, redactor, now: () => Date.now() });
  logger.write('info', 'main', `--- v${app.getVersion()} started (Electron ${process.versions.electron}, ${process.platform} ${process.arch}${app.isPackaged ? '' : ', dev'}) ---`);
  teeConsole(logger, console);
  captureProcessErrors(logger, process);
  // https://www.electronjs.org/docs/latest/api/app#event-render-process-gone
  app.on('render-process-gone', (_event, _contents, details) => {
    logger.write('error', 'main', `Renderer process gone: ${details.reason} (exit code ${details.exitCode})`);
  });
  // https://www.electronjs.org/docs/latest/api/app#event-child-process-gone
  app.on('child-process-gone', (_event, details) => {
    const what = `${details.type}${details.name ? ` (${details.name})` : ''}`;
    logger.write(details.reason === 'clean-exit' ? 'info' : 'error', 'main', `Child process gone: ${what}: ${details.reason} (exit code ${details.exitCode})`);
  });
  return logger;
}

/**
 * The window's renderer console errors and warnings into the log file.
 * "Uncaught …" lines are skipped: the renderer reports those itself, with the
 * stack, over logs:reportError. Event shape (the details sit on the event object; the positional arguments are deprecated):
 * https://www.electronjs.org/docs/latest/api/web-contents#event-console-message
 */
export function attachWindowLogging(logger: AppLogger, win: BrowserWindow): void {
  win.webContents.on('console-message', (event) => {
    if (event.level !== 'error' && event.level !== 'warning') return;
    if (event.message.startsWith('Uncaught')) return;
    logger.write(event.level === 'error' ? 'error' : 'warn', 'renderer', `${event.message} (${event.sourceId}:${event.lineNumber})`);
  });
  win.on('unresponsive', () => logger.write('warn', 'main', 'The window stopped responding'));
  win.on('responsive', () => logger.write('info', 'main', 'The window responds again'));
}
