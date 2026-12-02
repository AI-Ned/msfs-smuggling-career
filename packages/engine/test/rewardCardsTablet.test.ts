import { REGION_LADDERS, REWARD_CARDS } from '@smuggler/content';
import { TUTORIAL_JOB_ID, type BoardAirport, type BoardJob, type HeldCard, type OwnedAircraft } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  cardActsFromNextRun,
  cardPool,
  nextRegionRung,
  offerCards,
  regionLadderFor,
  repairFleetTargets,
  waitingCardTrigger,
  type RegionsConfig,
} from '../src/index.js';

// M2 task 5c: the engine rules behind the Tablet Reward Cards app (the Long
// Reach offer-pool rule, the waiting-card triggers, the "applies from your
// next job" flag, the repair list). All data SYNTHETIC unless it reads content.

const ladder: RegionsConfig = {
  ladders: [
    {
      factionId: 'faction.test',
      rungs: [
        { id: 'r.one', name: 'One', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
        { id: 'r.two', name: 'Two', unlockId: 'region.2', area: { isoRegions: ['XA-02'] } },
      ],
    },
  ],
};
const TOP = 99;

function held(cardId: string, pickedAtMs = 1): HeldCard {
  const c = REWARD_CARDS.find((x) => x.id === cardId)!;
  if (c.kind === 'immediate') throw new Error('immediate cards are never held');
  return { id: `o${pickedAtMs}#${cardId}`, cardId, kind: c.kind, effect: c.effect, pickedAtMs };
}

describe('Long Reach (boardReach) leaves the offer pool when no region rung is left to open', () => {
  const hasReach = (pool: { effect: string }[]) => pool.some((c) => c.effect === 'boardReach');

  it('cardPool: present below the top rung; absent at the top rung, for an unknown faction and with no faction', () => {
    expect(nextRegionRung('faction.test', 1, ladder)).not.toBeNull();
    expect(hasReach(cardPool([], { factionId: 'faction.test', level: 1, regionsCfg: ladder }))).toBe(true);
    expect(nextRegionRung('faction.test', TOP, ladder)).toBeNull();
    expect(hasReach(cardPool([], { factionId: 'faction.test', level: TOP, regionsCfg: ladder }))).toBe(false);
    expect(hasReach(cardPool([], { factionId: 'faction.unknown', level: 1, regionsCfg: ladder }))).toBe(false);
    expect(hasReach(cardPool([], { factionId: null, level: 1 }))).toBe(false);
    // Only Long Reach leaves: every other card stays. (The M7 lab card joins from the Lab tab's level, so it is
    // absent at level 1 and present at the top; its own gate is tested in labCard.test.ts.)
    const below = cardPool([], { factionId: 'faction.test', level: 1, regionsCfg: ladder }).filter((c) => c.effect !== 'finishLabBatches');
    const top = cardPool([], { factionId: 'faction.test', level: TOP, regionsCfg: ladder }).filter((c) => c.effect !== 'finishLabBatches');
    expect(below.length - top.length).toBe(1);
    expect(top.map((c) => c.id)).toEqual(below.filter((c) => c.effect !== 'boardReach').map((c) => c.id));
  });

  it('the exact boundary: the level before the last rung opens still offers it; that rung\'s level does not', () => {
    const factionId = REGION_LADDERS[0].factionId;
    const rungs = regionLadderFor(factionId);
    const last = rungs[rungs.length - 1]!;
    expect(hasReach(cardPool([], { factionId, level: last.level - 1 }))).toBe(true);
    expect(hasReach(cardPool([], { factionId, level: last.level }))).toBe(false);
  });

  it('offerCards with a real faction (content ladder): Long Reach is drawn at level 1, never at the top rung (5,000 seeds each)', () => {
    const factionId = REGION_LADDERS[0].factionId;
    let seenBelow = 0;
    for (let i = 0; i < 5_000; i++) {
      if (offerCards('reach', `r${i}`, 1, [], { factionId }).some((c) => c.effect === 'boardReach')) seenBelow += 1;
      expect(offerCards('reach', `r${i}`, TOP, [], { factionId }).some((c) => c.effect === 'boardReach')).toBe(false);
      expect(offerCards('reach', `r${i}`, 1, [], { factionId: null }).some((c) => c.effect === 'boardReach')).toBe(false);
    }
    expect(seenBelow).toBeGreaterThan(0);
  });
});

describe('waitingCardTrigger: what fires each waiting card', () => {
  it('maps every waiting card of the catalogue; saved, permanent and immediate effects have none', () => {
    const expected: Record<string, string> = {
      payoutMultiplier: 'nextCompletedJob',
      forgiveGrades: 'nextCompletedJob',
      xpMultiplier: 'nextCompletedJob',
      noCrashCargoPenalty: 'nextCrashCargoPenalty',
      noRentalDamageFee: 'nextRentalDamageFee',
      boardSize: 'nextBoard',
      boardReach: 'nextBoard',
    };
    for (const c of REWARD_CARDS) {
      if (c.kind === 'waiting') expect(waitingCardTrigger(c.effect), c.id).toBe(expected[c.effect]);
      else expect(waitingCardTrigger(c.effect), c.id).toBeNull();
    }
  });
});

describe('cardActsFromNextRun: the "applies from your next job" flag', () => {
  const A: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'O', latDeg: 0, lonDeg: 0 };
  const job = { id: 'job-1' } as BoardJob;
  const active = { job: { ...job, origin: A }, acceptedAtMs: 10_000 };

  it('no run: false for every kind', () => {
    for (const id of ['double-down', 'the-benefactor', 'grease-monkey', 'busy-phone']) expect(cardActsFromNextRun(held(id, 20_000), null)).toBe(false);
  });

  it('picked at the accept acts on the run (false); picked 1 ms after waits (true); waiting and permanent alike', () => {
    expect(cardActsFromNextRun(held('double-down', 10_000), active)).toBe(false);
    expect(cardActsFromNextRun(held('double-down', 10_001), active)).toBe(true);
    expect(cardActsFromNextRun(held('guardian-angel', 10_001), active)).toBe(true);
    expect(cardActsFromNextRun(held('the-benefactor', 9_999), active)).toBe(false);
    expect(cardActsFromNextRun(held('the-benefactor', 10_001), active)).toBe(true);
  });

  it('saved cards and the board cards (not bound to a run) are never flagged; the tutorial flags run-bound cards', () => {
    expect(cardActsFromNextRun(held('grease-monkey', 10_001), active)).toBe(false);
    expect(cardActsFromNextRun(held('busy-phone', 10_001), active)).toBe(false);
    expect(cardActsFromNextRun(held('long-reach', 10_001), active)).toBe(false);
    const tutorial = { job: { ...active.job, id: TUTORIAL_JOB_ID }, acceptedAtMs: 10_000 };
    expect(cardActsFromNextRun(held('night-school', 1), tutorial)).toBe(true);
  });
});

describe('repairFleetTargets: what Grease Monkey would repair', () => {
  const owned = (id: string, engine: number, gear = 100, airframe = 100): OwnedAircraft => ({
    id,
    catalogId: 'cessna-152',
    locationCode: 'ZORG',
    acquiredAtMs: 1,
    source: 'purchase',
    condition: { engine, gear, airframe },
  });

  it('every aircraft with any part below 100, in fleet order; none when all are new', () => {
    const fleet = [owned('a', 100), owned('b', 99.5), owned('c', 100, 100, 40), owned('d', 100)];
    expect(repairFleetTargets(fleet).map((o) => o.id)).toEqual(['b', 'c']);
    expect(repairFleetTargets([owned('a', 100)])).toEqual([]);
    expect(repairFleetTargets([])).toEqual([]);
  });
});
