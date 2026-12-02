import type { PublicRunState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's run state (its renderer projection, PublicRunState): fetched once, then kept current by run:updated pushes. `initial` seeds it (render tests). */
export function useRunState(api: SmugglerApi | undefined, initial: PublicRunState | null = null): [PublicRunState | null, (state: PublicRunState) => void] {
  const [state, setState] = useState<PublicRunState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onRunUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getRun().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('run:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
