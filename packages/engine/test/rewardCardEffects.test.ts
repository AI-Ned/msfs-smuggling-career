import { balance, REWARD_CARDS, WORLD_CONTINENTS } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  M_PER_NM,
  TUTORIAL_JOB_ID,
  type BoardAirport,
  type BoardJob,
  type HeldCard,
  type Loan,
  type RewardCardEffect,
  type RewardCardOffer,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  appendOffer,
  applyFlightEvent,
  boardBoostOf,
  boardCardRef,
  boardCardsToFire,
  cardActsOnRun,
  cashAfterCards,
  DEFAULT_RUN_CONFIG,
  generateBoard,
  initialRunState,
  nextRegionRung,
  parseBoardCardRef,
  pickCard,
  rentalDamageFeeUsd,
  runCardEffects,
  type CandidateRunway,
  type DestinationCandidate,
  type GenerateBoardInput,
  type RegionsConfig,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// M2 task 5b: the waiting and permanent reward cards acting on pay, grading,
// crashes, the rental damage fee and the board. Synthetic geometry as in
// crash.test.ts: points due north of 0°/0° lie latitude × NM_PER_DEG nm away.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };
const T_ACCEPT = 10_000;
const rc = balance.rewardCards;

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

/** Butter, efficient fuel (10 kg of ≈ 14.67 kg expected), efficient time: every grade positive. */
function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return { takeoffAtMs: 1_000, simAirborneSec: 1_800, fuelAtTakeoffKg: 100, fuelAtLandingKg: 90, touchdown: { vsFpm: 45 }, crash: null, notTracked: false, ...over };
}

const stopped = (f: RunFlightRecord = flight()): RunFlightEvent => ({ type: 'Stopped', atMs: 50_000, ...DEST, flight: f });
const crashAt = (fromDestNm: number): RunFlightEvent => ({ type: 'CrashDetected', kind: 'hardLanding', atMs: 40_000, ...north(55 - fromDestNm) });

/** A held card of the content catalogue: id '<offer>#<card>'. */
function held(cardId: string, pickedAtMs = 1, offer = `o${pickedAtMs}`): HeldCard {
  const c = REWARD_CARDS.find((x) => x.id === cardId)!;
  if (c.kind === 'immediate') throw new Error('immediate cards are never held');
  return { id: `${offer}#${cardId}`, cardId, kind: c.kind, effect: c.effect, pickedAtMs };
}

/** An accepted run of `j` at T_ACCEPT with the given money. */
function accepted(j: BoardJob = job(), money: Partial<RunEngineState['career']> = {}, nowMs = T_ACCEPT): RunEngineState {
  const base = initialRunState();
  const r = acceptJob({ ...base, career: { ...base.career, cashUsd: 0, crashDebtUsd: 0, ...money } }, j, { aircraft: ORIGIN, nowMs });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

/** Completes a run with these held cards. */
function complete(cards: readonly HeldCard[], f: RunFlightRecord = flight(), state: RunEngineState = accepted()) {
  return applyFlightEvent(state, stopped(f), DEFAULT_RUN_CONFIG, undefined, cards);
}

describe('which cards act on a run [D]', () => {
  it('cards picked at or before the accept act; one picked later (during the run) waits; never the tutorial', () => {
    const active = { job: job(), acceptedAtMs: T_ACCEPT };
    expect(cardActsOnRun(held('double-down', T_ACCEPT), active)).toBe(true);
    expect(cardActsOnRun(held('double-down', T_ACCEPT + 1), active)).toBe(false);
    expect(cardActsOnRun(held('double-down', 1), { job: job({ id: TUTORIAL_JOB_ID }), acceptedAtMs: T_ACCEPT })).toBe(false);
  });

  it('a waiting card picked during the active run (after a restart) does not apply to it, and stays held', () => {
    const late = held('double-down', T_ACCEPT + 5);
    const out = complete([late]);
    expect(out.debrief?.cashUsd).toBe(640);
    expect(out.debrief?.cardRows).toBeUndefined();
    expect(out.cardsUsed).toEqual([]);
    // The next run, accepted after the pick, gets it.
    const next = complete([late], flight(), accepted(job(), {}, T_ACCEPT + 100));
    expect(next.debrief?.cashUsd).toBe(1_280);
    expect(next.cardsUsed).toEqual([late]);
  });
});

describe('Double Down (payoutMultiplier) and The Benefactor (cashBonus)', () => {
  it('off: cash is the payout; on: × payoutMultiplier, one debrief row, the card consumed', () => {
    expect(rc.payoutMultiplier).toBe(2);
    const off = complete([]);
    expect(off.debrief).toMatchObject({ cashUsd: 640, toCashUsd: 640 });
    expect(off.debrief?.cardRows).toBeUndefined();
    expect(off.cardsUsed).toEqual([]);
    const dd = held('double-down');
    const on = complete([dd]);
    expect(on.debrief).toMatchObject({ cashUsd: 1_280, toCashUsd: 1_280 });
    expect(on.debrief?.cardRows).toEqual([{ effect: 'payoutMultiplier', heldId: dd.id, cardId: 'double-down', multiplier: 2, cashUsd: 640 }]);
    expect(on.cardsUsed).toEqual([dd]);
    expect(on.state.career.cashUsd).toBe(1_280);
    // XP is untouched by the cash cards.
    expect(on.debrief?.totalXp).toBe(off.debrief?.totalXp);
  });

  it('exactly once: two consecutive jobs, only the first is doubled', () => {
    let cards: HeldCard[] = [held('double-down')];
    const first = complete(cards);
    cards = cards.filter((h) => !first.cardsUsed.includes(h));
    const second = complete(cards, flight(), { ...accepted(job(), {}, T_ACCEPT + 50_000), career: first.state.career });
    expect(first.debrief?.cashUsd).toBe(1_280);
    expect(second.debrief?.cashUsd).toBe(640);
    expect(second.cardsUsed).toEqual([]);
    expect(second.state.career.cashUsd).toBe(1_920);
  });

  it('the oldest of two identical waiting cards fires first', () => {
    const older = held('double-down', 1, 'a');
    const newer = held('double-down', 2, 'b');
    const out = complete([newer, older].sort((x, y) => x.pickedAtMs - y.pickedAtMs));
    expect(out.cardsUsed).toEqual([older]);
    expect(out.debrief?.cardRows?.[0]).toMatchObject({ heldId: older.id });
  });

  it('The Benefactor: + cashBonus on every job, never consumed', () => {
    expect(rc.cashBonus).toBe(0.075);
    const ben = held('the-benefactor');
    const a = complete([ben]);
    expect(a.debrief?.cashUsd).toBe(640 + Math.round(640 * 0.075));
    expect(a.debrief?.cardRows).toEqual([{ effect: 'cashBonus', heldId: ben.id, cardId: 'the-benefactor', share: 0.075, cashUsd: 48 }]);
    expect(a.cardsUsed).toEqual([]);
    const b = complete([ben], flight(), accepted(job({ payoutUsd: 1_001 })));
    expect(b.debrief?.cashUsd).toBe(1_001 + 75);
    expect(b.cardsUsed).toEqual([]);
  });

  it('chain order: payout → Double Down → The Benefactor → (M3 hook) Challenging spotted ×0.75', () => {
    const fx = { payoutMultiplier: held('double-down'), cashBonus: [held('the-benefactor')] };
    // 640 × 2 = 1,280; + 7.5% = 96 → 1,376; spotted ×0.75 after the cards → 1,032.
    expect(cashAfterCards(640, fx).cashUsd).toBe(1_376);
    expect(cashAfterCards(640, fx, DEFAULT_RUN_CONFIG, [0.75]).cashUsd).toBe(1_032);
    // Had the cut come first, the cards would act on less: (640 × 0.75) × 2 × 1.075 = 1,032 too, but
    // with uneven numbers the order shows: 333 → 666 → +50 = 716 → ×0.75 = 537.
    expect(cashAfterCards(333, fx, DEFAULT_RUN_CONFIG, [0.75]).cashUsd).toBe(537);
    expect(cashAfterCards(333, { payoutMultiplier: null, cashBonus: [] }, DEFAULT_RUN_CONFIG, [0.75]).cashUsd).toBe(250);
  });

  it('the waterfall with Double Down while holding crash debt and a loan (cents exact)', () => {
    const loan: Loan = { id: 'loan-a', principalUsd: 1_000, interestRate: 0.15, interestUsd: 150, owedUsd: 1_150, remainingUsd: 1_150, tierClass: 1, openedAtMs: 5 };
    const out = complete([held('double-down')], flight(), accepted(job(), { cashUsd: 10.01, crashDebtUsd: 100.5, loan }));
    // 1,280 cash: 100.50 debt first; 25% of 1,179.50 = 294.875 → 294.88 to the loan; 884.62 to cash.
    expect(out.debrief).toMatchObject({ cashUsd: 1_280, debtRepaidUsd: 100.5, loanRepaidUsd: 294.88, toCashUsd: 884.62 });
    expect(out.state.career).toMatchObject({ cashUsd: 894.63, crashDebtUsd: 0, loan: { id: 'loan-a', remainingUsd: 855.12 } });
  });
});

describe('Night School (xpMultiplier) and Blind Eye (forgiveGrades)', () => {
  it('Night School: total XP × xpMultiplier, a row with the XP it added, consumed', () => {
    expect(rc.xpMultiplier).toBe(1.25);
    const off = complete([]);
    const ns = held('night-school');
    const on = complete([ns]);
    const total = Math.round(off.debrief!.totalXp * 1.25);
    expect(on.debrief?.totalXp).toBe(total);
    expect(on.debrief?.cardRows).toEqual([{ effect: 'xpMultiplier', heldId: ns.id, cardId: 'night-school', multiplier: 1.25, xp: total - off.debrief!.totalXp }]);
    expect(on.state.career.totalXp).toBe(total);
    expect(on.debrief?.cashUsd).toBe(640);
    expect(on.cardsUsed).toEqual([ns]);
  });

  it('Blind Eye: HARD and SLOW become neutral, the efficient fuel grade is kept; one row; consumed', () => {
    const bad = flight({ touchdown: { vsFpm: 700 }, simAirborneSec: 36_000 });
    const off = complete([], bad);
    // As flown: 30 × (1 − 5% + 5% − 10%) = 27.
    expect(off.debrief?.totalXp).toBe(27);
    const be = held('blind-eye');
    const on = complete([be], bad);
    // Forgiven: 30 × (1 + 0 + 5% + 0) = 31.5 → 32.
    expect(on.debrief?.totalXp).toBe(32);
    expect(on.debrief?.rows.slice(1)).toMatchObject([
      { kind: 'landing', grade: 'hard', bonus: 0, forgivenBonus: -0.05, xp: 0 },
      { kind: 'fuel', grade: 'efficient', bonus: 0.05, xp: 2 },
      { kind: 'time', grade: 'slow', bonus: 0, forgivenBonus: -0.1, xp: 0 },
    ]);
    expect(on.debrief?.rows[2]).not.toHaveProperty('forgivenBonus');
    expect(on.debrief?.cardRows).toEqual([
      { effect: 'forgiveGrades', heldId: be.id, cardId: 'blind-eye', forgiven: [{ kind: 'landing', grade: 'hard' }, { kind: 'time', grade: 'slow' }], xp: 5 },
    ]);
    expect(on.cardsUsed).toEqual([be]);
  });

  it('Blind Eye with nothing negative to forgive: grades as flown, the card stays held', () => {
    const be = held('blind-eye');
    const off = complete([]);
    const on = complete([be]);
    expect(on.debrief).toEqual(off.debrief);
    expect(on.cardsUsed).toEqual([]);
  });

  it('Blind Eye then Night School: the multiplier acts on the forgiven total', () => {
    const bad = flight({ touchdown: { vsFpm: 700 }, simAirborneSec: 36_000 });
    const out = complete([held('blind-eye'), held('night-school', 2)], bad);
    expect(out.debrief?.totalXp).toBe(Math.round(32 * 1.25));
    expect(out.debrief?.cardRows?.map((r) => r.effect)).toEqual(['forgiveGrades', 'xpMultiplier']);
    expect(out.cardsUsed.map((h) => h.cardId)).toEqual(['blind-eye', 'night-school']);
  });
});

describe('Guardian Angel (noCrashCargoPenalty) and Fixer\'s Favour (noRentalDamageFee)', () => {
  const rental = (s: RunEngineState): RunEngineState => ({ ...s, active: { ...s.active!, aircraft: { catalogId: 'cessna-152', ownedAircraftId: null, rentUsd: 0, condition: null } } });
  const owned = (s: RunEngineState): RunEngineState => ({
    ...s,
    active: { ...s.active!, aircraft: { catalogId: 'cessna-152', ownedAircraftId: 'owned-1', rentUsd: 0, condition: { engine: 90, gear: 90, airframe: 90 } } },
  });
  const crash = (cards: readonly HeldCard[], fromDestNm: number, state: RunEngineState) =>
    applyFlightEvent(state, crashAt(fromDestNm), DEFAULT_RUN_CONFIG, undefined, cards);

  it('off: the job-failing crash charges payout × tier multiplier; on: 0, a waiver row, consumed', () => {
    const off = crash([], 1, accepted(job(), { cashUsd: 1_000 }));
    expect(off.crash).toMatchObject({ jobFailed: true, penaltyUsd: 640, fromCashUsd: 640 });
    const ga = held('guardian-angel');
    const on = crash([ga], 1, accepted(job(), { cashUsd: 1_000 }));
    expect(on.crash).toMatchObject({ jobFailed: true, penaltyUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 });
    expect(on.crash?.cardWaivers).toEqual([{ effect: 'noCrashCargoPenalty', heldId: ga.id, cardId: 'guardian-angel', waivedUsd: 640 }]);
    expect(on.state.career.cashUsd).toBe(1_000);
    expect(on.cardsUsed).toEqual([ga]);
  });

  it('Guardian Angel is not consumed by a crash outside 3 nm in Normal mode (nothing charged)', () => {
    const ga = held('guardian-angel');
    const out = crash([ga], 10, accepted());
    expect(out.crash).toMatchObject({ jobFailed: false, penaltyUsd: 0 });
    expect(out.crash?.cardWaivers).toBeUndefined();
    expect(out.cardsUsed).toEqual([]);
  });

  it("Fixer's Favour zeroes a rental's damage fee (through rentalDamageFeeUsd) and is consumed; the cargo penalty is still charged", () => {
    const fee = rentalDamageFeeUsd({ priceUsd: 400_000 });
    expect(fee).toBe(100_000);
    expect(rentalDamageFeeUsd({ priceUsd: 400_000 }, DEFAULT_RUN_CONFIG, held('fixers-favour'))).toBe(0);
    const off = crash([], 1, rental(accepted(job(), { cashUsd: 1_000_000 })));
    expect(off.crash?.rentalDamage?.feeUsd).toBeGreaterThan(0);
    const ff = held('fixers-favour');
    const on = crash([ff], 1, rental(accepted(job(), { cashUsd: 1_000_000 })));
    expect(on.crash).toMatchObject({ penaltyUsd: 640, rentalDamage: { catalogId: 'cessna-152', feeUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 } });
    expect(on.crash?.cardWaivers).toEqual([{ effect: 'noRentalDamageFee', heldId: ff.id, cardId: 'fixers-favour', waivedUsd: off.crash!.rentalDamage!.feeUsd }]);
    expect(on.state.career.cashUsd).toBe(1_000_000 - 640);
    expect(on.cardsUsed).toEqual([ff]);
  });

  it("Fixer's Favour is not consumed in an owned aircraft (no fee), nor by a crash outside 3 nm", () => {
    const ff = held('fixers-favour');
    const own = crash([ff], 1, owned(accepted()));
    expect(own.crash).toMatchObject({ jobFailed: true, rentalDamage: null });
    expect(own.cardsUsed).toEqual([]);
    expect(crash([ff], 10, rental(accepted())).cardsUsed).toEqual([]);
  });

  it('both cards on one rental crash: both act, both consumed', () => {
    const out = crash([held('guardian-angel'), held('fixers-favour', 2)], 0.5, rental(accepted(job(), { cashUsd: 50 })));
    expect(out.crash).toMatchObject({ penaltyUsd: 0, rentalDamage: { feeUsd: 0 } });
    expect(out.cardsUsed.map((h) => h.cardId)).toEqual(['guardian-angel', 'fixers-favour']);
    expect(out.state.career).toMatchObject({ cashUsd: 50, crashDebtUsd: 0 });
  });

  it('the completion cards never act on a crash, and the crash cards never on a completion', () => {
    const cards = [held('double-down'), held('night-school', 2), held('guardian-angel', 3), held('fixers-favour', 4)];
    expect(crash(cards, 1, accepted()).cardsUsed.map((h) => h.cardId)).toEqual(['guardian-angel']);
    expect(complete(cards).cardsUsed.map((h) => h.cardId)).toEqual(['double-down', 'night-school']);
  });

  it('runCardEffects picks the oldest acting card per effect', () => {
    const fx = runCardEffects([held('double-down', 1, 'a'), held('double-down', 2, 'b'), held('the-benefactor', 3)], { job: job(), acceptedAtMs: T_ACCEPT });
    expect(fx.payoutMultiplier?.id).toBe('a#double-down');
    expect(fx.cashBonus.map((h) => h.cardId)).toEqual(['the-benefactor']);
    expect(fx.forgiveGrades).toBeNull();
  });
});

describe('the offer queue (5b)', () => {
  const offer = (id: string, cardIds: string[]): RewardCardOffer => ({
    id,
    jobId: id.split('@')[0]!,
    level: 4,
    offeredAtMs: 1,
    cards: cardIds.map((cid) => {
      const c = REWARD_CARDS.find((x) => x.id === cid)!;
      return { cardId: c.id, rarity: c.rarity, kind: c.kind, effect: c.effect };
    }),
  });

  it('appends behind the open offers (never twice); a pick names the offer and the others stay queued', () => {
    const a = offer('job-a@1', ['double-down', 'blind-eye', 'busy-phone']);
    const b = offer('job-b@2', ['night-school', 'long-reach', 'guardian-angel']);
    let cards = appendOffer(appendOffer({ offers: [], held: [] }, a), b);
    expect(appendOffer(cards, a)).toBe(cards);
    expect(cards.offers.map((o) => o.id)).toEqual(['job-a@1', 'job-b@2']);
    const pickB = pickCard({ cards, career: { cashUsd: 0, crashDebtUsd: 0 }, level: 4, nowMs: 5 }, b.id, 'long-reach');
    expect(pickB.ok && pickB.cards.offers).toEqual([a]);
    const pickA = pickCard({ cards, career: { cashUsd: 0, crashDebtUsd: 0 }, level: 4, nowMs: 5 }, a.id, 'busy-phone');
    expect(pickA.ok).toBe(true);
    if (!pickA.ok) return;
    cards = pickA.cards;
    expect(cards.offers).toEqual([b]);
    expect(cards.held.map((h) => h.id)).toEqual(['job-a@1#busy-phone']);
  });
});

// ---- the board cards ----

const GRASS_3000: CandidateRunway[] = [{ lengthFt: 3000, surface: 'unpaved' }];
let serial = 0;
function cand(distanceNm: number, codes: Partial<Pick<DestinationCandidate, 'isoCountry' | 'isoRegion' | 'continent'>> = {}): DestinationCandidate {
  serial += 1;
  const ident = `F${String(serial).padStart(4, '0')}`;
  return { ident, code: ident, name: `Field ${ident}`, latDeg: distanceNm / NM_PER_DEG, lonDeg: 0, kind: 'airport', runways: GRASS_3000, ...codes };
}
const spread = (count: number, fromNm: number, toNm: number, codes: Parameters<typeof cand>[1] = {}) =>
  Array.from({ length: count }, (_, i) => cand(fromNm + ((toNm - fromNm) * (i + 0.5)) / count, codes));

const DENSE = spread(120, 16, 99);

function boardInput(over: Partial<GenerateBoardInput> = {}): GenerateBoardInput {
  return { origin: ORIGIN, level: 1, unlockedTiers: [1], candidates: DENSE, seed: { careerId: 'cards-career', refreshCounter: 3 }, ...over };
}

describe('Busy Phone (boardSize) and Long Reach (boardReach) on the board', () => {
  it('which cards fire: the oldest of each board effect; the boost and the ref', () => {
    const cards = [held('busy-phone', 1, 'a'), held('busy-phone', 2, 'b'), held('long-reach', 3), held('double-down', 4)];
    expect(boardCardsToFire(cards).map((h) => h.id)).toEqual(['a#busy-phone', 'o3#long-reach']);
    expect(boardCardsToFire([held('double-down')])).toEqual([]);
    expect(boardBoostOf(['boardSize'])).toEqual({ extraJobs: rc.boardExtraJobs, reach: false });
    expect(boardBoostOf(['boardReach'])).toEqual({ extraJobs: 0, reach: true });
    expect(boardBoostOf(['payoutMultiplier'] as RewardCardEffect[])).toBeNull();
    expect(boardCardRef(7)).toBe('board@7');
    expect(parseBoardCardRef('board@7')).toBe(7);
    expect(parseBoardCardRef('job-1@1000')).toBeNull();
    expect(parseBoardCardRef(null)).toBeNull();
  });

  it('Busy Phone adds boardExtraJobs slots; the usual slots draw as without it; the next build (no boost) is back to normal', () => {
    expect(rc.boardExtraJobs).toBe(8);
    const normal = generateBoard(boardInput());
    const boosted = generateBoard(boardInput({ cardBoost: { extraJobs: 8, reach: false } }));
    expect(normal.targetSize).toBe(12);
    expect(normal.cardBoost).toBeUndefined();
    expect(boosted.targetSize).toBe(20);
    expect(boosted.jobs).toHaveLength(20);
    expect(boosted.jobs.slice(0, 12)).toEqual(normal.jobs);
    expect(boosted.cardBoost).toEqual({ extraJobs: 8, reach: false, reachRegion: null, reachJobs: 0 });
    const next = generateBoard(boardInput({ seed: { careerId: 'cards-career', refreshCounter: 4 } }));
    expect(next.jobs).toHaveLength(12);
    expect(next.cardBoost).toBeUndefined();
  });

  it('Busy Phone under Fleet Orders adds the same slots', () => {
    const normal = generateBoard(boardInput({ fleetOrder: 1 }));
    const boosted = generateBoard(boardInput({ fleetOrder: 1, cardBoost: { extraJobs: 8, reach: false } }));
    expect(boosted.targetSize).toBe(normal.targetSize + 8);
  });

  const ladder: RegionsConfig = {
    ladders: [
      {
        factionId: 'faction.test',
        rungs: [
          { id: 'r.one', name: 'One', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
          { id: 'r.two', name: 'Two', unlockId: 'region.2', area: { isoRegions: ['XA-02'] } },
          { id: 'r.world', name: 'World', unlockId: 'region.8', area: { continents: WORLD_CONTINENTS } },
        ],
      },
    ],
  };
  const one = { isoCountry: 'XA', isoRegion: 'XA-01', continent: 'SA' };
  const two = { isoCountry: 'XA', isoRegion: 'XA-02', continent: 'SA' };
  const world = { isoCountry: 'XB', isoRegion: 'XB-01', continent: 'EU' };
  const mixed = [...spread(4, 20, 90, one), ...spread(40, 20, 90, two), ...spread(40, 20, 90, world)];

  it('Long Reach: the next rung is the first one still locked; null at the top rung', () => {
    expect(nextRegionRung('faction.test', 1, ladder)).toEqual({ id: 'r.two', name: 'Two' });
    expect(nextRegionRung('faction.test', 6, ladder)).toEqual({ id: 'r.world', name: 'World' });
    expect(nextRegionRung('faction.test', 50, ladder)).toBeNull();
    expect(nextRegionRung('faction.unknown', 1, ladder)).toBeNull();
  });

  it('Long Reach: destinations also come from the next rung (never from rungs past it); the next build reverts', () => {
    const regions = { factionId: 'faction.test', cfg: ladder };
    const normal = generateBoard(boardInput({ candidates: mixed, regions }));
    expect(normal.jobs.every((j) => j.destinationRegion?.id === 'r.one')).toBe(true);
    const reach = generateBoard(boardInput({ candidates: mixed, regions, cardBoost: { extraJobs: 0, reach: true } }));
    const reachJobs = reach.jobs.filter((j) => j.destinationRegion?.id === 'r.two').length;
    expect(reachJobs).toBeGreaterThan(0);
    expect(reach.cardBoost).toEqual({ extraJobs: 0, reach: true, reachRegion: { id: 'r.two', name: 'Two' }, reachJobs });
    const ids = new Set(reach.jobs.map((j) => j.destinationRegion?.id));
    expect(ids.has('r.two')).toBe(true);
    expect(ids.has('r.world')).toBe(false);
    expect(reach.jobs.length).toBeGreaterThan(normal.jobs.length);
    const after = generateBoard(boardInput({ candidates: mixed, regions, seed: { careerId: 'cards-career', refreshCounter: 4 } }));
    expect(after.jobs.every((j) => j.destinationRegion?.id === 'r.one')).toBe(true);
  });

  it('M2 5c: Long Reach opened a rung but no job fell inside range: reachRegion set, reachJobs 0', () => {
    const regions = { factionId: 'faction.test', cfg: ladder };
    const near = [...spread(40, 20, 90, one), ...spread(20, 3_000, 3_500, two)];
    const reach = generateBoard(boardInput({ candidates: near, regions, cardBoost: { extraJobs: 0, reach: true } }));
    expect(reach.jobs.length).toBeGreaterThan(0);
    expect(reach.jobs.every((j) => j.destinationRegion?.id === 'r.one')).toBe(true);
    expect(reach.cardBoost).toEqual({ extraJobs: 0, reach: true, reachRegion: { id: 'r.two', name: 'Two' }, reachJobs: 0 });
  });

  it('Long Reach at the top rung (or without a ladder) changes nothing but is reported', () => {
    const regions = { factionId: 'faction.test', cfg: ladder };
    const far = [...spread(20, 320, 1_500, one), ...spread(20, 320, 1_500, two), ...spread(20, 320, 1_500, world)];
    const top = generateBoard(boardInput({ level: 50, candidates: far, regions }));
    const topReach = generateBoard(boardInput({ level: 50, candidates: far, regions, cardBoost: { extraJobs: 0, reach: true } }));
    expect(top.jobs.length).toBeGreaterThan(0);
    expect(topReach.jobs).toEqual(top.jobs);
    expect(topReach.cardBoost).toEqual({ extraJobs: 0, reach: true, reachRegion: null, reachJobs: 0 });
    const noLadder = generateBoard(boardInput({ cardBoost: { extraJobs: 0, reach: true } }));
    expect(noLadder.jobs).toEqual(generateBoard(boardInput()).jobs);
  });
});
