import type { ShowroomState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's ShowroomState: fetched once, then kept current by showroom:updated pushes. `initial` seeds it (render tests). */
export function useShowroomState(
  api: SmugglerApi | undefined,
  initial: ShowroomState | null = null,
): [ShowroomState | null, (state: ShowroomState) => void] {
  const [state, setState] = useState<ShowroomState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onShowroomUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getShowroom().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('showroom:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
