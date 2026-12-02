import type { LabsView, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's LabsView: fetched once, then kept current by labs:updated pushes. `initial` seeds it (render tests). */
export function useLabsState(api: SmugglerApi | undefined, initial: LabsView | null = null): [LabsView | null, (view: LabsView) => void] {
  const [view, setView] = useState<LabsView | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onLabsUpdated((v) => {
      pushed = true;
      if (!cancelled) setView(v);
    });
    api.getLabs().then(
      (v) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setView(v);
      },
      (err: unknown) => console.error('labs:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [view, setView];
}

/** How often the batch progress bars move between pushes (main ticks once a minute and pushes only real changes). */
const CLOCK_MS = 15_000;

/** The wall clock for the progress bars, starting at `startMs` (the view's nowMs; render tests stay there). */
export function useClock(startMs: number): number {
  const [now, setNow] = useState(startMs);
  useEffect(() => {
    setNow(Math.max(startMs, Date.now()));
    const id = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(id);
  }, [startMs]);
  return now;
}
