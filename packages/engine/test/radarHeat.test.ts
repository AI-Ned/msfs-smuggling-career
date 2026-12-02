import { balance, REWARD_CARDS } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  M_PER_NM,
  type ActiveRun,
  type BoardAirport,
  type BoardJob,
  type DivertState,
  type HeldCard,
  type JobRadar,
  type RadarWatch,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  crashPenaltyUsd,
  DEFAULT_HEAT_CONFIG,
  DEFAULT_RUN_CONFIG,
  INITIAL_RADAR_WATCH,
  initialRunState,
  isVisible,
  logbookEntryOf,
  noteRadarSample,
  parseRadarWatch,
  parseSavedRun,
  radarOnNotTracked,
  radarOnRestoreInFlight,
  radarOnTakeoff,
  radarResultOf,
  radarStatusOf,
  restoreRunState,
  savedRunOf,
  updateRadarWatch,
  type RadarSample,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Radar heat in flight (M3 task 4c; deep dive §10 [C]). SYNTHETIC geometry on the 0° meridian:
// north(n) lies n nm north of 0°/0°. The ring sits on north(60) with the balance radius.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(120) };
const RADAR: JobRadar = { siteCode: 'ZBIG', siteName: 'Big Field', centre: north(60), radiusNm: balance.radar.ringRadiusNm, type: 'across' };
const R = balance.radar;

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
    radar: RADAR,
    ...over,
  };
}

/** A sample `atSec` seconds in, at `northNm`, `aglFt` and `gsKt` (1×, not paused). */
const sample = (atSec: number, northNm: number, aglFt: number, gsKt: number, over: Partial<RadarSample> = {}): RadarSample => ({
  atMs: atSec * 1000,
  simRate: 1,
  paused: false,
  ...north(northNm),
  altAglFt: aglFt,
  groundSpeedKt: gsKt,
  ...over,
});

const TRACKING: RadarWatch = { ...INITIAL_RADAR_WATCH, status: 'tracking' };

/** Feeds samples to a watch. */
const feed = (w: RadarWatch, samples: readonly RadarSample[]): RadarWatch => samples.reduce((acc, s) => updateRadarWatch(acc, RADAR, s), w);

describe('heat: visibility (inside the ring AND strictly above 500 ft AGL [C])', () => {
  it('balance: 500 ft [C], 3 nm [C], cooling ×0.5 [D], ×0.75 [C]', () => {
    expect([R.minAglFt, R.fullHeatNm, R.coolFactor, R.spottedMultiplier]).toEqual([500, 3, 0.5, 0.75]);
  });

  it('500 ft AGL is not visible; 501 is; outside the ring never; on the ring edge yes', () => {
    expect(isVisible(sample(0, 60, 500, 100), RADAR)).toBe(false);
    expect(isVisible(sample(0, 60, 501, 100), RADAR)).toBe(true);
    expect(isVisible(sample(0, 60 - R.ringRadiusNm - 0.01, 5000, 100), RADAR)).toBe(false);
    expect(isVisible(sample(0, 60 - R.ringRadiusNm + 0.001, 5000, 100), RADAR)).toBe(true);
    expect(isVisible({ latDeg: null, lonDeg: 0, altAglFt: 2000 }, RADAR)).toBe(false);
    expect(isVisible({ ...north(60), altAglFt: null }, RADAR)).toBe(false);
  });

  it('a sample at 500 ft cools; at 501 ft it heats', () => {
    const start = feed(TRACKING, [sample(0, 60, 2000, 60), sample(60, 60, 2000, 60)]); // 1 nm seen
    expect(start.heat).toBeCloseTo(1 / 3, 12);
    expect(updateRadarWatch(start, RADAR, sample(120, 60, 500, 60)).heat).toBeCloseTo(1 / 3 - 0.5 / 3, 12);
    expect(updateRadarWatch(start, RADAR, sample(120, 60, 501, 60)).heat).toBeCloseTo(2 / 3, 12);
  });
});

describe('heat: build, cool, clamp, latch', () => {
  it('exactly 3 nm flown while visible is SPOTTED; 2.99 nm is not', () => {
    // 60 kt for 60 s = 1 nm a sample.
    const two = feed(TRACKING, [0, 60, 120].map((t) => sample(t, 60, 2000, 60)));
    expect(two.heat).toBeCloseTo(2 / 3, 12);
    expect(two.spotted).toBe(false);
    const three = updateRadarWatch(two, RADAR, sample(180, 60, 2000, 60));
    expect(three).toMatchObject({ spotted: true, heat: 1, spottedAtMs: 180_000, status: 'tracking' });
    // One sample of 3 nm (180 kt × 60 s), and one of 2.99 nm.
    expect(feed(TRACKING, [sample(0, 60, 2000, 180), sample(60, 60, 2000, 180)]).spotted).toBe(true);
    expect(feed(TRACKING, [sample(0, 60, 2000, 179.4), sample(60, 60, 2000, 179.4)]).spotted).toBe(false);
  });

  it('cooling runs at half the build rate, distance-based', () => {
    const hot = feed(TRACKING, [sample(0, 60, 2000, 120), sample(60, 60, 2000, 120)]); // 2 nm seen
    expect(hot.heat).toBeCloseTo(2 / 3, 12);
    const cooled = updateRadarWatch(hot, RADAR, sample(120, 60, 300, 120)); // 2 nm unseen
    expect(cooled.heat).toBeCloseTo(2 / 3 - (0.5 * 2) / 3, 12);
    expect(cooled.visible).toBe(false);
  });

  it('clamps to [0, 1]: no negative heat, and a long visible stretch stops at 1', () => {
    expect(feed(TRACKING, [sample(0, 0, 3000, 200), sample(600, 0, 3000, 200)]).heat).toBe(0);
    const big = feed(TRACKING, [sample(0, 60, 3000, 300), sample(600, 60, 3000, 300)]);
    expect(big.heat).toBe(1);
  });

  it('the latch survives cooling (heat stays 1, SPOTTED)', () => {
    const spotted = feed(TRACKING, [sample(0, 60, 2000, 180), sample(60, 60, 2000, 180)]);
    const later = feed(spotted, [sample(120, 0, 300, 200), sample(1200, 0, 300, 200)]);
    expect(later).toBe(spotted);
    expect(later).toMatchObject({ spotted: true, heat: 1, spottedAtMs: 60_000 });
  });

  it('pauses count nothing; ×4 sim rate counts four times the wall time', () => {
    const paused = feed(TRACKING, [sample(0, 60, 2000, 60), sample(60, 60, 2000, 60, { paused: true })]);
    expect(paused.heat).toBe(0);
    const x4 = feed(TRACKING, [sample(0, 60, 2000, 60), sample(15, 60, 2000, 60, { simRate: 4 })]); // 15 s × 4 = 1 nm
    expect(x4.heat).toBeCloseTo(1 / 3, 12);
  });

  it('a waiting or invalid watch counts nothing', () => {
    const s = [sample(0, 60, 2000, 180), sample(60, 60, 2000, 180)];
    expect(feed(INITIAL_RADAR_WATCH, s)).toBe(INITIAL_RADAR_WATCH);
    const invalid: RadarWatch = { ...INITIAL_RADAR_WATCH, status: 'invalid' };
    expect(feed(invalid, s)).toBe(invalid);
  });
});

describe('heat: start and invalidation', () => {
  it('the first takeoff within the origin radius starts it; elsewhere it is invalid; later takeoffs change nothing', () => {
    expect(radarOnTakeoff(INITIAL_RADAR_WATCH, north(balance.board.originMaxNm), ORIGIN).status).toBe('tracking');
    expect(radarOnTakeoff(INITIAL_RADAR_WATCH, north(balance.board.originMaxNm + 0.01), ORIGIN).status).toBe('invalid');
    const hot: RadarWatch = { ...TRACKING, heat: 0.5 };
    expect(radarOnTakeoff(hot, north(100), ORIGIN)).toBe(hot);
  });

  it('a slew or a mid-flight join invalidates; a disconnect only breaks continuity; SPOTTED stays', () => {
    const hot: RadarWatch = { ...TRACKING, heat: 0.5, lastAtMs: 1, visible: true };
    expect(radarOnNotTracked(hot, 'slew')).toMatchObject({ status: 'invalid', heat: 0.5 });
    expect(radarOnNotTracked(hot, 'joinedAirborne').status).toBe('invalid');
    expect(radarOnNotTracked(hot, 'disconnected')).toMatchObject({ status: 'tracking', heat: 0.5, lastAtMs: null, visible: false });
    const spotted: RadarWatch = { ...TRACKING, heat: 1, spotted: true, spottedAtMs: 5 };
    expect(radarOnNotTracked(spotted, 'slew')).toBe(spotted);
  });

  it('a restart mid-flight invalidates unless spotted', () => {
    expect(radarOnRestoreInFlight({ ...TRACKING, heat: 0.9 }).status).toBe('invalid');
    expect(radarOnRestoreInFlight({ ...TRACKING, heat: 1, spotted: true, spottedAtMs: 5 })).toMatchObject({ spotted: true, status: 'tracking' });
  });

  it('results: spotted, clean (tracked to the end), not tracked (invalid or never started)', () => {
    expect(radarResultOf({ ...TRACKING, heat: 1, spotted: true, spottedAtMs: 1 })).toBe('spotted');
    expect(radarResultOf({ ...TRACKING, heat: 0.99 })).toBe('clean');
    expect(radarResultOf({ ...INITIAL_RADAR_WATCH, status: 'invalid' })).toBe('notTracked');
    expect(radarResultOf(INITIAL_RADAR_WATCH)).toBe('notTracked');
    expect(radarResultOf(undefined)).toBe('notTracked');
  });
});

// ---- the run ----

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return { takeoffAtMs: 1_000, takeoffPosition: ORIGIN, simAirborneSec: 3_600, fuelAtTakeoffKg: 100, fuelAtLandingKg: 80, touchdown: { vsFpm: 140, peakG: 1.2 }, crash: null, notTracked: false, ...over };
}
const takeoff = (pos: { latDeg: number; lonDeg: number } = ORIGIN): RunFlightEvent => ({ type: 'TakeoffDetected', atMs: 1_000, latDeg: pos.latDeg, lonDeg: pos.lonDeg });
const stopped = (f: RunFlightRecord = flight()): RunFlightEvent => ({ type: 'Stopped', atMs: 900_000, ...DEST, flight: f });

function accepted(mode: 'normal' | 'challenging' = 'challenging', j: BoardJob = job()): RunEngineState {
  const r = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 10, mode });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}
const apply = (s: RunEngineState, e: RunFlightEvent, held: readonly HeldCard[] = []) => applyFlightEvent(s, e, DEFAULT_RUN_CONFIG, undefined, held);
/** Takeoff from the origin, then `samples`. */
function flown(s: RunEngineState, samples: readonly RadarSample[], from: { latDeg: number; lonDeg: number } = ORIGIN): RunEngineState {
  return samples.reduce((acc, x) => noteRadarSample(acc, x), apply(s, takeoff(from)).state);
}
const SPOTTING = [sample(10, 60, 2000, 180), sample(70, 60, 2000, 180)];
const CLEAN_LOW = [sample(10, 60, 300, 180), sample(70, 60, 300, 180)];

function held(cardId: string): HeldCard {
  const c = REWARD_CARDS.find((x) => x.id === cardId)!;
  if (c.kind === 'immediate') throw new Error('immediate');
  return { id: `o1#${cardId}`, cardId, kind: c.kind, effect: c.effect, pickedAtMs: 1 };
}

describe('the run: heat, pay chain, crash, persistence', () => {
  it('a Challenging run starts waiting; no heat before the origin takeoff', () => {
    const s = accepted();
    expect(s.active?.radarWatch).toEqual(INITIAL_RADAR_WATCH);
    const before = SPOTTING.reduce((acc, x) => noteRadarSample(acc, x), s);
    expect(before).toBe(s);
    expect(radarStatusOf(before.active)?.status).toBe('waiting');
  });

  it('a Normal run never builds heat (no ring, no watch, no pill)', () => {
    const s = accepted('normal');
    expect(s.active?.radarWatch).toBeUndefined();
    const after = flown(s, SPOTTING);
    expect(after.active?.radarWatch).toBeUndefined();
    expect(radarStatusOf(after.active)).toBeNull();
    const done = apply(after, stopped());
    expect(done.debrief?.cashUsd).toBe(1_001);
    expect(done.debrief).not.toHaveProperty('radar');
  });

  it('a first takeoff away from the origin: not tracked this job, nothing taken', () => {
    const s = flown(accepted(), SPOTTING, north(20));
    expect(s.active?.radarWatch?.status).toBe('invalid');
    expect(radarStatusOf(s.active)?.status).toBe('notTracked');
    const done = apply(s, stopped());
    expect(done.debrief?.cashUsd).toBe(1_001);
    expect(done.debrief?.radar).toEqual({ siteCode: 'ZBIG', result: 'notTracked', multiplier: 1, cashUsd: 0, xp: 0 });
  });

  it('a slew during the run invalidates; one after SPOTTED does not', () => {
    const slew: RunFlightEvent = { type: 'NotTracked', reason: 'slew', atMs: 5, ...north(10) };
    const s = apply(flown(accepted(), [sample(10, 0, 300, 100)]), slew).state;
    expect(s.active?.radarWatch?.status).toBe('invalid');
    const spotted = apply(flown(accepted(), SPOTTING), slew).state;
    expect(spotted.active?.radarWatch?.spotted).toBe(true);
    // A NotTracked without a reason (older callers) only breaks continuity.
    const plain = apply(flown(accepted(), [sample(10, 0, 300, 100)]), { type: 'NotTracked', atMs: 5, ...north(10) }).state;
    expect(plain.active?.radarWatch?.status).toBe('tracking');
  });

  it('SPOTTED takes ×0.75 off cash and XP exactly once; the debrief row says how much', () => {
    const done = apply(flown(accepted(), SPOTTING), stopped());
    const clean = apply(flown(accepted(), CLEAN_LOW), stopped());
    expect(clean.debrief?.radar).toEqual({ siteCode: 'ZBIG', result: 'clean', multiplier: 1, cashUsd: 0, xp: 0 });
    expect(done.debrief?.cashUsd).toBe(Math.round(1_001 * 0.75));
    expect(done.debrief?.totalXp).toBe(Math.round(clean.debrief!.totalXp * 0.75));
    expect(done.debrief?.radar).toEqual({
      siteCode: 'ZBIG',
      result: 'spotted',
      multiplier: 0.75,
      cashUsd: Math.round(1_001 * 0.75) - 1_001,
      xp: Math.round(clean.debrief!.totalXp * 0.75) - clean.debrief!.totalXp,
    });
    expect(done.state.career.cashUsd).toBe(Math.round(1_001 * 0.75));
    expect(done.state.career.totalXp).toBe(done.debrief?.totalXp);
  });

  it('stacks after the divert ×1.15 and the reward cards (Double Down, Night School)', () => {
    const s = flown(accepted(), SPOTTING);
    const a = s.active!;
    const divert: DivertState = {
      status: 'accepted',
      atProgress: 0.5,
      pick: 0,
      offer: {
        id: 'x#divert',
        destination: DEST,
        originalDestination: { ...DEST, ident: 'ZOLD', code: 'ZOLD' },
        fromOriginalNm: 20,
        cashMultiplier: 1.15,
        basePayoutUsd: 1_001,
        payoutUsd: 1_151,
        line: null,
        rangAtMs: 1,
        rangAt: north(50),
      },
      openSec: 0,
      lastAtMs: null,
      pivot: north(50),
      acceptedAtMs: 2,
      originalDistanceNm: 120,
    };
    const diverted: RunEngineState = { ...s, active: { ...a, divert } as ActiveRun };
    const cards = [held('double-down'), held('night-school')];
    const spotted = apply(diverted, stopped(), cards);
    const notSpotted = apply({ ...diverted, active: { ...diverted.active!, radarWatch: { ...TRACKING } } }, stopped(), cards);
    const afterDivert = Math.round(1_001 * 1.15);
    const afterCards = Math.round(afterDivert * balance.rewardCards.payoutMultiplier);
    expect(notSpotted.debrief?.cashUsd).toBe(afterCards);
    expect(spotted.debrief?.cashUsd).toBe(Math.round(afterCards * 0.75));
    expect(spotted.debrief?.totalXp).toBe(Math.round(notSpotted.debrief!.totalXp * 0.75));
    expect(spotted.debrief?.radar?.cashUsd).toBe(Math.round(afterCards * 0.75) - afterCards);
    expect(spotted.cardsUsed.map((c) => c.cardId).sort()).toEqual(['double-down', 'night-school']);
  });

  it('a crash keeps its penalty on the job payout (no radar cut)', () => {
    const s = flown(accepted(), SPOTTING);
    const crash = apply(s, { type: 'CrashDetected', kind: 'hardLanding', atMs: 99, ...north(50) });
    expect(crash.crash?.jobFailed).toBe(true);
    expect(crash.crash?.penaltyUsd).toBe(crashPenaltyUsd(job()));
  });

  it('the logbook names the site and the result, whatever ended the run', () => {
    const s = flown(accepted(), SPOTTING);
    expect(logbookEntryOf(s.active!, { kind: 'abandoned', atMs: 5, legs: [] })).toMatchObject({ radarSite: 'ZBIG', radarResult: 'spotted' });
    const n = accepted('normal');
    expect(logbookEntryOf(n.active!, { kind: 'abandoned', atMs: 5, legs: [] })).not.toHaveProperty('radarSite');
  });

  it('a save round-trips the watch; a malformed or missing block reads as invalid, never spotted', () => {
    const s = flown(accepted(), [sample(10, 60, 2000, 60), sample(70, 60, 2000, 60)]);
    const back = parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(s))));
    expect(back?.active.radarWatch).toEqual(s.active?.radarWatch);
    const raw = JSON.parse(JSON.stringify(savedRunOf(s))) as { active: Record<string, unknown> };
    for (const bad of [undefined, null, 'x', { ...s.active!.radarWatch, heat: 2 }, { ...s.active!.radarWatch, status: 'hot' }, { ...s.active!.radarWatch, spotted: true }]) {
      const copy = { ...raw, active: { ...raw.active, radarWatch: bad } };
      expect(parseSavedRun(copy)?.active.radarWatch, JSON.stringify(bad)).toEqual({ ...INITIAL_RADAR_WATCH, status: 'invalid' });
    }
    expect(parseRadarWatch({ ...INITIAL_RADAR_WATCH, status: 'tracking', heat: 1, spotted: true, spottedAtMs: 3 }).spotted).toBe(true);
  });

  it('a restart with the run airborne: invalid unless spotted, which survives', () => {
    const ledger = { cashUsd: 0, crashDebtUsd: 0, unknownCategories: [] };
    const mid = flown(accepted(), [sample(10, 60, 2000, 60), sample(70, 60, 2000, 60)]);
    const r1 = restoreRunState({ totals: null, run: JSON.parse(JSON.stringify(savedRunOf(mid))) }, ledger);
    expect(r1.run).toBe('inFlight');
    expect(r1.state.active?.radarWatch?.status).toBe('invalid');
    expect(apply(r1.state, stopped()).debrief?.cashUsd).toBe(1_001);
    const hot = flown(accepted(), SPOTTING);
    const r2 = restoreRunState({ totals: null, run: JSON.parse(JSON.stringify(savedRunOf(hot))) }, ledger);
    expect(r2.state.active?.radarWatch).toMatchObject({ spotted: true, heat: 1 });
    expect(apply(r2.state, stopped()).debrief?.cashUsd).toBe(Math.round(1_001 * 0.75));
    // On the ground (not airborne) a restart keeps tracking.
    const ground = { ...mid, active: { ...mid.active!, status: 'accepted' as const } };
    const r3 = restoreRunState({ totals: null, run: JSON.parse(JSON.stringify(savedRunOf(ground))) }, ledger);
    expect(r3.state.active?.radarWatch?.status).toBe('tracking');
  });

  it('the pill: waiting, clear, seen, heat, spotted, not tracked', () => {
    const at = (w: RadarWatch) => radarStatusOf({ job: job(), radarWatch: w }, DEFAULT_HEAT_CONFIG)?.status;
    expect(at(INITIAL_RADAR_WATCH)).toBe('waiting');
    expect(at(TRACKING)).toBe('clear');
    expect(at({ ...TRACKING, heat: 0.2, visible: true })).toBe('seen');
    expect(at({ ...TRACKING, heat: 0.2 })).toBe('heat');
    expect(at({ ...TRACKING, heat: 1, spotted: true, spottedAtMs: 1 })).toBe('spotted');
    expect(at({ ...INITIAL_RADAR_WATCH, status: 'invalid' })).toBe('notTracked');
    expect(radarStatusOf({ job: job(), radarWatch: TRACKING })).toEqual({ status: 'clear', siteCode: 'ZBIG', heat: 0, spottedMultiplier: 0.75 });
    expect(radarStatusOf(null)).toBeNull();
  });
});
