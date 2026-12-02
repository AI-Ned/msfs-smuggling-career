import type { OnlineSettingsView, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The main process's Online settings: fetched once, then kept current by online:updated pushes. `initial` seeds it (render tests). */
export function useOnlineSettings(
  api: Pick<SmugglerApi, 'getOnlineSettings' | 'onOnlineUpdated'> | undefined,
  initial: OnlineSettingsView | null = null,
): [OnlineSettingsView | null, (view: OnlineSettingsView) => void] {
  const [view, setView] = useState<OnlineSettingsView | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onOnlineUpdated((v) => {
      pushed = true;
      if (!cancelled) setView(v);
    });
    api.getOnlineSettings().then(
      (v) => {
        if (!cancelled && !pushed) setView(v);
      },
      (err: unknown) => console.error('online:getSettings failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [view, setView];
}
