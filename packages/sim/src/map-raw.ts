import type { EngineKind, PrecipState, TelemetrySample } from '@smuggler/shared';
import type { RawTelemetry } from './simvars.js';

/** Exact international avoirdupois pound. */
export const KG_PER_LB = 0.45359237;
const SECONDS_PER_MINUTE = 60;

/** Adapter state that is not a SimVar but belongs in every sample. */
export interface SampleContext {
  receivedAtMs: number;
  paused: boolean;
  pauseEx1Flags: number | null;
}

function finite(v: number | undefined): number | null {
  return v !== undefined && Number.isFinite(v) ? v : null;
}

function scaled(v: number | undefined, factor: number): number | null {
  const n = finite(v);
  return n === null ? null : n * factor;
}

function text(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** Radians (any range) → degrees in [0, 360). */
export function radiansToHeadingDeg(rad: number): number {
  const deg = (rad * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/**
 * AMBIENT PRECIP STATE is a mask: 2 = none, 4 = rain, 8 = snow.
 * https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simvars/miscellaneous-variables/
 */
export function precipFromMask(mask: number): PrecipState {
  if (mask & 8) return 'snow';
  if (mask & 4) return 'rain';
  if (mask & 2) return 'none';
  return 'unknown';
}

/** ENGINE TYPE enum values in order (MSFS 2024; see simvars.ts). */
const ENGINE_KINDS: readonly EngineKind[] = ['piston', 'jet', 'none', 'heloTurbine', 'unsupported', 'turboprop', 'electric'];

/** ENGINE TYPE → EngineKind; any value outside the enum is `unknown`. */
export function engineKindFromEnum(value: number): EngineKind {
  return Number.isInteger(value) ? (ENGINE_KINDS[value] ?? 'unknown') : 'unknown';
}

/** ZULU YEAR/MONTH/DAY + ZULU TIME (seconds since midnight) → ms since Unix epoch, or null if invalid. */
export function zuluToEpochMs(raw: RawTelemetry): number | null {
  const year = finite(raw.zuluYear);
  const month = finite(raw.zuluMonth);
  const day = finite(raw.zuluDay);
  const secs = finite(raw.zuluTimeS);
  if (year === null || month === null || day === null || secs === null) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31 || secs < 0 || secs >= 86_400) return null;
  return Date.UTC(Math.trunc(year), Math.trunc(month) - 1, Math.trunc(day)) + Math.round(secs * 1000);
}

/**
 * Pure conversion from one decoded packet (SimConnect units, see SIM_VARS) to a
 * TelemetrySample (project units). Missing or non-finite values become null.
 */
export function mapRawToSample(raw: RawTelemetry, ctx: SampleContext): TelemetrySample {
  const heading = finite(raw.headingTrueRad);
  const onGround = finite(raw.onGround);
  const precip = finite(raw.precipMask);
  const engine = finite(raw.engineType);
  return {
    receivedAtMs: ctx.receivedAtMs,
    latDeg: finite(raw.lat),
    lonDeg: finite(raw.lon),
    altMslFt: finite(raw.altMsl),
    altAglFt: finite(raw.altAgl),
    headingTrueDeg: heading === null ? null : radiansToHeadingDeg(heading),
    groundSpeedKt: finite(raw.groundSpeedKt),
    verticalSpeedFpm: scaled(raw.verticalSpeedFps, SECONDS_PER_MINUTE),
    gForce: finite(raw.gForce),
    onGround: onGround === null ? null : onGround !== 0,
    touchdownNormalVelocityFpm: scaled(raw.touchdownNormalFps, SECONDS_PER_MINUTE),
    simRate: finite(raw.simRate),
    fuelTotalKg: scaled(raw.fuelTotalLb, KG_PER_LB),
    windSpeedKt: finite(raw.windSpeedKt),
    visibilityM: finite(raw.visibilityM),
    precip: precip === null ? null : precipFromMask(precip),
    simZuluMs: zuluToEpochMs(raw),
    engineType: engine === null ? null : engineKindFromEnum(engine),
    title: text(raw.title),
    liveryName: text(raw.liveryName),
    atcModel: text(raw.atcModel),
    paused: ctx.paused,
    pauseEx1Flags: ctx.pauseEx1Flags,
  };
}
