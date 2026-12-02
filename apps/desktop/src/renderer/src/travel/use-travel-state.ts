import type { SmugglerApi, TravelState } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's TravelState: fetched once, then kept current by travel:updated pushes. `initial` seeds it (render tests). */
export function useTravelState(api: SmugglerApi | undefined, initial: TravelState | null = null): [TravelState | null, (state: TravelState) => void] {
  const [state, setState] = useState<TravelState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onTravelUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getTravel().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('travel:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
