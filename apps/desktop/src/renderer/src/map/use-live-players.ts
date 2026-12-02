import { ONLINE } from '@smuggler/content';
import type { BBox, LiveViewState, SmugglerApi } from '@smuggler/shared';
import type { Map as MlMap } from 'maplibre-gl';
import { useEffect, useState } from 'react';

export interface LivePollerTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface LivePollerDeps {
  /** online:livePlayers (main sends nothing while online is off). */
  fetch: (bbox: BBox) => Promise<LiveViewState>;
  /** The map's current area; null skips this poll. */
  getBBox: () => BBox | null;
  /** Every reply; null when the poller stops (clear the markers). */
  onState: (state: LiveViewState | null) => void;
  /** True while the window is hidden (minimised): polls are skipped. */
  isHidden?: () => boolean;
  timers?: LivePollerTimers;
  intervalMs?: number;
  debounceMs?: number;
  log?: (message: string, err?: unknown) => void;
}

export interface LivePoller {
  /** Polls now, then every intervalMs. */
  start(): void;
  /** The map moved: one poll debounceMs after the last move. */
  moved(): void;
  /** The window became visible again: one poll now. */
  visible(): void;
  /** No more polls; a reply still in flight is dropped; the markers are cleared. */
  stop(): void;
}

const realTimers: LivePollerTimers = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * The live layer's polling (M9 2b): one request at a time (a move during one
 * polls once it settles), every ONLINE.liveMap.viewerRefreshSec, once after
 * the map stops moving and once when the window shows again. An
 * error is reported (and logged) and the next tick simply asks again: no
 * retry loop of its own.
 */
export function createLivePoller(deps: LivePollerDeps): LivePoller {
  const timers = deps.timers ?? realTimers;
  const intervalMs = deps.intervalMs ?? ONLINE.liveMap.viewerRefreshSec * 1000;
  const debounceMs = deps.debounceMs ?? ONLINE.liveMap.viewerDebounceMs;
  const log = deps.log ?? ((m: string, err?: unknown) => console.error(m, err));
  let running = false;
  let generation = 0;
  let inFlight = false;
  /** A poll was asked for while one was in flight: run it once that settles (main still enforces its minimum gap). */
  let pending = false;
  let interval: unknown = null;
  let debounce: unknown = null;

  const settled = (gen: number): boolean => {
    inFlight = false;
    if (gen !== generation) return false;
    if (pending) {
      pending = false;
      queueMicrotask(poll);
    }
    return true;
  };

  const poll = (): void => {
    if (!running || deps.isHidden?.() === true) return;
    if (inFlight) {
      pending = true;
      return;
    }
    const bbox = deps.getBBox();
    if (!bbox) return;
    const gen = generation;
    inFlight = true;
    deps.fetch(bbox).then(
      (state) => {
        if (!settled(gen)) return;
        if (state.status === 'error') log('live map failed', state.message);
        deps.onState(state);
      },
      (err: unknown) => {
        if (!settled(gen)) return;
        log('live map failed', err);
        deps.onState({ status: 'error', message: String(err) });
      },
    );
  };

  return {
    start() {
      if (running) return;
      running = true;
      poll();
      interval = timers.setInterval(poll, intervalMs);
    },
    moved() {
      if (!running) return;
      if (debounce !== null) timers.clearTimeout(debounce);
      debounce = timers.setTimeout(() => {
        debounce = null;
        poll();
      }, debounceMs);
    },
    visible() {
      poll();
    },
    stop() {
      if (!running) return;
      running = false;
      generation++;
      inFlight = false;
      pending = false;
      if (interval !== null) timers.clearInterval(interval);
      if (debounce !== null) timers.clearTimeout(debounce);
      interval = null;
      debounce = null;
      deps.onState(null);
    },
  };
}

/** The map's visible area as a bbox (main wraps and clamps it). */
export function mapBBox(map: Pick<MlMap, 'getBounds'>): BBox {
  const b = map.getBounds();
  return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
}

/**
 * The live players for the Map tab: polls only while `active` (the tab is
 * mounted, online is on, the LIVE toggle is on and the map is ready); null
 * (no markers) otherwise.
 */
export function useLivePlayers(api: Pick<SmugglerApi, 'getLivePlayers'> | undefined, map: MlMap | null, active: boolean): LiveViewState | null {
  const [state, setState] = useState<LiveViewState | null>(null);
  useEffect(() => {
    if (!api || !map || !active) {
      setState(null);
      return;
    }
    const poller = createLivePoller({
      fetch: (bbox) => api.getLivePlayers(bbox),
      getBBox: () => mapBBox(map),
      onState: setState,
      isHidden: () => typeof document !== 'undefined' && document.hidden,
    });
    const onMove = () => poller.moved();
    const onVisibility = () => {
      if (!document.hidden) poller.visible();
    };
    map.on('moveend', onMove);
    document.addEventListener('visibilitychange', onVisibility);
    poller.start();
    return () => {
      map.off('moveend', onMove);
      document.removeEventListener('visibilitychange', onVisibility);
      poller.stop();
    };
  }, [api, map, active]);
  return state;
}
