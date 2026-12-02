import type { RivalsState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The rivals (M5): fetched on mount, then kept current by rivals:updated pushes (the 1-minute tick, runs, level-ups). */
export function useRivalsState(api: SmugglerApi | undefined): RivalsState | null {
  const [state, setState] = useState<RivalsState | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onRivalsUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getRivals().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('rivals:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return state;
}
