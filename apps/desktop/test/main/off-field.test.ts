import { balance, MODIFIERS } from '@smuggler/content';
import { jobModifierOf, type LandingSiteField, type RunFlightEvent } from '@smuggler/engine';
import { destinationPoint, EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardAirport, type BoardJob, type LatLon, type TelemetrySample } from '@smuggler/shared';
import { describe, expect, it, vi } from 'vitest';
import type { LandingFieldsLookup } from '../../src/main/run/landing-fields';
import { RunService } from '../../src/main/run/run-service';

// Off-field drops (2026-12-02) through the RunService: an off-field job's stop is
// judged against the airports near it (the host's landingFields lookup over
// airports.db). Samples and events are hand-built (synthetic), not recorded in MSFS.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination', latDeg: 60 / NM_PER_DEG, lonDeg: 0 };
const T0 = Date.UTC(2027, 0, 1, 16, 0, 0);
const DROP = jobModifierOf(MODIFIERS.find((m) => m.id === 'offField')!, 20);
const RUNWAY_FIELD: LandingSiteField = {
  code: 'ZDST',
  latDeg: DEST.latDeg,
  lonDeg: DEST.lonDeg,
  runways: [{ le: destinationPoint(DEST, 270, 0.4), he: destinationPoint(DEST, 90, 0.4), widthFt: 100, lengthFt: 4860 }],
};

function sampleAt(pos: LatLon, over: Partial<TelemetrySample> = {}): TelemetrySample {
  return {
    receivedAtMs: T0,
    ...pos,
    altMslFt: 1000,
    altAglFt: 1000,
    headingTrueDeg: 0,
    groundSpeedKt: 90,
    verticalSpeedFpm: 0,
    gForce: 1,
    onGround: false,
    touchdownNormalVelocityFpm: null,
    simRate: 1,
    fuelTotalKg: 100,
    windSpeedKt: 5,
    visibilityM: 30_000,
    precip: 'none',
    simZuluMs: T0,
    title: 'Any Aircraft',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
    engineType: 'piston',
    ...over,
  };
}

function job(id: string, drop: boolean): BoardJob {
  return {
    id,
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: haversineNm(ORIGIN, DEST),
    payoutUsd: 640,
    xp: 300,
    payVariance: 1,
    validation: 'msfs',
    ...(drop ? { modifier: DROP } : {}),
  };
}

function setup(jobs: BoardJob[], landingFields?: LandingFieldsLookup) {
  const logs: string[] = [];
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    onUpdate: () => {},
    now: () => T0,
    log: (m) => logs.push(m),
    ...(landingFields ? { landingFields } : {}),
  });
  run.noteTracker(sampleAt(ORIGIN, { onGround: true, altAglFt: 0, groundSpeedKt: 0 }), []);
  return { run, logs };
}

/** Accept, take off, ten airborne seconds, (touch down at `touchdown`,) then stop at `stop`. */
function flyAndStop(run: RunService, id: string, stop: LatLon, touchdown?: LatLon): void {
  expect(run.accept(id)).toMatchObject({ ok: true });
  run.noteTracker(sampleAt(ORIGIN), [{ type: 'TakeoffDetected', atMs: T0, ...ORIGIN }]);
  for (let t = 1; t <= 10; t++) run.noteTracker(sampleAt(ORIGIN, { receivedAtMs: T0 + t * 1000, simZuluMs: T0 + t * 1000 }), []);
  const stopped: RunFlightEvent = {
    type: 'Stopped',
    atMs: T0 + 60_000,
    ...stop,
    flight: { takeoffAtMs: T0, simAirborneSec: 1800, fuelAtTakeoffKg: 100, fuelAtLandingKg: 90, touchdown: { vsFpm: 45 }, crash: null, notTracked: false },
  };
  if (touchdown) {
    const td: RunFlightEvent = { type: 'TouchdownDetected', atMs: T0 + 50_000, ...touchdown };
    run.noteTracker(sampleAt(touchdown, { receivedAtMs: T0 + 50_000, onGround: true, groundSpeedKt: 50, altAglFt: 0 }), [td]);
  }
  run.noteTracker(sampleAt(stop, { receivedAtMs: T0 + 60_000, onGround: true, groundSpeedKt: 0, altAglFt: 0 }), [stopped]);
}

const modifierRow = (run: RunService) => run.getState().lastDebrief?.rows.find((r) => r.kind === 'modifier');

describe('RunService: off-field drops', () => {
  it('asks for the airports near the stop (searchNm) and pays the bonus off-field, 4 nm out', () => {
    const lookup = vi.fn<LandingFieldsLookup>(() => [RUNWAY_FIELD]);
    const { run } = setup([job('j1', true)], lookup);
    const stop = destinationPoint(DEST, 120, 4);
    flyAndStop(run, 'j1', stop);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0]![0]).toMatchObject({ latDeg: stop.latDeg, lonDeg: stop.lonDeg });
    expect(lookup.mock.calls[0]![1]).toBe(balance.offField.onAirport.searchNm);
    expect(run.getState().active).toBeNull();
    expect(modifierRow(run)).toMatchObject({ modifierId: 'offField', passed: true });
  });

  it('stopped on the runway: completes, the bonus misses as onAirport naming the field', () => {
    const { run } = setup([job('j1', true)], () => [RUNWAY_FIELD]);
    flyAndStop(run, 'j1', DEST);
    expect(modifierRow(run)).toMatchObject({ passed: false, reason: 'onAirport', landedOn: 'ZDST', bonus: 0 });
  });

  it('touched down on the runway, then taxied 300 m to the apron and stopped: asks near both points, onAirport', () => {
    // A lookup that only finds the field near its runway, so the stop alone would pass.
    const lookup = vi.fn<LandingFieldsLookup>((at) => (haversineNm(at, DEST) * M_PER_NM < 100 ? [RUNWAY_FIELD] : []));
    const { run } = setup([job('j1', true)], lookup);
    const apron = destinationPoint(DEST, 0, 300 / M_PER_NM);
    flyAndStop(run, 'j1', apron, DEST);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup.mock.calls.map((c) => c[0])).toEqual([
      { latDeg: DEST.latDeg, lonDeg: DEST.lonDeg },
      expect.objectContaining({ latDeg: apron.latDeg, lonDeg: apron.lonDeg }),
    ]);
    expect(modifierRow(run)).toMatchObject({ passed: false, reason: 'onAirport', landedOn: 'ZDST' });
  });

  it('an off-field touchdown and stop: asks near both points (both find the field, off its runway); the bonus is paid', () => {
    const lookup = vi.fn<LandingFieldsLookup>(() => [RUNWAY_FIELD]);
    const { run } = setup([job('j1', true)], lookup);
    const field = destinationPoint(DEST, 120, 4);
    flyAndStop(run, 'j1', destinationPoint(field, 120, 0.1), field);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(modifierRow(run)).toMatchObject({ passed: true });
  });

  it('a failed read logs and leaves the drop unjudged (noData); no lookup at all: the same', () => {
    const { run, logs } = setup([job('j1', true)], () => {
      throw new Error('disk gone');
    });
    flyAndStop(run, 'j1', destinationPoint(DEST, 0, 4));
    expect(modifierRow(run)).toMatchObject({ passed: false, reason: 'noData' });
    expect(logs.some((l) => l.includes('[offField]') && l.includes('disk gone'))).toBe(true);
    const none = setup([job('j2', true)]);
    flyAndStop(none.run, 'j2', destinationPoint(DEST, 0, 4));
    expect(modifierRow(none.run)).toMatchObject({ passed: false, reason: 'noData' });
  });

  it('any other job never asks, and its arrival stays 3 nm (4 nm out is a fuel stop)', () => {
    const lookup = vi.fn<LandingFieldsLookup>(() => []);
    const { run } = setup([job('j1', false)], lookup);
    flyAndStop(run, 'j1', destinationPoint(DEST, 0, 4));
    expect(lookup).not.toHaveBeenCalled();
    expect(run.getState().active?.stopsEnRoute).toBe(1);
  });

  it('Mission Details carry the 5 nm arrival and the drop rule', () => {
    const { run } = setup([job('j1', true)], () => []);
    expect(run.accept('j1')).toMatchObject({ ok: true });
    const req = run.getState().mission?.requirements ?? [];
    expect(req.find((r) => r.kind === 'arrival')).toMatchObject({ radiusNm: balance.offField.radiusNm });
    expect(req.find((r) => r.kind === 'offFieldDrop')).toEqual({ kind: 'offFieldDrop', radiusNm: balance.offField.radiusNm });
  });
});
