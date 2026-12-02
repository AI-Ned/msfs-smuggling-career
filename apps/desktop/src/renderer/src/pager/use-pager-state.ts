import type { PagerState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's PagerState: fetched once, then kept current by pager:updated pushes. `initial` seeds it (render tests). */
export function usePagerState(api: SmugglerApi | undefined, initial: PagerState | null = null): [PagerState | null, (state: PagerState) => void] {
  const [state, setState] = useState<PagerState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onPagerUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getPager().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('pager:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
