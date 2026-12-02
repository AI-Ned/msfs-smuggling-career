import type { LoanState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's LoanState: fetched once, then kept current by loan:updated pushes. `initial` seeds it (render tests). */
export function useLoanState(api: SmugglerApi | undefined, initial: LoanState | null = null): [LoanState | null, (state: LoanState) => void] {
  const [state, setState] = useState<LoanState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onLoanUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getLoan().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('loan:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
