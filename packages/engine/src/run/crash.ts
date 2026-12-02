/**
 * Crash penalties, crash debt and the payout waterfall (deep dive §4 [C];
 * BUILD_PLAN §6 M1 item 6, M3 task 4a). Pure: every number comes from balance.crash.
 *
 * - Normal mode: a crash within crash.normalPenaltyRadiusNm (an off-field
 *   drop: its ring, crashPenaltyRadiusNmOf) of the
 *   destination fails the job and charges the cargo penalty; farther away
 *   the job stays on. Challenging mode: a crash anywhere fails the job
 *   (crashFailsJob).
 * - Penalties come out of cash first; the rest becomes crash debt.
 * - Payouts pay crash debt off in full first; then, with a loan open,
 *   min(remaining, round2(balance.loan.autoRepayShare × remainder)) goes to
 *   the loan (deep dive §4/§11 [C]; M2 Loan app); the rest goes to cash.
 *   Cents exact; the loan closes (null) at remaining 0.
 */
import { balance, type Balance, type Tier } from '@smuggler/content';
import { haversineNm, type BoardJob, type CareerMode, type LatLon, type Loan } from '@smuggler/shared';
import { autoRepayCents, DEFAULT_LOAN_CONFIG, type LoanConfig } from '../loan/loan.js';

/**
 * The balance blocks the crash rules read. Tests may pass a modified copy.
 * `offField` is optional (absent: balance.offField), so configs built before
 * off-field drops still fit.
 */
export type CrashConfig = Pick<Balance, 'crash'> & Partial<Pick<Balance, 'offField'>>;

export const DEFAULT_CRASH_CONFIG: CrashConfig = { crash: balance.crash, offField: balance.offField };

/**
 * The Normal-mode penalty radius of a job, nm: deep dive §4 [C] 3 nm; [D]
 * an off-field drop's ring instead (balance.offField.radiusNm, the job's
 * arrival radius as run.ts arrivalRadiusNmOf gives it), so a crash anywhere
 * inside the drop zone fails the job like a crash on approach does.
 */
export function crashPenaltyRadiusNmOf(job: Pick<BoardJob, 'modifier'>, cfg: CrashConfig = DEFAULT_CRASH_CONFIG): number {
  return job.modifier?.id === 'offField' ? (cfg.offField ?? balance.offField).radiusNm : cfg.crash.normalPenaltyRadiusNm;
}

/** The career money the waterfall moves. Whole USD. */
export interface CareerMoney {
  cashUsd: number;
  /** Crash debt still owed (≥ 0). */
  crashDebtUsd: number;
  /** The open loan (M2 Loan app); absent or null without one. */
  loan?: Loan | null;
}

/** True when the crash position is at or within the job's Normal-mode penalty radius (crashPenaltyRadiusNmOf) of its destination. */
export function isWithinCrashPenaltyRadius(pos: LatLon, job: BoardJob, cfg: CrashConfig = DEFAULT_CRASH_CONFIG): boolean {
  return haversineNm(pos, job.destination) <= crashPenaltyRadiusNmOf(job, cfg);
}

/**
 * True when a crash at `pos` fails the job (deep dive §4 [C]): anywhere in
 * Challenging mode; in Normal mode only at or within the penalty radius of
 * the destination (isWithinCrashPenaltyRadius). A trade run (M4 item 3)
 * fails anywhere in either mode: §4 "Normal mode ... Trade cargo is the
 * exception" (the trade cargo aboard is lost; market/trade.ts).
 */
export function crashFailsJob(pos: LatLon, job: BoardJob, mode: CareerMode, cfg: CrashConfig = DEFAULT_CRASH_CONFIG): boolean {
  return mode === 'challenging' || job.trade !== undefined || isWithinCrashPenaltyRadius(pos, job, cfg);
}

/** The tier's crash multiplier (deep dive §3 tier table, "Crash ×"). */
export function crashMultiplierOf(tier: Tier, cfg: CrashConfig = DEFAULT_CRASH_CONFIG): number {
  return cfg.crash.tierMultiplier[tier];
}

/**
 * Cargo penalty (whole USD) = round(payout × tier crash multiplier × (1 + territory pay bonus) × (1 − crew reduction)).
 *
 * `mods` (deep dive §4 "× (1 + territory payout bonus) × (1 − Accountant
 * reduction, capped at 80%)"):
 * - `territoryPayBonus` (M5; §7 "the pay bonus also scales crash penalties
 *   up"): the territory bonus in force at the crash; 0 without one.
 * - `crewReduction` (M6; crew/bonuses.ts crewCrashReduction, already capped):
 *   the crew's cut; 0 without a crew.
 * Named fields, so the two shares can't be swapped by position. The full §4
 * formula also has the lost trade cargo and its clean-up bill (M4) and,
 * separately, the 25% rental damage fee or owned-aircraft wear (M2).
 */
export interface CrashPenaltyMods {
  territoryPayBonus?: number;
  crewReduction?: number;
}

export function crashPenaltyUsd(job: Pick<BoardJob, 'payoutUsd' | 'tier'>, cfg: CrashConfig = DEFAULT_CRASH_CONFIG, mods: CrashPenaltyMods = {}): number {
  const t = mods.territoryPayBonus;
  const bonus = t !== undefined && Number.isFinite(t) ? Math.max(0, t) : 0;
  // M6: × (1 − the crew's reduction); the crew rules cap it (crew/bonuses.ts crewCrashReduction). 0 = no crew.
  const c = mods.crewReduction;
  const cut = c !== undefined && Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0;
  return Math.round(job.payoutUsd * crashMultiplierOf(job.tier, cfg) * (1 + bonus) * (1 - cut));
}

export interface PenaltyApplied<M extends CareerMoney> {
  career: M;
  fromCashUsd: number;
  debtAddedUsd: number;
}

/** Charges a penalty: cash first (never below 0), the remainder becomes crash debt (deep dive §4 [C]). */
export function applyCrashPenalty<M extends CareerMoney>(career: M, penaltyUsd: number): PenaltyApplied<M> {
  const penalty = Math.max(0, penaltyUsd);
  const fromCashUsd = Math.min(penalty, Math.max(0, career.cashUsd));
  const debtAddedUsd = penalty - fromCashUsd;
  return {
    career: { ...career, cashUsd: career.cashUsd - fromCashUsd, crashDebtUsd: career.crashDebtUsd + debtAddedUsd },
    fromCashUsd,
    debtAddedUsd,
  };
}

export interface PayoutApplied<M extends CareerMoney> {
  career: M;
  debtRepaidUsd: number;
  /** Part of the payout that went to the open loan (0 without one). */
  loanRepaidUsd: number;
  toCashUsd: number;
}

/**
 * The payout waterfall (deep dive §4 [C]): crash debt is paid off in full
 * first; then, with a loan open, min(remaining, round2(autoRepayShare ×
 * remainder)) goes to it; the rest goes to cash. Cents exact. A loan paid
 * down to 0 closes (career.loan becomes null).
 */
export function applyPayout<M extends CareerMoney>(career: M, payoutUsd: number, cfg: LoanConfig = DEFAULT_LOAN_CONFIG): PayoutApplied<M> {
  const payoutCents = Math.round(Math.max(0, payoutUsd) * 100);
  const debtCents = Math.round(Math.max(0, career.crashDebtUsd) * 100);
  const debtRepaidCents = Math.min(payoutCents, debtCents);
  const remainderCents = payoutCents - debtRepaidCents;
  const loan = career.loan ?? null;
  const toLoanCents = autoRepayCents(remainderCents, loan, cfg);
  const toCashCents = remainderCents - toLoanCents;
  const next: M = {
    ...career,
    cashUsd: (Math.round(career.cashUsd * 100) + toCashCents) / 100,
    crashDebtUsd: (Math.round(career.crashDebtUsd * 100) - debtRepaidCents) / 100,
  };
  if (loan && toLoanCents > 0) {
    const leftCents = Math.round(loan.remainingUsd * 100) - toLoanCents;
    next.loan = leftCents > 0 ? { ...loan, remainingUsd: leftCents / 100 } : null;
  }
  return { career: next, debtRepaidUsd: debtRepaidCents / 100, loanRepaidUsd: toLoanCents / 100, toCashUsd: toCashCents / 100 };
}
