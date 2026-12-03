/**
 * The failure spike (BUILD_PLAN §6 M2 "Condition-based failures": "Spike
 * first"). Run ONLY by the user, against MSFS 2024 they started themselves:
 *
 *   pnpm --filter @smuggler/sim probe:failures            (dry run: sends nothing)
 *   pnpm --filter @smuggler/sim probe:failures --send     (toggles each failure and back)
 *
 * Dry run (the default): prints the plan, connects once and reads the failure
 * SimVars and the safety state (read-only), and says whether --send would be
 * allowed. Nothing is sent.
 *
 * --send: refuses unless connected, on the ground with the parking brake set
 * (or --airborne is given explicitly). Then, per whitelisted event, through
 * FailureController.probeEvent(): read, toggle, wait, read, toggle back, wait,
 * read; and prints a table. Every exit path (done, Ctrl+C, an error) ends with
 * clearAll() and a disconnect. Ctrl+C (the AbortSignal) stops after the
 * current event's toggle back.
 *
 * It never starts the sim or any other process. The output is developer
 * diagnostics, not game content, so its text lives here.
 */
import { SimConnectAdapter, type AdapterTimers, type SimOpener } from '../adapter.js';
import {
  FAILURE_EVENT_WHITELIST,
  FAILURE_OBSERVE,
  FAILURE_READBACK,
  FailureController,
  isFailedValue,
  memoryPendingFailureStore,
  readVarName,
  type FailureReadout,
  type PendingFailureStore,
  type ProbeRow,
} from '../failures/failure-controller.js';
import { NOT_RUNNING_MESSAGE } from './airport-probe.js';

export const FAILURE_PROBE_EXIT = { ok: 0, notRunning: 1, badArgument: 2, failed: 3, refused: 4 } as const;

export const FAILURE_PROBE_APP_NAME = 'Dark Strip failure probe';

export const FAILURE_PROBE_DEFAULTS = {
  connectTimeoutMs: 15_000,
  /** Wait after each toggle before reading back. */
  settleMs: 2_000,
} as const;

export interface FailureProbeArgs {
  send: boolean;
  airborne: boolean;
}

/** `--send` and `--airborne`; anything else is an error (so a typo never sends). */
export function parseFailureProbeArgs(argv: readonly string[]): { ok: true; args: FailureProbeArgs } | { ok: false; error: string } {
  const args: FailureProbeArgs = { send: false, airborne: false };
  for (const a of argv) {
    if (a === '--') continue; // pnpm may forward the separator
    else if (a === '--send') args.send = true;
    else if (a === '--airborne') args.airborne = true;
    else return { ok: false, error: `Unknown argument ${a}. Use --send (and optionally --airborne).` };
  }
  return { ok: true, args };
}

export interface FailureProbeOptions extends FailureProbeArgs {
  open: SimOpener;
  now: () => number;
  out: (line: string) => void;
  timers?: AdapterTimers;
  /** Ctrl+C: stop after the current event's toggle back. */
  signal?: AbortSignal;
  store?: PendingFailureStore;
  connectTimeoutMs?: number;
  settleMs?: number;
  readTimeoutMs?: number;
}

/** The plan lines: every event and the SimVar read for it. */
export function formatFailurePlan(args: FailureProbeArgs): string[] {
  const lines = [
    args.send
      ? 'Failure probe, SEND mode: each event below is toggled on, read back, toggled off and read back.'
      : 'Failure probe, DRY RUN: nothing is sent to the sim. Re-run with --send to toggle the events.',
    'Events (read-back SimVar; "observe" = printed only, never used to decide a toggle):',
  ];
  for (const e of FAILURE_EVENT_WHITELIST) {
    const trusted = FAILURE_READBACK[e];
    const observe = FAILURE_OBSERVE[e];
    const how = trusted ? readVarName(trusted) : observe ? `${readVarName(observe)} (observe)` : 'none';
    lines.push(`  ${e.padEnd(30)} ${how}`);
  }
  return lines;
}

/** Why --send is refused, or null when it may go ahead. */
export function sendRefusal(readout: FailureReadout, airborneAllowed: boolean): string | null {
  const onGround = isFailedValue(readout.onGround); // Bool 1 = on the ground
  const brake = isFailedValue(readout.parkingBrake); // Bool 1 = set
  if (airborneAllowed) return null;
  if (onGround !== true) return 'The aircraft is not on the ground (or SIM ON GROUND could not be read). Park it, or pass --airborne explicitly.';
  if (brake !== true) return 'The parking brake is not set (or could not be read). Set it, or pass --airborne explicitly.';
  return null;
}

const fmtVal = (v: number | null): string => (v === null ? '-' : String(Math.round(v * 100) / 100));

/** The result table. */
export function formatProbeTable(rows: readonly ProbeRow[]): string[] {
  const head = `${'event'.padEnd(30)} ${'accepted'.padEnd(8)} ${'read-back var'.padEnd(34)} ${'before'.padStart(6)} ${'after'.padStart(6)} ${'restored'.padStart(8)}`;
  const lines = [head, '-'.repeat(head.length)];
  for (const r of rows) {
    const v = r.readVar === null ? 'none' : `${r.readVar}${r.observeOnly ? ' (observe)' : ''}`;
    lines.push(
      `${r.event.padEnd(30)} ${(r.accepted ? 'yes' : 'no').padEnd(8)} ${v.padEnd(34)} ${fmtVal(r.before).padStart(6)} ${fmtVal(r.after).padStart(6)} ${fmtVal(r.restored).padStart(8)}${r.error ? `  ! ${r.error}` : ''}`,
    );
  }
  return lines;
}

const defaultTimers: AdapterTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Runs the probe; returns the exit code. Never throws. */
export async function runFailureProbe(opts: FailureProbeOptions): Promise<number> {
  const timers = opts.timers ?? defaultTimers;
  const controller = new FailureController({
    store: opts.store ?? memoryPendingFailureStore(),
    now: opts.now,
    timers,
    log: (m) => opts.out(m),
    settleMs: opts.settleMs ?? FAILURE_PROBE_DEFAULTS.settleMs,
    ...(opts.readTimeoutMs !== undefined ? { readTimeoutMs: opts.readTimeoutMs } : {}),
  });
  let settle: ((ok: boolean, message: string | null) => void) | null = null;
  const connected = new Promise<{ ok: boolean; message: string | null }>((resolve) => {
    settle = (ok, message) => resolve({ ok, message });
  });
  const finish = (ok: boolean, message: string | null): void => {
    const s = settle;
    settle = null;
    s?.(ok, message);
  };
  let attached: Promise<unknown> = Promise.resolve();
  const adapter = new SimConnectAdapter({
    appName: FAILURE_PROBE_APP_NAME,
    open: opts.open,
    now: opts.now,
    timers,
    openTimeoutMs: opts.connectTimeoutMs ?? FAILURE_PROBE_DEFAULTS.connectTimeoutMs,
    onHandle: (h) => {
      if (h) {
        attached = controller.attach(h);
        finish(true, null);
      } else controller.detach();
    },
    onStatus: (status) => {
      if (status.state === 'disconnected' && status.lastError !== null) finish(false, status.lastError);
    },
  });

  for (const line of formatFailurePlan(opts)) opts.out(line);
  try {
    adapter.start();
    const c = await connected;
    if (!c.ok) {
      opts.out(`${NOT_RUNNING_MESSAGE}${c.message ? `\n  (${c.message})` : ''}`);
      return FAILURE_PROBE_EXIT.notRunning;
    }
    await attached;
    const readout = await controller.read();
    opts.out(
      `Connected. On ground: ${fmtVal(readout.onGround)}, parking brake: ${fmtVal(readout.parkingBrake)}. Current values: ${FAILURE_EVENT_WHITELIST.map(
        (e) => {
          const k = FAILURE_READBACK[e] ?? FAILURE_OBSERVE[e];
          return k ? `${readVarName(k)}=${fmtVal(readout[k])}` : null;
        },
      )
        .filter((x, i, all) => x !== null && all.indexOf(x) === i)
        .join(', ')}`,
    );
    const refusal = sendRefusal(readout, opts.airborne);
    if (!opts.send) {
      opts.out(refusal ? `--send would be refused: ${refusal}` : '--send would be allowed. Nothing was sent (dry run).');
      return FAILURE_PROBE_EXIT.ok;
    }
    if (refusal) {
      opts.out(`Refused: ${refusal} Nothing was sent.`);
      return FAILURE_PROBE_EXIT.refused;
    }
    const rows: ProbeRow[] = [];
    for (const event of FAILURE_EVENT_WHITELIST) {
      if (opts.signal?.aborted) {
        opts.out('Stopped (Ctrl+C) before the remaining events.');
        break;
      }
      if (!controller.isConnected()) {
        opts.out('Lost the connection to the sim; stopping.');
        break;
      }
      opts.out(`Probing ${event}...`);
      rows.push(await controller.probeEvent(event));
    }
    for (const line of formatProbeTable(rows)) opts.out(line);
    return controller.isConnected() ? FAILURE_PROBE_EXIT.ok : FAILURE_PROBE_EXIT.failed;
  } catch (err) {
    opts.out(`Probe failed: ${err instanceof Error ? err.message : String(err)}`);
    return FAILURE_PROBE_EXIT.failed;
  } finally {
    // Every exit path: clear what is still pending (engines read-back gated, the rest by same-connection parity), then disconnect.
    if (controller.pending().length > 0) {
      const report = await controller.clearAll('probeExit');
      if (report.remaining.length > 0 || report.unverifiable.length > 0) {
        opts.out(`CHECK THE SIM: could not confirm these are cleared: ${[...report.remaining, ...report.unverifiable].join(', ')}`);
      }
      if (report.clearedUnverified.length > 0) {
        opts.out(`Toggled back without a read-back (unverified): ${report.clearedUnverified.join(', ')}. Check the sim.`);
      }
    }
    adapter.stop();
  }
}
