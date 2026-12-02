import type { BoardCardBoostView, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The current board's reward-card boost (MissionBoard.cardBoost): fetched once, then kept current by board:updated pushes; null without one. */
export function useBoardCardBoost(api: SmugglerApi | undefined): BoardCardBoostView | null {
  const [boost, setBoost] = useState<BoardCardBoostView | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onBoardUpdated((s) => {
      pushed = true;
      if (!cancelled) setBoost(s.board?.cardBoost ?? null);
    });
    api.getBoard().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setBoost(s.board?.cardBoost ?? null);
      },
      (err: unknown) => console.error('board:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return boost;
}
