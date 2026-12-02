import type { CrewTradeState, SmugglerApi } from '@smuggler/shared';
import { useCallback, useEffect, useState } from 'react';

/**
 * The main process's CrewTradeState (M6 item 4: the Economy tab's crew
 * trading section): fetched once, then kept current by crewTrade:updated
 * pushes. `initial` seeds it (render tests).
 */
export function useCrewTrade(api: SmugglerApi | undefined, initial: CrewTradeState | null = null): [CrewTradeState | null, (state: CrewTradeState) => void] {
  const [state, setState] = useState<CrewTradeState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onCrewTradeUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getCrewTrade().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('crewTrade:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  const set = useCallback((s: CrewTradeState) => setState(s), []);
  return [state, set];
}
