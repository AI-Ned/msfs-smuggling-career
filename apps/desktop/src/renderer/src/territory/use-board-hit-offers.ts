import type { BoardJob, BoardState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The hit offers on a board (M5 item 4): its jobs that carry a contract. */
export function hitOffersOf(state: BoardState | null): BoardJob[] {
  return (state?.board?.jobs ?? []).filter((j) => j.hit !== undefined);
}

/** The current board's hit offers: fetched once, then kept current by board:updated pushes. */
export function useBoardHitOffers(api: Pick<SmugglerApi, 'getBoard' | 'onBoardUpdated'> | undefined): BoardJob[] {
  const [offers, setOffers] = useState<BoardJob[]>([]);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onBoardUpdated((s) => {
      pushed = true;
      if (!cancelled) setOffers(hitOffersOf(s));
    });
    api.getBoard().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setOffers(hitOffersOf(s));
      },
      (err: unknown) => console.error('board:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return offers;
}
