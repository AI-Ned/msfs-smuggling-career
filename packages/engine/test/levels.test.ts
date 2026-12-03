import { balance, tierUnlockId, UNLOCK_LADDER } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  applyXp,
  arcFor,
  careerProgressOf,
  cumulativeXpToReach,
  initialRunState,
  isUnlocked,
  levelFromTotalXp,
  titleFor,
  unlockedBy,
  unlockedTiersAt,
  unlocksAt,
  xpToNext,
  type RunEngineState,
  type RunFlightRecord,
} from '../src/index.js';

const MAX = balance.levels.maxLevel;

describe('xpToNext = round(12L² − 2.4L + 50) (deep dive §18.4 [S])', () => {
  it('matches the spec sightings: L1 60, L7 ≈ 619, L31 ≈ 11,457 (fit ≈ 11,509)', () => {
    expect(xpToNext(1)).toBe(60); // 59.6
    expect(xpToNext(2)).toBe(93); // 93.2
    expect(xpToNext(7)).toBe(621); // 621.2
    expect(xpToNext(31)).toBe(11_508); // 11,507.6; the spec quotes the fit as ≈ 11,509
    expect(Math.abs(xpToNext(31) - 11_509)).toBeLessThanOrEqual(1);
  });

  it('cumulative: L1 0, L2 60, L3 153; total to L50 ≈ 500k (within 5%)', () => {
    expect(cumulativeXpToReach(1)).toBe(0);
    expect(cumulativeXpToReach(2)).toBe(60);
    expect(cumulativeXpToReach(3)).toBe(153);
    const toCap = cumulativeXpToReach(MAX);
    expect(toCap).toBeGreaterThan(475_000);
    expect(toCap).toBeLessThan(525_000);
    // Closed form of Σ_{L=1}^{49} (12L² − 2.4L + 50) = 484,610; per-level rounding moves it by a few XP.
    expect(Math.abs(toCap - 484_610)).toBeLessThanOrEqual(25);
    expect(cumulativeXpToReach(MAX + 10)).toBe(toCap); // clamped
  });
});

describe('levelFromTotalXp', () => {
  it('0 / 59 / 60 XP → L1, L1, L2', () => {
    expect(levelFromTotalXp(0)).toEqual({ level: 1, xpIntoLevel: 0, xpToNext: 60 });
    expect(levelFromTotalXp(59)).toEqual({ level: 1, xpIntoLevel: 59, xpToNext: 60 });
    expect(levelFromTotalXp(60)).toEqual({ level: 2, xpIntoLevel: 0, xpToNext: 93 });
    expect(levelFromTotalXp(-5)).toEqual({ level: 1, xpIntoLevel: 0, xpToNext: 60 });
  });

  it('every level boundary: one XP short stays, the threshold reaches it', () => {
    for (let L = 2; L <= MAX; L++) {
      const t = cumulativeXpToReach(L);
      expect(levelFromTotalXp(t - 1).level).toBe(L - 1);
      expect(levelFromTotalXp(t)).toMatchObject({ level: L, xpIntoLevel: 0 });
    }
  });

  it('caps at L50; XP past the cap still counts', () => {
    const cap = cumulativeXpToReach(MAX);
    expect(levelFromTotalXp(cap)).toEqual({ level: 50, xpIntoLevel: 0, xpToNext: null });
    expect(levelFromTotalXp(cap + 1_000_000)).toEqual({ level: 50, xpIntoLevel: 1_000_000, xpToNext: null });
  });
});

describe('titles and arcs', () => {
  it('every level 1–50 has a title and an arc', () => {
    for (let L = 1; L <= MAX; L++) {
      expect(titleFor(L).length).toBeGreaterThan(0);
      expect(arcFor(L).id).toMatch(/^arc\./);
    }
  });

  it('arcs follow L1–5 / L6–15 / L16–50 [C]', () => {
    expect([1, 5, 6, 15, 16, 50].map((L) => arcFor(L).id)).toEqual(['arc.hook', 'arc.hook', 'arc.rise', 'arc.rise', 'arc.empire', 'arc.empire']);
    expect(arcFor(0).id).toBe('arc.hook'); // clamped
    expect(titleFor(99)).toBe(titleFor(50));
  });
});

describe('unlock ladder lookups', () => {
  const ids = (es: readonly { id: string }[]) => es.map((e) => e.id);

  it('L1 / L4 / L8 / L11 / L24 open the expected entries', () => {
    expect(ids(unlocksAt(1))).toEqual(['tier.1', 'class.1', 'distance.any', 'distance.short', 'region.1']);
    expect(ids(unlocksAt(4))).toEqual(['distance.medium']);
    expect(ids(unlocksAt(8))).toEqual(['tier.2', 'class.2']);
    expect(ids(unlocksAt(11))).toEqual(['modifier.night', 'specialOp.3', 'distance.long', 'region.3']);
    expect(ids(unlocksAt(24))).toEqual(['modifier.combo2', 'distance.extreme']);
    expect(unlocksAt(7)).toEqual([]);
  });

  it('unlockedBy is cumulative; isUnlocked checks kind and id', () => {
    expect(unlockedBy(1)).toHaveLength(5); // tier.1, class.1, two distance filters, region.1
    expect(unlockedBy(MAX)).toHaveLength(UNLOCK_LADDER.length);
    expect(isUnlocked('distanceFilter', 'distance.medium', 3)).toBe(false);
    expect(isUnlocked('distanceFilter', 'distance.medium', 4)).toBe(true);
    expect(isUnlocked('tier', 'distance.medium', 50)).toBe(false); // wrong kind
    expect(isUnlocked('tier', 'tier.9', 50)).toBe(false); // unknown id
  });

  it('board tiers come from the ladder: a tier opens at the later of its own entry and the entry of its minimum class (§1 [C] T3 jobs at L16)', () => {
    expect(unlockedTiersAt(1)).toEqual([1]);
    expect(unlockedTiersAt(7)).toEqual([1]);
    expect(unlockedTiersAt(8)).toEqual([1, 2]);
    expect(unlockedTiersAt(50)).toEqual([1, 2, 3, 4, 5]);
    for (const t of Object.keys(balance.board.tiers).map(Number) as (1 | 2 | 3 | 4 | 5)[]) {
      const entry = UNLOCK_LADDER.find((e) => e.id === tierUnlockId(t));
      const cls = UNLOCK_LADDER.find((e) => e.id === `class.${balance.board.tiers[t].minClass}`);
      expect(entry?.kind).toBe('tier');
      expect(cls?.kind).toBe('aircraftClass');
      const opens = Math.max(entry!.level, cls!.level);
      expect(unlockedTiersAt(opens - 1)).not.toContain(t);
      expect(unlockedTiersAt(opens)).toContain(t);
    }
  });
});

describe('applyXp', () => {
  it('no level-up below the threshold; one at exactly 60', () => {
    expect(applyXp({ totalXp: 0, level: 1 }, 59)).toEqual({ totalXp: 59, level: 1, levelUps: [] });
    expect(applyXp({ totalXp: 59, level: 1 }, 1)).toEqual({
      totalXp: 60,
      level: 2,
      levelUps: [{ level: 2, title: titleFor(2), unlockIds: ['feature.loan'] }],
    });
  });

  it('one large grant can raise several levels at once [D], listing each with its unlocks', () => {
    const r = applyXp({ totalXp: 0, level: 1 }, cumulativeXpToReach(8));
    expect(r.level).toBe(8);
    expect(r.levelUps.map((s) => s.level)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(r.levelUps.find((s) => s.level === 8)?.unlockIds).toEqual(['tier.2', 'class.2']);
    expect(r.levelUps.find((s) => s.level === 7)?.unlockIds).toEqual([]);
  });

  it('stops at the cap; XP keeps accumulating; the level never goes down', () => {
    const cap = cumulativeXpToReach(MAX);
    const r = applyXp({ totalXp: cap - 10, level: 49 }, 5_000);
    expect(r).toMatchObject({ totalXp: cap + 4_990, level: 50 });
    expect(r.levelUps.map((s) => s.level)).toEqual([50]);
    expect(applyXp(r, 1_000)).toMatchObject({ level: 50, levelUps: [] });
    expect(applyXp({ totalXp: 100, level: 5 }, -10)).toMatchObject({ level: 5, levelUps: [] });
  });
});

describe('careerProgressOf', () => {
  it('level, title, arc and the bar into the current level', () => {
    expect(careerProgressOf({ cashUsd: 5, crashDebtUsd: 3, totalXp: 70, level: 2 })).toEqual({
      cashUsd: 5,
      crashDebtUsd: 3,
      totalXp: 70,
      level: 2,
      title: titleFor(2),
      arcLabel: arcFor(2).label,
      xpIntoLevel: 10,
      xpToNext: 93,
    });
    expect(careerProgressOf({ cashUsd: 0, crashDebtUsd: 0, totalXp: cumulativeXpToReach(MAX) + 7, level: 50 })).toMatchObject({
      level: 50,
      xpIntoLevel: 7,
      xpToNext: null,
    });
  });
});

describe('run engine: level-up on completion', () => {
  const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
  const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
  const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', latDeg: 55 / NM_PER_DEG, lonDeg: 0 };
  const job = (xp: number): BoardJob => ({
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
    xp,
    payVariance: 1,
    validation: 'msfs',
  });
  // No touchdown, fuel or timing data: total XP = base XP exactly.
  const flight: RunFlightRecord = {
    takeoffAtMs: null,
    simAirborneSec: 0,
    fuelAtTakeoffKg: null,
    fuelAtLandingKg: null,
    touchdown: null,
    crash: null,
    notTracked: true,
  };

  function complete(state: RunEngineState, xp: number) {
    const a = acceptJob(state, job(xp), { aircraft: ORIGIN, nowMs: 0 });
    if (!a.ok) throw new Error(a.reason);
    return applyFlightEvent(a.state, { type: 'Stopped', atMs: 1, latDeg: DEST.latDeg, lonDeg: DEST.lonDeg, flight });
  }

  it('a 30 XP run at L1 has no level-up; the next 30 reach L2 with its unlocks', () => {
    const first = complete(initialRunState(), 30);
    expect(first.state.career).toMatchObject({ totalXp: 30, level: 1 });
    expect(first.debrief?.levelUp).toBeNull();
    const second = complete(first.state, 30);
    expect(second.state.career).toMatchObject({ totalXp: 60, level: 2 });
    expect(second.debrief?.levelUp).toEqual({ fromLevel: 1, toLevel: 2, title: titleFor(2), unlockIds: ['feature.loan'] });
  });

  it('one big run from L1 to L8 reports one block with every new unlock', () => {
    const r = complete(initialRunState(), cumulativeXpToReach(8));
    expect(r.state.career.level).toBe(8);
    expect(r.debrief?.levelUp).toMatchObject({ fromLevel: 1, toLevel: 8, title: titleFor(8) });
    expect(r.debrief?.levelUp?.unlockIds).toEqual(unlockedBy(8).filter((e) => e.level > 1).map((e) => e.id));
  });
});
