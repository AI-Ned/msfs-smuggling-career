import type { MapLayersState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's MapLayersState (M4 Map 2): fetched once, then kept current by map:updated pushes. `initial` seeds it (render tests). */
export function useMapLayers(api: Pick<SmugglerApi, 'getMapLayers' | 'onMapUpdated'> | undefined, initial: MapLayersState | null = null): MapLayersState | null {
  const [state, setState] = useState<MapLayersState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onMapUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getMapLayers().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('map:layers failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return state;
}
