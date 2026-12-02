import type { CrewRunsState, SmugglerApi } from '@smuggler/shared';
import { useCallback, useEffect, useState } from 'react';

/**
 * The main process's CrewRunsState (M6 item 3: runs in flight, the latest
 * settled runs, the roster for the picker): fetched once, then kept current by
 * crewRuns:updated pushes. `initial` seeds it (render tests).
 */
export function useCrewRuns(api: SmugglerApi | undefined, initial: CrewRunsState | null = null): [CrewRunsState | null, (state: CrewRunsState) => void] {
  const [state, setState] = useState<CrewRunsState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onCrewRunsUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getCrewRuns().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('crewRuns:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  const set = useCallback((s: CrewRunsState) => setState(s), []);
  return [state, set];
}
