import { balance, CREW_ROLE_IDS, crewRolesOfRank } from '@smuggler/content';
import { CREW_ROLE_VALUES, type CrewCandidate, type CrewMember, type CrewRank } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  crewStateOf,
  crewUnlockLevel,
  drawCandidates,
  fireCrew,
  hireCrew,
  isCrewUnlocked,
  loyaltyDotOf,
  nextSlotLevel,
  parseCrewMember,
  rankClosed,
  rankSlotsAt,
  rankUnlockLevel,
  recruitCostUsd,
  type CrewConfig,
} from '../src/index.js';

let seq = 0;
function member(rank: CrewRank, over: Partial<CrewMember> = {}): CrewMember {
  seq += 1;
  return {
    id: `m${seq}`,
    rank,
    role: rank === 1 ? 'broker' : rank === 2 ? 'haggler' : 'launderer',
    name: `Member ${seq}`,
    nickname: 'Test',
    bio: 'Test bio.',
    skill: 50,
    loyalty: 60,
    stationCode: 'EDFE',
    stationContinent: 'EU',
    recruitCostUsd: 1000,
    hiredAtMs: 0,
    ...over,
  };
}

const many = (rank: CrewRank, n: number): CrewMember[] => Array.from({ length: n }, () => member(rank));

function candidate(rank: CrewRank, costUsd: number): CrewCandidate {
  return { id: `${rank}.0.0`, rank, role: crewRolesOfRank(rank)[0]?.id ?? 'broker', name: 'Cand Idate', nickname: 'Fog', bio: 'b', skill: 50, loyalty: 60, costUsd };
}

const hireCtx = (level: number) => ({ level, stationCode: 'EDFE', stationContinent: 'EU', nowMs: 1_000 });

describe('crew unlocks (ladder; deep dive §8 [C])', () => {
  it('the Crew tab opens at L12, rank 2 at L15, rank 3 at L20', () => {
    expect(crewUnlockLevel()).toBe(12);
    expect(isCrewUnlocked(11)).toBe(false);
    expect(isCrewUnlocked(12)).toBe(true);
    expect([1, 2, 3].map((r) => rankUnlockLevel(r as CrewRank))).toEqual([12, 15, 20]);
  });

  it('content and shared name the same seven roles', () => {
    expect([...CREW_ROLE_IDS].sort()).toEqual([...CREW_ROLE_VALUES].sort());
  });
});

describe('rank slots by level (deep dive §8 roster table [C])', () => {
  const slots = (level: number) => [1, 2, 3].map((r) => rankSlotsAt(r as CrewRank, level));
  it.each([
    [11, [0, 0, 0]],
    [12, [2, 0, 0]],
    [13, [4, 0, 0]],
    [14, [4, 0, 0]],
    [15, [5, 2, 0]],
    [19, [5, 2, 0]],
    [20, [5, 3, 2]],
    [24, [5, 3, 2]],
    [25, [6, 3, 2]],
    [30, [6, 4, 2]],
    [35, [7, 4, 3]],
    [40, [7, 5, 3]],
    [45, [8, 5, 3]],
    [49, [8, 5, 3]],
    [50, [8, 5, 4]],
  ] as const)('L%d → %j', (level, expected) => {
    expect(slots(level)).toEqual(expected);
  });

  it('the tree shows when each rank gains its next slot', () => {
    expect(nextSlotLevel(1, 1)).toBe(12);
    expect(nextSlotLevel(1, 12)).toBe(13);
    expect(nextSlotLevel(1, 13)).toBe(15);
    expect(nextSlotLevel(1, 15)).toBe(25);
    expect(nextSlotLevel(2, 12)).toBe(15);
    expect(nextSlotLevel(3, 15)).toBe(20);
    expect(nextSlotLevel(3, 45)).toBe(50);
    expect(nextSlotLevel(1, 50)).toBeNull();
    expect(nextSlotLevel(3, 50)).toBeNull();
  });
});

describe('rankClosed: a rank opens only when every slot below is filled [C]', () => {
  it('locked below the unlock level', () => {
    expect(rankClosed(1, [], 11)).toBe('locked');
    expect(rankClosed(2, many(1, 5), 14)).toBe('locked');
    expect(rankClosed(3, [...many(1, 5), ...many(2, 2)], 19)).toBe('locked');
  });

  it('rank 2 waits for all 5 rank-1 slots at L15; opens at 5', () => {
    expect(rankClosed(2, many(1, 4), 15)).toBe('lowerRankNotFull');
    expect(rankClosed(2, many(1, 5), 15)).toBeNull();
  });

  it('rank 3 needs ranks 1 and 2 full', () => {
    expect(rankClosed(3, [...many(1, 5), ...many(2, 2)], 20)).toBe('lowerRankNotFull'); // rank 2 has 3 slots at L20
    expect(rankClosed(3, [...many(1, 4), ...many(2, 3)], 20)).toBe('lowerRankNotFull');
    expect(rankClosed(3, [...many(1, 5), ...many(2, 3)], 20)).toBeNull();
  });

  it('full when every slot of the rank is filled', () => {
    expect(rankClosed(1, many(1, 1), 12)).toBeNull();
    expect(rankClosed(1, many(1, 2), 12)).toBe('full');
    expect(rankClosed(1, many(1, 2), 13)).toBeNull();
  });
});

describe('recruit cost [D]: perLevel × level × (0.9 + 0.2 × skill/100), rounded to $100', () => {
  it('top rank at L31, skill 50 → $99,200 (deep dive §8 [S] about $99–102k)', () => {
    expect(recruitCostUsd(3, 50, 31)).toBe(99_200);
  });
  it('higher skill costs more [C]: skill 0 → $89,300, skill 100 → $109,100', () => {
    expect(recruitCostUsd(3, 0, 31)).toBe(89_300);
    expect(recruitCostUsd(3, 100, 31)).toBe(109_100);
    expect(recruitCostUsd(3, 60, 31)).toBeGreaterThan(recruitCostUsd(3, 59, 31) - 1);
  });
  it('rank 1 at L12, skill 50 → $3,600; rank 2 at L15, skill 50 → $15,000', () => {
    expect(recruitCostUsd(1, 50, 12)).toBe(3_600);
    expect(recruitCostUsd(2, 50, 15)).toBe(15_000);
  });
});

describe('drawCandidates (seeded RNG)', () => {
  it('the same career, rank and counter give the same candidates', () => {
    expect(drawCandidates('career-a', 1, 0, 12)).toEqual(drawCandidates('career-a', 1, 0, 12));
  });

  it('a new counter (FIND NEW CANDIDATES) or another career gives a different draw', () => {
    const a = drawCandidates('career-a', 1, 0, 12);
    expect(drawCandidates('career-a', 1, 1, 12)).not.toEqual(a);
    expect(drawCandidates('career-b', 1, 0, 12)).not.toEqual(a);
  });

  it('draws candidatesPerDraw candidates of the rank, within the skill and loyalty ranges', () => {
    for (const rank of [1, 2, 3] as const) {
      const roles = new Set(crewRolesOfRank(rank).map((r) => r.id));
      for (let counter = 0; counter < 30; counter++) {
        const draw = drawCandidates('career-x', rank, counter, 30);
        expect(draw).toHaveLength(balance.crew.candidatesPerDraw);
        for (const c of draw) {
          expect(c.rank).toBe(rank);
          expect(roles.has(c.role)).toBe(true);
          expect(c.skill).toBeGreaterThanOrEqual(balance.crew.skillRange[rank].min);
          expect(c.skill).toBeLessThanOrEqual(balance.crew.skillRange[rank].max);
          expect(Number.isInteger(c.skill)).toBe(true);
          expect(c.loyalty).toBeGreaterThanOrEqual(balance.crew.loyaltyRange.min);
          expect(c.loyalty).toBeLessThanOrEqual(balance.crew.loyaltyRange.max);
          expect(c.costUsd).toBe(recruitCostUsd(rank, c.skill, 30));
          expect(c.name).toMatch(/^\S+ \S+$/);
          expect(c.bio).not.toMatch(/[{}]/);
          expect(c.id).toMatch(new RegExp(`^${rank}\\.${counter}\\.\\d$`));
        }
      }
    }
  });
});

describe('hireCrew / fireCrew', () => {
  it('pays the recruit cost from cash (exactly enough is enough; a cent short is refused)', () => {
    const c = candidate(1, 3_600);
    const ok = hireCrew({ cashUsd: 3_600 }, [], c, hireCtx(12));
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.career.cashUsd).toBe(0);
    expect(ok.costUsd).toBe(3_600);
    expect(ok.member).toMatchObject({ rank: 1, stationCode: 'EDFE', stationContinent: 'EU', recruitCostUsd: 3_600, hiredAtMs: 1_000 });
    expect(hireCrew({ cashUsd: 3_599.99 }, [], c, hireCtx(12))).toEqual({ ok: false, reason: 'cannotAfford' });
    // Crash debt can't fund a hire: negative cash counts as 0.
    expect(hireCrew({ cashUsd: -10, crashDebtUsd: 10 }, [], candidate(1, 100), hireCtx(12))).toEqual({ ok: false, reason: 'cannotAfford' });
  });

  it('refuses before L12, on a locked rank, below a rank that is not full, and on a full rank', () => {
    expect(hireCrew({ cashUsd: 1e9 }, [], candidate(1, 1), hireCtx(11))).toEqual({ ok: false, reason: 'locked' });
    expect(hireCrew({ cashUsd: 1e9 }, many(1, 4), candidate(2, 1), hireCtx(14))).toEqual({ ok: false, reason: 'rankLocked' });
    expect(hireCrew({ cashUsd: 1e9 }, many(1, 4), candidate(2, 1), hireCtx(15))).toEqual({ ok: false, reason: 'lowerRankNotFull' });
    expect(hireCrew({ cashUsd: 1e9 }, many(1, 2), candidate(1, 1), hireCtx(12))).toEqual({ ok: false, reason: 'rankFull' });
  });

  it('cents exact', () => {
    const r = hireCrew({ cashUsd: 0.3 }, [], candidate(1, 0.1), hireCtx(12));
    expect(r.ok && r.career.cashUsd).toBe(0.2);
  });

  it('fire removes the member (free, no refund); an unknown id is refused', () => {
    const roster = many(1, 2);
    const id = roster[0]?.id ?? '';
    const out = fireCrew(roster, id);
    expect(out.ok && out.roster.map((m) => m.id)).toEqual([roster[1]?.id]);
    expect(fireCrew(roster, 'nobody')).toEqual({ ok: false, reason: 'notFound' });
  });

  it('[D] members hired above stay when a lower slot empties; new hires there wait', () => {
    const roster = [...many(1, 5), ...many(2, 1)];
    const fired = fireCrew(roster, roster[0]?.id ?? '');
    if (!fired.ok) throw new Error('fire failed');
    expect(fired.roster.filter((m) => m.rank === 2)).toHaveLength(1);
    expect(rankClosed(2, fired.roster, 15)).toBe('lowerRankNotFull');
  });
});

describe('crewStateOf (the Crew tab)', () => {
  const view = (level: number, roster: CrewMember[], careerId: string | null = 'c1') =>
    crewStateOf({ level, cashUsd: 5_000, baseCode: 'EDFE', baseContinent: 'EU', roster, careerId, counters: {} });

  it('locked below L12: no slots, no candidates', () => {
    const s = view(11, []);
    expect(s.unlocked).toBe(false);
    expect(s.ranks.map((r) => r.slots)).toEqual([0, 0, 0]);
    expect(s.ranks.every((r) => r.candidates.length === 0)).toBe(true);
    expect(s.ranks[0]?.nextSlotLevel).toBe(12);
  });

  it('at L12 rank 1 shows a draw with affordability; ranks 2 and 3 are locked', () => {
    const s = view(12, []);
    const r1 = s.ranks[0];
    expect(r1?.closed).toBeNull();
    expect(r1?.candidates).toHaveLength(3);
    for (const c of r1?.candidates ?? []) expect(c.affordable).toBe(c.costUsd <= 5_000);
    expect(r1?.wageShare).toBe(0.01);
    expect(r1?.maxClass).toBe(2);
    expect(s.ranks[1]?.closed).toBe('locked');
    expect(s.ranks[2]?.closed).toBe('locked');
  });

  it('no career → no candidates', () => {
    expect(view(12, [], null).ranks[0]?.candidates).toEqual([]);
  });

  it('wages and effects follow the roster', () => {
    const s = view(20, [...many(1, 5), ...many(2, 3)]);
    expect(s.wage.share).toBeCloseTo(0.11, 10);
    expect(s.ranks[2]?.closed).toBeNull();
  });
});

describe('parseCrewMember', () => {
  it('accepts a stored member and rejects malformed ones', () => {
    const m = member(2);
    expect(parseCrewMember(JSON.parse(JSON.stringify(m)))).toEqual(m);
    expect(parseCrewMember({ ...m, rank: 4 })).toBeNull();
    expect(parseCrewMember({ ...m, role: 'pilot' })).toBeNull();
    expect(parseCrewMember({ ...m, skill: 101 })).toBeNull();
    expect(parseCrewMember({ ...m, stationCode: '' })).toBeNull();
    expect(parseCrewMember({ ...m, stationContinent: null })).toEqual({ ...m, stationContinent: null });
    expect(parseCrewMember(null)).toBeNull();
  });
});

describe('a modified config', () => {
  it('rosterByLevel drives the slots', () => {
    const cfg: CrewConfig = { crew: { ...balance.crew, rosterByLevel: [{ level: 12, slots: [1, 1, 1] }] } };
    expect(rankSlotsAt(1, 12, cfg)).toBe(1);
    expect(rankSlotsAt(2, 12, cfg)).toBe(0); // rank 2 still waits for its ladder level
    expect(rankSlotsAt(2, 15, cfg)).toBe(1);
  });
});

describe('loyaltyDotOf: the crew tree loyalty dot (balance.crew.loyaltyDots)', () => {
  it('red below 20 [C], amber below 50 [D], green from 50', () => {
    expect(balance.crew.loyaltyDots).toEqual({ amberBelow: 50, redBelow: 20 });
    expect(loyaltyDotOf(0)).toBe('red');
    expect(loyaltyDotOf(19)).toBe('red');
    expect(loyaltyDotOf(19.9)).toBe('red');
    expect(loyaltyDotOf(20)).toBe('amber');
    expect(loyaltyDotOf(49)).toBe('amber');
    expect(loyaltyDotOf(50)).toBe('green');
    expect(loyaltyDotOf(100)).toBe('green');
  });

  it('crewStateOf gives each member its dot; a modified config moves the bands', () => {
    const roster: CrewMember[] = [
      { id: 'a', rank: 1, role: 'muscle', name: 'A', nickname: 'a', bio: '', skill: 50, loyalty: 10, stationCode: 'EDFE', stationContinent: 'EU', recruitCostUsd: 1, hiredAtMs: 1 },
      { id: 'b', rank: 1, role: 'muscle', name: 'B', nickname: 'b', bio: '', skill: 50, loyalty: 35, stationCode: 'EDFE', stationContinent: 'EU', recruitCostUsd: 1, hiredAtMs: 2 },
      { id: 'c', rank: 1, role: 'muscle', name: 'C', nickname: 'c', bio: '', skill: 50, loyalty: 70, stationCode: 'EDFE', stationContinent: 'EU', recruitCostUsd: 1, hiredAtMs: 3 },
    ];
    const input = { level: 13, cashUsd: 0, baseCode: 'EDFE', baseContinent: 'EU', roster, careerId: 'c', counters: {} };
    expect(crewStateOf(input).ranks[0]!.members.map((m) => m.loyaltyDot)).toEqual(['red', 'amber', 'green']);
    const cfg: CrewConfig = { crew: { ...balance.crew, loyaltyDots: { amberBelow: 80, redBelow: 40 } } };
    expect(crewStateOf(input, cfg).ranks[0]!.members.map((m) => m.loyaltyDot)).toEqual(['red', 'red', 'amber']);
  });
});
