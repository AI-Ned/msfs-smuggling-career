import type { JourneyState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's JourneyState: fetched once, then kept current by journey:updated pushes. */
export function useJourneyState(api: SmugglerApi | undefined): JourneyState | null {
  const [state, setState] = useState<JourneyState | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onJourneyUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getJourney().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('journey:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return state;
}
