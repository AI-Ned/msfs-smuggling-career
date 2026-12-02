/**
 * The Loan app (deep dive §11 "Loan" [C]; BUILD_PLAN §6 M2 "Loan app"): one
 * loan at a time, interest charged once up front, bigger tiers as each
 * aircraft class unlocks, 25% of every job payout (after crash debt) repays
 * it, extra payments allowed. The rules are pure engine functions
 * (@smuggler/engine loan/loan.ts); main hosts them and the renderer shows
 * them. Money in USD (cents exact), times Unix epoch ms (UTC).
 */
import type { AircraftClassNumber } from './aircraft.js';

/** The open loan (deep dive §15 `loan:{principal,remaining,tier}`). */
export interface Loan {
  /** 'loan-<base-36 ms>'; the Burned Ledger reward card names the loan it wipes by id. */
  id: string;
  /** The amount borrowed: what reached cash. Whole USD. */
  principalUsd: number;
  /** The tier's rate at signing. */
  interestRate: number;
  /** Interest charged once up front: owedUsd − principalUsd. */
  interestUsd: number;
  /** What was owed at signing: round2(principal × (1 + rate)). */
  owedUsd: number;
  /** What is still owed (> 0 while the loan is open). */
  remainingUsd: number;
  /** The aircraft class of the tier it was taken at. */
  tierClass: AircraftClassNumber;
  openedAtMs: number;
}

/** The loan on offer at the career's level. */
export interface LoanOffer {
  tierClass: AircraftClassNumber;
  minPrincipalUsd: number;
  maxPrincipalUsd: number;
  interestRate: number;
}

/** What `loan:get` returns and `loan:updated` pushes. */
export interface LoanState {
  /** The Loan app is open at this level (unlock ladder `feature.loan`). */
  unlocked: boolean;
  /** The level it opens at. */
  unlockLevel: number;
  level: number;
  cashUsd: number;
  crashDebtUsd: number;
  /** The open loan, or null. */
  loan: Loan | null;
  /** The tier on offer; null while locked. Shown with the open loan too (a new loan waits until it closes). */
  offer: LoanOffer | null;
  /** The largest extra payment right now: min(cash, remaining); 0 without a loan. */
  maxPaymentUsd: number;
  /** The auto-repay share of every payout after crash debt (balance.loan.autoRepayShare). */
  autoRepayShare: number;
}

/**
 * Why `loan:take` or `loan:pay` refused:
 * - `locked`: the Loan app isn't open at this level;
 * - `loanOpen`: one loan at a time; pay the open one off first;
 * - `belowMin` / `aboveMax`: the principal is outside the offer;
 * - `invalidAmount`: not a positive whole-USD principal, or not a positive whole-cent payment;
 * - `noLoan`: there is no open loan to pay;
 * - `aboveRemaining`: the payment is more than what is owed;
 * - `cannotAfford`: cash doesn't cover the payment (crash debt can't fund one);
 * - `error`: the write failed.
 */
export type LoanFailure =
  | 'locked'
  | 'loanOpen'
  | 'belowMin'
  | 'aboveMax'
  | 'invalidAmount'
  | 'noLoan'
  | 'aboveRemaining'
  | 'cannotAfford'
  | 'error';

/** An extra payment: an amount in USD, or 'all' (PAY OFF ALL). */
export type LoanPayment = number | 'all';

export type LoanResult = { ok: true; state: LoanState } | { ok: false; reason: LoanFailure; state: LoanState };
