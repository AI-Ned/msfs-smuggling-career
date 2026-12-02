/**
 * The Loan app (deep dive §11 "Loan" [C], §4 payout waterfall [C], §18.6;
 * BUILD_PLAN §6 M2 "Loan app"). Pure: every number comes from balance.loan
 * and the unlock ladder; the host reads and writes player.db.
 *
 * Rules:
 * - Opens at the ladder's `feature.loan` level (L2 [C]); below it the app is locked.
 * - One loan at a time [C]: a new loan is refused while one is open
 *   (remaining > 0; a loan at 0 is closed and gone).
 * - Tiers [C structure, D amounts]: one per aircraft class in balance.loan.tiers;
 *   the tier on offer is the highest whose class is unlocked at the level
 *   (ladder `class.N`, read from the ladder, never copied).
 * - [D] The principal is whole USD in [minPrincipalUsd, the tier's max].
 * - Interest is charged once up front [C]. [D] Our reading: borrowing P puts P
 *   into cash and sets owed = remaining = round2(P × (1 + rate)); nothing
 *   accrues afterwards.
 * - [D] A loan may be taken while crash debt is open: the principal goes to
 *   cash and the debt is untouched (the payout waterfall still pays the debt
 *   first). §4 only orders payouts; nothing says debt blocks borrowing.
 * - The waterfall (crash.ts applyPayout; §4 [C]): crash debt in full first,
 *   then toLoan = min(remaining, round2(autoRepayShare × remainder)), the rest
 *   to cash. The loan closes at remaining 0.
 * - [D] Only job payouts (incl. the tutorial reward) auto-repay ("every
 *   payout", §11). Aircraft sale proceeds don't (aircraft/wear.ts sellAircraft).
 * - Extra payments [C]: any whole-cent amount > 0 and ≤ min(cash, remaining),
 *   or PAY OFF ALL when cash covers what is owed. Only cash pays: cash never
 *   goes negative, and crash debt can't fund a payment.
 * - Money is cents exact: amounts are rounded to whole cents and added in cents.
 */
import { balance, unlockById, type Balance, type LoanTierBalance } from '@smuggler/content';
import type { AircraftClassNumber, Loan, LoanFailure, LoanOffer, LoanPayment, LoanState } from '@smuggler/shared';
import { isClassUnlocked } from '../aircraft/aircraft.js';
import { AIRCRAFT_CLASSES } from '../aircraft/showroom.js';

/** The balance block the loan rules read. Tests may pass a modified copy. */
export type LoanConfig = Pick<Balance, 'loan'>;

export const DEFAULT_LOAN_CONFIG: LoanConfig = { loan: balance.loan };

/** The unlock-ladder id of the Loan app. */
export const LOAN_UNLOCK_ID = 'feature.loan';

/** The career money the loan rules move (whole cents in USD). `loan` absent or null: no open loan. */
export interface LoanMoney {
  cashUsd: number;
  crashDebtUsd: number;
  loan?: Loan | null;
}

const toCents = (usd: number): number => Math.round(usd * 100);
const fromCents = (cents: number): number => cents / 100;
/** USD rounded to whole cents. */
export const round2 = (usd: number): number => fromCents(toCents(usd));

/** The level the Loan app opens at (unlock ladder `feature.loan`). */
export function loanUnlockLevel(): number {
  const entry = unlockById(LOAN_UNLOCK_ID);
  if (!entry) throw new RangeError(`the unlock ladder has no ${LOAN_UNLOCK_ID}`);
  return entry.level;
}

/** True when the Loan app is open at this level. */
export function isLoanUnlocked(level: number): boolean {
  return level >= loanUnlockLevel();
}

/** The tier on offer: the highest tier whose aircraft class is unlocked at the level; null while the app is locked (or no class is). */
export function loanTierAt(level: number, cfg: LoanConfig = DEFAULT_LOAN_CONFIG): LoanTierBalance | null {
  if (!isLoanUnlocked(level)) return null;
  let best: LoanTierBalance | null = null;
  for (const t of cfg.loan.tiers) {
    if (!isClassUnlocked(t.class, level)) continue;
    if (!best || t.class > best.class) best = t;
  }
  return best;
}

/** The loan on offer at the level, or null while locked. */
export function loanOffer(level: number, cfg: LoanConfig = DEFAULT_LOAN_CONFIG): LoanOffer | null {
  const tier = loanTierAt(level, cfg);
  if (!tier) return null;
  return {
    tierClass: tier.class,
    minPrincipalUsd: cfg.loan.minPrincipalUsd,
    maxPrincipalUsd: tier.maxPrincipalUsd,
    interestRate: tier.interestRate,
  };
}

/** What a principal costs: owed = round2(principal × (1 + rate)) [D]; interest = owed − principal. */
export function loanOwedUsd(principalUsd: number, interestRate: number): { owedUsd: number; interestUsd: number } {
  const owedCents = Math.round(toCents(principalUsd) * (1 + interestRate));
  return { owedUsd: fromCents(owedCents), interestUsd: fromCents(owedCents - toCents(principalUsd)) };
}

/** The id of a loan opened at this time ('loan-<base-36 ms>'). */
export function loanIdAt(openedAtMs: number): string {
  return `loan-${Math.max(0, Math.floor(openedAtMs)).toString(36)}`;
}

/** True while the career has an open loan. */
export function hasOpenLoan(money: Pick<LoanMoney, 'loan'>): boolean {
  return money.loan !== undefined && money.loan !== null && money.loan.remainingUsd > 0;
}

export type TakeLoanOutcome<M extends LoanMoney> =
  | { ok: true; loan: Loan; career: M }
  | { ok: false; reason: Exclude<LoanFailure, 'error' | 'noLoan' | 'aboveRemaining' | 'cannotAfford'> };

/** Take a loan of `principalUsd` (see the module rules): the principal reaches cash; the loan owes it plus the up-front interest. */
export function takeLoan<M extends LoanMoney>(
  career: M,
  level: number,
  principalUsd: number,
  nowMs: number,
  cfg: LoanConfig = DEFAULT_LOAN_CONFIG,
): TakeLoanOutcome<M> {
  const offer = loanOffer(level, cfg);
  if (!offer) return { ok: false, reason: 'locked' };
  if (hasOpenLoan(career)) return { ok: false, reason: 'loanOpen' };
  if (typeof principalUsd !== 'number' || !Number.isInteger(principalUsd) || principalUsd <= 0) return { ok: false, reason: 'invalidAmount' };
  if (principalUsd < offer.minPrincipalUsd) return { ok: false, reason: 'belowMin' };
  if (principalUsd > offer.maxPrincipalUsd) return { ok: false, reason: 'aboveMax' };
  const { owedUsd, interestUsd } = loanOwedUsd(principalUsd, offer.interestRate);
  const loan: Loan = {
    id: loanIdAt(nowMs),
    principalUsd,
    interestRate: offer.interestRate,
    interestUsd,
    owedUsd,
    remainingUsd: owedUsd,
    tierClass: offer.tierClass,
    openedAtMs: nowMs,
  };
  return { ok: true, loan, career: { ...career, cashUsd: fromCents(toCents(career.cashUsd) + toCents(principalUsd)), loan } };
}

export type PayLoanOutcome<M extends LoanMoney> =
  | { ok: true; paidUsd: number; closed: boolean; loanId: string; career: M }
  | { ok: false; reason: Exclude<LoanFailure, 'error' | 'locked' | 'loanOpen' | 'belowMin' | 'aboveMax'> };

/** An extra payment from cash (see the module rules). 'all' pays what is owed, if cash covers it. */
export function payLoan<M extends LoanMoney>(career: M, payment: LoanPayment): PayLoanOutcome<M> {
  const loan = career.loan;
  if (!loan || !hasOpenLoan(career)) return { ok: false, reason: 'noLoan' };
  const remainingCents = toCents(loan.remainingUsd);
  const cashCents = Math.max(0, toCents(career.cashUsd));
  let cents: number;
  if (payment === 'all') {
    cents = remainingCents;
  } else {
    if (typeof payment !== 'number' || !Number.isFinite(payment) || payment <= 0) return { ok: false, reason: 'invalidAmount' };
    cents = toCents(payment);
    // Whole cents only (a float like 10.1 is 1010 cents within rounding noise).
    if (cents <= 0 || Math.abs(cents - payment * 100) > 1e-6) return { ok: false, reason: 'invalidAmount' };
    if (cents > remainingCents) return { ok: false, reason: 'aboveRemaining' };
  }
  if (cents > cashCents) return { ok: false, reason: 'cannotAfford' };
  const leftCents = remainingCents - cents;
  return {
    ok: true,
    paidUsd: fromCents(cents),
    closed: leftCents === 0,
    loanId: loan.id,
    career: {
      ...career,
      cashUsd: fromCents(toCents(career.cashUsd) - cents),
      loan: leftCents === 0 ? null : { ...loan, remainingUsd: fromCents(leftCents) },
    },
  };
}

/** The share of a payout's remainder (after crash debt) that goes to the loan: min(remaining, round2(share × remainder)), in cents. */
export function autoRepayCents(remainderCents: number, loan: Loan | null | undefined, cfg: LoanConfig = DEFAULT_LOAN_CONFIG): number {
  if (!loan || loan.remainingUsd <= 0 || remainderCents <= 0) return 0;
  return Math.min(toCents(loan.remainingUsd), Math.round(remainderCents * cfg.loan.autoRepayShare));
}

/** The Loan app's view of a career. */
export function loanStateOf(career: LoanMoney & { level: number }, cfg: LoanConfig = DEFAULT_LOAN_CONFIG): LoanState {
  const loan = hasOpenLoan(career) ? (career.loan ?? null) : null;
  const unlockLevel = loanUnlockLevel();
  return {
    unlocked: career.level >= unlockLevel,
    unlockLevel,
    level: career.level,
    cashUsd: career.cashUsd,
    crashDebtUsd: career.crashDebtUsd,
    loan,
    offer: loanOffer(career.level, cfg),
    maxPaymentUsd: loan ? fromCents(Math.min(Math.max(0, toCents(career.cashUsd)), toCents(loan.remainingUsd))) : 0,
    autoRepayShare: cfg.loan.autoRepayShare,
  };
}

/**
 * The loanDrawn ledger row's ref: the loan id and the up-front interest in
 * cents ('<loan id>;interest=<cents>'), so the ledger records the interest
 * charged with the draw (the row's amount is the principal that reached cash).
 */
export function loanDrawnRef(loan: Pick<Loan, 'id' | 'interestUsd'>): string {
  return `${loan.id};interest=${toCents(loan.interestUsd)}`;
}

// ---- validation of loaded data ----

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** An open loan from loaded data, or null when malformed (or closed: remaining ≤ 0). */
export function parseLoan(v: unknown): Loan | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const { id, principalUsd, interestRate, interestUsd, owedUsd, remainingUsd, tierClass, openedAtMs } = r;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (!isNum(principalUsd) || principalUsd <= 0 || !isNum(interestRate) || interestRate < 0) return null;
  if (!isNum(interestUsd) || interestUsd < 0 || !isNum(owedUsd) || !isNum(remainingUsd) || !isNum(openedAtMs)) return null;
  if (remainingUsd <= 0 || remainingUsd > owedUsd) return null;
  if (!isNum(tierClass) || !(AIRCRAFT_CLASSES as readonly number[]).includes(tierClass)) return null;
  return {
    id,
    principalUsd,
    interestRate,
    interestUsd,
    owedUsd,
    remainingUsd,
    tierClass: tierClass as AircraftClassNumber,
    openedAtMs,
  };
}
