import type { AircraftState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's AircraftState: fetched once, then kept current by aircraft:updated pushes. `initial` seeds it (render tests). */
export function useAircraftState(
  api: SmugglerApi | undefined,
  initial: AircraftState | null = null,
): [AircraftState | null, (state: AircraftState) => void] {
  const [state, setState] = useState<AircraftState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onAircraftUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getAircraft().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('aircraft:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
