import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { FORCED_EXIT_CODE, installQuitOnSignals, QUIT_SIGNALS, type SignalTarget } from '../../src/main/failures/quit-signals';

// M2 failures 3b: a Ctrl+C-style shutdown must go through app.quit() (whose
// before-quit clears the in-sim failures), not end the process at once.

function fakeProcess(): EventEmitter & SignalTarget {
  return new EventEmitter() as EventEmitter & SignalTarget;
}

describe('installQuitOnSignals', () => {
  it('Ctrl+C (SIGINT), SIGTERM, Ctrl+Break and console close each start the graceful quit', () => {
    for (const signal of QUIT_SIGNALS) {
      const proc = fakeProcess();
      const calls: string[] = [];
      installQuitOnSignals(proc, { quit: () => calls.push('quit'), exit: (c) => calls.push(`exit ${c}`) });
      proc.emit(signal);
      expect(calls, signal).toEqual(['quit']);
    }
  });

  it('a second signal forces the exit (a stuck quit can still be stopped)', () => {
    const proc = fakeProcess();
    const calls: string[] = [];
    const logs: string[] = [];
    installQuitOnSignals(proc, { quit: () => calls.push('quit'), exit: (c) => calls.push(`exit ${c}`), log: (m) => logs.push(m) });
    proc.emit('SIGINT');
    proc.emit('SIGINT');
    expect(calls).toEqual(['quit', `exit ${FORCED_EXIT_CODE}`]);
    expect(logs[0]).toContain('failures are cleared first');
  });

  it('the returned function removes every listener', () => {
    const proc = fakeProcess();
    const off = installQuitOnSignals(proc, { quit: () => {}, exit: () => {} });
    for (const s of QUIT_SIGNALS) expect(proc.listenerCount(s), s).toBe(1);
    off();
    for (const s of QUIT_SIGNALS) expect(proc.listenerCount(s), s).toBe(0);
  });
});
