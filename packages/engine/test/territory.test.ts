import { balance, INDEPENDENCE_UNLOCK_ID, REWARD_CARDS, unlockById } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, PLAYER_INFLUENCE_ID, type BoardAirport, type BoardJob, type DivertState, type HeldCard, type InfluenceEntry, type JobRadar, type LatLon } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptHeatCallOf,
  acceptJob,
  airportControlOf,
  applyFlightEvent,
  applyTerritoryBonus,
  breakAwayLevel,
  crashPenaltyUsd,
  decayedValue,
  decayPerDayAt,
  DEFAULT_RUN_CONFIG,
  holdPerksOf,
  holdTierOf,
  influenceAt,
  influenceSideOf,
  initialRunState,
  isIndependent,
  landingGraceEntry,
  mergeInfluence,
  noteHeatCallSample,
  noteRadarSample,
  ringRunHeatCall,
  runInfluenceChanges,
  territoryBonusOf,
  territoryViewOf,
  type CrewRunEffects,
  type DecayContext,
  type DestinationCandidate,
  type RadarSample,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// M5 items 1, 2 and 5 (deep dive §7 [C], §1 break-away): influence, control, holds, decay, break-away, territory bonus.
// All airports and factions here are SYNTHETIC placeholders.

const T = balance.territory;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const P = PLAYER_INFLUENCE_ID;
const PATRON = 'patron-x';
const RIVAL = 'rival-y';
const CTX: DecayContext = { baseCode: 'ZBAS', homeCodesOf: (id) => (id === PATRON ? ['ZBAS'] : id === RIVAL ? ['ZRHM'] : []) };

const entry = (code: string, factionId: string, value: number, asOfMs = 0, graceUntilMs = asOfMs): InfluenceEntry => ({ code, factionId, value, asOfMs, graceUntilMs });
const valueOf = (list: readonly InfluenceEntry[], code: string, factionId: string) => list.find((e) => e.code === code && e.factionId === factionId)?.value;

describe('balance.territory (deep dive §7)', () => {
  it('[C] thresholds, gains, decay factors, perks and the bonus table; [D] −1/day after a 72 h grace', () => {
    expect(T.maxInfluence).toBe(100);
    expect([T.controlAtLeast, T.strongAtLeast, T.fortifiedAtLeast]).toEqual([10, 40, 75]);
    expect(T.gains).toEqual({
      missionOrigin: 10,
      missionDestination: 15,
      missionRivalAtDestination: -10,
      crewRunOrigin: 3,
      crewRunDestination: 5,
      crewRunRivalAtDestination: -5,
      turfWarPush: 20,
    });
    expect([T.decayPerDay, T.graceHours]).toEqual([1, 72]);
    expect([T.strongDecayFactor, T.fortifiedDecayFactor, T.rivalDecayFactor]).toEqual([0.5, 0, 0.5]);
    expect(T.perks.strong).toEqual({ buyDiscount: 0.03, sellBonus: 0.05, labBatchExtraUnits: 0 });
    expect(T.perks.fortified).toEqual({ buyDiscount: 0.07, sellBonus: 0.1, labBatchExtraUnits: 1 });
    expect(T.bonusTable.map((r) => r.minControlled)).toEqual([1, 6, 16, 31, 50]);
  });
});

describe('holds and control', () => {
  it('edges: 10 is controlled and 9.99 is not; 40 Strong, 39.99 controlled; 75 Fortified, 74.99 Strong', () => {
    expect(holdTierOf(9.99)).toBe('none');
    expect(holdTierOf(10)).toBe('controlled');
    expect(holdTierOf(39.99)).toBe('controlled');
    expect(holdTierOf(40)).toBe('strong');
    expect(holdTierOf(74.99)).toBe('strong');
    expect(holdTierOf(75)).toBe('fortified');
    expect(holdTierOf(100)).toBe('fortified');
  });

  it('the leader controls at ≥ 10; [D] a tie for the lead means nobody does', () => {
    expect(airportControlOf([{ factionId: P, value: 10 }, { factionId: RIVAL, value: 5 }])).toEqual({ controllerId: P, holdTier: 'controlled' });
    expect(airportControlOf([{ factionId: P, value: 9.5 }])).toEqual({ controllerId: null, holdTier: 'none' });
    expect(airportControlOf([{ factionId: RIVAL, value: 45 }, { factionId: P, value: 30 }])).toEqual({ controllerId: RIVAL, holdTier: 'strong' });
    expect(airportControlOf([{ factionId: P, value: 25 }, { factionId: RIVAL, value: 25 }])).toEqual({ controllerId: null, holdTier: 'none' });
    expect(airportControlOf([])).toEqual({ controllerId: null, holdTier: 'none' });
  });

  it('perks: Strong −3% buy / +5% sell; Fortified −7% / +10% and +1 lab unit; none below Strong', () => {
    expect(holdPerksOf('strong')).toEqual({ buyDiscount: 0.03, sellBonus: 0.05, labBatchExtraUnits: 0 });
    expect(holdPerksOf('fortified')).toEqual({ buyDiscount: 0.07, sellBonus: 0.1, labBatchExtraUnits: 1 });
    expect(holdPerksOf('controlled')).toBeNull();
    expect(holdPerksOf('none')).toBeNull();
  });
});

describe('break-away at L12 (deep dive §1 [C])', () => {
  it('the level comes from the unlock ladder: L12', () => {
    expect(unlockById(INDEPENDENCE_UNLOCK_ID)?.level).toBe(12);
    expect(breakAwayLevel()).toBe(12);
  });

  it('before L12 the runs build the patron; from L12 the player', () => {
    expect(isIndependent(11)).toBe(false);
    expect(influenceSideOf(1, PATRON)).toBe(PATRON);
    expect(influenceSideOf(11, PATRON)).toBe(PATRON);
    expect(isIndependent(12)).toBe(true);
    expect(influenceSideOf(12, PATRON)).toBe(P);
    expect(influenceSideOf(40, PATRON)).toBe(P);
  });

  it('what was built for the patron stays theirs; after L12 it is a rival hit at your destinations', () => {
    const pre = runInfluenceChanges([], { source: 'mission', gainerId: influenceSideOf(11, PATRON), originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 0 }, CTX);
    expect(pre).toEqual([entry('ZAAA', PATRON, 10, 0, 72 * HOUR), entry('ZBBB', PATRON, 15, 0, 72 * HOUR)]);
    const post = runInfluenceChanges(pre, { source: 'mission', gainerId: influenceSideOf(12, PATRON), originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: HOUR }, CTX);
    const all = mergeInfluence(pre, post);
    expect(valueOf(all, 'ZAAA', PATRON)).toBe(10); // origin: no rival hit
    expect(valueOf(all, 'ZAAA', P)).toBe(10);
    expect(valueOf(all, 'ZBBB', PATRON)).toBe(5); // destination: −10
    expect(valueOf(all, 'ZBBB', P)).toBe(15);
  });
});

describe('influence gains (deep dive §7 table)', () => {
  it('mission: origin +10, destination +15, a fresh 72 h grace at both', () => {
    const out = runInfluenceChanges([], { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 5_000 }, CTX);
    expect(out).toEqual([entry('ZAAA', P, 10, 5_000, 5_000 + 72 * HOUR), entry('ZBBB', P, 15, 5_000, 5_000 + 72 * HOUR)]);
  });

  it('every other faction at the destination: −10, floored at 0, its grace unchanged', () => {
    const before = [entry('ZBBB', RIVAL, 25, 0, 50 * HOUR), entry('ZBBB', 'rival-z', 4, 0, 0), entry('ZAAA', RIVAL, 30, 0, 50 * HOUR)];
    const out = runInfluenceChanges(before, { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: HOUR }, CTX);
    expect(out.find((e) => e.code === 'ZBBB' && e.factionId === RIVAL)).toEqual(entry('ZBBB', RIVAL, 15, HOUR, 50 * HOUR));
    expect(valueOf(out, 'ZBBB', 'rival-z')).toBe(0);
    // The origin's rival is untouched.
    expect(out.find((e) => e.code === 'ZAAA' && e.factionId === RIVAL)).toBeUndefined();
  });

  it('capped at the maximum: 95 + 15 = 100', () => {
    const out = runInfluenceChanges([entry('ZBBB', P, 95, 0, 100 * HOUR)], { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: HOUR }, CTX);
    expect(valueOf(out, 'ZBBB', P)).toBe(100);
  });

  it('landing twice flips a rival airport (§18.6): rival 20, you 0 → 15 vs 10 → 30 vs 0', () => {
    let all = [entry('ZBBB', RIVAL, 20, 0, 10 * DAY)];
    const run = (n: number) => runInfluenceChanges(all, { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: n * HOUR }, CTX);
    all = mergeInfluence(all, run(1));
    expect(airportControlOf(all.filter((e) => e.code === 'ZBBB')).controllerId).toBe(P);
    all = mergeInfluence(all, run(2));
    expect([valueOf(all, 'ZBBB', P), valueOf(all, 'ZBBB', RIVAL)]).toEqual([30, 0]);
  });

  it('crew runs (M6 hook): origin +3, destination +5, rivals −5', () => {
    const out = runInfluenceChanges([entry('ZBBB', RIVAL, 12, 0, 10 * DAY)], { source: 'crewRun', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 0 }, CTX);
    expect([valueOf(out, 'ZAAA', P), valueOf(out, 'ZBBB', P), valueOf(out, 'ZBBB', RIVAL)]).toEqual([3, 5, 7]);
  });

  it('[D] a turf war (M5 item 3 hook) replaces the gain with +20 into or out of that airport; none by default', () => {
    const into = runInfluenceChanges([], { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 0, turfWarCodes: ['ZBBB'] }, CTX);
    expect([valueOf(into, 'ZAAA', P), valueOf(into, 'ZBBB', P)]).toEqual([10, 20]);
    const outOf = runInfluenceChanges([], { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 0, turfWarCodes: ['ZAAA'] }, CTX);
    expect([valueOf(outOf, 'ZAAA', P), valueOf(outOf, 'ZBBB', P)]).toEqual([20, 15]);
  });

  it('M5 3b: the crew\'s turf defence adds to the push at a war airport only; the rival still takes −10 at the destination', () => {
    const into = runInfluenceChanges([entry('ZBBB', RIVAL, 40, 0, 10 * DAY)], {
      source: 'mission',
      gainerId: P,
      originCode: 'ZAAA',
      destinationCode: 'ZBBB',
      nowMs: 0,
      turfWarCodes: ['ZBBB'],
      turfDefence: { ZBBB: 10, ZAAA: 10 },
    }, CTX);
    // ZAAA is not under a war: its defence is ignored (+10 as usual); ZBBB: +20 push + 10 defence; the rival −10.
    expect([valueOf(into, 'ZAAA', P), valueOf(into, 'ZBBB', P), valueOf(into, 'ZBBB', RIVAL)]).toEqual([10, 30, 30]);
    // Crew runs never take the turf-war push (it is the player's missions').
    const crewRun = runInfluenceChanges([], { source: 'crewRun', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 0, turfWarCodes: ['ZBBB'], turfDefence: { ZBBB: 10 } }, CTX);
    expect(valueOf(crewRun, 'ZBBB', P)).toBe(5);
    // A bad defence figure adds nothing.
    const bad = runInfluenceChanges([], { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 0, turfWarCodes: ['ZBBB'], turfDefence: { ZBBB: Number.NaN } }, CTX);
    expect(valueOf(bad, 'ZBBB', P)).toBe(20);
  });

  it('a gain first applies the decay so far, then adds', () => {
    // 30 at t=0, grace ended at 0: 5 days at 1/day = 25, then +15 = 40.
    const out = runInfluenceChanges([entry('ZBBB', P, 30, 0, 0)], { source: 'mission', gainerId: P, originCode: 'ZAAA', destinationCode: 'ZBBB', nowMs: 5 * DAY }, CTX);
    expect(out.find((e) => e.code === 'ZBBB')).toEqual(entry('ZBBB', P, 40, 5 * DAY, 5 * DAY + 72 * HOUR));
  });
});

describe('decay with grace (deep dive §7)', () => {
  const at = (e: InfluenceEntry, ms: number, ctx: DecayContext = CTX) => influenceAt(e, ms, ctx);

  it('none during the 72 h grace (inclusive), then −1/day for the player', () => {
    const e = entry('ZAAA', P, 30, 0, 72 * HOUR);
    expect(at(e, 72 * HOUR)).toBe(30);
    expect(at(e, 72 * HOUR + DAY)).toBeCloseTo(29, 9);
    expect(at(e, 72 * HOUR + 10 * DAY)).toBeCloseTo(20, 9);
    expect(at(e, 72 * HOUR + 100 * DAY)).toBe(0);
    expect(decayPerDayAt(e, 72 * HOUR - 1, CTX)).toBe(0);
    expect(decayPerDayAt(e, 72 * HOUR + DAY, CTX)).toBe(1);
  });

  it('a controlled airport is lost after the grace and one point below 10', () => {
    const e = entry('ZAAA', P, 10, 0, 72 * HOUR);
    expect(holdTierOf(at(e, 72 * HOUR))).toBe('controlled');
    expect(holdTierOf(at(e, 72 * HOUR + 1))).toBe('none');
  });

  it('Strong decays at half speed, then full speed below 40', () => {
    const e = entry('ZAAA', P, 41, 0, 0);
    expect(at(e, 2 * DAY)).toBeCloseTo(40, 9); // 1 point at 0.5/day
    expect(at(e, 3 * DAY)).toBeCloseTo(39, 9); // then 1/day
    expect(decayPerDayAt(e, DAY, CTX)).toBe(0.5);
    expect(decayPerDayAt(e, 3 * DAY, CTX)).toBe(1);
  });

  it('Fortified never decays (exactly 75 stays 75); 74.99 decays at the Strong rate', () => {
    expect(at(entry('ZAAA', P, 75, 0, 0), 1000 * DAY)).toBe(75);
    expect(at(entry('ZAAA', P, 100, 0, 0), 1000 * DAY)).toBe(100);
    expect(at(entry('ZAAA', P, 74.99, 0, 0), 2 * DAY)).toBeCloseTo(73.99, 9);
  });

  it('base pinning: the player never decays at the base; a rival never on its home turf', () => {
    expect(at(entry('ZBAS', P, 20, 0, 0), 500 * DAY)).toBe(20);
    expect(at(entry('ZRHM', RIVAL, 20, 0, 0), 500 * DAY)).toBe(20);
    expect(at(entry('ZBAS', PATRON, 20, 0, 0), 500 * DAY)).toBe(20);
    // The player away from the base does decay.
    expect(at(entry('ZRHM', P, 20, 0, 0), 5 * DAY)).toBeCloseTo(15, 9);
  });

  it('rivals (and the patron) decay at half the player rate', () => {
    expect(at(entry('ZAAA', RIVAL, 20, 0, 0), 4 * DAY)).toBeCloseTo(18, 9);
    expect(at(entry('ZAAA', PATRON, 20, 0, 0), 4 * DAY)).toBeCloseTo(18, 9);
    // Strong and a rival: a quarter.
    expect(at(entry('ZAAA', RIVAL, 50, 0, 0), 4 * DAY)).toBeCloseTo(49, 9);
  });

  it('lab pinning (M7 hook): the player at a lab airport reads 100 and never decays; rival hits do not move it', () => {
    const lab: DecayContext = { ...CTX, labCodes: ['ZLAB'] };
    expect(at(entry('ZLAB', P, 12, 0, 0), 300 * DAY, lab)).toBe(100);
    expect(at(entry('ZLAB', RIVAL, 12, 0, 0), 4 * DAY, lab)).toBeCloseTo(10, 9);
    const view = territoryViewOf([], 0, lab, P);
    expect(view.airports[0]).toMatchObject({ code: 'ZLAB', controllerId: P, holdTier: 'fortified', yours: true });
    expect(view.airports[0]?.factions[0]).toMatchObject({ influence: 100, pinned: true, decayPerDay: 0 });
  });

  it('decay is a flow: reading at t1 and then t2 equals reading at t2 (through the band edges)', () => {
    const e = entry('ZAAA', P, 80, 0, 0);
    expect(decayedValue(80, 50, 1)).toBe(80); // Fortified holds
    const s = entry('ZAAA', P, 45, 0, 0);
    const direct = at(s, 30 * DAY);
    const step = { ...s, value: at(s, 7 * DAY), asOfMs: 7 * DAY };
    expect(at(step, 30 * DAY)).toBeCloseTo(direct, 9);
    // 45 → 40 takes 10 days at 0.5, then 20 days at 1: 20.
    expect(direct).toBeCloseTo(20, 9);
    expect(at(e, 30 * DAY)).toBe(80);
  });
});

describe('the territory view (Territory tab, Map)', () => {
  const entries = [
    entry('ZAAA', P, 50, 0, 10 * DAY),
    entry('ZBBB', P, 12, 0, 10 * DAY),
    entry('ZBBB', RIVAL, 11, 0, 10 * DAY),
    entry('ZCCC', RIVAL, 30, 0, 10 * DAY),
    entry('ZCCC', P, 5, 0, 10 * DAY),
    entry('ZDDD', RIVAL, 20, 0, 10 * DAY),
    entry('ZEEE', P, 0, 0, 0),
  ];

  it('controller, hold, perks, yours and [D] challenged ("under pressure"); highest total first; zero entries left out', () => {
    const v = territoryViewOf(entries, DAY, CTX, P, (code) => (code === 'ZAAA' ? { name: 'Alpha Field', latDeg: 1, lonDeg: 2 } : null));
    expect(v.airports.map((a) => a.code)).toEqual(['ZAAA', 'ZCCC', 'ZBBB', 'ZDDD']);
    expect(v.playerControlled).toBe(2);
    const [a, c, b, d] = v.airports;
    expect(a).toMatchObject({ name: 'Alpha Field', latDeg: 1, lonDeg: 2, controllerId: P, holdTier: 'strong', yours: true, challenged: false });
    expect(a?.perks).toEqual({ buyDiscount: 0.03, sellBonus: 0.05, labBatchExtraUnits: 0 });
    expect(a?.factions).toEqual([{ factionId: P, influence: 50, decayPerDay: 0, inGrace: true, pinned: false }]);
    expect(b).toMatchObject({ name: null, latDeg: null, controllerId: P, holdTier: 'controlled', yours: true, challenged: true });
    expect(c).toMatchObject({ controllerId: RIVAL, yours: false, challenged: true });
    expect(c?.factions.map((f) => f.factionId)).toEqual([RIVAL, P]);
    expect(d).toMatchObject({ controllerId: RIVAL, yours: false, challenged: false });
  });

  it('before the break-away the patron is your side; the player controls nothing, so no bonus', () => {
    const pre = [entry('ZAAA', PATRON, 25, 0, 10 * DAY)];
    const v = territoryViewOf(pre, 0, CTX, PATRON);
    expect(v.airports[0]).toMatchObject({ controllerId: PATRON, yours: true });
    expect(v.playerControlled).toBe(0);
    expect(territoryBonusOf(v.playerControlled)).toEqual({ controlled: 0, payBonus: 0, xpBonus: 0, labBonus: 0 });
  });

  it('influence shows in whole points rounded down', () => {
    const v = territoryViewOf([entry('ZAAA', P, 30, 0, 0)], 2.5 * DAY, CTX, P);
    expect(v.airports[0]?.factions[0]?.influence).toBe(27);
  });
});

describe('territory bonus table (deep dive §7 [C])', () => {
  it('edges of every row', () => {
    const b = (n: number) => {
      const x = territoryBonusOf(n);
      return [x.payBonus, x.xpBonus, x.labBonus];
    };
    expect(b(0)).toEqual([0, 0, 0]);
    expect(b(1)).toEqual([0.05, 0, 0]);
    expect(b(5)).toEqual([0.05, 0, 0]);
    expect(b(6)).toEqual([0.1, 0.05, 0]);
    expect(b(15)).toEqual([0.1, 0.05, 0]);
    expect(b(16)).toEqual([0.15, 0.1, 0]);
    expect(b(30)).toEqual([0.15, 0.1, 0]);
    expect(b(31)).toEqual([0.2, 0.15, 0.1]);
    expect(b(49)).toEqual([0.2, 0.15, 0.1]);
    expect(b(50)).toEqual([0.25, 0.2, 0.2]);
    expect(b(500)).toEqual([0.25, 0.2, 0.2]);
    expect(territoryBonusOf(Number.NaN).controlled).toBe(0);
  });

  it('applyTerritoryBonus rounds to whole USD and XP; no row without a bonus', () => {
    expect(applyTerritoryBonus(641, 33, territoryBonusOf(6))).toEqual({
      cashUsd: 705,
      totalXp: 35,
      row: { controlled: 6, payBonus: 0.1, xpBonus: 0.05, cashUsd: 64, xp: 2 },
    });
    expect(applyTerritoryBonus(641, 33, territoryBonusOf(0))).toEqual({ cashUsd: 641, totalXp: 33, row: null });
    expect(applyTerritoryBonus(641, 33, null)).toEqual({ cashUsd: 641, totalXp: 33, row: null });
  });
});

// ---- the pay chain in the run engine ----

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };
const JOB: BoardJob = {
  id: 'ZORG-0-1-ZDST',
  slot: 1,
  starter: false,
  tier: 2,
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
};
const flight = (): RunFlightRecord => ({ takeoffAtMs: 1_000, simAirborneSec: 1_800, fuelAtTakeoffKg: 100, fuelAtLandingKg: 90, touchdown: { vsFpm: 45 }, crash: null, notTracked: false });
const stopped: RunFlightEvent = { type: 'Stopped', atMs: 50_000, ...DEST, flight: flight() };
const crash: RunFlightEvent = { type: 'CrashDetected', kind: 'hardLanding', atMs: 40_000, ...north(54) };

function accepted(cashUsd = 0): RunEngineState {
  const base = initialRunState();
  const r = acceptJob({ ...base, career: { ...base.career, cashUsd } }, JOB, { aircraft: ORIGIN, nowMs: 10 });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}
function held(cardId: string): HeldCard {
  const c = REWARD_CARDS.find((x) => x.id === cardId);
  if (!c || c.kind === 'immediate') throw new Error(cardId);
  return { id: `o#${cardId}`, cardId, kind: c.kind, effect: c.effect, pickedAtMs: 1 };
}

describe('territory bonus in the pay chain (§3) and the crash penalty (§4)', () => {
  it('no bonus: cash and XP exactly as before, no row', () => {
    const plain = applyFlightEvent(accepted(), stopped);
    const zero = applyFlightEvent(accepted(), stopped, DEFAULT_RUN_CONFIG, undefined, [], null, territoryBonusOf(0));
    expect(zero.debrief).toEqual(plain.debrief);
    expect(plain.debrief?.territory).toBeUndefined();
  });

  it('6 airports: cash × 1.10 and XP × 1.05 after the grades, with the row; paid through the waterfall', () => {
    const plain = applyFlightEvent(accepted(), stopped).debrief!;
    const out = applyFlightEvent(accepted(), stopped, DEFAULT_RUN_CONFIG, undefined, [], null, territoryBonusOf(6));
    const d = out.debrief!;
    expect(d.cashUsd).toBe(704);
    expect(d.totalXp).toBe(Math.round(plain.totalXp * 1.05));
    expect(d.territory).toEqual({ controlled: 6, payBonus: 0.1, xpBonus: 0.05, cashUsd: 64, xp: d.totalXp - plain.totalXp });
    expect(out.state.career.cashUsd).toBe(704);
  });

  it('before the reward cards: Double Down doubles the territory-boosted cash', () => {
    const dd = held('double-down');
    const out = applyFlightEvent(accepted(), stopped, DEFAULT_RUN_CONFIG, undefined, [dd], null, territoryBonusOf(1));
    // 640 × 1.05 = 672, then × 2.
    expect(out.debrief?.cashUsd).toBe(1_344);
    expect(out.debrief?.territory?.cashUsd).toBe(32);
    expect(out.debrief?.cardRows?.[0]).toMatchObject({ effect: 'payoutMultiplier', cashUsd: 672 });
  });

  it('crash penalty × (1 + pay bonus): T2 640 × 1.5 × 1.10 = 1,056; reported on the crash', () => {
    expect(crashPenaltyUsd(JOB, DEFAULT_RUN_CONFIG, { territoryPayBonus: 0.1 })).toBe(1_056);
    expect(crashPenaltyUsd(JOB, DEFAULT_RUN_CONFIG)).toBe(960);
    const out = applyFlightEvent(accepted(5_000), crash, DEFAULT_RUN_CONFIG, undefined, [], null, territoryBonusOf(6));
    expect(out.crash).toMatchObject({ jobFailed: true, penaltyUsd: 1_056, territoryPayBonus: 0.1, fromCashUsd: 1_056 });
    const none = applyFlightEvent(accepted(5_000), crash);
    expect(none.crash?.penaltyUsd).toBe(960);
    expect(none.crash?.territoryPayBonus).toBeUndefined();
  });
});

// ---- with the heat call (M3 task 4d) and the divert (merged from master) ----
// SYNTHETIC geometry as in heatCall.test.ts: a 12 nm destination ring at ZBIG (north 118) over the
// destination at north 120; the call rings at north 107 and offers ZALT (north 90).

describe('territory bonus with the heat call and the divert', () => {
  const RING: JobRadar = { siteCode: 'ZBIG', siteName: 'Big Field', centre: north(118), radiusNm: balance.radar.ringRadiusNm, type: 'destination' };
  const FAR: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(120) };
  const ALT: DestinationCandidate = { ident: 'ZALT', code: 'ZALT', name: 'ZALT Field', ...north(90), kind: 'airport', runways: [{ lengthFt: 3000, surface: 'paved', lighted: true }] };
  const WATCHED: BoardJob = { ...JOB, tier: 1, destination: FAR, distanceNm: 120, payoutUsd: 1_001, xp: 301, radar: RING };
  const sample = (atSec: number, northNm: number): RadarSample => ({ atMs: atSec * 1000, simRate: 1, paused: false, ...north(northNm), altAglFt: 2000, groundSpeedKt: 60 });
  const at = (p: LatLon): RunFlightEvent => ({ type: 'Stopped', atMs: 900_000, ...p, flight: { ...flight(), simAirborneSec: 3_600, fuelAtTakeoffKg: 100, fuelAtLandingKg: 80 } });

  /** Accepted, flown to heat 0.5 at north 107, the call rung and taken at north 107.2. */
  function heatCallTaken(prior?: DivertState): RunEngineState {
    const r = acceptJob(initialRunState(), WATCHED, { aircraft: ORIGIN, nowMs: 10, mode: 'challenging', divert: { careerId: 'career-turf' } });
    if (!r.ok) throw new Error(r.reason);
    let s = applyFlightEvent(r.state, { type: 'TakeoffDetected', atMs: 1_000, ...ORIGIN }).state;
    for (const x of [sample(10, 105), sample(70, 106.5), sample(100, 107)]) s = noteHeatCallSample(noteRadarSample(s, x), { atMs: x.atMs, paused: false, simRate: 1 });
    s = ringRunHeatCall(s, { candidates: [ALT], level: 10, nowMs: 100_000, pos: north(107), line: () => 'line' });
    if (prior) s = { ...s, active: { ...s.active!, divert: prior } };
    const taken = acceptHeatCallOf(s, s.active!.heatCall!.offer!.id, north(107.2), 200_000);
    if (!taken.ok) throw new Error(taken.reason);
    return taken.state;
  }

  it('heat call: same pay (no ×1.15), then the territory bonus: 1,001 × 1.10 = 1,101; both rows', () => {
    const plain = applyFlightEvent(heatCallTaken(), at(ALT)).debrief!;
    expect(plain.cashUsd).toBe(1_001);
    const out = applyFlightEvent(heatCallTaken(), at(ALT), DEFAULT_RUN_CONFIG, undefined, [], null, territoryBonusOf(6));
    const d = out.debrief!;
    expect(d).toMatchObject({ destinationCode: 'ZALT', cashUsd: 1_101, heatCall: { originalDestinationCode: 'ZDST', destinationCode: 'ZALT' } });
    expect(d).not.toHaveProperty('divert');
    expect(d.territory).toEqual({ controlled: 6, payBonus: 0.1, xpBonus: 0.05, cashUsd: 100, xp: d.totalXp - plain.totalXp });
    expect(d.totalXp).toBe(Math.round(plain.totalXp * 1.05));
    expect(out.state.career.cashUsd).toBe(initialRunState().career.cashUsd + 1_101);
  });

  it('divert then heat call: round(1,001 × 1.15) = 1,151, then × 1.10 = 1,266; divert, heat call and territory rows', () => {
    const dPivot = north(50);
    const divert: DivertState = {
      status: 'accepted',
      atProgress: 0.3,
      pick: 0,
      offer: { id: 'x#divert', destination: FAR, originalDestination: { ...FAR, ident: 'ZOLD', code: 'ZOLD' }, fromOriginalNm: 5, cashMultiplier: 1.15, basePayoutUsd: 1_001, payoutUsd: 1_151, line: null, rangAtMs: 1, rangAt: dPivot },
      openSec: 0,
      lastAtMs: null,
      pivot: dPivot,
      acceptedAtMs: 50_000,
      originalDistanceNm: 118,
    };
    expect(applyFlightEvent(heatCallTaken(divert), at(ALT)).debrief?.cashUsd).toBe(1_151);
    const d = applyFlightEvent(heatCallTaken(divert), at(ALT), DEFAULT_RUN_CONFIG, undefined, [], null, territoryBonusOf(6)).debrief!;
    expect(d).toMatchObject({ cashUsd: 1_266, heatCall: { originalDestinationCode: 'ZDST' }, divert: { originalDestinationCode: 'ZOLD' }, territory: { payBonus: 0.1, cashUsd: 115 } });
  });
});

// ---- with the crew (M6, merged from master) ----

describe('territory bonus with the crew (§3 pay chain, §4 crash penalty)', () => {
  // SYNTHETIC crew effects: one launderer (+20% payout, −15% crash penalties), a 5% wage.
  const CREW: CrewRunEffects = {
    payout: { share: 0.2, contributions: [{ memberId: 'crew-1', name: 'Test Launderer', role: 'launderer', share: 0.2 }] },
    wage: { share: 0.05, uncappedShare: 0.05, capShare: 0.5, capped: false },
    members: 1,
    crashReduction: 0.15,
  };

  it('completion: territory before the crew bonus, the wage cut last: 640 → 704 → 845 → 803', () => {
    const out = applyFlightEvent(accepted(), stopped, DEFAULT_RUN_CONFIG, undefined, [], CREW, territoryBonusOf(6));
    const d = out.debrief!;
    expect(d.territory).toMatchObject({ payBonus: 0.1, cashUsd: 64 });
    // The crew bonus reads the territory-boosted cash: 704 × 1.2 = 844.8 → 845 (+141, not +128 on 640).
    expect(d.crew).toMatchObject({ bonusUsd: 141, wageUsd: 42 });
    expect(d.cashUsd).toBe(803);
    expect(out.state.career.cashUsd).toBe(803);
  });

  it('crash: 640 × 1.5 × 1.10 × (1 − 0.15) = 898; the crew saved 158 of the territory-boosted 1,056', () => {
    expect(crashPenaltyUsd(JOB, DEFAULT_RUN_CONFIG, { territoryPayBonus: 0.1, crewReduction: 0.15 })).toBe(898);
    expect(crashPenaltyUsd(JOB, DEFAULT_RUN_CONFIG, { crewReduction: 0.15 })).toBe(816);
    const out = applyFlightEvent(accepted(5_000), crash, DEFAULT_RUN_CONFIG, undefined, [], CREW, territoryBonusOf(6));
    expect(out.crash).toMatchObject({ penaltyUsd: 898, territoryPayBonus: 0.1, crewReduction: { share: 0.15, savedUsd: 158 } });
  });
});

// ---- landing grace (deep dive §7 "every landing grants a grace window" [C]) ----

describe('landing grace', () => {
  const LAB: DecayContext = { ...CTX, labCodes: ['ZLAB'] };
  const grace = T.graceHours * HOUR;

  it('restarts the grace of an existing entry, no gain; materialised at the landing', () => {
    // 20 influence as of day 0, grace over at day 3: 2 days of decay by day 5.
    const e = entry('ZAAA', P, 20, 0, 3 * DAY);
    const g = landingGraceEntry([e], { code: 'ZAAA', factionId: P, nowMs: 5 * DAY }, CTX)!;
    expect(g).toEqual({ code: 'ZAAA', factionId: P, value: 20 - 2 * T.decayPerDay, asOfMs: 5 * DAY, graceUntilMs: 5 * DAY + grace });
    // No decay again until the new grace ends.
    expect(influenceAt(g, 5 * DAY + grace, CTX)).toBeCloseTo(18, 9);
  });

  it('nothing without an entry, at 0, or while a longer grace runs', () => {
    expect(landingGraceEntry([], { code: 'ZAAA', factionId: P, nowMs: DAY }, CTX)).toBeNull();
    expect(landingGraceEntry([entry('ZAAA', RIVAL, 20)], { code: 'ZAAA', factionId: P, nowMs: DAY }, CTX)).toBeNull();
    expect(landingGraceEntry([entry('ZAAA', P, 1, 0, 0)], { code: 'ZAAA', factionId: P, nowMs: 30 * DAY }, CTX)).toBeNull();
    expect(landingGraceEntry([entry('ZAAA', P, 20, 0, DAY + grace)], { code: 'ZAAA', factionId: P, nowMs: DAY }, CTX)).toBeNull();
    // One millisecond later the new grace runs longer.
    expect(landingGraceEntry([entry('ZAAA', P, 20, 0, DAY + grace)], { code: 'ZAAA', factionId: P, nowMs: DAY + 1 }, CTX)?.graceUntilMs).toBe(DAY + 1 + grace);
  });
  it('[D] M7: a pinned lab entry gets the grace on its value without the lab (it still reads 100)', () => {
    // 40, no grace, one day at −1/day: 39 without the lab.
    const got = landingGraceEntry([entry('ZLAB', P, 40)], { code: 'ZLAB', factionId: P, nowMs: DAY }, LAB);
    expect(got).toEqual({ code: 'ZLAB', factionId: P, value: 39, asOfMs: DAY, graceUntilMs: DAY + grace });
    expect(influenceAt(got!, DAY, LAB)).toBe(balance.territory.maxInfluence);
  });
});
