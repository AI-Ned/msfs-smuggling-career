import { balance, MODIFIERS } from '@smuggler/content';
import { destinationPoint, EARTH_MEAN_RADIUS_M, hashSeed, M_PER_NM, type BoardAirport, type BoardJob, type LatLon } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  arrivalRadiusNmOf,
  crashFailsJob,
  crashPenaltyRadiusNmOf,
  DEFAULT_BOARD_CONFIG,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_OFF_FIELD_CONFIG,
  eligibleModifiers,
  generateBoard,
  initialRunState,
  isLandableSite,
  isOnField,
  jobModifierOf,
  missionDetailsOf,
  noteModifierSample,
  offFieldAllowed,
  offFieldGroundOk,
  offFieldLandingOf,
  offFieldSitesOf,
  parseActiveRun,
  parseBoardJob,
  rollOffFieldDrop,
  type DestinationCandidate,
  type GroundSampler,
  type LandingSiteField,
  type ModifierSample,
  type OffFieldEligibility,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Off-field drops (user-approved 2026-12-02; balance.offField, engine modifiers/offField.ts).

const o = balance.offField;
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const M_PER_FT = 0.3048;

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', latDeg: 55 / NM_PER_DEG, lonDeg: 0 };
const ELIG: OffFieldEligibility = { level: 30, jobKind: 'standard', requiredClass: 1 };
const OFF_FIELD = jobModifierOf(MODIFIERS.find((m) => m.id === 'offField')!, 30);

/** Every point answers with the same elevation. */
const flat =
  (m: number): GroundSampler =>
  (points) =>
    points.map(() => m);
/** The first `land` sites (five points each, in offFieldSitesOf order) are flat land at 100 m; the rest is sea (−10 m). */
const sitesOfLand =
  (land: number): GroundSampler =>
  (points) =>
    points.map((_, i) => (i < land * 5 ? 100 : -10));

describe('eligibility: kind, level and class [D]', () => {
  it('a standard job of a listed class at or above the unlock (L9 [D])', () => {
    expect(offFieldAllowed(ELIG)).toBe(true);
    expect(offFieldAllowed({ ...ELIG, level: 9 })).toBe(true);
    expect(offFieldAllowed({ ...ELIG, level: 8 })).toBe(false);
  });

  it('only the classes in balance.offField.classes (Light Singles [D])', () => {
    expect(o.classes).toEqual([1]);
    for (const cls of [2, 3, 4, 5, 6]) expect(offFieldAllowed({ ...ELIG, requiredClass: cls }), String(cls)).toBe(false);
  });

  it.each(['tutorial', 'specialOp', 'hit', 'story', 'pickup'] as const)('never on a %s job', (jobKind) => {
    expect(offFieldAllowed({ ...ELIG, jobKind })).toBe(false);
  });

  it('never drawn by the usual modifier roll (its own stream)', () => {
    const e = { level: 30, jobKind: 'standard' as const, requiredClass: 1, distanceNm: 300, destinationLit: true, highTerrain: false };
    expect(eligibleModifiers(e, MODIFIERS).map((d) => d.id)).not.toContain('offField');
  });
});

describe('the ground: terrain and water [D]', () => {
  it('sites: every ring × every bearing step, each with four neighbours patchNm away', () => {
    const sites = offFieldSitesOf(DEST);
    expect(sites).toHaveLength(o.ground.ringsNm.length * (360 / o.ground.bearingStepDeg));
    for (const s of sites) expect(s).toHaveLength(5);
  });

  it('a site is flat land when all five are above sea level and the relief is at most maxReliefM (inclusive)', () => {
    expect(isLandableSite([100, 100 + o.ground.maxReliefM, 120, 100, 110])).toBe(true);
    expect(isLandableSite([100, 100 + o.ground.maxReliefM + 0.01, 120, 100, 110])).toBe(false);
    // Water: at or below sea level (ETOPO's open water).
    expect(isLandableSite([5, 5, 5, 5, 0])).toBe(false);
    expect(isLandableSite([5, 5, 5, 5, 0.5])).toBe(true);
    expect(isLandableSite([-20, -20, -20, -20, -20])).toBe(false);
    expect(isLandableSite([])).toBe(false);
  });

  it('flat land qualifies; open water and rough ground do not', () => {
    expect(offFieldGroundOk(flat(150), DEST)).toBe(true);
    expect(offFieldGroundOk(flat(0), DEST)).toBe(false);
    expect(offFieldGroundOk(flat(-30), DEST)).toBe(false);
    // Hills: a few hundred metres between points a mile apart.
    const hills: GroundSampler = (points) => points.map((p) => 800 + 400 * Math.sin(p.latDeg * 400) * Math.cos(p.lonDeg * 400));
    expect(offFieldGroundOk(hills, DEST)).toBe(false);
  });

  it('needs at least minSites flat land sites', () => {
    expect(offFieldGroundOk(sitesOfLand(o.ground.minSites), DEST)).toBe(true);
    expect(offFieldGroundOk(sitesOfLand(o.ground.minSites - 1), DEST)).toBe(false);
  });

  it('never without the tiles: no sampler, no answer, a missing point, or a short answer', () => {
    expect(offFieldGroundOk(undefined, DEST)).toBe(false);
    expect(offFieldGroundOk(() => null, DEST)).toBe(false);
    expect(offFieldGroundOk((points) => points.map((_, i) => (i === 7 ? null : 100)), DEST)).toBe(false);
    expect(offFieldGroundOk((points) => points.slice(1).map(() => 100), DEST)).toBe(false);
  });
});

describe('rollOffFieldDrop (the board offer)', () => {
  it('deterministic; about spawnChance of eligible jobs on good ground; the modifier carries the [D] bonus', () => {
    let offered = 0;
    for (let i = 0; i < 4000; i++) {
      const seed = hashSeed('career', 'offField', i);
      const a = rollOffFieldDrop(seed, ELIG, DEST, flat(100));
      expect(rollOffFieldDrop(seed, ELIG, DEST, flat(100))).toEqual(a);
      if (a) {
        offered += 1;
        expect(a).toEqual({ id: 'offField', xpBonus: balance.modifiers.xpBonus.offField, ceilingFtAgl: null });
      }
    }
    expect(offered / 4000).toBeGreaterThan(o.spawnChance - 0.03);
    expect(offered / 4000).toBeLessThan(o.spawnChance + 0.03);
  });

  it('never on bad ground, without the tiles, or for an ineligible job', () => {
    for (let i = 0; i < 400; i++) {
      const seed = hashSeed('career', 'offField', i);
      expect(rollOffFieldDrop(seed, ELIG, DEST, flat(-5))).toBeNull();
      expect(rollOffFieldDrop(seed, ELIG, DEST, undefined)).toBeNull();
      expect(rollOffFieldDrop(seed, { ...ELIG, requiredClass: 2 }, DEST, flat(100))).toBeNull();
    }
  });

  it('reads the ground only for a job that won the spawn roll', () => {
    let calls = 0;
    const counting: GroundSampler = (points) => {
      calls += 1;
      return points.map(() => 100);
    };
    const always = { ...DEFAULT_OFF_FIELD_CONFIG, offField: { ...o, spawnChance: 1 } };
    const never = { ...DEFAULT_OFF_FIELD_CONFIG, offField: { ...o, spawnChance: 0 } };
    expect(rollOffFieldDrop(1, ELIG, DEST, counting, never)).toBeNull();
    expect(calls).toBe(0);
    expect(rollOffFieldDrop(1, ELIG, DEST, counting, always)?.id).toBe('offField');
    expect(calls).toBe(1);
  });
});

// ---- the landing ----

/** A 0.8 nm east–west runway through DEST, 100 ft wide. */
const LE = destinationPoint(DEST, 270, 0.4);
const HE = destinationPoint(DEST, 90, 0.4);
const FIELD: LandingSiteField = { code: 'ZDST', latDeg: DEST.latDeg, lonDeg: DEST.lonDeg, runways: [{ le: LE, he: HE, widthFt: 100, lengthFt: 4860 }] };
const nm = (m: number) => m / M_PER_NM;
const reachM = (100 * M_PER_FT) / 2 + o.onAirport.marginM;

describe('on an airport: within reach of a runway [D]', () => {
  it('on the runway and beside it within half its width plus marginM (inclusive); beyond it is off-field', () => {
    expect(isOnField(DEST, FIELD)).toBe(true);
    expect(isOnField(LE, FIELD)).toBe(true);
    expect(isOnField(destinationPoint(DEST, 0, nm(reachM - 0.5)), FIELD)).toBe(true);
    expect(isOnField(destinationPoint(DEST, 180, nm(reachM - 0.5)), FIELD)).toBe(true);
    expect(isOnField(destinationPoint(DEST, 0, nm(reachM + 0.5)), FIELD)).toBe(false);
  });

  it('past a runway end: measured from the end', () => {
    expect(isOnField(destinationPoint(HE, 90, nm(reachM - 0.5)), FIELD)).toBe(true);
    expect(isOnField(destinationPoint(HE, 90, nm(reachM + 0.5)), FIELD)).toBe(false);
  });

  it('no width in airports.db: defaultWidthM', () => {
    const f: LandingSiteField = { ...FIELD, runways: [{ le: LE, he: HE, widthFt: null, lengthFt: 4860 }] };
    const reach = o.onAirport.defaultWidthM / 2 + o.onAirport.marginM;
    expect(isOnField(destinationPoint(DEST, 0, nm(reach - 0.5)), f)).toBe(true);
    expect(isOnField(destinationPoint(DEST, 0, nm(reach + 0.5)), f)).toBe(false);
  });

  it('no runway ends in airports.db: within half the length plus fallbackMarginM of the reference point', () => {
    const f: LandingSiteField = { ...FIELD, runways: [{ le: null, he: null, widthFt: 100, lengthFt: 3000 }] };
    const reach = (3000 * M_PER_FT) / 2 + o.onAirport.fallbackMarginM;
    expect(isOnField(destinationPoint(DEST, 45, nm(reach - 1)), f)).toBe(true);
    expect(isOnField(destinationPoint(DEST, 45, nm(reach + 1)), f)).toBe(false);
    // One end only counts as none.
    const oneEnd: LandingSiteField = { ...FIELD, runways: [{ le: LE, he: null, widthFt: 100, lengthFt: 3000 }] };
    expect(isOnField(destinationPoint(DEST, 45, nm(reach - 1)), oneEnd)).toBe(true);
  });

  it('a field without runways: fallbackMarginM round its reference point', () => {
    const f: LandingSiteField = { ...FIELD, runways: [] };
    expect(isOnField(destinationPoint(DEST, 10, nm(o.onAirport.fallbackMarginM - 1)), f)).toBe(true);
    expect(isOnField(destinationPoint(DEST, 10, nm(o.onAirport.fallbackMarginM + 1)), f)).toBe(false);
  });

  it('a runway across the antimeridian measures the short way round', () => {
    const at: LatLon = { latDeg: 10, lonDeg: 180 };
    const f: LandingSiteField = {
      code: 'ZANT',
      latDeg: 10,
      lonDeg: 180,
      runways: [{ le: destinationPoint(at, 270, 0.4), he: destinationPoint(at, 90, 0.4), widthFt: 100, lengthFt: 4860 }],
    };
    expect(isOnField({ latDeg: 10, lonDeg: -179.999 }, f)).toBe(true);
    expect(isOnField({ latDeg: 10.01, lonDeg: 179.999 }, f)).toBe(false);
  });

  it('offFieldLandingOf names the first field the stop is on; none is off-field', () => {
    const other: LandingSiteField = { code: 'ZOTH', latDeg: DEST.latDeg + 0.02, lonDeg: 0, runways: [] };
    expect(offFieldLandingOf(DEST, [other, FIELD])).toEqual({ onAirportCode: 'ZDST' });
    expect(offFieldLandingOf(destinationPoint(DEST, 0, 3), [other, FIELD])).toEqual({ onAirportCode: null });
    expect(offFieldLandingOf(DEST, [])).toEqual({ onAirportCode: null });
  });
});

// ---- the run ----

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 55,
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

const flight: RunFlightRecord = { takeoffAtMs: 1_000, simAirborneSec: 1_800, fuelAtTakeoffKg: 100, fuelAtLandingKg: 90, touchdown: { vsFpm: 45 }, crash: null, notTracked: false };

function sample(tSec: number): ModifierSample {
  return {
    atMs: 10_000 + tSec * 1000,
    simRate: 1,
    paused: false,
    altAglFt: 1000,
    windSpeedKt: 5,
    visibilityM: 30_000,
    precip: 'none',
    simZuluMs: Date.UTC(2027, 0, 1, 18, 0, tSec),
    latDeg: 0.5,
    lonDeg: 0,
    engineType: 'piston',
  };
}

/** Accepted, airborne, and tracked for ten seconds. */
function airborne(j: BoardJob) {
  const r = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 1 });
  if (!r.ok) throw new Error(r.reason);
  let s = applyFlightEvent(r.state, { type: 'TakeoffDetected', atMs: 5_000, latDeg: 0, lonDeg: 0 }).state;
  for (let t = 0; t <= 10; t++) s = noteModifierSample(s, sample(t));
  return s;
}

const stoppedAt = (p: LatLon, fields?: readonly LandingSiteField[]): RunFlightEvent => ({
  type: 'Stopped',
  atMs: 50_000,
  latDeg: p.latDeg,
  lonDeg: p.lonDeg,
  flight,
  ...(fields ? { fields } : {}),
});

describe('the run: completion within 5 nm [C, user] and the landing judgement', () => {
  const dropJob = job({ modifier: OFF_FIELD });

  it('the arrival radius: the drop ring for an off-field job, 3 nm [C] for any other', () => {
    expect(arrivalRadiusNmOf(dropJob)).toBe(5);
    expect(arrivalRadiusNmOf(job())).toBe(balance.arrival.radiusNm);
  });

  it('4.9 nm out, off any airport: the job completes and the bonus is paid (XP only)', () => {
    const out = applyFlightEvent(airborne(dropJob), stoppedAt(destinationPoint(DEST, 30, 4.9), [FIELD]));
    expect(out.debrief).not.toBeNull();
    expect(out.state.active).toBeNull();
    expect(out.debrief!.rows.at(-1)).toMatchObject({ kind: 'modifier', modifierId: 'offField', passed: true, reason: null, bonus: balance.modifiers.xpBonus.offField });
    expect(out.debrief!.rows.at(-1)).not.toHaveProperty('landedOn');
    const plain = applyFlightEvent(airborne(job()), stoppedAt(DEST));
    expect(out.debrief!.cashUsd).toBe(plain.debrief!.cashUsd);
  });

  it('5.1 nm out: not there yet (a fuel stop; the job stays on)', () => {
    const out = applyFlightEvent(airborne(dropJob), stoppedAt(destinationPoint(DEST, 30, 5.1), [FIELD]));
    expect(out.debrief).toBeNull();
    expect(out.state.active?.stopsEnRoute).toBe(1);
  });

  it('a job without the drop is still a fuel stop at 4.9 nm (3 nm arrival)', () => {
    const out = applyFlightEvent(airborne(job()), stoppedAt(destinationPoint(DEST, 30, 4.9)));
    expect(out.debrief).toBeNull();
  });

  it('stopped on the runway: the job completes, the modifier misses as onAirport and names the field', () => {
    const out = applyFlightEvent(airborne(dropJob), stoppedAt(DEST, [FIELD]));
    expect(out.debrief!.rows.at(-1)).toEqual({
      kind: 'modifier',
      modifierId: 'offField',
      passed: false,
      reason: 'onAirport',
      xpBonus: balance.modifiers.xpBonus.offField,
      roughShare: null,
      landedOn: 'ZDST',
      bonus: 0,
      xp: 0,
    });
    const passed = applyFlightEvent(airborne(dropJob), stoppedAt(destinationPoint(DEST, 30, 4.9), [FIELD]));
    expect(out.debrief!.cashUsd).toBe(passed.debrief!.cashUsd);
  });

  it('stopped beside the runway, inside the margin: on the airport; just outside: off-field', () => {
    const near = applyFlightEvent(airborne(dropJob), stoppedAt(destinationPoint(DEST, 0, nm(reachM - 0.5)), [FIELD]));
    expect(near.debrief!.rows.at(-1)).toMatchObject({ passed: false, reason: 'onAirport' });
    const clear = applyFlightEvent(airborne(dropJob), stoppedAt(destinationPoint(DEST, 0, nm(reachM + 0.5)), [FIELD]));
    expect(clear.debrief!.rows.at(-1)).toMatchObject({ passed: true });
  });

  it('another airport inside the ring counts too', () => {
    const nearby: LandingSiteField = { code: 'ZFRM', latDeg: DEST.latDeg + 0.03, lonDeg: 0.01, runways: [{ le: null, he: null, widthFt: null, lengthFt: 1500 }] };
    const out = applyFlightEvent(airborne(dropJob), stoppedAt({ latDeg: nearby.latDeg, lonDeg: nearby.lonDeg }, [FIELD, nearby]));
    expect(out.debrief!.rows.at(-1)).toMatchObject({ passed: false, reason: 'onAirport', landedOn: 'ZFRM' });
  });

  it('the host could not check (no fields): the job completes, the modifier misses as noData', () => {
    const out = applyFlightEvent(airborne(dropJob), stoppedAt(destinationPoint(DEST, 30, 4)));
    expect(out.debrief!.rows.at(-1)).toMatchObject({ passed: false, reason: 'noData' });
  });

  it('Mission Details: the arrival line carries the ring and the drop rule follows the modifier line', () => {
    const r = acceptJob(initialRunState(), dropJob, { aircraft: ORIGIN, nowMs: 1 });
    if (!r.ok) throw new Error(r.reason);
    const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
    const d = missionDetailsOf(r.state.active!, [], DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    expect(d.requirements.find((x) => x.kind === 'arrival')).toMatchObject({ radiusNm: 5 });
    const kinds = d.requirements.map((x) => x.kind);
    expect(kinds.slice(kinds.indexOf('modifier'))).toEqual(['modifier', 'offFieldDrop']);
    expect(d.requirements.at(-1)).toEqual({ kind: 'offFieldDrop', radiusNm: 5 });
    // A config built before off-field drops (no offField block) reads balance's.
    const { offField: _omit, ...older } = DEFAULT_MISSION_DETAILS_CONFIG;
    expect(missionDetailsOf(r.state.active!, [], older, ctx).requirements.at(-1)).toEqual({ kind: 'offFieldDrop', radiusNm: 5 });
    const plain = acceptJob(initialRunState(), job(), { aircraft: ORIGIN, nowMs: 1 });
    if (!plain.ok) throw new Error(plain.reason);
    expect(missionDetailsOf(plain.state.active!, [], DEFAULT_MISSION_DETAILS_CONFIG, ctx).requirements.find((x) => x.kind === 'arrival')).toMatchObject({ radiusNm: 3 });
  });

  it('a saved board job keeps its off-field drop', () => {
    expect(parseBoardJob(JSON.parse(JSON.stringify(dropJob)))).toEqual(dropJob);
  });
});

describe('the final landing counts, not only the stop (review 2026-12-02: "don\'t land at the airport")', () => {
  const dropJob = job({ modifier: OFF_FIELD });
  const touchdown = (p: LatLon, atMs = 40_000): RunFlightEvent => ({ type: 'TouchdownDetected', atMs, latDeg: p.latDeg, lonDeg: p.lonDeg });
  const fly = (events: RunFlightEvent[], j: BoardJob = dropJob) => {
    let last = applyFlightEvent(airborne(j), events[0]!);
    for (const e of events.slice(1)) last = applyFlightEvent(last.state, e);
    return last;
  };
  /** The apron: 300 m north of the runway's centreline, well beyond its reach. */
  const APRON = destinationPoint(DEST, 0, nm(300));
  const STRIP: LatLon = { latDeg: DEST.latDeg + 0.03, lonDeg: 0.01 };
  const NEARBY: LandingSiteField = {
    code: 'ZFRM',
    latDeg: STRIP.latDeg,
    lonDeg: STRIP.lonDeg,
    runways: [{ le: destinationPoint(STRIP, 270, 0.2), he: destinationPoint(STRIP, 90, 0.2), widthFt: 60, lengthFt: 2400 }],
  };

  it('the apron itself is off the runway (the stop alone would pass)', () => {
    expect(isOnField(APRON, FIELD)).toBe(false);
    expect(offFieldLandingOf(APRON, [FIELD])).toEqual({ onAirportCode: null });
  });

  it('touchdown on the runway, a fast taxi (above the 5 kt stop speed) 300 m to the apron, then the stop: onAirport', () => {
    // The tracker reports the stop only once below the stop speed, so the taxi shows as the stop point being elsewhere.
    const out = fly([touchdown(DEST), stoppedAt(APRON, [FIELD])]);
    expect(out.debrief).not.toBeNull();
    expect(out.debrief!.rows.at(-1)).toMatchObject({ kind: 'modifier', modifierId: 'offField', passed: false, reason: 'onAirport', landedOn: 'ZDST', bonus: 0 });
  });

  it('an off-field touchdown and stop: passed', () => {
    const field = destinationPoint(DEST, 30, 4);
    const out = fly([touchdown(field), stoppedAt(destinationPoint(field, 30, nm(150)), [FIELD])]);
    expect(out.debrief!.rows.at(-1)).toMatchObject({ passed: true, reason: null, bonus: balance.modifiers.xpBonus.offField });
  });

  it("a touchdown on another airport's runway inside the ring: onAirport, naming that field", () => {
    const stop = destinationPoint(STRIP, 180, nm(300));
    expect(offFieldLandingOf(stop, [FIELD, NEARBY])).toEqual({ onAirportCode: null });
    const out = fly([touchdown(STRIP), stoppedAt(stop, [FIELD, NEARBY])]);
    expect(out.debrief!.rows.at(-1)).toMatchObject({ passed: false, reason: 'onAirport', landedOn: 'ZFRM' });
  });

  it('a go-around over the runway (after touching it), then an off-field landing: passed', () => {
    const field = destinationPoint(DEST, 200, 3);
    const out = fly([touchdown(DEST, 30_000), { type: 'GoAround', atMs: 31_000, latDeg: DEST.latDeg, lonDeg: DEST.lonDeg }, touchdown(field), stoppedAt(field, [FIELD])]);
    expect(out.debrief!.rows.at(-1)).toMatchObject({ passed: true });
  });

  it('a touch-and-go on the runway (a new takeoff), then an off-field landing: passed', () => {
    const field = destinationPoint(DEST, 200, 3);
    const out = fly([touchdown(DEST, 30_000), { type: 'TakeoffDetected', atMs: 32_000, latDeg: DEST.latDeg, lonDeg: DEST.lonDeg }, touchdown(field), stoppedAt(field, [FIELD])]);
    expect(out.debrief!.rows.at(-1)).toMatchObject({ passed: true });
  });

  it("a fuel stop on another airport's runway beyond the ring, a takeoff, then an off-field landing inside the ring: passed", () => {
    // The fuel stop's field, 5.5 nm out (outside the 5 nm ring), with its runway under the touchdown.
    const fuelAt = destinationPoint(DEST, 300, 5.5);
    const fuelField: LandingSiteField = {
      code: 'ZFUL',
      latDeg: fuelAt.latDeg,
      lonDeg: fuelAt.lonDeg,
      runways: [{ le: destinationPoint(fuelAt, 270, 0.3), he: destinationPoint(fuelAt, 90, 0.3), widthFt: 75, lengthFt: 3600 }],
    };
    const fuelStop = applyFlightEvent(applyFlightEvent(airborne(dropJob), touchdown(fuelAt, 30_000)).state, stoppedAt(fuelAt, [fuelField]));
    expect(fuelStop.debrief).toBeNull();
    expect(fuelStop.state.active?.stopsEnRoute).toBe(1);
    const field = destinationPoint(DEST, 120, 3);
    let s = applyFlightEvent(fuelStop.state, { type: 'TakeoffDetected', atMs: 35_000, latDeg: fuelAt.latDeg, lonDeg: fuelAt.lonDeg }).state;
    expect(s.active).not.toHaveProperty('offFieldTouchdown');
    s = applyFlightEvent(s, touchdown(field, 45_000)).state;
    // Both airports passed in (as a host might find them): neither the earlier touchdown nor the field counts.
    const out = applyFlightEvent(s, stoppedAt(field, [FIELD, fuelField]));
    expect(out.debrief).not.toBeNull();
    expect(out.debrief!.rows.at(-1)).toMatchObject({ kind: 'modifier', modifierId: 'offField', passed: true, reason: null });
  });

  it('the touchdown is kept until the next takeoff, go-around or rejected takeoff, and only on an off-field drop', () => {
    const landed = applyFlightEvent(airborne(dropJob), touchdown(DEST)).state;
    expect(landed.active?.offFieldTouchdown).toEqual({ latDeg: DEST.latDeg, lonDeg: DEST.lonDeg });
    const around = applyFlightEvent(landed, { type: 'GoAround', atMs: 41_000, latDeg: DEST.latDeg, lonDeg: DEST.lonDeg }).state;
    expect(around.active).not.toHaveProperty('offFieldTouchdown');
    const rejected = applyFlightEvent(landed, { type: 'RejectedTakeoff', atMs: 41_000, latDeg: DEST.latDeg, lonDeg: DEST.lonDeg, flight }).state;
    expect(rejected.active).not.toHaveProperty('offFieldTouchdown');
    const plain = applyFlightEvent(airborne(job()), touchdown(DEST)).state;
    expect(plain.active).not.toHaveProperty('offFieldTouchdown');
  });

  it('saved and restored with the run; a malformed or absent value reads as absent (the stop alone)', () => {
    const landed = applyFlightEvent(airborne(dropJob), touchdown(DEST)).state.active!;
    const saved = JSON.parse(JSON.stringify(landed)) as Record<string, unknown>;
    expect(parseActiveRun(saved)?.offFieldTouchdown).toEqual({ latDeg: DEST.latDeg, lonDeg: DEST.lonDeg });
    for (const bad of [null, 'here', { latDeg: 'x', lonDeg: 0 }, { latDeg: 91, lonDeg: 0 }, { latDeg: 0 }]) {
      const run = parseActiveRun({ ...saved, offFieldTouchdown: bad });
      expect(run, JSON.stringify(bad)).not.toBeNull();
      expect(run).not.toHaveProperty('offFieldTouchdown');
    }
    const { offFieldTouchdown: _omit, ...older } = saved;
    expect(parseActiveRun(older)).not.toHaveProperty('offFieldTouchdown');
    // Never on any other job.
    const plain = JSON.parse(JSON.stringify(applyFlightEvent(airborne(job()), touchdown(DEST)).state.active)) as Record<string, unknown>;
    expect(parseActiveRun({ ...plain, offFieldTouchdown: { latDeg: 1, lonDeg: 1 } })).not.toHaveProperty('offFieldTouchdown');
  });

  it('offFieldLandingOf: the touchdown first, then the stop; no touchdown: the stop alone', () => {
    const off = destinationPoint(DEST, 30, 4);
    expect(offFieldLandingOf(off, [FIELD], DEFAULT_OFF_FIELD_CONFIG, DEST)).toEqual({ onAirportCode: 'ZDST' });
    expect(offFieldLandingOf(DEST, [FIELD], DEFAULT_OFF_FIELD_CONFIG, off)).toEqual({ onAirportCode: 'ZDST' });
    expect(offFieldLandingOf(off, [FIELD], DEFAULT_OFF_FIELD_CONFIG, off)).toEqual({ onAirportCode: null });
    expect(offFieldLandingOf(off, [FIELD], DEFAULT_OFF_FIELD_CONFIG, null)).toEqual({ onAirportCode: null });
  });
});

describe('the Normal-mode crash penalty radius of an off-field drop [D]: its ring', () => {
  const dropJob = job({ modifier: OFF_FIELD });
  const at4 = destinationPoint(DEST, 30, 4);
  const crashAt = (p: LatLon): RunFlightEvent => ({ type: 'CrashDetected', kind: 'hardLanding', atMs: 40_000, latDeg: p.latDeg, lonDeg: p.lonDeg });

  it('the penalty radius: the ring (5 nm) for a drop, 3 nm [C] for any other job', () => {
    expect(crashPenaltyRadiusNmOf(dropJob)).toBe(arrivalRadiusNmOf(dropJob));
    expect(crashPenaltyRadiusNmOf(dropJob)).toBe(5);
    expect(crashPenaltyRadiusNmOf(job())).toBe(balance.crash.normalPenaltyRadiusNm);
    // A config built before off-field drops (no offField block) reads balance's.
    expect(crashPenaltyRadiusNmOf(dropJob, { crash: balance.crash })).toBe(5);
  });

  it('a crash 4 nm out in Normal mode fails a drop (inside its ring) but not another job', () => {
    expect(crashFailsJob(at4, dropJob, 'normal')).toBe(true);
    expect(crashFailsJob(at4, job(), 'normal')).toBe(false);
    expect(crashFailsJob(destinationPoint(DEST, 30, 5.1), dropJob, 'normal')).toBe(false);
  });

  it('the run: the crash report fails the job and names the ring', () => {
    const out = applyFlightEvent(airborne(dropJob), crashAt(at4));
    expect(out.crash).toMatchObject({ jobFailed: true, penaltyRadiusNm: 5 });
    const plain = applyFlightEvent(airborne(job()), crashAt(at4));
    expect(plain.crash?.jobFailed).toBe(false);
    expect(plain.crash).not.toHaveProperty('penaltyRadiusNm');
  });

  it('Mission Details: the crashRule line carries the ring for a drop, 3 nm otherwise', () => {
    const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
    const drop = acceptJob(initialRunState(), dropJob, { aircraft: ORIGIN, nowMs: 1 });
    const plain = acceptJob(initialRunState(), job(), { aircraft: ORIGIN, nowMs: 1 });
    if (!drop.ok || !plain.ok) throw new Error('accept failed');
    const crashLine = (a: typeof drop.state.active) => missionDetailsOf(a!, [], DEFAULT_MISSION_DETAILS_CONFIG, ctx).requirements.find((x) => x.kind === 'crashRule');
    expect(crashLine(drop.state.active)).toEqual({ kind: 'crashRule', penaltyRadiusNm: 5 });
    expect(crashLine(plain.state.active)).toEqual({ kind: 'crashRule', penaltyRadiusNm: 3 });
  });
});

// ---- the board ----

function candidates(count: number, fromNm: number, toNm: number): DestinationCandidate[] {
  return Array.from({ length: count }, (_, i) => {
    const ident = `ZM${String(i).padStart(3, '0')}`;
    const d = fromNm + ((toNm - fromNm) * (i + 0.5)) / count;
    return {
      ident,
      code: ident,
      name: ident,
      latDeg: d / NM_PER_DEG,
      lonDeg: 0,
      kind: 'airport' as const,
      runways: [{ lengthFt: 6000, surface: 'paved' as const, lighted: true }],
    };
  });
}

describe('generateBoard with the ground sampler', () => {
  const input = { origin: ORIGIN, level: 30, unlockedTiers: [1, 2] as const, candidates: candidates(120, 190, 1240) };
  const board = (refreshCounter: number, ground?: GroundSampler) =>
    generateBoard({ ...input, unlockedTiers: [...input.unlockedTiers], seed: { careerId: 'off-field-career', refreshCounter }, ...(ground ? { ground } : {}) }, DEFAULT_BOARD_CONFIG);
  const withoutDrop = (j: BoardJob): BoardJob => {
    if (j.modifier?.id !== 'offField') return j;
    const { modifier: _ignored, ...rest } = j;
    return rest;
  };

  it('golden boards unchanged: without the sampler (or on ground that never qualifies) no job is a drop and every job is as before', () => {
    for (let n = 0; n < 10; n++) {
      const plain = board(n);
      expect(plain.jobs.some((j) => j.modifier?.id === 'offField')).toBe(false);
      expect(board(n, flat(-10))).toEqual(plain);
    }
  });

  it('with good ground: only bare Light Single jobs become drops; every other job and draw is as without the sampler', () => {
    let drops = 0;
    let bareClassOne = 0;
    for (let n = 0; n < 40; n++) {
      const plain = board(n);
      const withGround = board(n, flat(100));
      expect(withGround.jobs.map(withoutDrop)).toEqual(plain.jobs);
      plain.jobs.forEach((j, i) => {
        const g = withGround.jobs[i]!;
        if (g.modifier?.id === 'offField') {
          drops += 1;
          expect(j.modifier).toBeUndefined();
          expect(j.requiredClass).toBe(1);
          expect(j.pickup).toBeUndefined();
        }
        if (!j.modifier && j.requiredClass === 1 && !j.pickup && !j.hit) bareClassOne += 1;
      });
    }
    expect(bareClassOne).toBeGreaterThan(50);
    // The offer rate among the bare Light Single jobs: about spawnChance.
    expect(drops / bareClassOne).toBeGreaterThan(o.spawnChance / 2);
    expect(drops / bareClassOne).toBeLessThan(o.spawnChance * 2);
  });

  it('deterministic: the same seed gives the same drops', () => {
    expect(board(5, flat(100))).toEqual(board(5, flat(100)));
  });

  it('below the unlock (L8) no job is a drop', () => {
    const low = generateBoard({ origin: ORIGIN, level: 8, unlockedTiers: [1], candidates: candidates(60, 40, 300), seed: { careerId: 'c', refreshCounter: 0 }, ground: flat(100) });
    expect(low.jobs.length).toBeGreaterThan(0);
    expect(low.jobs.some((j) => j.modifier?.id === 'offField')).toBe(false);
  });
});
