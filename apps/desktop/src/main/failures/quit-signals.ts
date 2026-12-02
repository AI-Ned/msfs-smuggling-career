/**
 * Ctrl+C-style shutdowns go through the normal quit (M2 failures 3b: "clears
 * on every exit path"). Node's default for SIGINT/SIGTERM/SIGBREAK/SIGHUP is
 * to end the process at once, which would skip Electron's before-quit and so
 * the in-sim failure clear. With a listener installed the default is replaced
 * (https://nodejs.org/api/process.html#signal-events): the first signal calls
 * `quit` (app.quit(), whose before-quit runs the bounded failure clear); a
 * second one exits straight away, so a stuck quit can still be forced.
 *
 * On Windows, Node emits SIGINT for Ctrl+C, SIGBREAK for Ctrl+Break and SIGHUP
 * when the console window is closed (Windows then ends the process after
 * about 10 s); SIGTERM is never raised there but is harmless to listen for.
 */

export const QUIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const;

export type QuitSignal = (typeof QUIT_SIGNALS)[number];

/** The process calls this needs (tests pass a fake). */
export interface SignalTarget {
  on(signal: QuitSignal, listener: () => void): unknown;
  removeListener(signal: QuitSignal, listener: () => void): unknown;
}

export interface QuitOnSignalsOptions {
  /** The graceful quit (app.quit()). */
  quit: () => void;
  /** Forced exit on a second signal (process.exit). */
  exit: (code: number) => void;
  log?: (message: string) => void;
}

/** Exit code after a forced second signal (128 + SIGINT's 2, the shell convention). */
export const FORCED_EXIT_CODE = 130;

/** Installs the listeners; returns a function that removes them. */
export function installQuitOnSignals(target: SignalTarget, opts: QuitOnSignalsOptions): () => void {
  let received = false;
  const listeners = QUIT_SIGNALS.map((signal) => {
    const listener = (): void => {
      if (received) {
        opts.log?.(`[app] ${signal} again: exiting now`);
        opts.exit(FORCED_EXIT_CODE);
        return;
      }
      received = true;
      opts.log?.(`[app] ${signal}: quitting (in-sim failures are cleared first)`);
      opts.quit();
    };
    target.on(signal, listener);
    return { signal, listener };
  });
  return () => {
    for (const { signal, listener } of listeners) target.removeListener(signal, listener);
  };
}
