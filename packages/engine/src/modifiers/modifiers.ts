/**
 * Mission modifiers (deep dive §3 "Mission modifiers" [C]; BUILD_PLAN §4
 * "Modifiers", §6 M3 item 1). Pure: numbers from balance.modifiers, the
 * catalogue and job-kind rule from content/modifiers.ts, unlock levels from
 * the unlock ladder, randomness from the seeded RNG.
 *
 * Board assignment (rollJobModifier):
 * - only on job kinds in MODIFIER_JOB_KINDS (standard board jobs; never the
 *   tutorial, special ops, hits, story runs or pickups);
 * - only modifiers unlocked at the board's level (ladder `modifier.*`);
 * - props-only modifiers only on jobs whose required class is a prop class
 *   (≤ balance.modifiers.propsMaxClass);
 * - the night rules only when the destination has a lit runway;
 * - combos only when the distance is in balance.modifiers.comboBandNm and the
 *   route crosses no high terrain (`highTerrain`: set by the board from the M3
 *   terrain lookup, terrain/terrain.ts; false when the route is unmeasured);
 * - at most one per job: the stream draws a spawn roll (< spawnChance) and
 *   then picks uniformly among the eligible modifiers. Both numbers are
 *   always drawn, so the stream never depends on what is eligible.
 * - the off-field drop (rules.offField) is never in this roll: it has its own
 *   stream and rules (offField.ts rollOffFieldDrop), drawn only for a job
 *   this roll left bare, so adding it moved no other draw.
 *
 * Evaluation (updateModifierWatch, modifierResultOf), over every airborne
 * sample of the run (all legs), time-weighted in sim seconds (Δt × SIMULATION
 * RATE, pauses excluded, like the time grade):
 * - rough share = rough time / airborne time; each interval between two
 *   samples belongs to the earlier sample's weather. Passes at or above
 *   roughShareAtLeast (inclusive). A sample is rough when wind ≥ windKtAtLeast,
 *   OR visibility < visibilityBelowM, OR precipitation is rain or snow; a
 *   missing value is simply not rough.
 * - ceiling: a sample strictly above the ceiling starts or continues an
 *   excursion; its length is the sim time between its first and latest
 *   above-ceiling samples. An excursion up to ceilingGraceSec (inclusive)
 *   is forgiven; longer fails for good. A sample at or below the ceiling, or
 *   without a height, ends the excursion.
 * - night: the sun is down (sun.ts) at the first airborne sample with a
 *   position and sim time (takeoff) and at the latest one (landing).
 * - props-only: an airborne sample whose ENGINE TYPE is jet fails it, and so
 *   does a run aircraft whose catalogue class is above propsMaxClass.
 * - a run with a leg the tracker didn't fully watch (slew, joined airborne,
 *   a restart mid-flight) fails as `notTracked`; a run with no airborne time
 *   counted, or a night rule without any sim time, as `noData`.
 * - off-field drop: judged on the landing point (offField.ts
 *   offFieldLandingOf, passed in by the run); stopping on an airport fails it
 *   as `onAirport`, no judgement (the host couldn't check) as `noData`.
 * Combos pass only when every rule passes (all or nothing). XP only.
 *
 * The evaluator counts every sample it is given: the adapter sends 1 Hz in
 * cruise and faster near the ground, and the time weighting makes the result
 * independent of the rate.
 */
import { balance, MODIFIER_JOB_KINDS, modifierById, type Balance, type ModifierDef, type ModifierJobKind } from '@smuggler/content';
import {
  createRng,
  type ActiveRun,
  isModifierId,
  MODIFIER_FAIL_REASONS,
  type EngineKind,
  type JobModifier,
  type ModifierFailReason,
  type ModifierLiveStatus,
  type ModifierResult,
  type ModifierStatusView,
  type ModifierWatch,
  type PrecipState,
  type TelemetrySample,
} from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import type { RunFlightRecord } from '../run/types.js';
import type { OffFieldLanding } from './offField.js';
import { isSunDown } from './sun.js';

/** The balance block the modifiers read. Tests may pass a modified copy. */
export type ModifierConfig = Pick<Balance, 'modifiers'>;

export const DEFAULT_MODIFIER_CONFIG: ModifierConfig = { modifiers: balance.modifiers };

/** The ladder entry that raises the Low Level ceiling (deep dive §1 [C]: L16). */
export const LOW_LEVEL_RAISED_CEILING_UNLOCK_ID = 'feature.lowLevelCeiling2';

// ---- board assignment ----

/** What decides whether a job may carry a modifier. */
export interface ModifierEligibility {
  /** The career level the board is drawn at. */
  level: number;
  jobKind: ModifierJobKind;
  /** The job's required aircraft class. */
  requiredClass: number;
  distanceNm: number;
  /** The destination has a lit runway (airports.db), or the sandbox allows unlit ones for night runs (M8; sandbox nightDestinationOk). */
  destinationLit: boolean;
  /** The route crosses high terrain (M3 terrain lookup; false when the route is unmeasured). */
  highTerrain: boolean;
}

/** True when the modifier is open at the level (unlock ladder). */
export function isModifierUnlocked(def: ModifierDef, level: number): boolean {
  return isUnlocked('modifier', def.unlockId, level);
}

/** True when a job's required class is a prop class. */
export function isPropClass(cls: number, cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG): boolean {
  return cls <= cfg.modifiers.propsMaxClass;
}

/** True when the distance is in the combos' band [minNm, maxNm). */
export function inComboBand(distanceNm: number, cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG): boolean {
  const b = cfg.modifiers.comboBandNm;
  return distanceNm >= b.minNm && distanceNm < b.maxNm;
}

/** The modifiers a job may carry, in catalogue order (see the module rules). */
export function eligibleModifiers(e: ModifierEligibility, catalogue: readonly ModifierDef[], cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG): ModifierDef[] {
  if (!MODIFIER_JOB_KINDS.includes(e.jobKind)) return [];
  return catalogue.filter((def) => {
    // Drawn on its own stream (offField.ts), never here.
    if (def.rules.offField) return false;
    if (!isModifierUnlocked(def, e.level)) return false;
    if (def.propsOnly && !isPropClass(e.requiredClass, cfg)) return false;
    if (def.rules.night && !e.destinationLit) return false;
    if (def.combo && (!inComboBand(e.distanceNm, cfg) || e.highTerrain)) return false;
    return true;
  });
}

/** The AGL ceiling of a modifier's height rule at a level (ft), or null when it has none. */
export function ceilingFtOf(def: ModifierDef, level: number, cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG): number | null {
  const m = cfg.modifiers;
  switch (def.rules.ceiling) {
    case 'lowLevel':
      return isUnlocked('feature', LOW_LEVEL_RAISED_CEILING_UNLOCK_ID, level) ? m.lowLevelRaisedCeilingFt : m.lowLevelCeilingFt;
    case 'combo':
      return m.comboCeilingFt;
    case null:
      return null;
  }
}

/** The modifier as a job carries it, frozen at the board's level. */
export function jobModifierOf(def: ModifierDef, level: number, cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG): JobModifier {
  return { id: def.id, xpBonus: cfg.modifiers.xpBonus[def.id], ceilingFtAgl: ceilingFtOf(def, level, cfg) };
}

/**
 * The modifier a job gets, or null. `seed` is the job's own modifier stream
 * (the board uses hashSeed(boardSeed, 'modifier', slot), apart from the slot
 * stream, so jobs draw exactly as before modifiers existed).
 */
export function rollJobModifier(
  seed: number,
  e: ModifierEligibility,
  catalogue: readonly ModifierDef[],
  cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG,
): JobModifier | null {
  const rng = createRng(seed);
  const spawn = rng.next();
  const pick = rng.next();
  const eligible = eligibleModifiers(e, catalogue, cfg);
  if (eligible.length === 0 || spawn >= cfg.modifiers.spawnChance) return null;
  const def = eligible[Math.min(eligible.length - 1, Math.floor(pick * eligible.length))];
  return def ? jobModifierOf(def, e.level, cfg) : null;
}

// ---- evaluation ----

/** One telemetry sample as the modifier rules read it. */
export interface ModifierSample {
  /** Wall time the sample arrived (ms). */
  atMs: number;
  /** SIMULATION RATE; null reads as 1. */
  simRate: number | null;
  paused: boolean;
  altAglFt: number | null;
  windSpeedKt: number | null;
  visibilityM: number | null;
  precip: PrecipState | null;
  /** Sim UTC (ms since epoch); null when the sim didn't send it. */
  simZuluMs: number | null;
  latDeg: number | null;
  lonDeg: number | null;
  engineType: EngineKind | null;
}

/** The fields of a TelemetrySample the modifier rules read. */
export function modifierSampleOf(t: TelemetrySample): ModifierSample {
  return {
    atMs: t.receivedAtMs,
    simRate: t.simRate,
    paused: t.paused,
    altAglFt: t.altAglFt,
    windSpeedKt: t.windSpeedKt,
    visibilityM: t.visibilityM,
    precip: t.precip,
    simZuluMs: t.simZuluMs,
    latDeg: t.latDeg,
    lonDeg: t.lonDeg,
    engineType: t.engineType ?? null,
  };
}

export const INITIAL_MODIFIER_WATCH: Readonly<ModifierWatch> = Object.freeze({
  airborneSec: 0,
  roughSec: 0,
  aboveSec: 0,
  maxAboveSec: 0,
  above: false,
  lastRough: false,
  lastAtMs: null,
  takeoffNight: null,
  lastNight: null,
  failed: null,
});

/**
 * Sums of sim seconds are kept to the microsecond, so a long run of small
 * intervals (20 Hz near the ground) can't drift across an inclusive edge
 * (60 × 0.05 s must be exactly 3 s, not 3.0000000000000004).
 */
function addSec(a: number, b: number): number {
  return Math.round((a + b) * 1e6) / 1e6;
}

function finite(v: number | null): v is number {
  return v !== null && Number.isFinite(v);
}

/** True when a sample is in rough weather (see the module rules). */
export function isRoughSample(s: Pick<ModifierSample, 'windSpeedKt' | 'visibilityM' | 'precip'>, cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG): boolean {
  const r = cfg.modifiers.rough;
  if (finite(s.windSpeedKt) && s.windSpeedKt >= r.windKtAtLeast) return true;
  if (finite(s.visibilityM) && s.visibilityM < r.visibilityBelowM) return true;
  return s.precip === 'rain' || s.precip === 'snow';
}

function defOf(mod: JobModifier): ModifierDef {
  const def = modifierById(mod.id);
  // JobModifier ids are validated on every path in (board draw, parseJobModifier).
  if (!def) throw new Error(`unknown modifier ${mod.id}`);
  return def;
}

/**
 * Advances the watch by one sample. `airborne`: the run is airborne (the run
 * engine's status). On the ground the totals stay and continuity breaks, so
 * the next takeoff starts a fresh interval.
 */
export function updateModifierWatch(
  watch: ModifierWatch,
  mod: JobModifier,
  sample: ModifierSample,
  airborne: boolean,
  cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG,
): ModifierWatch {
  if (!airborne) {
    return watch.lastAtMs === null && !watch.above ? watch : { ...watch, above: false, aboveSec: 0, lastAtMs: null };
  }
  const def = defOf(mod);
  const m = cfg.modifiers;
  let dtSec = 0;
  if (watch.lastAtMs !== null && !sample.paused) {
    const rate = sample.simRate !== null && sample.simRate > 0 ? sample.simRate : 1;
    dtSec = (Math.max(0, sample.atMs - watch.lastAtMs) / 1000) * rate;
  }
  let failed = watch.failed;
  const fail = (reason: ModifierFailReason): void => {
    failed ??= reason;
  };

  if (def.propsOnly && sample.engineType === 'jet') fail('jet');

  let above = false;
  let aboveSec = 0;
  if (mod.ceilingFtAgl !== null && finite(sample.altAglFt) && sample.altAglFt > mod.ceilingFtAgl) {
    above = true;
    aboveSec = watch.above ? addSec(watch.aboveSec, dtSec) : 0;
    if (aboveSec > m.ceilingGraceSec) fail('aboveCeiling');
  }

  let { takeoffNight, lastNight } = watch;
  if (def.rules.night && finite(sample.latDeg) && finite(sample.lonDeg) && finite(sample.simZuluMs)) {
    const night = isSunDown(sample.latDeg, sample.lonDeg, sample.simZuluMs, m.sunDownBelowDeg);
    takeoffNight ??= night;
    lastNight = night;
    if (!takeoffNight) fail('daylightTakeoff');
  }

  return {
    airborneSec: addSec(watch.airborneSec, dtSec),
    roughSec: watch.lastRough ? addSec(watch.roughSec, dtSec) : watch.roughSec,
    aboveSec,
    maxAboveSec: Math.max(watch.maxAboveSec, aboveSec),
    above,
    lastRough: isRoughSample(sample, cfg),
    lastAtMs: sample.atMs,
    takeoffNight,
    lastNight,
    failed,
  };
}

/** Rough time / airborne time (0–1), or null without airborne time. */
export function roughShareOf(watch: ModifierWatch): number | null {
  return watch.airborneSec > 0 ? watch.roughSec / watch.airborneSec : null;
}

/** The live view of a modifier: failed for good, at risk (can still recover), or on track. */
export function modifierLiveStatus(
  watch: ModifierWatch,
  mod: JobModifier,
  cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG,
): { status: ModifierLiveStatus; roughShare: number | null } {
  const def = defOf(mod);
  const roughShare = def.rules.rough ? roughShareOf(watch) : null;
  if (watch.failed) return { status: 'failed', roughShare };
  const atRisk =
    watch.above || (roughShare !== null && roughShare < cfg.modifiers.roughShareAtLeast) || (def.rules.night && watch.lastNight === false);
  return { status: atRisk ? 'atRisk' : 'onTrack', roughShare };
}

/**
 * The live view of the active run's modifier (the run banner and the EFB
 * tablet; M3 task 1b): the status, the running rough share against its target
 * (rough rules), the current excursion against the grace while above the
 * ceiling (height rules). Null without an active run carrying a modifier
 * (never on the tutorial, whose job has none). A missing watch (a malformed
 * save) reads as failed, notTracked, as modifierResultOf judges it.
 */
export function modifierStatusOf(active: ActiveRun | null, cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG): ModifierStatusView | null {
  const mod = active?.job.modifier;
  if (!active || !mod) return null;
  const def = defOf(mod);
  const m = cfg.modifiers;
  const watch = active.modifierWatch ?? { ...INITIAL_MODIFIER_WATCH, failed: 'notTracked' as const };
  const live = modifierLiveStatus(watch, mod, cfg);
  const height = mod.ceilingFtAgl !== null;
  return {
    modifierId: mod.id,
    status: live.status,
    reason: watch.failed,
    roughShare: live.roughShare,
    roughShareTarget: def.rules.rough ? m.roughShareAtLeast : null,
    ceilingFtAgl: mod.ceilingFtAgl,
    aboveSec: height && watch.above ? watch.aboveSec : null,
    graceSec: height ? m.ceilingGraceSec : null,
  };
}

/**
 * What the run's modifier came to (see the module rules), judged when the run
 * completes. `watch` undefined (a malformed save) fails as notTracked;
 * `aircraftClass` is the run aircraft's catalogue class, null when unknown.
 * `landing`: an off-field drop's landing judgement (offField.ts); null or
 * absent when the host couldn't check it. The first failing rule names the
 * reason.
 */
export function modifierResultOf(
  mod: JobModifier,
  watch: ModifierWatch | undefined,
  legs: readonly RunFlightRecord[],
  aircraftClass: number | null,
  cfg: ModifierConfig = DEFAULT_MODIFIER_CONFIG,
  landing: OffFieldLanding | null = null,
): ModifierResult {
  const def = defOf(mod);
  const roughShare = watch && def.rules.rough ? roughShareOf(watch) : null;
  const result = (reason: ModifierFailReason | null): ModifierResult => ({ id: mod.id, passed: reason === null, reason, roughShare });
  if (!watch) return result('notTracked');
  if (watch.failed) return result(watch.failed);
  if (def.propsOnly && aircraftClass !== null && !isPropClass(aircraftClass, cfg)) return result('jet');
  if (legs.some((l) => l.notTracked)) return result('notTracked');
  if (!(watch.airborneSec > 0)) return result('noData');
  if (def.rules.rough && (roughShare === null || roughShare < cfg.modifiers.roughShareAtLeast)) return result('roughShare');
  if (def.rules.night) {
    if (watch.takeoffNight === null || watch.lastNight === null) return result('noData');
    if (!watch.takeoffNight) return result('daylightTakeoff');
    if (!watch.lastNight) return result('daylightLanding');
  }
  if (def.rules.offField) {
    if (!landing) return result('noData');
    if (landing.onAirportCode !== null) return { ...result('onAirport'), landedOn: landing.onAirportCode };
  }
  return result(null);
}

// ---- loaded JSON ----

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNonNegative(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}
function isBoolOrNull(v: unknown): v is boolean | null {
  return v === null || typeof v === 'boolean';
}

/** A JobModifier from loaded JSON (a saved run's job), or null when malformed or of an unknown id. */
export function parseJobModifier(v: unknown): JobModifier | null {
  if (!isRec(v)) return null;
  const { id, xpBonus, ceilingFtAgl } = v;
  if (!isModifierId(id) || !isNonNegative(xpBonus)) return null;
  if (ceilingFtAgl !== null && !isNonNegative(ceilingFtAgl)) return null;
  return { id, xpBonus, ceilingFtAgl };
}

/** A ModifierWatch from loaded JSON, or null when malformed. */
export function parseModifierWatch(v: unknown): ModifierWatch | null {
  if (!isRec(v)) return null;
  const { airborneSec, roughSec, aboveSec, maxAboveSec, above, lastRough, lastAtMs, takeoffNight, lastNight, failed } = v;
  if (!isNonNegative(airborneSec) || !isNonNegative(roughSec) || !isNonNegative(aboveSec) || !isNonNegative(maxAboveSec)) return null;
  if (typeof above !== 'boolean' || typeof lastRough !== 'boolean') return null;
  if (lastAtMs !== null && !(typeof lastAtMs === 'number' && Number.isFinite(lastAtMs))) return null;
  if (!isBoolOrNull(takeoffNight) || !isBoolOrNull(lastNight)) return null;
  if (failed !== null && !(typeof failed === 'string' && (MODIFIER_FAIL_REASONS as readonly string[]).includes(failed))) return null;
  return {
    airborneSec,
    roughSec,
    aboveSec,
    maxAboveSec,
    above,
    lastRough,
    lastAtMs,
    takeoffNight,
    lastNight,
    failed: failed as ModifierFailReason | null,
  };
}
