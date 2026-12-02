import { IPC_CHANNELS, type LoanPayment, type LoanResult, type LoanState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { LoanOutcomeForIpc, RunService } from '../run/run-service';

/**
 * Registers loan:get, loan:take and loan:pay (M2 Loan app). Only a number (or
 * 'all' for a payment) crosses the bridge; a wrong type throws. Every rule
 * (level, one loan at a time, the tier's min and max, cash) is checked in main
 * by the engine (loan/loan.ts), which refuses with a reason.
 */
export function registerLoanIpc(ipc: IpcHandleRegistry, run: Pick<RunService, 'getLoanState' | 'takeLoan' | 'payLoan'>): void {
  const answer = (outcome: LoanOutcomeForIpc): LoanResult => {
    const state = run.getLoanState();
    return outcome.ok ? { ok: true, state } : { ok: false, reason: outcome.reason, state };
  };
  ipc.handle(IPC_CHANNELS.loanGet, (): LoanState => run.getLoanState());
  ipc.handle(IPC_CHANNELS.loanTake, (_event, principalUsd): LoanResult => {
    if (typeof principalUsd !== 'number' || !Number.isFinite(principalUsd)) throw new TypeError('loan:take needs an amount in USD');
    return answer(run.takeLoan(principalUsd));
  });
  ipc.handle(IPC_CHANNELS.loanPay, (_event, payment): LoanResult => {
    if (payment !== 'all' && (typeof payment !== 'number' || !Number.isFinite(payment))) throw new TypeError("loan:pay needs an amount in USD or 'all'");
    return answer(run.payLoan(payment as LoanPayment));
  });
}
