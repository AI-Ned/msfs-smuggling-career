/**
 * Read-only airport probe for the user's manual checks (MANUAL_CHECKS.md, M0
 * task 3 steps 4–6). Run with `pnpm --filter @smuggler/sim probe:airports`
 * (scripts/probe-airports.ts).
 *
 * One connect attempt (SimConnectAdapter, stopped after the first failure, so
 * it never retries), one aircraft position, the sim's facility list, then the
 * nearest airports with their runways through FacilitiesClient. Only the read
 * calls of SimReadHandle are used. It never launches the sim or any process.
 *
 * The output is developer diagnostics, not game content, so its text lives here.
 */
import type { LatLon } from '@smuggler/shared';
import { SimConnectAdapter, type AdapterTimers, type SimOpener } from '../adapter.js';
import { FacilitiesClient, type NearestAirportsResult } from '../facilities.js';

/** Exit codes of the probe command. */
export const PROBE_EXIT = { ok: 0, notRunning: 1, noPosition: 2, failed: 3 } as const;

export const PROBE_APP_NAME = 'Dark Strip airport probe (read-only)';

export const PROBE_DEFAULTS = {
  /** Give up on the one connect attempt after this long. */
  connectTimeoutMs: 15_000,
  /** After connecting, wait this long for an aircraft position. */
  positionTimeoutMs: 10_000,
  radiusNm: 100,
  count: 10,
} as const;

export const NOT_RUNNING_MESSAGE = 'MSFS 2024 is not running or SimConnect is unreachable; start the sim and re-run.';

/** International foot, exact. */
const M_PER_FT = 0.3048;

export interface ProbeOptions {
  open: SimOpener;
  now: () => number;
  /** One output line (the CLI prints it). */
  out: (line: string) => void;
  timers?: AdapterTimers;
  /** Airport name for an ident near a position (the CLI reads airports.db), or null when unknown. */
  lookupName?: (ident: string, near: LatLon) => string | null;
  connectTimeoutMs?: number;
  positionTimeoutMs?: number;
  radiusNm?: number;
  count?: number;
}

class ProbeStop extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const defaultTimers: AdapterTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Runs the probe and returns the process exit code. Never throws. */
export async function runAirportProbe(opts: ProbeOptions): Promise<number> {
  const timers = opts.timers ?? defaultTimers;
  const radiusNm = opts.radiusNm ?? PROBE_DEFAULTS.radiusNm;
  const count = opts.count ?? PROBE_DEFAULTS.count;
  const facilities = new FacilitiesClient({ timers });

  let simName: string | null = null;
  let settle: { resolve: (p: LatLon) => void; reject: (e: ProbeStop) => void } | null = null;
  const position = new Promise<LatLon>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const finish = (fn: (s: NonNullable<typeof settle>) => void): void => {
    const s = settle;
    settle = null;
    if (s) fn(s);
  };

  let positionTimer: unknown = null;
  const adapter = new SimConnectAdapter({
    appName: PROBE_APP_NAME,
    open: opts.open,
    now: opts.now,
    timers,
    openTimeoutMs: opts.connectTimeoutMs ?? PROBE_DEFAULTS.connectTimeoutMs,
    onHandle: (h) => (h ? facilities.attach(h) : facilities.detach()),
    onStatus: (status) => {
      if (status.state === 'connected' && simName === null) {
        simName = status.simName ?? 'unknown';
        positionTimer = timers.setTimeout(() => {
          finish((s) =>
            s.reject(
              new ProbeStop(
                PROBE_EXIT.noPosition,
                `Connected to ${simName}, but no aircraft position arrived within ${(opts.positionTimeoutMs ?? PROBE_DEFAULTS.positionTimeoutMs) / 1000} s. Load into a flight and re-run.`,
              ),
            ),
          );
        }, opts.positionTimeoutMs ?? PROBE_DEFAULTS.positionTimeoutMs);
      } else if (status.state === 'disconnected' && status.lastError !== null) {
        // The first failure ends the probe: adapter.stop() below cancels the adapter's retry.
        const code = simName === null ? PROBE_EXIT.notRunning : PROBE_EXIT.failed;
        const message = simName === null ? NOT_RUNNING_MESSAGE : `Lost the connection to the sim: ${status.lastError}`;
        const detail = status.lastError.trim() === '' ? '' : `\n  (${status.lastError})`;
        finish((s) => s.reject(new ProbeStop(code, `${message}${detail}`)));
      }
    },
    onSample: (sample) => {
      if (sample.latDeg !== null && sample.lonDeg !== null) {
        const p = { latDeg: sample.latDeg, lonDeg: sample.lonDeg };
        finish((s) => s.resolve(p));
      }
    },
  });

  try {
    opts.out('Read-only airport probe: nothing is written to the sim.');
    adapter.start();
    const pos = await position;
    if (positionTimer !== null) timers.clearTimeout(positionTimer);
    positionTimer = null;
    opts.out(`Connected to ${simName ?? 'unknown'}. Aircraft at ${fmtLatLon(pos)}.`);
    const result = await facilities.nearestAirports(pos, radiusNm, count);
    for (const line of formatProbeReport(result, radiusNm, opts.lookupName)) opts.out(line);
    return PROBE_EXIT.ok;
  } catch (err) {
    if (err instanceof ProbeStop) {
      opts.out(err.message);
      return err.code;
    }
    opts.out(`Probe failed: ${err instanceof Error ? err.message : String(err)}`);
    return PROBE_EXIT.failed;
  } finally {
    if (positionTimer !== null) timers.clearTimeout(positionTimer);
    adapter.stop();
  }
}

/** "41.5340° N, 93.6631° W". */
export function fmtLatLon(p: LatLon): string {
  const ns = p.latDeg >= 0 ? 'N' : 'S';
  const ew = p.lonDeg >= 0 ? 'E' : 'W';
  return `${Math.abs(p.latDeg).toFixed(4)}° ${ns}, ${Math.abs(p.lonDeg).toFixed(4)}° ${ew}`;
}

/** Metres → whole feet with thousands separators; "—" when unknown. */
export function fmtFeet(m: number | null): string {
  return m === null ? '—' : `${Math.round(m / M_PER_FT).toLocaleString('en-US')} ft`;
}

function fmtLighted(lighted: boolean | null): string {
  return lighted === null ? 'unknown' : lighted ? 'yes' : 'no';
}

/** The probe's report lines: nearest first (ties by ident), one line per airport and one per runway. */
export function formatProbeReport(
  result: NearestAirportsResult,
  radiusNm: number,
  lookupName?: (ident: string, near: LatLon) => string | null,
): string[] {
  const ordered = [...result.airports].sort((a, b) => a.distanceNm - b.distanceNm || a.item.ident.localeCompare(b.item.ident));
  const lines = [`The sim's facility cache lists ${result.listed} airports; the ${ordered.length} nearest within ${radiusNm} nm:`];
  if (ordered.length === 0) lines.push('  (none in range)');
  ordered.forEach(({ item, distanceNm }, i) => {
    const name = lookupName?.(item.ident, item) ?? '(name not in airports.db)';
    const runways = item.runways.length === 1 ? '1 runway' : `${item.runways.length} runways`;
    lines.push(`${String(i + 1).padStart(3)}. ${item.ident.padEnd(6)} ${name}  ·  ${distanceNm.toFixed(1)} nm  ·  ${runways}`);
    for (const r of item.runways) {
      const raw = r.surfaceRaw === null ? '' : ` (raw ${r.surfaceRaw})`;
      lines.push(`       ${(r.designation ?? '?').padEnd(8)} ${fmtFeet(r.lengthM).padStart(9)}  surface ${r.surface}${raw}  lighted ${fmtLighted(r.lighted)}`);
    }
  });
  for (const f of result.failed) lines.push(`  ! ${f.ident}: ${f.error}`);
  return lines;
}
