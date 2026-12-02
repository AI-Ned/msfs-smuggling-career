/**
 * The logs IPC (BUILD_PLAN §6 M8): open the logs folder, and write the
 * renderer's uncaught errors to the log file. No Electron import (tests pass
 * fakes; index.ts passes shell.openPath).
 */
import { IPC_CHANNELS, type OpenLogsResult } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import { createRateLimit, parseRendererErrorReport, rendererReportText, RENDERER_REPORTS_PER_MINUTE, type AppLogger } from './app-logger';

/**
 * Registers logs:openFolder and logs:reportError. `openPath` is Electron's
 * shell.openPath (it resolves to an error message, or '' on success:
 * https://www.electronjs.org/docs/latest/api/shell#shellopenpathpath).
 */
export function registerLogsIpc(
  ipc: IpcHandleRegistry,
  logger: AppLogger,
  deps: { openPath: (path: string) => Promise<string>; ensureDir: (path: string) => void; now: () => number },
): void {
  const limit = createRateLimit(RENDERER_REPORTS_PER_MINUTE, 60_000, deps.now);
  ipc.handle(IPC_CHANNELS.logsOpenFolder, async (): Promise<OpenLogsResult> => {
    try {
      deps.ensureDir(logger.dir);
      const error = await deps.openPath(logger.dir);
      return error ? { ok: false, error } : { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });
  ipc.handle(IPC_CHANNELS.logsReportError, (_event, raw): void => {
    const report = parseRendererErrorReport(raw);
    if (!report) throw new TypeError('logs:reportError needs a RendererErrorReport');
    if (!limit.take()) return;
    const dropped = limit.dropped();
    if (dropped > 0) logger.write('warn', 'renderer', `${dropped} renderer error report(s) dropped (more than ${RENDERER_REPORTS_PER_MINUTE} a minute)`);
    logger.write('error', 'renderer', rendererReportText(report));
  });
}
