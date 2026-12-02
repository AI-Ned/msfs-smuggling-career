import type { FinancesState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/**
 * The main process's FinancesState while the Finances app is open: fetched on
 * open, and again on every loan:updated push (main sends one after every
 * change to cash, crash debt, the level or the loan: a payout, a crash, a
 * purchase, a sale, a repair, a loan). `initial` seeds it (render tests).
 */
export function useFinances(
  api: SmugglerApi | undefined,
  open: boolean,
  initial: FinancesState | null = null,
): { state: FinancesState | null; failed: boolean } {
  const [state, setState] = useState<FinancesState | null>(initial);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!api || !open) return;
    let cancelled = false;
    // Only the newest request's reply is shown.
    let seq = 0;
    const load = (): void => {
      const mine = ++seq;
      api.getFinances().then(
        (s) => {
          if (cancelled || mine !== seq) return;
          setState(s);
          setFailed(false);
        },
        (err: unknown) => {
          console.error('finances:get failed', err);
          if (!cancelled && mine === seq) setFailed(true);
        },
      );
    };
    load();
    const off = api.onLoanUpdated(() => load());
    return () => {
      cancelled = true;
      off();
    };
  }, [api, open]);
  return { state, failed };
}
