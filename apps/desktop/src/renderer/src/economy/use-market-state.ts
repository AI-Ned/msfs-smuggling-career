import type { MarketState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/**
 * The main process's MarketState: fetched once, kept current by
 * market:updated pushes, and fetched again when the market day rolls over
 * (00:00 UTC, MarketState.nextRolloverMs). `initial` seeds it (render tests).
 */
export function useMarketState(api: SmugglerApi | undefined, initial: MarketState | null = null): MarketState | null {
  const [state, setState] = useState<MarketState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onMarketUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getMarket().then(
      (s) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('market:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);

  const rolloverAt = state?.nextRolloverMs ?? null;
  useEffect(() => {
    if (!api || rolloverAt === null) return;
    let cancelled = false;
    // A second past midnight UTC, so main's clock is surely on the new day.
    const timer = setTimeout(
      () => {
        api.getMarket().then(
          (s) => {
            if (!cancelled) setState(s);
          },
          (err: unknown) => console.error('market:get failed', err),
        );
      },
      Math.max(0, rolloverAt - Date.now()) + 1000,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, rolloverAt]);
  return state;
}
