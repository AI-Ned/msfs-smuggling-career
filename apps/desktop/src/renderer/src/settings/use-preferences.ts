import type { SmugglerApi, UpdateState, UserPreferences, WhatsNewState } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The player's preferences: fetched once, then kept current by prefs:updated pushes. `initial` seeds it (render tests). */
export function usePreferences(
  api: SmugglerApi | undefined,
  initial: UserPreferences | null = null,
): [UserPreferences | null, (prefs: UserPreferences) => void] {
  const [prefs, setPrefs] = useState<UserPreferences | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onPreferencesUpdated((p) => {
      pushed = true;
      if (!cancelled) setPrefs(p);
    });
    api.getPreferences().then(
      (p) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setPrefs(p);
      },
      (err: unknown) => console.error('prefs:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [prefs, setPrefs];
}

/** The auto-updater's state: fetched once, then kept current by updater:updated pushes. */
export function useUpdateState(api: SmugglerApi | undefined, initial: UpdateState | null = null): [UpdateState | null, (state: UpdateState) => void] {
  const [state, setState] = useState<UpdateState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onUpdateState((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getUpdateState().then(
      (s) => {
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('updater:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}

/** The What's New notes to show; asked once per launch (there is no push). */
export function useWhatsNew(api: SmugglerApi | undefined, initial: WhatsNewState | null = null): [WhatsNewState | null, (state: WhatsNewState) => void] {
  const [state, setState] = useState<WhatsNewState | null>(initial);
  useEffect(() => {
    if (!api || initial) return;
    let cancelled = false;
    api.getWhatsNew().then(
      (s) => {
        if (!cancelled) setState(s);
      },
      (err: unknown) => console.error('whatsNew:get failed', err),
    );
    return () => {
      cancelled = true;
    };
  }, [api, initial]);
  return [state, setState];
}
