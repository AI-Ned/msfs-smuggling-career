import type { CrewState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's CrewState: fetched once, then kept current by crew:updated pushes. `initial` seeds it (render tests). */
export function useCrewState(api: SmugglerApi | undefined, initial: CrewState | null = null): [CrewState | null, (state: CrewState) => void] {
  const [state, setState] = useState<CrewState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onCrewUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getCrew().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('crew:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
