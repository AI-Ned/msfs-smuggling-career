import { balance } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type ActiveRun, type BoardAirport, type BoardJob, type DivertState, type JobRadar, type LatLon } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptHeatCallOf,
  acceptJob,
  answerHeatCallOf,
  applyFlightEvent,
  declineDivertCall,
  declineHeatCallOf,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  divertDue,
  expectedBurnKg,
  gradedLegDistanceNm,
  heatCallCandidates,
  heatCallDue,
  heatCallEligible,
  heatCallOf,
  heatCallRouteOf,
  heatCallSeedOf,
  initialRunState,
  logbookEntryOf,
  missionDetailsOf,
  noteHeatCallSample,
  noteRadarSample,
  parseHeatCallState,
  parseSavedRun,
  restoreRunState,
  planDivert,
  planHeatCall,
  ringRunHeatCall,
  savedRunOf,
  timeBenchmarkSec,
  type DestinationCandidate,
  type RadarSample,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// The heat call (M3 task 4d; deep dive §10 "Heat call" [C]). SYNTHETIC geometry on the 0° meridian:
// north(n) lies n nm north of 0°/0°, east(n, e) e nm east of north(n). The destination ring sits on
// the radar site ZBIG at north(118) (12 nm), over the destination at north(120).
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number): LatLon => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const east = (n: number, e: number): LatLon => ({ latDeg: n / NM_PER_DEG, lonDeg: e / (NM_PER_DEG * Math.cos(n / NM_PER_DEG / (180 / Math.PI))) });
const R = balance.radar;

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', ...north(0) };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(120) };
const RING: JobRadar = { siteCode: 'ZBIG', siteName: 'Big Field', centre: north(118), radiusNm: R.ringRadiusNm, type: 'destination' };
const ACROSS: JobRadar = { siteCode: 'ZMID', siteName: 'Mid Field', centre: north(60), radiusNm: R.ringRadiusNm, type: 'across' };

function cand(ident: string, pos: LatLon, over: Partial<DestinationCandidate> = {}): DestinationCandidate {
  return { ident, code: ident, name: `${ident} Field`, ...pos, kind: 'airport', runways: [{ lengthFt: 3000, surface: 'paved', lighted: true }], ...over };
}
/** 28 nm from the ring centre, 17 nm from where the call rings (north(107)). */
const ALT = cand('ZALT', north(90));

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
    distanceNm: 120,
    payoutUsd: 1_001,
    xp: 301,
    payVariance: 1,
    validation: 'msfs',
    radar: RING,
    ...over,
  };
}

/** The same job without a ring. */
function unwatched(): BoardJob {
  const { radar: _ring, ...rest } = job();
  return rest;
}

const sample = (atSec: number, northNm: number, aglFt: number, gsKt = 60): RadarSample => ({
  atMs: atSec * 1000,
  simRate: 1,
  paused: false,
  ...north(northNm),
  altAglFt: aglFt,
  groundSpeedKt: gsKt,
});
const clock = (atSec: number) => ({ atMs: atSec * 1000, paused: false, simRate: 1 });

function accepted(mode: 'normal' | 'challenging' = 'challenging', j: BoardJob = job(), careerId: string | null = 'career-heat'): RunEngineState {
  const r = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 10, mode, ...(careerId ? { divert: { careerId } } : {}) });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}
const apply = (s: RunEngineState, e: RunFlightEvent) => applyFlightEvent(s, e, DEFAULT_RUN_CONFIG);
const takeoff: RunFlightEvent = { type: 'TakeoffDetected', atMs: 1_000, ...ORIGIN };

/** Takeoff from the origin, then each sample into the radar watch and then the heat call clock (the host's order). */
function fly(s: RunEngineState, samples: readonly RadarSample[]): RunEngineState {
  let st = s.active?.status === 'airborne' ? s : apply(s, takeoff).state;
  for (const x of samples) st = noteHeatCallSample(noteRadarSample(st, x), clock(x.atMs / 1000));
  return st;
}
/** 1 nm unseen (outside the ring), 1 nm seen, then 0.5 nm seen: heat 1/3, then exactly 0.5. */
const TO_THIRD = [sample(10, 105, 2000), sample(70, 106.5, 2000)];
const TO_HALF = [...TO_THIRD, sample(100, 107, 2000)];
const AT = north(107);

function rung(s: RunEngineState = fly(accepted(), TO_HALF), candidates: DestinationCandidate[] = [ALT]): RunEngineState {
  expect(heatCallDue(s.active, AT)).toBe(true);
  return ringRunHeatCall(s, { candidates, level: 10, nowMs: 100_000, pos: AT, line: () => 'line' });
}
const offerId = (s: RunEngineState) => s.active!.heatCall!.offer!.id;

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return { takeoffAtMs: 1_000, takeoffPosition: ORIGIN, simAirborneSec: 3_600, fuelAtTakeoffKg: 100, fuelAtLandingKg: 80, touchdown: { vsFpm: 140, peakG: 1.2 }, crash: null, notTracked: false, ...over };
}
const stoppedAt = (p: LatLon, f: RunFlightRecord = flight()): RunFlightEvent => ({ type: 'Stopped', atMs: 900_000, ...p, flight: f });

describe('heat call: plan (M3 task 4d)', () => {
  it('balance: 50% [C]; chance 1, margin 2 nm, reach 50 nm [D]; expiry is the divert call\'s 180 s [D]', () => {
    expect([R.heatCallAt, R.heatCallChance, R.heatCallRingMarginNm, R.heatCallMaxNm, balance.divert.expirySec]).toEqual([0.5, 1, 2, 50, 180]);
  });

  it('a Challenging watched standard run plans it; Normal, no career, pickups, ops, templates and the tutorial never do', () => {
    expect(accepted().active?.heatCall).toMatchObject({ status: 'planned', atProgress: 0.5, offer: null });
    expect(accepted('normal').active?.heatCall).toBeUndefined();
    expect(accepted('challenging', job(), null).active?.heatCall).toBeUndefined();
    expect(accepted('challenging', unwatched()).active?.heatCall).toBeUndefined();
    // A pickup carrying a ring (never drawn by the board; asserted anyway).
    const pickup = accepted('challenging', job({ pickup: { ident: 'ZPCK', code: 'ZPCK', name: 'Pickup', ...north(30) } }));
    expect(pickup.active?.heatCall).toBeUndefined();
    for (const jobKind of ['pickup', 'specialOp', 'tutorial', 'hit', 'story'] as const) expect(heatCallEligible({ jobKind, watched: true }), jobKind).toBe(false);
    expect(heatCallEligible({ jobKind: 'standard', watched: false })).toBe(false);
    expect(heatCallEligible({ jobKind: 'standard', watched: true })).toBe(true);
  });

  it('the roll misses at chance 0, and the draw count never changes with eligibility (determinism)', () => {
    const seed = heatCallSeedOf('c', 'r');
    expect(planHeatCall(seed, { jobKind: 'standard', watched: true }, { ...DEFAULT_RUN_CONFIG, radar: { ...R, heatCallChance: 0 } })).toBeNull();
    const a = planHeatCall(seed, { jobKind: 'standard', watched: true });
    expect(planHeatCall(seed, { jobKind: 'standard', watched: true })).toEqual(a);
    expect(planHeatCall(heatCallSeedOf('c', 'other'), { jobKind: 'standard', watched: true })?.pick).not.toBe(a?.pick);
    expect(heatCallSeedOf('c', 'r')).not.toBe(heatCallSeedOf('c2', 'r'));
  });

  it('has its own stream: the divert plan of the same run is unchanged by the ring', () => {
    const level = 10;
    const withRing = acceptJob({ ...initialRunState(), career: { ...initialRunState().career, level } }, job(), { aircraft: ORIGIN, nowMs: 10, mode: 'challenging', divert: { careerId: 'c' } });
    const noRing = acceptJob({ ...initialRunState(), career: { ...initialRunState().career, level } }, unwatched(), { aircraft: ORIGIN, nowMs: 10, mode: 'challenging', divert: { careerId: 'c' } });
    if (!withRing.ok || !noRing.ok) throw new Error('accept');
    expect(withRing.state.active?.divert).toEqual(noRing.state.active?.divert);
    expect(planDivert(1, { level, jobKind: 'standard' })).toEqual(planDivert(1, { level, jobKind: 'standard' }));
  });
});

describe('heat call: when it rings', () => {
  it('is offered exactly at the 50% crossing with the ring over the destination', () => {
    const third = fly(accepted(), TO_THIRD);
    expect(third.active?.radarWatch?.heat).toBeCloseTo(1 / 3, 12);
    expect(heatCallDue(third.active, AT)).toBe(false);
    const half = fly(third, [sample(100, 107, 2000)]);
    expect(half.active?.radarWatch?.heat).toBeCloseTo(0.5, 12);
    const s = rung(half);
    expect(s.active?.heatCall).toMatchObject({ status: 'ringing', openSec: 0 });
    expect(s.active?.heatCall?.offer).toMatchObject({
      destination: { ident: 'ZALT', code: 'ZALT' },
      originalDestination: { ident: 'ZDST' },
      cashMultiplier: 1,
      basePayoutUsd: 1_001,
      payoutUsd: 1_001,
      line: 'line',
      rangAt: AT,
    });
    expect(heatCallOf(s.active)).toMatchObject({ kind: 'heatCall', status: 'ringing', payoutUsd: 1_001, cashMultiplier: 1, expiresInSec: 180 });
    // Only while airborne with a known position.
    expect(heatCallDue(half.active, null)).toBe(false);
    expect(heatCallDue({ ...half.active!, status: 'landed' }, AT)).toBe(false);
  });

  it('never for an across ring that doesn\'t contain the destination, however much heat', () => {
    const s = fly(accepted('challenging', job({ radar: ACROSS })), [sample(10, 59, 2000), sample(100, 60, 2000)]);
    expect(s.active?.radarWatch?.heat).toBeGreaterThanOrEqual(0.5);
    expect(heatCallDue(s.active, north(60))).toBe(false);
  });

  it('never when already spotted, on a Normal run, or when the watch is not tracking', () => {
    const spotted = fly(accepted(), [sample(10, 107, 2000), sample(200, 107, 2000)]);
    expect(spotted.active?.radarWatch?.spotted).toBe(true);
    expect(heatCallDue(spotted.active, AT)).toBe(false);
    const normal = fly(accepted('normal'), TO_HALF);
    expect(heatCallDue(normal.active, AT)).toBe(false);
    const slewed = apply(fly(accepted(), TO_HALF), { type: 'NotTracked', reason: 'slew', atMs: 5, ...AT }).state;
    expect(heatCallDue(slewed.active, AT)).toBe(false);
  });

  it('is deferred while a divert call is open and rings once it closes; a divert waits while the heat call is open', () => {
    const half = fly(accepted(), TO_HALF);
    const open: DivertState = {
      status: 'ringing',
      atProgress: 0.3,
      pick: 0,
      offer: { id: 'x#divert', destination: DEST, originalDestination: DEST, fromOriginalNm: 5, cashMultiplier: 1.15, basePayoutUsd: 1_001, payoutUsd: 1_151, line: null, rangAtMs: 1, rangAt: AT },
      openSec: 0,
      lastAtMs: null,
      pivot: null,
      acceptedAtMs: null,
      originalDistanceNm: null,
    };
    const busy: RunEngineState = { ...half, active: { ...half.active!, divert: open } };
    expect(heatCallDue(busy.active, AT)).toBe(false);
    const closed = declineDivertCall(busy, 'x#divert');
    expect(closed.ok).toBe(true);
    expect(heatCallDue(closed.state.active, AT)).toBe(true);
    // The other way round: a planned divert doesn't ring over an open heat call.
    const heat = rung(closed.state);
    const planned: ActiveRun = { ...heat.active!, divert: { ...open, status: 'planned', offer: null, atProgress: 0 } };
    expect(divertDue(planned, AT)).toBe(false);
    expect(divertDue({ ...planned, heatCall: { ...planned.heatCall!, status: 'declined' } }, AT)).toBe(true);
  });
});

describe('heat call: the alternate field', () => {
  const at = north(107);
  const pick = (cs: DestinationCandidate[], j: BoardJob = job(), level = 10) => heatCallCandidates({ job: j }, cs, level, at).map((c) => c.ident);

  it('outside the ring by the margin (inclusive), within reach of the aircraft (inclusive), sorted by ident', () => {
    const min = R.ringRadiusNm + R.heatCallRingMarginNm; // 14 nm from the centre at north(118)
    expect(pick([cand('ZEDG', north(118 - min - 1e-6)), cand('ZINS', north(118 - min + 0.01))])).toEqual(['ZEDG']);
    expect(pick([cand('ZFAR', north(107 - R.heatCallMaxNm - 0.01)), cand('ZNEA', north(107 - R.heatCallMaxNm + 1e-6))])).toEqual(['ZNEA']);
    expect(pick([cand('ZBBB', north(90)), cand('ZAAA', east(107, 20))])).toEqual(['ZAAA', 'ZBBB']);
  });

  it('never the radar site, the current destination, the origin or a heliport', () => {
    // The site of an across ring can lie outside its own ring; the destination is excluded even off-ring.
    const j = job({ radar: { ...ACROSS, siteCode: 'ZSIT' }, destination: { ...DEST, ...north(95) }, origin: { ...ORIGIN, ...north(100) } });
    expect(pick([cand('ZSIT', north(90)), cand('ZDST', north(95)), cand('ZORG', north(100)), cand('ZHEL', north(92), { kind: 'heliport' }), cand('ZOKK', north(91))], j)).toEqual(['ZOKK']);
  });

  it('a runway the job\'s class can use (the board\'s suitsClass)', () => {
    expect(pick([cand('ZSHT', north(90), { runways: [{ lengthFt: 300, surface: 'paved', lighted: true }] }), ALT])).toEqual(['ZALT']);
  });

  it('every pick is outside ring + margin, within reach, never the site or the destination (property over a grid)', () => {
    const grid: DestinationCandidate[] = [];
    for (let n = 60; n <= 170; n += 5) for (let e = -40; e <= 40; e += 10) grid.push(cand(`G${n}_${e}`, east(n, e)));
    const pool = heatCallCandidates({ job: job() }, grid, 10, at);
    expect(pool.length).toBeGreaterThan(5);
    for (const c of pool) {
      expect(haversineNm(c, RING.centre)).toBeGreaterThanOrEqual(R.ringRadiusNm + R.heatCallRingMarginNm);
      expect(haversineNm(c, at)).toBeLessThanOrEqual(R.heatCallMaxNm);
      expect(c.code).not.toBe(RING.siteCode);
      expect(c.ident).not.toBe(DEST.ident);
    }
    for (let i = 0; i < 20; i++) {
      const s = ringRunHeatCall(fly(accepted('challenging', job({ id: `j${i}` })), TO_HALF), { candidates: grid, level: 10, nowMs: 1, pos: at });
      const d = s.active?.heatCall?.offer?.destination;
      expect(d && pool.some((c) => c.ident === d.ident)).toBe(true);
    }
  });

  it('[D] no candidate: no call, and the offer is spent (it never rings later)', () => {
    const s = ringRunHeatCall(fly(accepted(), TO_HALF), { candidates: [cand('ZIN', north(110))], level: 10, nowMs: 1, pos: AT });
    expect(s.active?.heatCall).toMatchObject({ status: 'noCandidate', offer: null });
    expect(heatCallOf(s.active)).toBeNull();
    expect(heatCallDue(s.active, AT)).toBe(false);
    expect(ringRunHeatCall(s, { candidates: [ALT], level: 10, nowMs: 2, pos: AT })).toBe(s);
  });
});

describe('heat call: accept, decline, lapse', () => {
  it('accept: destination → alternate, heat 0 with tracking on, the dog-leg distance; pay, XP and the ring unchanged', () => {
    const s = rung();
    const answered = answerHeatCallOf(s, offerId(s));
    expect(answered.ok && answered.state.active?.heatCall?.status).toBe('answered');
    const pivot = north(107.2);
    const r = acceptHeatCallOf(answered.state, offerId(s), pivot, 200_000);
    if (!r.ok) throw new Error(r.reason);
    const a = r.state.active!;
    expect(a.job.destination).toEqual({ ident: 'ZALT', code: 'ZALT', name: 'ZALT Field', ...north(90) });
    expect(a.job.distanceNm).toBeCloseTo(haversineNm(ORIGIN, pivot) + haversineNm(pivot, ALT), 9);
    expect([a.job.payoutUsd, a.job.xp, a.job.radar]).toEqual([1_001, 301, RING]);
    expect(a.radarWatch).toMatchObject({ status: 'tracking', heat: 0, spotted: false });
    expect(a.heatCall).toMatchObject({ status: 'accepted', pivot, acceptedAtMs: 200_000, originalDistanceNm: 120 });
    expect(heatCallOf(a)).toBeNull();
    // Heat builds again from 0 inside the ring; the call is never offered a second time.
    // The watch's last sample was at 100 s: 45 s at 60 kt = 0.75 nm seen.
    const again = fly(r.state, [sample(145, 107, 2000)]);
    expect(again.active?.radarWatch?.heat).toBeCloseTo(0.25, 9);
    expect(heatCallDue(again.active, AT)).toBe(false);
    // Mission Details and the logbook name the destination under the ring.
    expect(missionDetailsOf(a, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { tutorial: false, failuresEnabled: false, failureRisk: null }).heatCall).toEqual({ originalDestination: { code: 'ZDST', name: 'Destination Field' } });
    expect(logbookEntryOf(a, { kind: 'abandoned', atMs: 5, legs: [] })).toMatchObject({ destinationCode: 'ZALT', heatCallFrom: 'ZDST' });
    expect(logbookEntryOf(rung().active!, { kind: 'abandoned', atMs: 5, legs: [] })).not.toHaveProperty('heatCallFrom');
  });

  it('completing at the alternate pays the same cash and base XP, grades on the dog-leg and adds the debrief row', () => {
    const s = rung();
    const pivot = north(107.2);
    const r = acceptHeatCallOf(s, offerId(s), pivot, 200_000);
    if (!r.ok) throw new Error(r.reason);
    // At the original destination the run doesn't complete any more (a stop en route).
    const short = apply(r.state, stoppedAt(DEST));
    expect(short.debrief).toBeNull();
    const done = apply(r.state, stoppedAt(ALT));
    expect(done.debrief).toMatchObject({ destinationCode: 'ZALT', cashUsd: 1_001, baseXp: 301, heatCall: { originalDestinationCode: 'ZDST', destinationCode: 'ZALT' } });
    expect(done.debrief).not.toHaveProperty('divert');
    expect(done.debrief?.radar).toMatchObject({ result: 'clean', multiplier: 1, cashUsd: 0, xp: 0 });
    // XP: base × (1 + the grade bonuses), nothing else (no heat call factor).
    const bonuses = done.debrief!.rows.reduce((sum, row) => sum + (row.kind === 'base' ? 0 : row.bonus), 0);
    expect(done.debrief?.totalXp).toBe(Math.round(301 * (1 + bonuses)));
    // Time and fuel benchmarks read the dog-leg (the job's distance and the graded leg through the pivot).
    const dogLeg = haversineNm(ORIGIN, pivot) + haversineNm(pivot, ALT);
    const time = done.debrief!.rows.find((row) => row.kind === 'time');
    const fuel = done.debrief!.rows.find((row) => row.kind === 'fuel');
    expect(time?.kind === 'time' && time.benchmarkSec).toBe(timeBenchmarkSec(dogLeg, 1, DEFAULT_RUN_CONFIG));
    expect(fuel?.kind === 'fuel' && fuel.expectedKg).toBeCloseTo(expectedBurnKg({ distanceNm: dogLeg, aircraftClass: 1, catalogEntry: null }, DEFAULT_RUN_CONFIG)!, 9);
    // The fuel grade's leg goes through the point where the call was taken.
    const route = heatCallRouteOf(r.state.active!);
    expect(route).toEqual({ pivot, atMs: 200_000 });
    expect(gradedLegDistanceNm(r.state.active!.job, [flight()], route)).toBeCloseTo(haversineNm(ORIGIN, pivot) + haversineNm(pivot, ALT), 9);
    // A leg that took off after the call goes straight.
    expect(gradedLegDistanceNm(r.state.active!.job, [flight({ takeoffAtMs: 300_000 })], route)).toBeCloseTo(haversineNm(ORIGIN, ALT), 9);
    expect(done.state.career.cashUsd).toBe(initialRunState().career.cashUsd + 1_001);
  });

  it('after an accepted divert: the dog-leg goes through both points, and the divert ×1.15 still pays', () => {
    const s = rung();
    const dPivot = north(50);
    const divert: DivertState = {
      status: 'accepted',
      atProgress: 0.3,
      pick: 0,
      offer: { id: 'x#divert', destination: DEST, originalDestination: { ...DEST, ident: 'ZOLD', code: 'ZOLD' }, fromOriginalNm: 5, cashMultiplier: 1.15, basePayoutUsd: 1_001, payoutUsd: 1_151, line: null, rangAtMs: 1, rangAt: dPivot },
      openSec: 0,
      lastAtMs: null,
      pivot: dPivot,
      acceptedAtMs: 50_000,
      originalDistanceNm: 118,
    };
    const both: RunEngineState = { ...s, active: { ...s.active!, divert } };
    const pivot = north(107.2);
    const r = acceptHeatCallOf(both, offerId(s), pivot, 200_000);
    if (!r.ok) throw new Error(r.reason);
    expect(r.state.active?.job.distanceNm).toBeCloseTo(haversineNm(ORIGIN, dPivot) + haversineNm(dPivot, pivot) + haversineNm(pivot, ALT), 9);
    const route = heatCallRouteOf(r.state.active!);
    expect(route).toEqual({ pivot, atMs: 200_000, prior: { pivot: dPivot, atMs: 50_000 } });
    expect(gradedLegDistanceNm(r.state.active!.job, [flight()], route)).toBeCloseTo(haversineNm(ORIGIN, dPivot) + haversineNm(dPivot, pivot) + haversineNm(pivot, ALT), 9);
    const done = apply(r.state, stoppedAt(ALT));
    expect(done.debrief).toMatchObject({ cashUsd: Math.round(1_001 * 1.15), heatCall: { originalDestinationCode: 'ZDST', destinationCode: 'ZALT' }, divert: { originalDestinationCode: 'ZOLD' } });
  });

  it('[D] a divert that hasn\'t rung never rings after an accepted heat call', () => {
    const s = rung();
    const r = acceptHeatCallOf(s, offerId(s), AT, 200_000);
    if (!r.ok) throw new Error(r.reason);
    const planned: ActiveRun = {
      ...r.state.active!,
      divert: { status: 'planned', atProgress: 0, pick: 0, offer: null, openSec: 0, lastAtMs: null, pivot: null, acceptedAtMs: null, originalDistanceNm: null },
    };
    expect(divertDue(planned, AT)).toBe(false);
  });

  it('a Challenging crash anywhere after accepting still fails the job, against the new destination', () => {
    const s = rung();
    const r = acceptHeatCallOf(s, offerId(s), AT, 200_000);
    if (!r.ok) throw new Error(r.reason);
    const crash = apply(r.state, { type: 'CrashDetected', atMs: 300_000, kind: 'hardLanding', ...north(60) });
    expect(crash.crash).toMatchObject({ jobFailed: true, destinationCode: 'ZALT', mode: 'challenging' });
    expect(crash.state.active).toBeNull();
  });

  it('decline: nothing changes and it never comes back; answering or accepting it later is refused', () => {
    const s = rung();
    const d = declineHeatCallOf(s, offerId(s));
    if (!d.ok) throw new Error(d.reason);
    expect(d.state.active?.heatCall?.status).toBe('declined');
    expect(d.state.active?.job).toEqual(s.active?.job);
    expect(d.state.active?.radarWatch).toEqual(s.active?.radarWatch);
    expect(heatCallDue(fly(d.state, [sample(110, 107, 2000)]).active, AT)).toBe(false);
    expect(acceptHeatCallOf(d.state, offerId(s), AT, 1)).toMatchObject({ ok: false, reason: 'notOpen' });
    expect(acceptHeatCallOf(s, 'nope', AT, 1)).toMatchObject({ ok: false, reason: 'wrongOffer' });
  });

  it('lapse: 180 s of airborne sim time (inclusive), a touchdown, a crash, or SPOTTED; never re-offered', () => {
    const s = rung();
    // Low and outside the ring so heat only cools while the clock runs.
    const low = (t: number) => sample(t, 100, 300);
    const t179 = fly(s, [low(100), low(279)]);
    expect(t179.active?.heatCall?.status).toBe('ringing');
    const t180 = fly(t179, [low(280)]);
    expect(t180.active?.heatCall?.status).toBe('expired');
    expect(heatCallDue(t180.active, AT)).toBe(false);
    expect(apply(s, { type: 'TouchdownDetected', atMs: 5, ...AT, vsFpm: 100, peakG: 1.1 } as RunFlightEvent).state.active?.heatCall?.status).toBe('expired');
    // SPOTTED while it rings: accepting can't clear anything any more.
    const spotted = fly(s, [sample(160, 108, 2000), sample(300, 108, 2000)]);
    expect(spotted.active?.radarWatch?.spotted).toBe(true);
    expect(spotted.active?.heatCall?.status).toBe('expired');
  });
});

describe('heat call: the destination lighting follows the move (M3 3b carry-over)', () => {
  const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
  const accept = (s: RunEngineState) => {
    const r = acceptHeatCallOf(s, offerId(s), AT, 200_000);
    if (!r.ok) throw new Error(r.reason);
    return r.state;
  };
  const litRun = () => fly(accepted('challenging', job({ destinationLighting: 'lit' })), TO_HALF);

  it('lit → unlit, lit → unknown (no lighting data on the runways), unlit → lit; Mission Details shows the new value', () => {
    const unlit = accept(rung(litRun(), [cand('ZALT', north(90), { runways: [{ lengthFt: 3000, surface: 'paved', lighted: false }] })]));
    expect(unlit.active?.job.destinationLighting).toBe('unlit');
    expect(missionDetailsOf(unlit.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx).destinationLighting).toBe('unlit');
    const unknown = accept(rung(litRun(), [cand('ZALT', north(90), { runways: [{ lengthFt: 3000, surface: 'paved' }] })]));
    expect(unknown.active?.job.destinationLighting).toBe('unknown');
    const lit = accept(rung(fly(accepted('challenging', job({ destinationLighting: 'unlit' })), TO_HALF), [ALT]));
    expect(lit.active?.heatCall?.offer?.destinationLighting).toBe('lit');
    expect(lit.active?.job.destinationLighting).toBe('lit');
  });

  it('an offer saved without the field reads unknown on accept, never the old value', () => {
    const s = rung(litRun());
    const saved = JSON.parse(JSON.stringify(savedRunOf(s))) as { active: { heatCall: { offer: Record<string, unknown> } } };
    delete saved.active.heatCall.offer['destinationLighting'];
    const back = parseSavedRun(saved)!;
    expect(back.active.heatCall?.status).toBe('ringing');
    expect(accept({ ...s, active: back.active }).active?.job.destinationLighting).toBe('unknown');
  });
});

describe('heat call: persistence', () => {
  it('a save round-trips every state; a malformed one reads as already offered', () => {
    const s = rung();
    const back = parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(s))));
    expect(back?.active.heatCall).toEqual(s.active?.heatCall);
    const r = acceptHeatCallOf(s, offerId(s), AT, 200_000);
    if (!r.ok) throw new Error(r.reason);
    expect(parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(r.state))))?.active.heatCall).toEqual(r.state.active?.heatCall);
    const raw = JSON.parse(JSON.stringify(savedRunOf(s))) as { active: Record<string, unknown> };
    for (const bad of [null, 'x', 7, { ...s.active!.heatCall, status: 'hot' }, { ...s.active!.heatCall, offer: null }]) {
      const copy = { ...raw, active: { ...raw.active, heatCall: bad } };
      const h = parseSavedRun(copy)?.active.heatCall;
      expect(h?.status, JSON.stringify(bad)).toBe('noCandidate');
      expect(heatCallDue({ ...s.active!, heatCall: h! }, AT)).toBe(false);
    }
    expect(parseHeatCallState(undefined).status).toBe('noCandidate');
    // A saved run without one (or without a ring) has none.
    const none = { ...raw, active: { ...raw.active, heatCall: undefined } };
    expect(parseSavedRun(JSON.parse(JSON.stringify(none)))?.active).not.toHaveProperty('heatCall');
  });

  it('a restart in flight lapses an open call (the watch is no longer tracking); on the ground it stays open', () => {
    const s = rung();
    const ledger = { cashUsd: 0, crashDebtUsd: 0, unknownCategories: [] };
    const inFlight = restoreRunState({ totals: null, run: JSON.parse(JSON.stringify(savedRunOf(s))) }, ledger);
    expect(inFlight.run).toBe('inFlight');
    expect(inFlight.state.active?.heatCall?.status).toBe('expired');
    expect(heatCallOf(inFlight.state.active)).toBeNull();
    const ground = { ...s, active: { ...s.active!, status: 'accepted' as const } };
    const onGround = restoreRunState({ totals: null, run: JSON.parse(JSON.stringify(savedRunOf(ground))) }, ledger);
    expect(onGround.state.active?.heatCall?.status).toBe('ringing');
  });

  it('determinism: the same run gives the same offer', () => {
    const grid = [ALT, cand('ZAL2', north(89)), cand('ZAL3', east(100, 20))];
    const a = ringRunHeatCall(fly(accepted(), TO_HALF), { candidates: grid, level: 10, nowMs: 1, pos: AT });
    const b = ringRunHeatCall(fly(accepted(), TO_HALF), { candidates: [...grid].reverse(), level: 10, nowMs: 1, pos: AT });
    expect(a.active?.heatCall).toEqual(b.active?.heatCall);
  });
});
