import type { CargoView, SmugglerApi } from '@smuggler/shared';
import { useCallback, useEffect, useState } from 'react';

/**
 * The main process's CargoView: fetched once, kept current by cargo:updated
 * pushes, and fetched again when the market day rolls over (00:00 UTC,
 * CargoView.nextRolloverMs). `initial` seeds it (render tests). `set` lets a
 * command's reply (which carries the new view) replace it at once.
 */
export function useCargoView(api: SmugglerApi | undefined, initial: CargoView | null = null): [CargoView | null, (view: CargoView) => void] {
  const [view, setView] = useState<CargoView | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onCargoUpdated((v) => {
      pushed = true;
      if (!cancelled) setView(v);
    });
    api.getCargo().then(
      (v) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setView(v);
      },
      (err: unknown) => console.error('cargo:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);

  const rolloverAt = view?.nextRolloverMs ?? null;
  useEffect(() => {
    if (!api || rolloverAt === null) return;
    let cancelled = false;
    // A second past midnight UTC, so main's clock is surely on the new day.
    const timer = setTimeout(
      () => {
        api.getCargo().then(
          (v) => {
            if (!cancelled) setView(v);
          },
          (err: unknown) => console.error('cargo:get failed', err),
        );
      },
      Math.max(0, rolloverAt - Date.now()) + 1000,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, rolloverAt]);
  const set = useCallback((v: CargoView) => setView(v), []);
  return [view, set];
}
