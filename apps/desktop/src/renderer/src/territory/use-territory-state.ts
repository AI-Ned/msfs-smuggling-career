import type { SmugglerApi, TerritoryState } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The territory (M5): fetched on mount (decay is computed at read time), then kept current by territory:updated pushes. */
export function useTerritoryState(api: Pick<SmugglerApi, 'getTerritory' | 'onTerritoryUpdated'> | undefined): TerritoryState | null {
  const [state, setState] = useState<TerritoryState | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onTerritoryUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getTerritory().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('territory:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return state;
}
