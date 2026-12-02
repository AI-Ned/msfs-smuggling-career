import { balance } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type BoardJob, type CrewMember, type CrewRank, type CrewRole, type HeldCard } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  cashAfterCrewBonus,
  cashAfterCrewWages,
  checkAircraftForJob,
  crewAttackStopChance,
  crewBonusOf,
  crewCrashReduction,
  crewLabProductionBonus,
  crewPayoutBonus,
  crewRentDiscount,
  crewRunEffects,
  crewSellPriceBonus,
  crewTurfDefence,
  crewWage,
  discountedRentUsd,
  initialRunState,
  overseerBoost,
  replayLedger,
  LEDGER_CATEGORIES,
  type CrewBonusConfig,
  type CrewFlight,
  type RunEngineState,
  type RunFlightRecord,
} from '../src/index.js';

let seq = 0;
function m(role: CrewRole, skill: number, over: Partial<CrewMember> = {}): CrewMember {
  seq += 1;
  const rank: CrewRank = role === 'broker' || role === 'sentry' || role === 'muscle' ? 1 : role === 'foreman' || role === 'haggler' ? 2 : 3;
  return {
    id: `m${seq}`,
    rank,
    role,
    name: `Member ${seq}`,
    nickname: 'Test',
    bio: 'b',
    skill,
    loyalty: 60,
    stationCode: 'EDFE',
    stationContinent: 'EU',
    recruitCostUsd: 0,
    hiredAtMs: 0,
    ...over,
  };
}

const EU_TO_NA: CrewFlight = { originCode: 'EDFE', destinationCode: 'KTMB', originContinent: 'EU', destinationContinent: 'NA' };
const NA_TO_NA: CrewFlight = { originCode: 'KTMB', destinationCode: 'KJFK', originContinent: 'NA', destinationContinent: 'NA' };
const UNKNOWN: CrewFlight = { originCode: 'X', destinationCode: 'Y', originContinent: null, destinationContinent: null };

describe('role bonuses scale with skill/100 and stack (deep dive §8 [C])', () => {
  it('[S] examples: an overseer at skill 74 gives +37.0%; a launderer at 77 gives +15.4% payout and −11.5% crash', () => {
    expect(overseerBoost([m('overseer', 74)], 'EU')).toBeCloseTo(0.37, 10);
    const l = [m('launderer', 77)];
    expect(crewPayoutBonus(l, NA_TO_NA).share).toBeCloseTo(0.154, 10);
    expect(crewCrashReduction(l)).toBeCloseTo(0.1155, 10);
    const view = crewBonusOf(l[0] as CrewMember, l);
    expect(view.value).toBeCloseTo(0.154, 10);
    expect(view.secondValue).toBeCloseTo(0.1155, 10);
  });

  it('skill 0 gives nothing, skill 100 the full table value; out-of-range skill is clamped', () => {
    expect(crewPayoutBonus([m('launderer', 0)], NA_TO_NA).share).toBe(0);
    expect(crewPayoutBonus([m('launderer', 100)], NA_TO_NA).share).toBeCloseTo(0.2, 10);
    expect(crewPayoutBonus([m('launderer', 150)], NA_TO_NA).share).toBeCloseTo(0.2, 10);
  });

  it('stacks across members', () => {
    expect(crewPayoutBonus([m('launderer', 100), m('launderer', 50)], NA_TO_NA).share).toBeCloseTo(0.3, 10);
  });
});

describe('station scoping', () => {
  it('broker (continent): only flights starting OR ending on their continent', () => {
    const b = [m('broker', 100)];
    expect(crewPayoutBonus(b, EU_TO_NA).share).toBeCloseTo(0.05, 10);
    expect(crewPayoutBonus(b, { ...EU_TO_NA, originContinent: 'NA', destinationContinent: 'EU' }).share).toBeCloseTo(0.05, 10);
    expect(crewPayoutBonus(b, NA_TO_NA).share).toBe(0);
    expect(crewPayoutBonus(b, UNKNOWN).share).toBe(0);
    expect(crewPayoutBonus([m('broker', 100, { stationContinent: null })], EU_TO_NA).share).toBe(0);
  });

  it('overseer (continent): boosts brokers and sentries stationed on its continent only', () => {
    const broker = m('broker', 100);
    const overseerEu = m('overseer', 100);
    const overseerNa = m('overseer', 100, { stationCode: 'KTMB', stationContinent: 'NA' });
    expect(crewPayoutBonus([broker, overseerEu], EU_TO_NA).share).toBeCloseTo(0.075, 10);
    expect(crewPayoutBonus([broker, overseerNa], EU_TO_NA).share).toBeCloseTo(0.05, 10);
    // [D] two overseers on the continent add up: × (1 + 0.5 + 0.5).
    expect(crewPayoutBonus([broker, overseerEu, m('overseer', 100)], EU_TO_NA).share).toBeCloseTo(0.1, 10);
    // The overseer itself adds no payout.
    expect(crewPayoutBonus([overseerEu], EU_TO_NA).share).toBe(0);
    const sentry = m('sentry', 50);
    expect(crewTurfDefence([sentry, overseerEu], ['EDFE'])).toBeCloseTo(10 * 0.5 * 1.5, 10);
  });

  it('sentry and foreman (airport): only their own airport', () => {
    expect(crewTurfDefence([m('sentry', 100)], ['EDFE', 'KTMB'])).toBeCloseTo(10, 10);
    expect(crewTurfDefence([m('sentry', 100)], ['KTMB'])).toBe(0);
    expect(crewLabProductionBonus([m('foreman', 100)], 'EDFE')).toBeCloseTo(0.15, 10);
    expect(crewLabProductionBonus([m('foreman', 100)], 'KTMB')).toBe(0);
  });

  it('global roles: muscle, haggler, launderer apply anywhere', () => {
    expect(crewAttackStopChance([m('muscle', 100), m('muscle', 40)])).toBeCloseTo(0.07, 10);
    expect(crewRentDiscount([m('haggler', 100)])).toBeCloseTo(0.1, 10);
    expect(crewSellPriceBonus([m('haggler', 50)])).toBeCloseTo(0.05, 10);
    // [D] M8 balance pass: the summed sell bonus is capped at maxTotalSellShare (0.10); the rent discount is not.
    expect(balance.crew.roles.haggler.maxTotalSellShare).toBe(0.1);
    expect(crewSellPriceBonus([m('haggler', 100), m('haggler', 100)])).toBeCloseTo(0.1, 10);
    expect(crewSellPriceBonus([m('haggler', 50), m('haggler', 30)])).toBeCloseTo(0.08, 10);
    expect(crewRentDiscount([m('haggler', 100), m('haggler', 100)])).toBeCloseTo(0.2, 10);
    expect(crewPayoutBonus([m('launderer', 100)], UNKNOWN).share).toBeCloseTo(0.2, 10);
  });
});

describe('wages (deep dive §8 [C]): 1% / 2% / 5% per job by rank, total capped at 50%', () => {
  it('[S] 6 rank-1 + 4 rank-2 members = 14% per job', () => {
    const roster = [...Array.from({ length: 6 }, () => m('broker', 50)), ...Array.from({ length: 4 }, () => m('haggler', 50))];
    expect(crewWage(roster).share).toBeCloseTo(0.14, 10);
    expect(crewWage(roster).capped).toBe(false);
  });

  it('a full L50 roster (8/5/4) is 38%, under the cap', () => {
    const roster = [
      ...Array.from({ length: 8 }, () => m('broker', 50)),
      ...Array.from({ length: 5 }, () => m('haggler', 50)),
      ...Array.from({ length: 4 }, () => m('launderer', 50)),
    ];
    expect(crewWage(roster).share).toBeCloseTo(0.38, 10);
  });

  it('capped at 50%: exactly at the cap is not "capped"; above it is', () => {
    const cfg: CrewBonusConfig = { crew: { ...balance.crew, wageShare: { 1: 0.25, 2: 0.26, 3: 0.05 } } };
    const at = crewWage([m('broker', 1), m('broker', 1)], cfg);
    expect(at).toEqual({ share: 0.5, uncappedShare: 0.5, capShare: 0.5, capped: false });
    const over = crewWage([m('broker', 1), m('haggler', 1)], cfg);
    expect(over.share).toBe(0.5);
    expect(over.uncappedShare).toBeCloseTo(0.51, 10);
    expect(over.capped).toBe(true);
  });

  it('no crew, no wage', () => {
    expect(crewWage([]).share).toBe(0);
    expect(crewRunEffects([], EU_TO_NA)).toBeNull();
  });
});

describe('crash reduction cap (deep dive §4 [C] 80%)', () => {
  it('six launderers at skill 100 (90%) are capped at 80%', () => {
    const roster = Array.from({ length: 6 }, () => m('launderer', 100));
    expect(crewCrashReduction(roster)).toBe(0.8);
  });
});

describe('pay chain steps', () => {
  it('cashAfterCrewBonus: rows add up to the bonus exactly', () => {
    const fx = crewRunEffects([m('launderer', 77), m('broker', 33), m('broker', 91)], EU_TO_NA);
    const out = cashAfterCrewBonus(1_001, fx);
    expect(out.rows).toHaveLength(3);
    expect(out.rows.reduce((s, r) => s + r.cashUsd, 0)).toBe(out.bonusUsd);
    expect(out.cashUsd).toBe(Math.round(1_001 * (1 + (fx?.payout.share ?? 0))));
  });

  it('cashAfterCrewWages: round(cash × (1 − share)); wage = cash − net', () => {
    const fx = crewRunEffects([m('launderer', 50)], NA_TO_NA);
    expect(cashAfterCrewWages(1_001, fx)).toEqual({ cashUsd: 951, wageUsd: 50 });
    expect(cashAfterCrewWages(0, fx)).toEqual({ cashUsd: 0, wageUsd: 0 });
    expect(cashAfterCrewWages(500, null)).toEqual({ cashUsd: 500, wageUsd: 0 });
  });

  it('discountedRentUsd: whole USD; 0 leaves the fee as it is', () => {
    expect(discountedRentUsd(250, 0)).toBe(250);
    expect(discountedRentUsd(250, 0.1)).toBe(225);
    expect(discountedRentUsd(255, 0.05)).toBe(242);
  });
});

// ---- the run engine ----

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };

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

const flight: RunFlightRecord = {
  takeoffAtMs: 1_000,
  simAirborneSec: 1_800,
  fuelAtTakeoffKg: 100,
  fuelAtLandingKg: 90,
  touchdown: { vsFpm: 45 },
  crash: null,
  notTracked: false,
};

function accepted(): RunEngineState {
  const r = acceptJob(initialRunState(), job(), { aircraft: { latDeg: 0, lonDeg: 0 }, nowMs: 0 });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

const stopped = { type: 'Stopped' as const, atMs: 5_000, ...north(55), flight };
const ANYWHERE: CrewFlight = UNKNOWN;

describe('run engine: crew on a completed job', () => {
  it('launderer 100 (+20%) and one rank-3 wage (5%): 640 → 768 → 730; the debrief lists both', () => {
    const fx = crewRunEffects([m('launderer', 100)], ANYWHERE);
    const out = applyFlightEvent(accepted(), stopped, undefined, undefined, [], fx);
    const d = out.debrief;
    expect(d?.cashUsd).toBe(730);
    expect(d?.crew).toEqual({
      bonusRows: [{ memberId: expect.any(String) as string, name: expect.any(String) as string, role: 'launderer', share: 0.2, cashUsd: 128 }],
      bonusUsd: 128,
      members: 1,
      wageShare: 0.05,
      wageUncappedShare: 0.05,
      wageUsd: 38,
    });
    expect(out.state.career.cashUsd).toBe(730);
    expect(d?.toCashUsd).toBe(730);
  });

  it('no crew: the debrief has no crew block and the cash is unchanged', () => {
    const out = applyFlightEvent(accepted(), stopped);
    expect(out.debrief?.crew).toBeUndefined();
    expect(out.debrief?.cashUsd).toBe(640);
  });

  it('a crew with no payout role still takes its wage', () => {
    const fx = crewRunEffects([m('muscle', 100), m('muscle', 100)], ANYWHERE);
    const out = applyFlightEvent(accepted(), stopped, undefined, undefined, [], fx);
    expect(out.debrief?.cashUsd).toBe(627); // round(640 × 0.98)
    expect(out.debrief?.crew?.bonusRows).toEqual([]);
    expect(out.debrief?.crew?.wageUsd).toBe(13);
  });

  it('the crew bonus comes before the reward cards, the wage cut after them (§3 pay chain)', () => {
    const doubleDown: HeldCard = { id: 'o1#double', cardId: 'double', kind: 'waiting', effect: 'payoutMultiplier', pickedAtMs: 0 };
    const fx = crewRunEffects([m('launderer', 100)], ANYWHERE);
    const out = applyFlightEvent(accepted(), stopped, undefined, undefined, [doubleDown], fx);
    // 640 × 1.2 = 768 → × payoutMultiplier → × 0.95
    const afterCard = 768 * balance.rewardCards.payoutMultiplier;
    expect(out.debrief?.cashUsd).toBe(Math.round(afterCard * 0.95));
    expect(out.debrief?.crew?.wageUsd).toBe(afterCard - Math.round(afterCard * 0.95));
  });

  it('the wage cut comes before the payout waterfall: crash debt is paid from what is left', () => {
    const s = accepted();
    const withDebt: RunEngineState = { ...s, career: { ...s.career, crashDebtUsd: 700 } };
    const fx = crewRunEffects([m('launderer', 100)], ANYWHERE);
    const out = applyFlightEvent(withDebt, stopped, undefined, undefined, [], fx);
    expect(out.debrief?.debtRepaidUsd).toBe(700);
    expect(out.debrief?.toCashUsd).toBe(30);
  });
});

describe('run engine: crew on a crash', () => {
  it('a launderer cuts the cargo penalty (640 × tier 1 × (1 − 0.15) = 544) and the report says so', () => {
    const fx = crewRunEffects([m('launderer', 100)], ANYWHERE);
    const s = accepted();
    const rich: RunEngineState = { ...s, career: { ...s.career, cashUsd: 10_000 } };
    const out = applyFlightEvent(rich, { type: 'CrashDetected', kind: 'hardLanding', atMs: 4_000, ...north(55) }, undefined, undefined, [], fx);
    expect(out.crash?.penaltyUsd).toBe(544);
    expect(out.crash?.crewReduction).toEqual({ share: 0.15, savedUsd: 96 });
    expect(out.state.career.cashUsd).toBe(10_000 - 544);
  });

  it('no reduction field without a launderer', () => {
    const fx = crewRunEffects([m('broker', 100)], ANYWHERE);
    const out = applyFlightEvent(accepted(), { type: 'CrashDetected', kind: 'hardLanding', atMs: 4_000, ...north(55) }, undefined, undefined, [], fx);
    expect(out.crash?.penaltyUsd).toBe(640);
    expect(out.crash?.crewReduction).toBeUndefined();
  });
});

describe('rental discount hook (accept)', () => {
  it('the rental offer and the fee charged are discounted', () => {
    const fleet = {
      recognition: { state: 'recognised' as const, catalogId: 'cessna-152', via: 'pattern' as const, title: 'x', livery: null },
      owned: [],
      confirmRent: false,
    };
    const plain = checkAircraftForJob(job(), fleet, { level: 12, cashUsd: 1e6 });
    const cut = checkAircraftForJob(job(), { ...fleet, rentDiscount: 0.1 }, { level: 12, cashUsd: 1e6 });
    expect(plain.ok).toBe(false);
    expect(cut.ok).toBe(false);
    if (plain.ok || cut.ok) return;
    const full = plain.rent?.rentUsd ?? 0;
    expect(full).toBeGreaterThan(0);
    expect(cut.rent?.rentUsd).toBe(Math.round(full * 0.9));
    const confirmed = checkAircraftForJob(job(), { ...fleet, confirmRent: true, rentDiscount: 0.1 }, { level: 12, cashUsd: 1e6 });
    expect(confirmed.ok && confirmed.aircraft.rentUsd).toBe(Math.round(full * 0.9));
  });
});

describe('ledger categories (M6)', () => {
  it('crewRecruit is cash; crewWages is neither cash nor crash debt', () => {
    const r = replayLedger([
      { category: LEDGER_CATEGORIES.careerStart, amountCents: 10_000_00 },
      { category: LEDGER_CATEGORIES.crewRecruit, amountCents: -3_600_00 },
      { category: LEDGER_CATEGORIES.crewWages, amountCents: -38_00 },
    ]);
    expect(r).toEqual({ cashUsd: 6_400, crashDebtUsd: 0, unknownCategories: [] });
  });
});
