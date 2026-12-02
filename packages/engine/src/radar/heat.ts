/**
 * Radar heat in flight (M3 task 4c; deep dive §10 [C], BUILD_PLAN §4
 * "Radar"). Pure: read-only tracker samples in, a new RadarWatch out;
 * numbers from balance.radar.
 *
 * - Visible: inside the ring (great-circle distance to its centre ≤ radiusNm)
 *   AND strictly above minAglFt AGL ([C] "> 500 ft").
 * - Distance per sample: GS × sim-time dt, SIMULATION RATE-corrected and
 *   pauses excluded. [D] The interval to a sample belongs to that sample (its
 *   pause flag, sim rate, GS and visibility), as the modifier watch counts it.
 * - Visible: heat += d / fullHeatNm. Unseen: heat −= coolFactor × d /
 *   fullHeatNm. Clamped to [0, 1].
 * - heat ≥ 1 latches SPOTTED for the rest of the job (cooling, restarts and
 *   later invalidation never clear it).
 * - Heat starts at the first takeoff, which must be within the origin radius
 *   (balance.board.originMaxNm); a first takeoff elsewhere makes the watch
 *   invalid [C]. It then runs across every leg, fuel stops included.
 * - Invalid (not tracked this job; nothing taken) unless already spotted: an
 *   app restart with the run airborne (radarOnRestoreInFlight), a slew or
 *   teleport, or the tracker joining a flight already airborne
 *   (radarOnNotTracked). [D] A slew or teleport ANYWHERE invalidates the
 *   watch, which is more lenient than the spec's "slewed or moved near the
 *   ring" (§10): we don't judge where the slew went. [D] A dropped sim
 *   connection only breaks continuity (no distance counted across the gap);
 *   it doesn't invalidate.
 *
 * The run carries the watch only when it carries a ring (job.radar), and the
 * ring only survives accept in Challenging (run.ts jobForMode), so a Normal
 * run never builds heat.
 */
import { balance, type Balance } from '@smuggler/content';
import {
  haversineNm,
  RADAR_WATCH_STATUSES,
  type ActiveRun,
  type JobRadar,
  type LatLon,
  type RadarResult,
  type RadarStatusView,
  type RadarWatch,
  type TelemetrySample,
} from '@smuggler/shared';

export type HeatConfig = Pick<Balance, 'radar' | 'board'>;

export const DEFAULT_HEAT_CONFIG: HeatConfig = { radar: balance.radar, board: balance.board };

/**
 * Floating-point guard on the SPOTTED edge: heat summed from many samples may
 * land a hair under 1 for exactly fullHeatNm flown. Not a gameplay number.
 */
const SPOTTED_EPSILON = 1e-9;

export const INITIAL_RADAR_WATCH: RadarWatch = Object.freeze({
  status: 'waiting',
  heat: 0,
  spotted: false,
  spottedAtMs: null,
  lastAtMs: null,
  visible: false,
}) as RadarWatch;

/** The fields of a telemetry sample the heat model reads. */
export interface RadarSample {
  /** Wall time the sample arrived (ms). */
  atMs: number;
  /** SIMULATION RATE; null reads as 1. */
  simRate: number | null;
  paused: boolean;
  latDeg: number | null;
  lonDeg: number | null;
  altAglFt: number | null;
  groundSpeedKt: number | null;
}

export function radarSampleOf(t: TelemetrySample): RadarSample {
  return {
    atMs: t.receivedAtMs,
    simRate: t.simRate,
    paused: t.paused,
    latDeg: t.latDeg,
    lonDeg: t.lonDeg,
    altAglFt: t.altAglFt,
    groundSpeedKt: t.groundSpeedKt,
  };
}

const finite = (v: number | null): v is number => v !== null && Number.isFinite(v);

/** True when the sample is inside the ring and strictly above the AGL floor. */
export function isVisible(sample: Pick<RadarSample, 'latDeg' | 'lonDeg' | 'altAglFt'>, radar: JobRadar, cfg: HeatConfig = DEFAULT_HEAT_CONFIG): boolean {
  if (!finite(sample.latDeg) || !finite(sample.lonDeg) || !finite(sample.altAglFt)) return false;
  if (sample.altAglFt <= cfg.radar.minAglFt) return false;
  return haversineNm({ latDeg: sample.latDeg, lonDeg: sample.lonDeg }, radar.centre) <= radar.radiusNm;
}

/** One sample on a tracking watch (see the module notes). Same object when it isn't tracking or is already spotted. */
export function updateRadarWatch(watch: RadarWatch, radar: JobRadar, sample: RadarSample, cfg: HeatConfig = DEFAULT_HEAT_CONFIG): RadarWatch {
  if (watch.status !== 'tracking' || watch.spotted) return watch;
  const r = cfg.radar;
  let dtSec = 0;
  if (watch.lastAtMs !== null && !sample.paused) {
    const rate = sample.simRate !== null && sample.simRate > 0 ? sample.simRate : 1;
    dtSec = (Math.max(0, sample.atMs - watch.lastAtMs) / 1000) * rate;
  }
  const gs = finite(sample.groundSpeedKt) ? Math.max(0, sample.groundSpeedKt) : 0;
  const nm = (gs * dtSec) / 3600;
  const visible = isVisible(sample, radar, cfg);
  const delta = visible ? nm / r.fullHeatNm : (-r.coolFactor * nm) / r.fullHeatNm;
  const raw = Math.min(1, Math.max(0, watch.heat + delta));
  const spotted = raw >= 1 - SPOTTED_EPSILON;
  return {
    status: 'tracking',
    heat: spotted ? 1 : raw,
    spotted,
    spottedAtMs: spotted ? sample.atMs : null,
    lastAtMs: sample.atMs,
    visible,
  };
}

/** The first takeoff: within the origin radius heat starts; elsewhere the watch is invalid [C]. Later takeoffs change nothing. */
export function radarOnTakeoff(watch: RadarWatch, at: LatLon, origin: LatLon, cfg: HeatConfig = DEFAULT_HEAT_CONFIG): RadarWatch {
  if (watch.status !== 'waiting') return watch;
  if (haversineNm(at, origin) > cfg.board.originMaxNm) return { ...watch, status: 'invalid', lastAtMs: null, visible: false };
  return { ...watch, status: 'tracking', lastAtMs: null, visible: false };
}

/**
 * The tracker stopped watching the flight. `slew` (slew or teleport) and
 * `joinedAirborne` (the app started mid-flight) invalidate the watch unless
 * it is already spotted; `disconnected` (or no reason) only breaks continuity.
 */
export function radarOnNotTracked(watch: RadarWatch, reason: string | undefined): RadarWatch {
  if (watch.spotted) return watch;
  if (reason === 'slew' || reason === 'joinedAirborne') return { ...watch, status: 'invalid', lastAtMs: null, visible: false };
  return watch.lastAtMs === null && !watch.visible ? watch : { ...watch, lastAtMs: null, visible: false };
}

/** The app restarted with the run airborne: invalid unless already spotted (SPOTTED survives a restart [C]). */
export function radarOnRestoreInFlight(watch: RadarWatch): RadarWatch {
  if (watch.spotted) return { ...watch, lastAtMs: null, visible: false };
  return { ...watch, status: 'invalid', lastAtMs: null, visible: false };
}

/** A watched run's result: spotted, clean (tracked to the end), or not tracked (invalid, or never took off). */
export function radarResultOf(watch: RadarWatch | undefined): RadarResult {
  if (!watch) return 'notTracked';
  if (watch.spotted) return 'spotted';
  return watch.status === 'tracking' ? 'clean' : 'notTracked';
}

/** The pay and XP factor of a run (balance.radar.spottedMultiplier when spotted), or null when nothing is taken. */
export function spottedFactorOf(active: Pick<ActiveRun, 'job' | 'radarWatch'>, cfg: Pick<Balance, 'radar'> = DEFAULT_HEAT_CONFIG): number | null {
  return active.job.radar && active.radarWatch?.spotted ? cfg.radar.spottedMultiplier : null;
}

/** The banner pill of the active run, or null when it carries no ring. */
export function radarStatusOf(active: Pick<ActiveRun, 'job' | 'radarWatch'> | null, cfg: Pick<Balance, 'radar'> = DEFAULT_HEAT_CONFIG): RadarStatusView | null {
  const radar = active?.job.radar;
  if (!active || !radar) return null;
  const w = active.radarWatch ?? { ...INITIAL_RADAR_WATCH, status: 'invalid' as const };
  const status = w.spotted
    ? 'spotted'
    : w.status === 'invalid'
      ? 'notTracked'
      : w.status === 'waiting'
        ? 'waiting'
        : w.visible
          ? 'seen'
          : w.heat > 0
            ? 'heat'
            : 'clear';
  return { status, siteCode: radar.siteCode, heat: w.heat, spottedMultiplier: cfg.radar.spottedMultiplier };
}

/**
 * A RadarWatch from saved JSON. [D] Anything malformed reads as `invalid`
 * (not spotted), so a damaged save never takes the cut.
 */
export function parseRadarWatch(v: unknown): RadarWatch {
  const invalid: RadarWatch = { ...INITIAL_RADAR_WATCH, status: 'invalid' };
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return invalid;
  const o = v as Record<string, unknown>;
  const status = RADAR_WATCH_STATUSES.find((s) => s === o['status']);
  const heat = o['heat'];
  const spotted = o['spotted'];
  const spottedAtMs = o['spottedAtMs'];
  const lastAtMs = o['lastAtMs'];
  const visible = o['visible'];
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  if (status === undefined || !num(heat) || heat < 0 || heat > 1 || typeof spotted !== 'boolean') return invalid;
  if (spottedAtMs !== null && !num(spottedAtMs)) return invalid;
  if (lastAtMs !== null && lastAtMs !== undefined && !num(lastAtMs)) return invalid;
  if (spotted !== (spottedAtMs !== null)) return invalid;
  return { status, heat, spotted, spottedAtMs, lastAtMs: num(lastAtMs) ? lastAtMs : null, visible: visible === true };
}
