import { balance } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, TUTORIAL_JOB_ID, type BoardAirport } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  abandonTutorial,
  applyTutorialEvent,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_TUTORIAL_CONFIG,
  missionDetailsOf,
  IDLE_CEILING,
  initialRunState,
  initialTutorialState,
  isTutorialOpen,
  LEDGER_CATEGORIES,
  noteTutorialSample,
  replayLedger,
  restoreTutorial,
  startTutorial,
  tutorialJobOf,
  tutorialRouteOf,
  tutorialStatusForExistingSave,
  tutorialViewOf,
  updateCeilingWatch,
  type CeilingSample,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
  type TutorialEngineState,
} from '../src/index.js';

// Synthetic geometry: points due north of 0°/0° lie latitude × NM_PER_DEG nm away.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Tutorial Origin', latDeg: 0, lonDeg: 0 };
const HOME: BoardAirport = { ident: 'ZHOM', code: 'ZHOM', name: 'Faction Home', ...north(30) };
const ROUTE = tutorialRouteOf(ORIGIN, HOME);
const T0 = 1_000_000;

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return {
    takeoffAtMs: T0 + 10_000,
    simAirborneSec: 900, // 30 nm benchmark = 30 / 110 × 3600 + 600 ≈ 1,582 s → EFFICIENT
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 60, // 40 kg burned, well over the expected burn → WASTEFUL (+0)
    touchdown: { vsFpm: 45 }, // BUTTER +25 %
    crash: null,
    notTracked: false,
    ...over,
  };
}

/** A started attempt, on the ground at the origin. */
function started(tut: TutorialEngineState = initialTutorialState()): { run: RunEngineState; tut: TutorialEngineState } {
  const r = startTutorial(initialRunState(), tut, ROUTE, { aircraft: ORIGIN, onGround: true, nowMs: T0 });
  if (!r.ok) throw new Error(`start failed: ${r.reason}`);
  return { run: r.run, tut: r.tutorial };
}

function airborne(): { run: RunEngineState; tut: TutorialEngineState } {
  const s = started();
  const step = applyTutorialEvent(s.run, s.tut, { type: 'TakeoffDetected', atMs: T0 + 10_000, ...north(0.5) });
  return { run: step.run, tut: step.tutorial };
}

const sample = (atMs: number, altAglFt: number | null, over: Partial<CeilingSample> = {}): CeilingSample => ({
  atMs,
  altAglFt,
  simRate: 1,
  paused: false,
  ...over,
});

/** Feeds samples at 1 Hz from `fromSec` with the given heights; returns the final state and the first failure. */
function feed(s: { run: RunEngineState; tut: TutorialEngineState }, heights: (number | null)[], fromSec = 100, over: Partial<CeilingSample> = {}) {
  let { run, tut } = s;
  for (let i = 0; i < heights.length; i++) {
    const step = noteTutorialSample(run, tut, sample(T0 + (fromSec + i) * 1000, heights[i]!, over));
    run = step.run;
    tut = step.tutorial;
    if (step.failure) return { run, tut, failure: step.failure, atIndex: i };
  }
  return { run, tut, failure: null, atIndex: -1 };
}

const repeat = (n: number, v: number): number[] => Array.from({ length: n }, () => v);

describe('tutorial numbers come from balance.tutorial', () => {
  it('ceiling 1,200 ft [C], grace 15 s [D], $500 [C], 30 XP [C], 50 kg [C]', () => {
    expect(balance.tutorial).toEqual({ ceilingFtAgl: 1200, ceilingGraceSec: 15, rewardUsd: 500, baseXp: 30, cargoKg: 50 });
    expect(ROUTE).toMatchObject({ ceilingFtAgl: 1200, ceilingGraceSec: 15, rewardUsd: 500, baseXp: 30, cargoKg: 50 });
    expect(ROUTE.distanceNm).toBeCloseTo(30, 6);
    expect(tutorialJobOf(ROUTE)).toMatchObject({ id: TUTORIAL_JOB_ID, tier: 1, requiredClass: 1, payoutUsd: 500, xp: 30, cargoKg: 50, origin: ORIGIN, destination: HOME });
  });
});

describe('START: on the ground within originMaxNm of the tutorial origin only', () => {
  const ctx = { onGround: true, nowMs: T0 };

  it('on the ground at the origin: the attempt becomes the active run, attempts + 1', () => {
    const r = startTutorial(initialRunState(), initialTutorialState(), ROUTE, { ...ctx, aircraft: north(0.2) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.run.active).toMatchObject({ job: { id: TUTORIAL_JOB_ID }, status: 'accepted', forced: false });
    expect(r.tutorial).toMatchObject({ status: 'active', attempts: 1, lastFailure: null });
  });

  it(`exactly ${balance.board.originMaxNm} nm away starts; more than that is rejected with the distance`, () => {
    expect(startTutorial(initialRunState(), initialTutorialState(), ROUTE, { ...ctx, aircraft: north(balance.board.originMaxNm) }).ok).toBe(true);
    const far = startTutorial(initialRunState(), initialTutorialState(), ROUTE, { ...ctx, aircraft: north(3.01) });
    expect(far).toMatchObject({ ok: false, reason: 'notAtOrigin' });
    if (!far.ok) expect(far.distanceNm).toBeCloseTo(3.01, 6);
    // At the home (30 nm away) is not the origin either.
    expect(startTutorial(initialRunState(), initialTutorialState(), ROUTE, { ...ctx, aircraft: HOME })).toMatchObject({ ok: false, reason: 'notAtOrigin' });
  });

  it('an unknown position is rejected (distance null); there is no "accept anyway"', () => {
    expect(startTutorial(initialRunState(), initialTutorialState(), ROUTE, { ...ctx, aircraft: null })).toEqual({
      ok: false,
      reason: 'notAtOrigin',
      distanceNm: null,
    });
  });

  it('airborne over the origin, or with SIM ON GROUND unknown, is rejected', () => {
    for (const onGround of [false, null]) {
      expect(startTutorial(initialRunState(), initialTutorialState(), ROUTE, { aircraft: ORIGIN, onGround, nowMs: T0 })).toMatchObject({
        ok: false,
        reason: 'notOnGround',
      });
    }
  });

  it('refused while a run is active, and once the tutorial is active, completed or skipped', () => {
    const s = started();
    expect(startTutorial(s.run, initialTutorialState(), ROUTE, { ...ctx, aircraft: ORIGIN })).toMatchObject({ ok: false, reason: 'runActive' });
    for (const status of ['active', 'completed', 'skipped'] as const) {
      const tut = initialTutorialState({ status, attempts: 1, completedAtMs: null });
      expect(startTutorial(initialRunState(), tut, ROUTE, { ...ctx, aircraft: ORIGIN })).toMatchObject({ ok: false, reason: 'notAvailable' });
    }
  });
});

describe('the aircraft at START (live QA 2026-12-02: Mission Details said "No aircraft recorded")', () => {
  const KING_AIR = 'beech-king-air-350';
  const ctx = { aircraft: ORIGIN, onGround: true, nowMs: T0 };
  const startWith = (recognisedCatalogId?: string | null) => {
    const r = startTutorial(initialRunState(), initialTutorialState(), ROUTE, recognisedCatalogId === undefined ? ctx : { ...ctx, recognisedCatalogId });
    if (!r.ok) throw new Error(`start failed: ${r.reason}`);
    return { run: r.run, tut: r.tutorial };
  };
  const details = (run: RunEngineState, catalogue = DEFAULT_CATALOGUE) =>
    missionDetailsOf(run.active!, catalogue, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: true });
  /** Takeoff, touchdown and a stop at the home: the completed attempt's debrief. */
  const fly = (s: { run: RunEngineState; tut: TutorialEngineState }, catalogue = DEFAULT_CATALOGUE) => {
    let step = applyTutorialEvent(s.run, s.tut, { type: 'TakeoffDetected', atMs: T0 + 10_000, ...north(0.5) }, DEFAULT_TUTORIAL_CONFIG, catalogue);
    step = applyTutorialEvent(step.run, step.tutorial, { type: 'TouchdownDetected', atMs: T0 + 900_000, ...north(29.9) }, DEFAULT_TUTORIAL_CONFIG, catalogue);
    return applyTutorialEvent(step.run, step.tutorial, { type: 'Stopped', atMs: T0 + 960_000, ...north(29.9), flight: flight() }, DEFAULT_TUTORIAL_CONFIG, catalogue);
  };
  const timeRow = (d: ReturnType<typeof fly>['debrief']) => d?.rows.find((r) => r.kind === 'time');

  it('a recognised aircraft is recorded as the run aircraft: no owner, no rent, no condition, nothing charged', () => {
    const s = startWith(KING_AIR);
    expect(s.run.active?.aircraft).toEqual({ catalogId: KING_AIR, ownedAircraftId: null, rentUsd: 0, condition: null });
    expect(s.run.career.cashUsd).toBe(0);
  });

  it('unrecognised or not connected (null or absent) still starts, with no aircraft recorded', () => {
    expect(startWith(null).run.active?.aircraft).toBeUndefined();
    expect(startWith().run.active?.aircraft).toBeUndefined();
  });

  it('Mission Details show it (not as a rental) and judge class, cargo and range', () => {
    const d = details(startWith(KING_AIR).run);
    expect(d.aircraft).toMatchObject({ catalogId: KING_AIR, class: 3, rented: false });
    expect(d.requirements.filter((r) => ['aircraftClass', 'cargoCapacity', 'range'].includes(r.kind))).toEqual([
      { kind: 'aircraftClass', requiredClass: 1, met: true, waived: true },
      { kind: 'cargoCapacity', cargoKg: ROUTE.cargoKg, capacityKg: 1000, met: true, waived: true },
      { kind: 'range', distanceNm: ROUTE.distanceNm, rangeNm: 1500, fuelStopNeeded: false },
    ]);
    // Without one, the lines stay unknown.
    const none = details(startWith(null).run);
    expect(none.aircraft).toBeNull();
    expect(none.requirements.find((r) => r.kind === 'aircraftClass')).toMatchObject({ met: null });
  });

  it('class and cargo lines are waived notes on the first flight, even for an aircraft too small for the 50 kg (icon-a5 45 kg, jmb-vl3 40 kg)', () => {
    for (const id of ['icon-a5', 'jmb-vl3']) {
      const entry = DEFAULT_CATALOGUE.find((a) => a.id === id)!;
      expect(entry.cargoKg, id).toBeLessThan(ROUTE.cargoKg);
      const reqs = details(startWith(id).run).requirements;
      expect(reqs.find((r) => r.kind === 'aircraftClass'), id).toEqual({ kind: 'aircraftClass', requiredClass: 1, met: true, waived: true });
      expect(reqs.find((r) => r.kind === 'cargoCapacity'), id).toEqual({
        kind: 'cargoCapacity',
        cargoKg: ROUTE.cargoKg,
        capacityKg: entry.cargoKg,
        met: false,
        waived: true,
      });
    }
    // Unknown aircraft on the first flight: still waived. Normal runs never carry the flag.
    expect(details(startWith(null).run).requirements.filter((r) => 'waived' in r).map((r) => r.kind)).toEqual(['aircraftClass', 'cargoCapacity']);
    const normal = missionDetailsOf(startWith('icon-a5').run.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, {
      failuresEnabled: false,
      failureRisk: null,
      tutorial: false,
    });
    expect(normal.requirements.some((r) => 'waived' in r)).toBe(false);
    expect(normal.requirements.find((r) => r.kind === 'cargoCapacity')).toMatchObject({ met: false });
  });

  it("the debrief's time benchmark is the one Mission Details showed (the aircraft's cruise, custom aircraft too)", () => {
    const kingAir = startWith(KING_AIR);
    const withKa = fly(kingAir);
    expect(timeRow(withKa.debrief)).toMatchObject({ benchmarkSec: details(kingAir.run).timing.benchmarkSec });
    const unknown = startWith(null);
    expect(timeRow(fly(unknown).debrief)).toMatchObject({ benchmarkSec: details(unknown.run).timing.benchmarkSec });
    expect(details(kingAir.run).timing.benchmarkSec).not.toBe(details(unknown.run).timing.benchmarkSec);
    // A custom aircraft resolves through the catalogue passed in (the app passes the fleet's).
    const base = DEFAULT_CATALOGUE.find((a) => a.id === KING_AIR)!;
    const custom = [...DEFAULT_CATALOGUE, { ...base, id: 'custom-slow', name: 'Custom Slow', cruiseKt: 150 }];
    const slow = startWith('custom-slow');
    expect(timeRow(fly(slow, custom).debrief)).toMatchObject({ benchmarkSec: details(slow.run, custom).timing.benchmarkSec });
    expect(details(slow.run, custom).timing.benchmarkSec).not.toBe(details(kingAir.run).timing.benchmarkSec);
    // Completing still pays exactly the tutorial reward: no rent, no wear.
    expect(withKa.debrief).toMatchObject({ cashUsd: 500, aircraftWear: null });
    expect(withKa.run.career.cashUsd).toBe(500);
  });

  it('a crash in the recorded aircraft is still a free retry (no rental damage fee)', () => {
    const s = startWith(KING_AIR);
    const up = applyTutorialEvent(s.run, s.tut, { type: 'TakeoffDetected', atMs: T0 + 10_000, ...north(0.5) });
    const crash = applyTutorialEvent(up.run, up.tutorial, { type: 'CrashDetected', kind: 'hardLanding', atMs: T0 + 60_000, ...north(29.5) });
    expect(crash.failure).toMatchObject({ cause: 'crash' });
    expect(crash.run.career).toEqual({ cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 1 });
    expect(crash.run.lastCrash).toBeNull();
  });
});

describe('the 1,200 ft AGL ceiling', () => {
  it('1,200 ft exactly is not a breach; 1,201 ft is (warning at once)', () => {
    const at = feed(airborne(), [1200]);
    expect(at.tut.ceiling).toMatchObject({ above: false, aboveSec: 0 });
    const over = feed(airborne(), [1201]);
    expect(over.tut.ceiling).toMatchObject({ above: true, aboveSec: 0, aglFt: 1201 });
    expect(tutorialViewOf(over.tut, ROUTE).ceiling).toEqual({ aglFt: 1201, airborne: true, above: true, aboveSec: 0 });
  });

  it('a brief climb above the ceiling within the grace still completes the flight', () => {
    // 11 samples above = 10 s continuously above, then back down.
    const climbed = feed(airborne(), [900, ...repeat(11, 1500), 1000, 800]);
    expect(climbed.failure).toBeNull();
    expect(climbed.tut).toMatchObject({ status: 'active', ceiling: { above: false, aboveSec: 0 } });
    const stop = applyTutorialEvent(climbed.run, climbed.tut, { type: 'Stopped', atMs: T0 + 2_000_000, ...north(29.5), flight: flight() });
    expect(stop.debrief).not.toBeNull();
    expect(stop.tutorial.status).toBe('completed');
  });

  it(`exactly ${balance.tutorial.ceilingGraceSec} s continuously above is not a failure; longer is ("spotted")`, () => {
    const atGrace = feed(airborne(), repeat(16, 1300)); // samples at t = 0 … 15 s
    expect(atGrace.failure).toBeNull();
    expect(atGrace.tut.ceiling.aboveSec).toBe(15);
    const spotted = noteTutorialSample(atGrace.run, atGrace.tut, sample(T0 + 115_500, 1300));
    expect(spotted.failure).toEqual({ cause: 'spotted', atMs: T0 + 115_500, aboveSec: 15.5 });
  });

  it('a sustained breach fails the attempt, with no penalty, and allows a retry', () => {
    const s = airborne();
    const failed = feed(s, repeat(30, 2000));
    expect(failed.failure).toMatchObject({ cause: 'spotted' });
    expect(failed.atIndex).toBe(16);
    expect(failed.run.active).toBeNull();
    expect(failed.run.career).toEqual(s.run.career);
    expect(failed.run.lastCrash).toBeNull();
    expect(failed.tut).toMatchObject({ status: 'pending', attempts: 1, lastFailure: { cause: 'spotted' } });
    expect(isTutorialOpen(failed.tut.status)).toBe(true);
    const retry = startTutorial(failed.run, failed.tut, ROUTE, { aircraft: ORIGIN, onGround: true, nowMs: T0 + 500_000 });
    expect(retry).toMatchObject({ ok: true, tutorial: { status: 'active', attempts: 2, lastFailure: null } });
  });

  it('dipping to the ceiling resets the timer: two 10 s breaches never fail', () => {
    const r = feed(airborne(), [...repeat(11, 1500), 1200, ...repeat(11, 1500)]);
    expect(r.failure).toBeNull();
    expect(r.tut.ceiling.aboveSec).toBe(10);
  });

  it('time is sim time: at ×2 sim rate, 8 real seconds above is 16 sim seconds (fails); paused samples add nothing', () => {
    expect(feed(airborne(), repeat(9, 1500), 100, { simRate: 2 }).failure).toMatchObject({ cause: 'spotted', aboveSec: 16 });
    const paused = feed(airborne(), repeat(60, 1500), 100, { paused: true });
    expect(paused.failure).toBeNull();
    expect(paused.tut.ceiling.aboveSec).toBe(0);
  });

  it('no check on the ground or after touchdown, nor while the height is unknown (null)', () => {
    const ground = feed(started(), repeat(60, 5000));
    expect(ground.failure).toBeNull();
    expect(ground.tut.ceiling.above).toBe(false);
    const unknown = feed(airborne(), [...repeat(10, 1500), null, ...repeat(10, 1500)]);
    expect(unknown.failure).toBeNull();
    const a = airborne();
    const landed = applyTutorialEvent(a.run, a.tut, { type: 'TouchdownDetected', atMs: T0 + 50_000, ...north(29.9) });
    expect(feed({ run: landed.run, tut: landed.tutorial }, repeat(60, 5000)).failure).toBeNull();
  });

  it('updateCeilingWatch is a no-op shape when not airborne', () => {
    expect(updateCeilingWatch(IDLE_CEILING, sample(1, 5000), false)).toEqual({ aglFt: 5000, airborne: false, above: false, aboveSec: 0, lastAtMs: null });
  });
});

describe('crashes: retry with no penalty and no debt', () => {
  it.each([
    ['mid-air, far from home', 'midAir', 10],
    ['hard landing within 3 nm of home (a normal run would charge the penalty there)', 'hardLanding', 29.5],
  ] as const)('%s', (_name, kind, atNm) => {
    const s = airborne();
    const crash = applyTutorialEvent(s.run, s.tut, { type: 'CrashDetected', kind, atMs: T0 + 60_000, ...north(atNm) });
    expect(crash.failure).toEqual({ cause: 'crash', crashCause: kind, atMs: T0 + 60_000 });
    expect(crash.run.active).toBeNull();
    expect(crash.run.career).toEqual({ cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 1 });
    expect(crash.run.lastCrash).toBeNull();
    expect(crash.tutorial).toMatchObject({ status: 'pending', attempts: 1 });
    // The crashed flight's Stopped finds no tutorial run and changes nothing.
    const after = applyTutorialEvent(crash.run, crash.tutorial, { type: 'Stopped', atMs: T0 + 70_000, ...HOME, flight: flight({ crash: { kind } }) });
    expect(after.run).toBe(crash.run);
    expect(startTutorial(crash.run, crash.tutorial, ROUTE, { aircraft: ORIGIN, onGround: true, nowMs: T0 + 80_000 }).ok).toBe(true);
  });
});

describe('a rejected takeoff (user decision 2026-12-02) during the attempt', () => {
  it('keeps the attempt active and puts the run back on the ground; no failure, no debrief', () => {
    const s = airborne();
    const td = applyTutorialEvent(s.run, s.tut, { type: 'TouchdownDetected', atMs: T0 + 20_000, ...north(0.6) });
    const r = applyTutorialEvent(td.run, td.tutorial, {
      type: 'RejectedTakeoff',
      atMs: T0 + 40_000,
      ...north(0.7),
      flight: flight({ takeoffAtMs: T0 + 10_000, simAirborneSec: 18 }),
    });
    expect(r).toMatchObject({ debrief: null, failure: null });
    expect(r.run.active).toMatchObject({ status: 'accepted', firstTakeoffAtMs: null, stopsEnRoute: 0 });
    expect(r.tutorial).toMatchObject({ status: 'active', attempts: 1 });
  });
});

describe('arrival: $500 and 30 base XP with the debrief bonuses', () => {
  it('butter + efficient (fuel wasteful, +0) = 41 XP; cash $500; the tutorial is completed', () => {
    const s = airborne();
    const td = applyTutorialEvent(s.run, s.tut, { type: 'TouchdownDetected', atMs: T0 + 900_000, ...north(29.9) });
    const done = applyTutorialEvent(td.run, td.tutorial, { type: 'Stopped', atMs: T0 + 960_000, ...north(29.9), flight: flight() });
    const d = done.debrief;
    expect(d).toMatchObject({ jobId: TUTORIAL_JOB_ID, baseXp: 30, totalXp: 41, cashUsd: 500, toCashUsd: 500, debtRepaidUsd: 0 });
    expect(d?.rows.map((r) => r.xp)).toEqual([30, 8, 0, 3]);
    expect(done.run.career).toEqual({ cashUsd: 500, crashDebtUsd: 0, totalXp: 41, level: 1 });
    expect(done.run.active).toBeNull();
    expect(done.tutorial).toMatchObject({ status: 'completed', completedAtMs: T0 + 960_000, attempts: 1 });
    expect(isTutorialOpen(done.tutorial.status)).toBe(false);
  });

  it('a stop more than 3 nm short of home keeps the attempt going', () => {
    const s = airborne();
    const stop = applyTutorialEvent(s.run, s.tut, { type: 'Stopped', atMs: T0 + 900_000, ...north(26.9), flight: flight() });
    expect(stop.debrief).toBeNull();
    expect(stop.tutorial.status).toBe('active');
    expect(stop.run.active).toMatchObject({ stopsEnRoute: 1 });
  });

  it('events without a tutorial run change nothing', () => {
    const run = initialRunState();
    const tut = initialTutorialState();
    const e: RunFlightEvent = { type: 'CrashDetected', kind: 'midAir', atMs: 1, latDeg: 0, lonDeg: 0 };
    const r = applyTutorialEvent(run, tut, e);
    expect(r.run).toBe(run);
    expect(r.tutorial).toBe(tut);
    expect(noteTutorialSample(run, tut, sample(1, 9000)).tutorial).toBe(tut);
  });
});

describe('abandon, save rules and the ledger', () => {
  it('[D] ABANDON during an attempt returns the tutorial to pending with nothing charged', () => {
    const s = started();
    const r = abandonTutorial(s.run, s.tut);
    expect(r.run.active).toBeNull();
    expect(r.tutorial).toMatchObject({ status: 'pending', attempts: 1 });
    expect(r.run.career).toEqual(s.run.career);
  });

  it('[D] a save that already played (level > 1 or any logbook row) skips the tutorial', () => {
    expect(tutorialStatusForExistingSave({ level: 1, logbookRows: 0 })).toBe('pending');
    expect(tutorialStatusForExistingSave({ level: 2, logbookRows: 0 })).toBe('skipped');
    expect(tutorialStatusForExistingSave({ level: 1, logbookRows: 1 })).toBe('skipped');
  });

  it('restoreTutorial: the row and the restored run must agree', () => {
    const s = started();
    const empty = initialRunState();
    expect(restoreTutorial({ status: 'active', attempts: 1, completedAtMs: null }, s.run)).toMatchObject({ tutorial: { status: 'active' }, issues: [] });
    expect(restoreTutorial({ status: 'pending', attempts: 1, completedAtMs: null }, s.run).tutorial.status).toBe('active');
    expect(restoreTutorial({ status: 'active', attempts: 1, completedAtMs: null }, empty).tutorial.status).toBe('pending');
    const leftover = restoreTutorial({ status: 'completed', attempts: 1, completedAtMs: 5 }, s.run);
    expect(leftover.run.active).toBeNull();
    expect(leftover.tutorial).toMatchObject({ status: 'completed', completedAtMs: 5 });
    expect(leftover.issues).toHaveLength(1);
    const bad = restoreTutorial({ status: 'weird', attempts: -1, completedAtMs: null }, empty);
    expect(bad.tutorial).toMatchObject({ status: 'pending', attempts: 0 });
    expect(bad.issues).toHaveLength(2);
    expect(bad.tutorial.ceiling).toEqual(IDLE_CEILING);
  });

  it('tutorialReward counts as cash in the ledger replay', () => {
    expect(LEDGER_CATEGORIES.tutorialReward).toBe('tutorialReward');
    expect(replayLedger([{ category: 'tutorialReward', amountCents: 50_000 }])).toEqual({ cashUsd: 500, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('the view hides the live ceiling unless an attempt is active', () => {
    expect(tutorialViewOf(initialTutorialState(), ROUTE)).toEqual({ status: 'pending', attempts: 0, route: ROUTE, ceiling: null, lastFailure: null });
    expect(DEFAULT_TUTORIAL_CONFIG.tutorial).toBe(balance.tutorial);
  });
});
