import { AIRCRAFT_CATALOGUE, balance, catalogAircraftById } from '@smuggler/content';
import {
  FAILURE_EVENT_NAMES,
  TUTORIAL_JOB_ID,
  isFailureEventName,
  type ActiveRun,
  type AircraftCondition,
  type BoardAirport,
  type BoardJob,
  type FailureEventName,
  type OwnedAircraft,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  applyFlightEvent,
  DEFAULT_FAILURE_CONFIG,
  DEFAULT_RUN_CONFIG,
  failureDue,
  failureEventsForPart,
  failureGate,
  failureRisk,
  failureRiskWarning,
  inFailureRiskZone,
  initialRunState,
  markFailurePossiblyActive,
  noteRunFailure,
  ownedRunWear,
  parseActiveRun,
  planFailure,
  runFailureOf,
  runIdOf,
  savedRunOf,
  withinEngineCount,
  type FailureConfig,
  type RunFlightRecord,
} from '../src/index.js';

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Dest', latDeg: 0, lonDeg: 0 };

const job = (over: Partial<BoardJob> = {}): BoardJob => ({
  id: 'ZORG-0-1-ZDST',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: ORIGIN,
  destination: DEST,
  distanceNm: 106,
  payoutUsd: 640,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
  ...over,
});

const cond = (engine: number, gear: number, airframe: number): AircraftCondition => ({ engine, gear, airframe });

const run = (condition: AircraftCondition | null, over: Partial<ActiveRun> = {}, catalogId = 'cessna-152'): ActiveRun => ({
  job: job(),
  acceptedAtMs: 5_000,
  forced: false,
  status: 'accepted',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: null,
  aircraft: { catalogId, ownedAircraftId: condition ? 'starter-1' : null, rentUsd: condition ? 0 : 130, condition },
  ...over,
});

/** The default config with these events confirmed (the shipped config has none). */
const withEvents = (events: readonly FailureEventName[], over: Partial<FailureConfig['failures']> = {}): FailureConfig => ({
  ...DEFAULT_FAILURE_CONFIG,
  failures: { ...DEFAULT_FAILURE_CONFIG.failures, confirmedEvents: events, ...over },
});
/** Certain failure below the threshold, to test the event pick and trigger time. */
const CERTAIN = withEvents(FAILURE_EVENT_NAMES, { riskCurve: [{ condition: 50, risk: 1 }] });

describe('balance.failures (content)', () => {
  it('task 3b (user decision 2026-12-02, "engines + unconfirmed"): every whitelisted failure event is enabled', () => {
    expect(balance.failures.confirmedEvents).toEqual([...FAILURE_EVENT_NAMES]);
  });

  it('every event name in the profiles is a real failure event; the curve starts at the threshold with 0 and falls', () => {
    for (const p of Object.values(balance.failures.profiles)) {
      for (const e of [...p.airframe, ...p.gear]) expect(isFailureEventName(e), e).toBe(true);
    }
    const curve = balance.failures.riskCurve;
    expect(curve[0]).toEqual({ condition: balance.failures.healthyThreshold, risk: 0 });
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i]!.condition).toBeLessThan(curve[i - 1]!.condition);
      expect(curve[i]!.risk).toBeGreaterThanOrEqual(curve[i - 1]!.risk);
    }
  });

  it('every catalogue aircraft has a profile with airframe and gear events', () => {
    for (const a of AIRCRAFT_CATALOGUE) {
      expect(failureEventsForPart(a, 'airframe').length, a.id).toBeGreaterThan(0);
      expect(failureEventsForPart(a, 'gear').length, a.id).toBeGreaterThan(0);
    }
  });
});

describe('risk model', () => {
  it('no risk at or above the healthy threshold (50); risk just below it', () => {
    expect(failureRisk(cond(100, 100, 100))).toBe(0);
    expect(failureRisk(cond(50, 50, 50))).toBe(0);
    expect(inFailureRiskZone(cond(50, 80, 90))).toBe(false);
    expect(failureRisk(cond(49.9, 100, 100))).toBeGreaterThan(0);
    expect(inFailureRiskZone(cond(100, 49.9, 100))).toBe(true);
  });

  it('follows the curve from the worst part: 30 → 5%, 15 → 15%, 0 → 30%, linear between', () => {
    expect(failureRisk(cond(30, 100, 100))).toBeCloseTo(0.05, 12);
    expect(failureRisk(cond(100, 15, 100))).toBeCloseTo(0.15, 12);
    expect(failureRisk(cond(100, 100, 0))).toBeCloseTo(0.3, 12);
    expect(failureRisk(cond(40, 100, 100))).toBeCloseTo(0.025, 12);
    expect(failureRisk(cond(40, 10, 100))).toBeCloseTo(0.15 + (0.3 - 0.15) * (5 / 15), 12);
  });

  it('rises as the worst part falls', () => {
    let last = -1;
    for (let c = 50; c >= 0; c -= 5) {
      const r = failureRisk(cond(c, 100, 100));
      expect(r).toBeGreaterThan(last);
      last = r;
    }
  });
});

describe('part → event mapping', () => {
  const c152 = catalogAircraftById('cessna-152')!;
  const baron = catalogAircraftById('beech-baron-g58')!;
  const b747 = catalogAircraftById('boeing-747-8')!;
  const a320 = catalogAircraftById('airbus-a320neo')!;
  it('engine → one engine per engine count', () => {
    expect(failureEventsForPart(c152, 'engine')).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(failureEventsForPart(baron, 'engine')).toEqual(['TOGGLE_ENGINE1_FAILURE', 'TOGGLE_ENGINE2_FAILURE']);
    expect(failureEventsForPart(b747, 'engine')).toHaveLength(4);
  });
  it('airframe and gear by type: vacuum only on classic panels, hydraulics on turbines', () => {
    expect(failureEventsForPart(c152, 'airframe')).toContain('TOGGLE_VACUUM_FAILURE');
    expect(failureEventsForPart(baron, 'airframe')).not.toContain('TOGGLE_VACUUM_FAILURE');
    expect(failureEventsForPart(a320, 'airframe')).toContain('TOGGLE_HYDRAULIC_FAILURE');
    expect(failureEventsForPart(c152, 'gear')).not.toContain('TOGGLE_HYDRAULIC_FAILURE');
    expect(failureEventsForPart(a320, 'gear')).toContain('TOGGLE_HYDRAULIC_FAILURE');
  });
});

describe('planFailure: seeded per-run roll', () => {
  const worn = cond(10, 90, 90);

  it('with no confirmed events it is a no-op, even for a wrecked owned aircraft', () => {
    const p = planFailure({ careerId: 'c-1', active: run(cond(1, 1, 1)) }, withEvents([]));
    expect(p).toMatchObject({ kind: 'none', reason: 'noConfirmedEvents' });
    expect(p.risk).toBeGreaterThan(0);
  });

  it('with the shipped config a wrecked owned aircraft can get one (the plan is no longer a no-op)', () => {
    const plans = Array.from({ length: 200 }, (_, i) => planFailure({ careerId: `c-${i}`, active: run(cond(1, 1, 1)) }));
    expect(plans.some((p) => p.kind === 'planned')).toBe(true);
    expect(plans.every((p) => p.kind === 'planned' || p.reason === 'rollMissed')).toBe(true);
  });

  it('rentals, the tutorial, unknown aircraft and healthy aircraft never get one', () => {
    expect(planFailure({ careerId: 'c', active: run(null) }, CERTAIN)).toMatchObject({ kind: 'none', reason: 'notOwned' });
    expect(planFailure({ careerId: 'c', active: run(worn, { job: job({ id: TUTORIAL_JOB_ID }) }) }, CERTAIN)).toMatchObject({ reason: 'tutorial' });
    expect(planFailure({ careerId: 'c', active: run(worn, {}, 'nope') }, CERTAIN)).toMatchObject({ reason: 'unknownAircraft' });
    expect(planFailure({ careerId: 'c', active: run(cond(50, 60, 70)) }, CERTAIN)).toMatchObject({ reason: 'healthy' });
  });

  it('is deterministic for (careerId, runId) and differs across runs', () => {
    const a = planFailure({ careerId: 'career-A', active: run(worn) }, CERTAIN);
    const b = planFailure({ careerId: 'career-A', active: run(worn) }, CERTAIN);
    expect(a).toEqual(b);
    expect(runIdOf(run(worn))).toBe('ZORG-0-1-ZDST@5000');
    const triggers = new Set<number>();
    for (let i = 0; i < 20; i++) {
      const p = planFailure({ careerId: 'career-A', active: run(worn, { acceptedAtMs: i }) }, CERTAIN);
      if (p.kind === 'planned') triggers.add(Math.round(p.triggerAfterAirborneSec));
    }
    expect(triggers.size).toBeGreaterThan(10);
  });

  it('rolls against the risk: about risk × N of many runs fail', () => {
    const cfg = withEvents(FAILURE_EVENT_NAMES);
    let planned = 0;
    const n = 4_000;
    for (let i = 0; i < n; i++) if (planFailure({ careerId: 'k', active: run(cond(0, 100, 100), { acceptedAtMs: i }) }, cfg).kind === 'planned') planned++;
    expect(planned / n).toBeGreaterThan(0.26);
    expect(planned / n).toBeLessThan(0.34);
  });

  it('picks the worst part with an enabled event; engine → engine 1 on a single', () => {
    const p = planFailure({ careerId: 'c', active: run(cond(10, 40, 30)) }, CERTAIN);
    expect(p).toMatchObject({ kind: 'planned', part: 'engine', event: 'TOGGLE_ENGINE1_FAILURE', ownedAircraftId: 'starter-1' });
    // Only airframe events enabled: the worst part without one is skipped.
    const onlyPitot = withEvents(['TOGGLE_PITOT_BLOCKAGE'], { riskCurve: [{ condition: 50, risk: 1 }] });
    expect(planFailure({ careerId: 'c', active: run(cond(10, 40, 30)) }, onlyPitot)).toMatchObject({ part: 'airframe', event: 'TOGGLE_PITOT_BLOCKAGE' });
    // The host narrows to what its controller can verify.
    expect(planFailure({ careerId: 'c', active: run(cond(10, 40, 30)), available: [] }, CERTAIN)).toMatchObject({ reason: 'noConfirmedEvents' });
    // A part above the threshold never fails, even with events enabled for it.
    expect(planFailure({ careerId: 'c', active: run(cond(100, 100, 10)) }, withEvents(['TOGGLE_ENGINE1_FAILURE'], { riskCurve: [{ condition: 50, risk: 1 }] }))).toMatchObject({
      reason: 'noConfirmedEvents',
    });
  });

  it('draws the trigger time inside the airborne phase: ≥ 2 min, 20–80% of the estimate', () => {
    // C152 cruise 106 kt, 106 nm → 3600 s estimate.
    for (let i = 0; i < 50; i++) {
      const p = planFailure({ careerId: 'c', active: run(cond(5, 90, 90), { acceptedAtMs: i }) }, CERTAIN);
      if (p.kind !== 'planned') throw new Error('expected a plan');
      expect(p.triggerAfterAirborneSec).toBeGreaterThanOrEqual(0.2 * 3600);
      expect(p.triggerAfterAirborneSec).toBeLessThan(0.8 * 3600);
    }
    const shortHop = planFailure({ careerId: 'c', active: run(cond(5, 90, 90), { job: job({ distanceNm: 2 }) }) }, CERTAIN);
    expect(shortHop).toMatchObject({ kind: 'planned', triggerAfterAirborneSec: 120 });
  });
});

describe('gating', () => {
  const owned = run(cond(10, 90, 90));
  const open = { settingOn: true, multiplayer: false, active: owned, simAircraftCatalogId: 'cessna-152', airborne: true };
  it('open only when owned, the sim aircraft is the run aircraft, on a run, airborne, setting on, not multiplayer, no failure yet', () => {
    expect(failureGate(open)).toBeNull();
    expect(failureGate({ ...open, settingOn: false })).toBe('settingOff');
    expect(failureGate({ ...open, multiplayer: true })).toBe('multiplayer');
    expect(failureGate({ ...open, active: null })).toBe('noRun');
    expect(failureGate({ ...open, active: run(cond(10, 90, 90), { job: job({ id: TUTORIAL_JOB_ID }) }) })).toBe('tutorial');
    expect(failureGate({ ...open, active: run(null) })).toBe('notOwned');
    expect(failureGate({ ...open, airborne: false })).toBe('onGround');
    // The sim's aircraft must be the run's aircraft (the event goes to whatever the user flies).
    expect(failureGate({ ...open, simAircraftCatalogId: 'cessna-172' })).toBe('wrongAircraft');
    expect(failureGate({ ...open, simAircraftCatalogId: null })).toBe('wrongAircraft');
    const failed = runFailureOf({ kind: 'planned', runId: 'r', ownedAircraftId: 'starter-1', risk: 1, roll: 0, part: 'engine', event: 'TOGGLE_ENGINE1_FAILURE', triggerAfterAirborneSec: 1 }, 9, true);
    expect(failureGate({ ...open, active: { ...owned, failures: [failed] } })).toBe('alreadyFailed');
  });

  it('failureDue needs a plan, an open gate and enough airborne time', () => {
    const plan = planFailure({ careerId: 'c', active: owned }, CERTAIN);
    if (plan.kind !== 'planned') throw new Error('expected a plan');
    expect(failureDue(plan, null, plan.triggerAfterAirborneSec - 0.1)).toBe(false);
    expect(failureDue(plan, null, plan.triggerAfterAirborneSec)).toBe(true);
    expect(failureDue(plan, 'onGround', plan.triggerAfterAirborneSec + 100)).toBe(false);
    expect(failureDue(planFailure({ careerId: 'c', active: owned }), null, 99_999)).toBe(false); // shipped config: no-op
  });
});

describe('a failure on the run: extra wear, debrief row, save round-trip', () => {
  const flight: RunFlightRecord = {
    takeoffAtMs: 1_000,
    simAirborneSec: 3_600,
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 25,
    touchdown: { vsFpm: 140, peakG: 1.2 },
    crash: null,
    notTracked: false,
  };
  const failure = { event: 'TOGGLE_ENGINE1_FAILURE' as const, part: 'engine' as const, atMs: 2_000, extraWear: balance.failures.extraWear, effective: true };

  it('adds extraWear to the failed part at run end', () => {
    const active = run(cond(10, 90, 90));
    const plain = ownedRunWear(active, [flight], false)!;
    const withFailure = ownedRunWear({ ...active, failures: [failure] }, [flight], false)!;
    expect(withFailure.wear.engine).toBeCloseTo(plain.wear.engine + 10, 12);
    expect(withFailure.wear.gear).toBe(plain.wear.gear);
    expect(withFailure.wear.airframe).toBe(plain.wear.airframe);
  });

  it('noteRunFailure records it; completing shows the Mechanical failure row; no-op without a run', () => {
    const state = { ...initialRunState(), active: run(cond(10, 90, 90)) };
    const noted = noteRunFailure(state, failure);
    expect(noted.active?.failures).toEqual([failure]);
    expect(noteRunFailure(initialRunState(), failure)).toEqual(initialRunState());
    const done = applyFlightEvent(noted, { type: 'Stopped', atMs: 9_000, latDeg: 0, lonDeg: 0, flight }, DEFAULT_RUN_CONFIG);
    expect(done.debrief?.mechanicalFailures).toEqual([failure]);
    expect(done.debrief?.aircraftWear?.wear.engine).toBeCloseTo(0.5 + 1 + 10, 12);
    // A run without a failure has no such row.
    const clean = applyFlightEvent(state, { type: 'Stopped', atMs: 9_000, latDeg: 0, lonDeg: 0, flight }, DEFAULT_RUN_CONFIG);
    expect(clean.debrief && 'mechanicalFailures' in clean.debrief).toBe(false);
  });

  it('survives the save round-trip; malformed entries are dropped', () => {
    const active = { ...run(cond(10, 90, 90)), failures: [failure] };
    const saved = savedRunOf({ ...initialRunState(), active });
    expect(parseActiveRun(JSON.parse(JSON.stringify(saved?.active)))?.failures).toEqual([failure]);
    expect(parseActiveRun({ ...active, failures: [{ event: 'SET_FLAPS', part: 'engine', atMs: 1, extraWear: 1, effective: true }] })?.failures).toBeUndefined();
    // possiblyActive (M2 3b) round-trips; a non-boolean drops the entry.
    const marked = { ...failure, event: 'TOGGLE_VACUUM_FAILURE' as const, part: 'airframe' as const, effective: null, possiblyActive: true };
    const savedMarked = savedRunOf({ ...initialRunState(), active: { ...active, failures: [marked] } });
    expect(parseActiveRun(JSON.parse(JSON.stringify(savedMarked?.active)))?.failures).toEqual([marked]);
    expect(parseActiveRun({ ...active, failures: [{ ...marked, possiblyActive: 'yes' }] })?.failures).toBeUndefined();
  });

  it('markFailurePossiblyActive flags the run failure of that event once; null when nothing changes', () => {
    const vac = { ...failure, event: 'TOGGLE_VACUUM_FAILURE' as const, part: 'airframe' as const, effective: null };
    const active = { ...run(cond(10, 90, 10)), failures: [vac] };
    const marked = markFailurePossiblyActive(active, 'TOGGLE_VACUUM_FAILURE');
    expect(marked?.failures).toEqual([{ ...vac, possiblyActive: true }]);
    expect(markFailurePossiblyActive(marked!, 'TOGGLE_VACUUM_FAILURE')).toBeNull();
    expect(markFailurePossiblyActive(active, 'TOGGLE_PITOT_BLOCKAGE')).toBeNull();
    expect(markFailurePossiblyActive(run(cond(10, 90, 10)), 'TOGGLE_VACUUM_FAILURE')).toBeNull();
    // The debrief carries the flag.
    const state = { ...initialRunState(), active: marked! };
    const done = applyFlightEvent(state, { type: 'Stopped', atMs: 9_000, latDeg: 0, lonDeg: 0, flight }, DEFAULT_RUN_CONFIG);
    expect(done.debrief?.mechanicalFailures).toEqual([{ ...vac, possiblyActive: true }]);
  });
});

describe('withinEngineCount (NUMBER OF ENGINES)', () => {
  const all = [...FAILURE_EVENT_NAMES];
  it('keeps engine n only when n <= the count (edges: n = count kept, n = count + 1 dropped); other events pass', () => {
    const others = all.filter((e) => !e.startsWith('TOGGLE_ENGINE'));
    expect(withinEngineCount(all, 1)).toEqual(['TOGGLE_ENGINE1_FAILURE', ...others]);
    expect(withinEngineCount(all, 2)).toEqual(['TOGGLE_ENGINE1_FAILURE', 'TOGGLE_ENGINE2_FAILURE', ...others]);
    expect(withinEngineCount(all, 4)).toEqual(all);
    expect(withinEngineCount(all, 0)).toEqual(others);
    expect(withinEngineCount(all, null)).toEqual(others);
  });

  it('planFailure with a twin catalogue aircraft but a single-engine count in the sim picks engine 1 only', () => {
    const twin = catalogAircraftById('beech-baron-g58');
    if (!twin) throw new Error('expected a multi-engine catalogue aircraft');
    const picks = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const p = planFailure(
        { careerId: `c-${i}`, active: run(cond(1, 90, 90), {}, twin.id), available: withinEngineCount(FAILURE_EVENT_NAMES, 1) },
        CERTAIN,
      );
      if (p.kind === 'planned') picks.add(p.event);
    }
    expect([...picks]).toEqual(['TOGGLE_ENGINE1_FAILURE']);
  });
});

describe('pre-accept warning', () => {
  const plane = (id: string, c: AircraftCondition, at: string): OwnedAircraft => ({ id, catalogId: 'cessna-152', locationCode: at, acquiredAtMs: 1, source: 's', condition: c });
  it('warns for the recognised owned aircraft in the risk zone when the setting is on, preferring the one at the origin', () => {
    const owned = [plane('a', cond(100, 100, 100), 'KAAA'), plane('b', cond(20, 100, 100), 'ZORG')];
    expect(failureRiskWarning({ settingOn: true, recognisedCatalogId: 'cessna-152', originCode: 'ZORG', owned })).toMatchObject({ ownedAircraftId: 'b', worstPart: 'engine' });
    expect(failureRiskWarning({ settingOn: true, recognisedCatalogId: 'cessna-152', originCode: 'KAAA', owned })).toBeNull();
    expect(failureRiskWarning({ settingOn: false, recognisedCatalogId: 'cessna-152', originCode: 'ZORG', owned })).toBeNull();
    expect(failureRiskWarning({ settingOn: true, recognisedCatalogId: null, originCode: 'ZORG', owned })).toBeNull();
    expect(failureRiskWarning({ settingOn: true, recognisedCatalogId: 'cessna-172', originCode: 'ZORG', owned })).toBeNull();
  });
});
