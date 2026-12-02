import type { RewardCardsState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's RewardCardsState: fetched once, then kept current by cards:updated pushes. `initial` seeds it (render tests). */
export function useRewardCards(
  api: SmugglerApi | undefined,
  initial: RewardCardsState | null = null,
): [RewardCardsState | null, (state: RewardCardsState) => void] {
  const [state, setState] = useState<RewardCardsState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onRewardCardsUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getRewardCards().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('cards:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
