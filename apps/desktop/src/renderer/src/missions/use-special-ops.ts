import type { SmugglerApi, SpecialOpsState } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The patron special operations on offer (M3): fetched once, then kept current by ops:updated pushes. */
export function useSpecialOps(api: SmugglerApi | undefined): SpecialOpsState | null {
  const [state, setState] = useState<SpecialOpsState | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onSpecialOpsUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getSpecialOps().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('ops:list failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return state;
}
