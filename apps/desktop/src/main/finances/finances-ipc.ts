import { financesStateOf, labsValueUsd, safehousesValueUsd, tradeGoodsValueUsd, type FinanceAircraft } from '@smuggler/engine';
import { IPC_CHANNELS, type CargoState, type FinancesState, type LabsState, type Loan } from '@smuggler/shared';
import type { FinancesSource } from '../db/finances-store';
import type { IpcHandleRegistry } from '../run/run-ipc';

/** What the Finances app needs from the rest of main. */
export interface FinancesDeps {
  source: FinancesSource;
  /** Cash, crash debt and the open loan (the RunService's LoanState). */
  getMoney: () => { cashUsd: number; crashDebtUsd: number; loan: Pick<Loan, 'remainingUsd'> | null };
  /** The owned aircraft with their catalogue entries (built-in or custom) and condition. */
  getAircraft: () => FinanceAircraft[];
  /** The trade cargo (M4 item 3: every hold and stash); absent: none. Valued by engine tradeGoodsValueUsd. */
  getCargo?: () => CargoState;
  /** The labs and safehouses (M7 item 1); absent: none. Valued by engine labsValueUsd / safehousesValueUsd. */
  getLabs?: () => LabsState;
  now?: () => number;
}

/**
 * The Finances app's state (M7 item 2), computed on request by the engine
 * from the ledger, the logbook, the owned aircraft and the career money.
 * The trade goods in every stash and hold count at what they cost
 * (engine tradeGoodsValueUsd, [D] cost basis), so buying goods leaves net
 * worth unchanged. Labs count at their tear-down refund and safehouses at
 * their resale ([D] what you would get now, like the aircraft at resale).
 */
export function getFinancesState(deps: FinancesDeps): FinancesState {
  const money = deps.getMoney();
  return financesStateOf({
    nowMs: (deps.now ?? Date.now)(),
    cashUsd: money.cashUsd,
    crashDebtUsd: money.crashDebtUsd,
    loan: money.loan,
    aircraft: deps.getAircraft(),
    stashesUsd: deps.getCargo ? tradeGoodsValueUsd(deps.getCargo()) : 0,
    ...(deps.getLabs ? labsAndSafehouses(deps.getLabs()) : {}),
    ledger: deps.source.ledger(),
    logbook: deps.source.logbook(),
  });
}

function labsAndSafehouses(state: LabsState): { labsUsd: number; safehousesUsd: number } {
  return { labsUsd: labsValueUsd(state), safehousesUsd: safehousesValueUsd(state) };
}

/** Registers finances:get (no arguments cross the bridge). */
export function registerFinancesIpc(ipc: IpcHandleRegistry, deps: FinancesDeps): void {
  ipc.handle(IPC_CHANNELS.financesGet, (): FinancesState => getFinancesState(deps));
}
