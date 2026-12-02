import type { FailuresState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's FailuresState: fetched once, then kept current by failures:updated pushes. `initial` seeds it (render tests). */
export function useFailuresState(
  api: SmugglerApi | undefined,
  initial: FailuresState | null = null,
): [FailuresState | null, (state: FailuresState) => void] {
  const [state, setState] = useState<FailuresState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onFailuresUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getFailures().then(
      (s) => {
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('failures:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
