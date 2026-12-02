import { balance, catalogAircraftById, type Balance } from '@smuggler/content';
import type { AircraftCondition, BoardAirport, BoardJob, Loan, OwnedAircraft } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  applyPayout,
  classUnlockLevel,
  DEFAULT_LOAN_CONFIG,
  DEFAULT_RUN_CONFIG,
  initialRunState,
  LEDGER_CATEGORIES,
  loanDrawnRef,
  loanOffer,
  loanOwedUsd,
  loanStateOf,
  loanTierAt,
  loanUnlockLevel,
  parseLoan,
  payLoan,
  replayLedger,
  resaleValueUsd,
  restoreRunState,
  sellAircraft,
  takeLoan,
  type LoanConfig,
  type LoanMoney,
  type RunConfig,
  type RunFlightRecord,
} from '../src/index.js';

const L = balance.loan;
const tierOf = (cls: number) => {
  const t = L.tiers.find((x) => x.class === cls);
  if (!t) throw new Error(`no tier ${cls}`);
  return t;
};

/** A loan owing `remainingUsd` (principal and rate as on the class-1 tier). */
function loanOwing(remainingUsd: number, over: Partial<Loan> = {}): Loan {
  return {
    id: 'loan-test',
    principalUsd: 10_000,
    interestRate: tierOf(1).interestRate,
    interestUsd: 1_500,
    owedUsd: Math.max(11_500, remainingUsd),
    remainingUsd,
    tierClass: 1,
    openedAtMs: 1,
    ...over,
  };
}

describe('balance.loan (deep dive §11 [C] structure, [D] amounts)', () => {
  it('one tier per aircraft class 1–6, class 1 max $30,000 [D] (§18.6 [C] $25k–$30k at L2), 25% auto-repay [C]', () => {
    expect(L.tiers.map((t) => t.class)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(tierOf(1).maxPrincipalUsd).toBe(30_000);
    expect(L.autoRepayShare).toBe(0.25);
    for (const t of L.tiers) {
      expect(t.maxPrincipalUsd).toBeGreaterThan(L.minPrincipalUsd);
      expect(t.interestRate).toBeGreaterThanOrEqual(0);
    }
    // Each tier lends more than the one below.
    for (let i = 1; i < L.tiers.length; i++) expect(L.tiers[i]!.maxPrincipalUsd).toBeGreaterThan(L.tiers[i - 1]!.maxPrincipalUsd);
  });
});

describe('the L2 gate and tier resolution (classes from the unlock ladder)', () => {
  it('locked below the ladder level of feature.loan (L2 [C]); open at it', () => {
    expect(loanUnlockLevel()).toBe(2);
    expect(loanOffer(1)).toBeNull();
    expect(loanTierAt(1)).toBeNull();
    expect(loanOffer(2)).toEqual({ tierClass: 1, minPrincipalUsd: L.minPrincipalUsd, maxPrincipalUsd: 30_000, interestRate: tierOf(1).interestRate });
  });

  it('the tier on offer is the highest class unlocked: one level short of each class unlock keeps the lower tier', () => {
    for (const cls of [2, 3, 4, 5, 6] as const) {
      const at = classUnlockLevel(cls);
      expect(loanOffer(at - 1)?.tierClass, `L${at - 1}`).toBe(cls - 1);
      expect(loanOffer(at)?.tierClass, `L${at}`).toBe(cls);
      expect(loanOffer(at)?.maxPrincipalUsd).toBe(tierOf(cls).maxPrincipalUsd);
    }
    expect(loanOffer(50)?.tierClass).toBe(6);
  });

  it('reads every number from balance.loan (a modified config changes the offer)', () => {
    const cfg: LoanConfig = {
      loan: { minPrincipalUsd: 500, autoRepayShare: 0.5, tiers: [{ class: 1, maxPrincipalUsd: 7_000, interestRate: 0.1 }] },
    };
    expect(loanOffer(2, cfg)).toEqual({ tierClass: 1, minPrincipalUsd: 500, maxPrincipalUsd: 7_000, interestRate: 0.1 });
    // Only class 1 has a tier in this config, so it stays the offer at L50.
    expect(loanOffer(50, cfg)?.tierClass).toBe(1);
    const r = takeLoan({ cashUsd: 0, crashDebtUsd: 0 }, 2, 7_000, 0, cfg);
    expect(r.ok && r.loan.remainingUsd).toBe(7_700);
    const paid = applyPayout({ cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(10_000) }, 1_000, cfg);
    expect(paid.loanRepaidUsd).toBe(500);
  });
});

describe('takeLoan: interest once up front [C], one loan at a time [C]', () => {
  it('borrowing P puts P into cash and owes round2(P × (1 + rate)) [D]', () => {
    const rate = tierOf(1).interestRate;
    const start: LoanMoney = { cashUsd: 100.5, crashDebtUsd: 0 };
    const r = takeLoan(start, 2, 30_000, 1_700_000_000_000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.career.cashUsd).toBe(30_100.5);
    expect(r.loan).toEqual({
      id: 'loan-' + (1_700_000_000_000).toString(36),
      principalUsd: 30_000,
      interestRate: rate,
      interestUsd: Math.round(30_000 * rate * 100) / 100,
      owedUsd: Math.round(30_000 * (1 + rate) * 100) / 100,
      remainingUsd: Math.round(30_000 * (1 + rate) * 100) / 100,
      tierClass: 1,
      openedAtMs: 1_700_000_000_000,
    });
    expect(r.career.loan).toEqual(r.loan);
    expect(loanOwedUsd(30_000, 0.15)).toEqual({ owedUsd: 34_500, interestUsd: 4_500 });
  });

  it('cents rounding of the amount owed: $1,003 at 15% owes $1,153.45; at 12.345% owes $1,126.82', () => {
    expect(loanOwedUsd(1_003, 0.15)).toEqual({ owedUsd: 1_153.45, interestUsd: 150.45 });
    // 1,003 × 1.12345 = 1,126.82035 → 1,126.82
    expect(loanOwedUsd(1_003, 0.12345)).toEqual({ owedUsd: 1_126.82, interestUsd: 123.82 });
  });

  it('refuses below L2, a second loan while one is open, amounts outside [min, max], and non-whole amounts', () => {
    const money = { cashUsd: 0, crashDebtUsd: 0 };
    expect(takeLoan(money, 1, 5_000, 0)).toEqual({ ok: false, reason: 'locked' });
    expect(takeLoan({ ...money, loan: loanOwing(0.01) }, 2, 5_000, 0)).toEqual({ ok: false, reason: 'loanOpen' });
    expect(takeLoan(money, 2, L.minPrincipalUsd - 1, 0)).toEqual({ ok: false, reason: 'belowMin' });
    expect(takeLoan(money, 2, L.minPrincipalUsd, 0).ok).toBe(true);
    expect(takeLoan(money, 2, 30_000, 0).ok).toBe(true);
    expect(takeLoan(money, 2, 30_001, 0)).toEqual({ ok: false, reason: 'aboveMax' });
    expect(takeLoan(money, classUnlockLevel(2), 30_001, 0).ok).toBe(true);
    expect(takeLoan(money, 2, 1_500.5, 0)).toEqual({ ok: false, reason: 'invalidAmount' });
    expect(takeLoan(money, 2, 0, 0)).toEqual({ ok: false, reason: 'invalidAmount' });
    expect(takeLoan(money, 2, Number.NaN, 0)).toEqual({ ok: false, reason: 'invalidAmount' });
  });

  it('[D] a loan may be taken with crash debt open: the principal reaches cash, the debt is untouched', () => {
    const r = takeLoan({ cashUsd: 0, crashDebtUsd: 2_000 }, 2, 5_000, 0);
    expect(r.ok && r.career).toMatchObject({ cashUsd: 5_000, crashDebtUsd: 2_000 });
  });

  it('a closed loan (null) allows a new one', () => {
    expect(takeLoan({ cashUsd: 0, crashDebtUsd: 0, loan: null }, 2, 5_000, 0).ok).toBe(true);
  });
});

describe('the payout waterfall with a loan (deep dive §4 [C])', () => {
  it('§18.6 [C]: a $4,800 payout with no debt puts $1,200 on the loan', () => {
    const r = applyPayout({ cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(30_000) }, 4_800);
    expect(r).toMatchObject({ debtRepaidUsd: 0, loanRepaidUsd: 1_200, toCashUsd: 3_600 });
    expect(r.career).toMatchObject({ cashUsd: 3_600, crashDebtUsd: 0 });
    expect(r.career.loan?.remainingUsd).toBe(28_800);
  });

  it('crash debt is paid in full first, then 25% of the remainder goes to the loan', () => {
    const r = applyPayout({ cashUsd: 50, crashDebtUsd: 800, loan: loanOwing(30_000) }, 4_800);
    expect(r).toMatchObject({ debtRepaidUsd: 800, loanRepaidUsd: 1_000, toCashUsd: 3_000 });
    expect(r.career).toMatchObject({ cashUsd: 3_050, crashDebtUsd: 0 });
    // Debt larger than the payout: nothing is left for the loan.
    const deep = applyPayout({ cashUsd: 0, crashDebtUsd: 9_000, loan: loanOwing(30_000) }, 4_800);
    expect(deep).toMatchObject({ debtRepaidUsd: 4_800, loanRepaidUsd: 0, toCashUsd: 0 });
    expect(deep.career.loan?.remainingUsd).toBe(30_000);
  });

  it('the payment is capped at what is owed, and the loan closes at 0', () => {
    const r = applyPayout({ cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(300.25) }, 4_800);
    expect(r).toMatchObject({ loanRepaidUsd: 300.25, toCashUsd: 4_499.75 });
    expect(r.career.loan).toBeNull();
    // Exactly the share: closes too.
    const exact = applyPayout({ cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(1_200) }, 4_800);
    expect(exact.loanRepaidUsd).toBe(1_200);
    expect(exact.career.loan).toBeNull();
    // One cent more owed than the share: stays open with 1 cent.
    const left = applyPayout({ cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(1_200.01) }, 4_800);
    expect(left.career.loan?.remainingUsd).toBe(0.01);
  });

  it('cents rounding: 25% of $641 is $160.25; of $0.03 is $0.01 (round half up)', () => {
    const r = applyPayout({ cashUsd: 0.1, crashDebtUsd: 0, loan: loanOwing(30_000) }, 641);
    expect(r).toMatchObject({ loanRepaidUsd: 160.25, toCashUsd: 480.75 });
    expect(r.career.cashUsd).toBe(480.85);
    const tiny = applyPayout({ cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(30_000) }, 0.03);
    expect(tiny).toMatchObject({ loanRepaidUsd: 0.01, toCashUsd: 0.02 });
    // 0.02 × 0.25 = 0.005 → rounds to 0.01 (half up in cents)
    expect(applyPayout({ cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(30_000) }, 0.02).loanRepaidUsd).toBe(0.01);
  });

  it('without a loan the waterfall is unchanged (debt, then cash)', () => {
    expect(applyPayout({ cashUsd: 0, crashDebtUsd: 100, loan: null }, 640)).toMatchObject({ debtRepaidUsd: 100, loanRepaidUsd: 0, toCashUsd: 540 });
  });

  it('a completed run pays through it: the debrief shows loanRepaidUsd and the career loan goes down', () => {
    const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: 0, lonDeg: 0 };
    const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Dest', latDeg: 0.5, lonDeg: 0 };
    const job: BoardJob = {
      id: 'j1', slot: 1, starter: false, tier: 1, commodityId: 't1-herb-bales', cargoKg: 60, requiredClass: 1,
      origin: ORIGIN, destination: DEST, distanceNm: 30, payoutUsd: 4_800, xp: 30, payVariance: 1, validation: 'msfs',
    };
    const base = initialRunState();
    const start = { ...base, career: { ...base.career, level: 2, totalXp: 100, cashUsd: 0, crashDebtUsd: 0, loan: loanOwing(30_000) } };
    const acc = acceptJob(start, job, { aircraft: ORIGIN, nowMs: 0 });
    if (!acc.ok) throw new Error(acc.reason);
    expect(acc.state.career.loan?.remainingUsd).toBe(30_000);
    const flight: RunFlightRecord = { takeoffAtMs: 1_000, landingAtMs: 2_000, onBlockAtMs: 3_000, simAirborneSec: 900, fuelAtTakeoffKg: 100, fuelAtLandingKg: 25, touchdown: { vsFpm: 100, peakG: 1.2 }, crash: null, notTracked: false };
    const done = applyFlightEvent(acc.state, { type: 'Stopped', atMs: 3_000, latDeg: DEST.latDeg, lonDeg: 0, flight });
    expect(done.debrief).toMatchObject({ cashUsd: 4_800, debtRepaidUsd: 0, loanRepaidUsd: 1_200, toCashUsd: 3_600 });
    expect(done.state.career.loan?.remainingUsd).toBe(28_800);
    expect(done.state.career.cashUsd).toBe(3_600);
  });
});

describe('payLoan: extra payments [C]', () => {
  const money = (cashUsd: number, remainingUsd = 1_000) => ({ cashUsd, crashDebtUsd: 0, loan: loanOwing(remainingUsd) });

  it('any whole-cent amount > 0 and ≤ min(cash, remaining)', () => {
    const r = payLoan(money(500), 499.99);
    expect(r).toMatchObject({ ok: true, paidUsd: 499.99, closed: false, loanId: 'loan-test' });
    expect(r.ok && r.career).toMatchObject({ cashUsd: 0.01, loan: { remainingUsd: 500.01 } });
    expect(payLoan(money(500), 500).ok).toBe(true);
    expect(payLoan(money(500), 500.01)).toEqual({ ok: false, reason: 'cannotAfford' });
    expect(payLoan(money(5_000), 1_000.01)).toEqual({ ok: false, reason: 'aboveRemaining' });
    expect(payLoan(money(500), 0)).toEqual({ ok: false, reason: 'invalidAmount' });
    expect(payLoan(money(500), -5)).toEqual({ ok: false, reason: 'invalidAmount' });
    expect(payLoan(money(500), 0.001)).toEqual({ ok: false, reason: 'invalidAmount' });
    expect(payLoan(money(500), 10.555)).toEqual({ ok: false, reason: 'invalidAmount' });
    expect(payLoan(money(500), 0.01).ok).toBe(true);
    expect(payLoan({ cashUsd: 500, crashDebtUsd: 0 }, 10)).toEqual({ ok: false, reason: 'noLoan' });
  });

  it('paying exactly what is owed closes the loan', () => {
    const r = payLoan(money(5_000), 1_000);
    expect(r).toMatchObject({ ok: true, paidUsd: 1_000, closed: true });
    expect(r.ok && r.career).toMatchObject({ cashUsd: 4_000, loan: null });
  });

  it('PAY OFF ALL only when cash covers what is owed; cash never goes negative', () => {
    expect(payLoan(money(999.99), 'all')).toEqual({ ok: false, reason: 'cannotAfford' });
    const r = payLoan(money(1_000), 'all');
    expect(r.ok && r.career).toMatchObject({ cashUsd: 0, loan: null });
  });

  it('crash debt cannot fund a payment (no cash, only debt: refused)', () => {
    expect(payLoan({ cashUsd: 0, crashDebtUsd: 5_000, loan: loanOwing(1_000) }, 10)).toEqual({ ok: false, reason: 'cannotAfford' });
    // A payment leaves the debt untouched.
    const r = payLoan({ cashUsd: 100, crashDebtUsd: 5_000, loan: loanOwing(1_000) }, 100);
    expect(r.ok && r.career).toMatchObject({ cashUsd: 0, crashDebtUsd: 5_000 });
  });
});

describe('[D] sale proceeds do not touch the loan', () => {
  it('sellAircraft pays debt then cash; the loan is unchanged', () => {
    const C152 = catalogAircraftById('cessna-152');
    const condition: AircraftCondition = { engine: 100, gear: 100, airframe: 100 };
    const a: OwnedAircraft = { id: 'a1', catalogId: 'cessna-152', locationCode: 'ZORG', acquiredAtMs: 1, source: 'starterGrant', condition };
    const loan = loanOwing(5_000);
    const r = sellAircraft({ owned: [a], activeOwnedId: null, career: { cashUsd: 0, crashDebtUsd: 100, loan }, entryOf: (id) => catalogAircraftById(id) }, 'a1');
    const value = resaleValueUsd(C152, condition);
    expect(r).toMatchObject({ ok: true, proceedsUsd: value, debtRepaidUsd: 100, toCashUsd: value - 100 });
    expect(r.ok && r.career.loan).toEqual(loan);
  });
});

describe('loanStateOf', () => {
  it('locked at L1 (no offer); offer at L2; the open loan and the payment cap', () => {
    expect(loanStateOf({ cashUsd: 10, crashDebtUsd: 0, level: 1 })).toMatchObject({ unlocked: false, unlockLevel: 2, offer: null, loan: null, maxPaymentUsd: 0 });
    expect(loanStateOf({ cashUsd: 10, crashDebtUsd: 0, level: 2 })).toMatchObject({ unlocked: true, offer: { tierClass: 1 }, autoRepayShare: 0.25 });
    const open = loanStateOf({ cashUsd: 400.5, crashDebtUsd: 20, level: 2, loan: loanOwing(1_000) });
    expect(open).toMatchObject({ crashDebtUsd: 20, loan: { remainingUsd: 1_000 }, maxPaymentUsd: 400.5 });
    expect(loanStateOf({ cashUsd: 4_000, crashDebtUsd: 0, level: 2, loan: loanOwing(1_000) }).maxPaymentUsd).toBe(1_000);
  });
});

describe('save/load of the loan', () => {
  it('the loan ledger categories replay: drawn and extra payments are cash, auto-repay is neither cash nor debt', () => {
    const r = replayLedger([
      { category: LEDGER_CATEGORIES.loanDrawn, amountCents: 3_000_000 },
      { category: LEDGER_CATEGORIES.loanRepayExtra, amountCents: -100_000 },
      { category: LEDGER_CATEGORIES.loanRepayAuto, amountCents: 120_000 },
      { category: LEDGER_CATEGORIES.runPayout, amountCents: 360_000 },
    ]);
    expect(r).toEqual({ cashUsd: 32_600, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('loanDrawnRef records the up-front interest in cents', () => {
    expect(loanDrawnRef({ id: 'loan-abc', interestUsd: 4_500.25 })).toBe('loan-abc;interest=450025');
  });

  it('restoreRunState: an open loan comes back; none (a pre-loan save) is no loan; a malformed one is dropped with an issue', () => {
    const ledger = { cashUsd: 0, crashDebtUsd: 0, unknownCategories: [] };
    const loan = loanOwing(1_234.56);
    expect(restoreRunState({ totals: null, run: null, loan }, ledger).state.career.loan).toEqual(loan);
    const none = restoreRunState({ totals: null, run: null }, ledger);
    expect(none.state.career.loan ?? null).toBeNull();
    expect(none.issues).toEqual([]);
    const bad = restoreRunState({ totals: null, run: null, loan: { id: 'x' } }, ledger);
    expect(bad.state.career.loan ?? null).toBeNull();
    expect(bad.issues).toContain('the saved loan is malformed; not loaded (its row is kept unchanged in player.db)');
  });

  it('parseLoan rejects a closed or inconsistent loan', () => {
    expect(parseLoan(loanOwing(10))).toEqual(loanOwing(10));
    expect(parseLoan(loanOwing(0))).toBeNull();
    expect(parseLoan({ ...loanOwing(10), tierClass: 7 })).toBeNull();
    expect(parseLoan({ ...loanOwing(10), owedUsd: 5 })).toBeNull();
  });
});

describe('RunConfig carries balance.loan', () => {
  it('DEFAULT_RUN_CONFIG.loan and DEFAULT_LOAN_CONFIG.loan are balance.loan', () => {
    const cfg: RunConfig = DEFAULT_RUN_CONFIG;
    const loan: Balance['loan'] = cfg.loan;
    expect(loan).toBe(balance.loan);
    expect(DEFAULT_LOAN_CONFIG.loan).toBe(balance.loan);
  });
});
