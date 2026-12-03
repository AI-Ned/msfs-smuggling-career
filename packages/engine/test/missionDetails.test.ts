import { AIRCRAFT_CATALOGUE, balance } from '@smuggler/content';
import type { ActiveRun, BoardAirport, BoardJob, MissionRequirement, RunAircraft } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  expectedBurnKg,
  fuelFlowKgPerHour,
  missionDetailsOf,
  recommendedFuelKg,
  timeBenchmarkSec,
  type MissionContext,
} from '../src/index.js';

/** Mission Details (M2, approved 2026-12-01): composed from the fuel model, the time benchmark and balance. */

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', latDeg: 0.9, lonDeg: 0 };
const CTX: MissionContext = { failuresEnabled: false, failureRisk: null, tutorial: false };
const C152 = AIRCRAFT_CATALOGUE.find((a) => a.id === 'cessna-152');
if (!C152) throw new Error('no cessna-152 in the catalogue');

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

function flown(catalogId: string, owned = true): RunAircraft {
  return { catalogId, ownedAircraftId: owned ? 'owned-1' : null, rentUsd: owned ? 0 : 130, condition: null };
}

function run(j: BoardJob = job(), aircraft: RunAircraft | null = flown('cessna-152'), over: Partial<ActiveRun> = {}): ActiveRun {
  return {
    job: j,
    acceptedAtMs: 1_000,
    forced: false,
    status: 'accepted',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: null,
    ...(aircraft ? { aircraft } : {}),
    ...over,
  };
}

function req<K extends MissionRequirement['kind']>(list: MissionRequirement[], kind: K): Extract<MissionRequirement, { kind: K }> | undefined {
  return list.find((r): r is Extract<MissionRequirement, { kind: K }> => r.kind === kind);
}

const details = (active: ActiveRun, ctx: MissionContext = CTX) => missionDetailsOf(active, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);

describe('missionDetailsOf', () => {
  it('a C152 on a 55 nm job: fuel equals the fuel model, the route and cargo come from the job', () => {
    const d = details(run());
    const input = { distanceNm: 55, aircraftClass: 1, catalogEntry: C152 };
    expect(d.fuel.expectedBurnKg).toBe(expectedBurnKg(input));
    expect(d.fuel.recommendedKg).toBe(recommendedFuelKg(input));
    expect(d.fuel.flowKgPerHour).toBe(fuelFlowKgPerHour(input));
    expect(d.fuel.expectedBurnKg).not.toBeNull();
    expect(d.fuel.reserveMinutes).toBe(balance.debrief.fuel.reserveMinutes);
    expect(d.fuel.contingencyFraction).toBe(balance.debrief.fuel.contingencyFraction);
    expect(d).toMatchObject({
      jobId: 'ZORG-0-1-ZDST',
      tier: 1,
      commodityId: 't1-herb-bales',
      origin: { code: 'ZORG', name: 'Origin Field' },
      destination: { code: 'ZDST', name: 'Destination Field' },
      distanceNm: 55,
      cargoKg: 60,
      payoutUsd: 640,
      xp: 30,
      aircraft: { catalogId: 'cessna-152', name: C152.name, class: 1, cargoKg: C152.cargoKg, rangeNm: C152.rangeNm, rented: false },
    });
    expect(req(d.requirements, 'aircraftClass')).toEqual({ kind: 'aircraftClass', requiredClass: 1, met: true });
    expect(req(d.requirements, 'cargoCapacity')).toEqual({ kind: 'cargoCapacity', cargoKg: 60, capacityKg: C152.cargoKg, met: true });
    expect(req(d.requirements, 'range')).toEqual({ kind: 'range', distanceNm: 55, rangeNm: C152.rangeNm, fuelStopNeeded: false });
  });

  it('a rental is flagged as rented', () => {
    expect(details(run(job(), flown('cessna-152', false))).aircraft?.rented).toBe(true);
  });

  it('an unknown class-4 aircraft: no aircraft, fuel and benchmark from the class placeholders (M8 item 4b), unknown checks', () => {
    const d = details(run(job({ requiredClass: 4, tier: 4, distanceNm: 400 }), flown('no-such-jet')));
    expect(d.aircraft).toBeNull();
    const burn = { distanceNm: 400, aircraftClass: 4, catalogEntry: null } as const;
    const expected = expectedBurnKg(burn);
    expect(expected).not.toBeNull();
    expect(d.fuel).toEqual({
      expectedBurnKg: expected,
      recommendedKg: recommendedFuelKg(burn),
      flowKgPerHour: fuelFlowKgPerHour(burn),
      reserveMinutes: balance.debrief.fuel.reserveMinutes,
      contingencyFraction: balance.debrief.fuel.contingencyFraction,
    });
    const benchmark = timeBenchmarkSec(400, 4);
    expect(benchmark).toBeCloseTo((400 / balance.classes[4].placeholderCruiseKt) * 3600 + balance.debrief.time.overheadSec, 9);
    expect(d.timing).toEqual({ deadlineAtMs: null, benchmarkSec: benchmark, slowAboveSec: benchmark! * balance.debrief.time.slowAboveFactor });
    expect(req(d.requirements, 'aircraftClass')?.met).toBeNull();
    expect(req(d.requirements, 'cargoCapacity')).toEqual({ kind: 'cargoCapacity', cargoKg: 60, capacityKg: null, met: null });
    expect(req(d.requirements, 'range')).toEqual({ kind: 'range', distanceNm: 400, rangeNm: null, fuelStopNeeded: null });
  });

  it('overweight: cargo above the capacity is not met; at the capacity it is', () => {
    expect(req(details(run(job({ cargoKg: C152.cargoKg + 1 }))).requirements, 'cargoCapacity')?.met).toBe(false);
    expect(req(details(run(job({ cargoKg: C152.cargoKg }))).requirements, 'cargoCapacity')?.met).toBe(true);
  });

  it('a class below the requirement is not met', () => {
    expect(req(details(run(job({ requiredClass: 2 }))).requirements, 'aircraftClass')).toEqual({ kind: 'aircraftClass', requiredClass: 2, met: false });
  });

  it('beyond range: a route longer than the range needs a fuel stop; exactly the range does not', () => {
    expect(req(details(run(job({ distanceNm: C152.rangeNm + 1 }))).requirements, 'range')?.fuelStopNeeded).toBe(true);
    expect(req(details(run(job({ distanceNm: C152.rangeNm }))).requirements, 'range')?.fuelStopNeeded).toBe(false);
  });

  it('a forced accept adds notAtOrigin; a normal one does not', () => {
    expect(req(details(run(job(), flown('cessna-152'), { forced: true })).requirements, 'notAtOrigin')).toEqual({ kind: 'notAtOrigin' });
    expect(req(details(run()).requirements, 'notAtOrigin')).toBeUndefined();
  });

  it('failureRisk appears only when failures are on and the host reports a risk', () => {
    const risk = { worstPart: 'gear' as const };
    expect(req(details(run(), { ...CTX, failuresEnabled: true, failureRisk: risk }).requirements, 'failureRisk')).toEqual({ kind: 'failureRisk', worstPart: 'gear' });
    expect(req(details(run(), { ...CTX, failuresEnabled: false, failureRisk: risk }).requirements, 'failureRisk')).toBeUndefined();
    expect(req(details(run(), { ...CTX, failuresEnabled: true, failureRisk: null }).requirements, 'failureRisk')).toBeUndefined();
  });

  it('arrival, crash and benchmark numbers equal balance', () => {
    const d = details(run());
    expect(req(d.requirements, 'arrival')).toEqual({ kind: 'arrival', radiusNm: balance.arrival.radiusNm, stoppedBelowKt: balance.tracker.stoppedGsKtBelow });
    expect(req(d.requirements, 'crashRule')).toEqual({ kind: 'crashRule', penaltyRadiusNm: balance.crash.normalPenaltyRadiusNm });
    expect(req(d.requirements, 'fuelStopsAllowed')).toEqual({ kind: 'fuelStopsAllowed' });
    const bench = timeBenchmarkSec(55, 1, DEFAULT_MISSION_DETAILS_CONFIG, C152.cruiseKt);
    expect(bench).not.toBeNull();
    expect(d.timing).toEqual({ deadlineAtMs: null, benchmarkSec: bench, slowAboveSec: (bench ?? 0) * balance.debrief.time.slowAboveFactor });
  });

  it('the first flight: the ceiling from balance, no crash rule; no aircraft uses the class baseline', () => {
    const d = details(run(job({ id: 'tutorial' }), null), { ...CTX, tutorial: true });
    expect(req(d.requirements, 'tutorialCeiling')).toEqual({ kind: 'tutorialCeiling', maxAglFt: balance.tutorial.ceilingFtAgl });
    expect(req(d.requirements, 'crashRule')).toBeUndefined();
    expect(d.aircraft).toBeNull();
    expect(d.fuel.expectedBurnKg).toBe(expectedBurnKg({ distanceNm: 55, aircraftClass: 1, catalogEntry: null }));
    expect(req(details(run()).requirements, 'tutorialCeiling')).toBeUndefined();
  });

  it('is deterministic and leaves the run untouched', () => {
    const active = run(job(), flown('cessna-152'), { forced: true });
    const before = JSON.stringify(active);
    const ctx: MissionContext = { failuresEnabled: true, failureRisk: { worstPart: 'engine' }, tutorial: false };
    expect(details(active, ctx)).toEqual(details(active, ctx));
    expect(JSON.stringify(active)).toBe(before);
  });

  it('every number is finite or null', () => {
    const walk = (v: unknown): void => {
      if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(details(run(job(), flown('cessna-152'), { forced: true }), { failuresEnabled: true, failureRisk: { worstPart: 'engine' }, tutorial: true }));
  });
});
