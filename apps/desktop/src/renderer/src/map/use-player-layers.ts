import { MAP_MAX_PLACE_CODES, type AircraftState, type CrewRunsState, type CrewState, type LabsView, type LatLon, type MapPlace, type SmugglerApi, type Unsubscribe } from '@smuggler/shared';
import { useEffect, useMemo, useState } from 'react';
import type { CrewMarkerMember } from './player-layers-geo';

/**
 * The data behind the Map tab's crew, fleet and lab layers (deep dive §12):
 * main's existing read-only views (crew:get/updated for the roster and
 * stations, crewRuns:get/updated for runs in flight, labs:get/updated,
 * aircraft:get/updated for the parked fleet), each fetched once and kept
 * current by its push, plus map:places for where their airport codes are.
 * Every method is optional: without one (tests, no bridge) that layer stays
 * empty and nothing errors.
 */
export type PlayerLayersApi = Partial<
  Pick<SmugglerApi, 'getCrew' | 'onCrewUpdated' | 'getCrewRuns' | 'onCrewRunsUpdated' | 'getLabs' | 'onLabsUpdated' | 'getAircraft' | 'onAircraftUpdated' | 'getMapPlaces'>
>;

export interface PlayerLayersData {
  members: CrewMarkerMember[];
  crewRuns: CrewRunsState | null;
  labs: LabsView | null;
  aircraft: AircraftState | null;
  places: ReadonlyMap<string, LatLon>;
}

/**
 * Fetch once, then follow the push: `set` gets the reply, then every push; a
 * push that arrives before the reply wins over it (the reply is older).
 * Returns the stop function (nothing reaches `set` after it).
 */
export function followLatest<T>(get: () => Promise<T>, on: (listener: (value: T) => void) => Unsubscribe, set: (value: T) => void, label: string): () => void {
  let cancelled = false;
  let pushed = false;
  const off = on((v) => {
    pushed = true;
    if (!cancelled) set(v);
  });
  get().then(
    (v) => {
      if (!cancelled && !pushed) set(v);
    },
    (err: unknown) => console.error(`${label} failed`, err),
  );
  return () => {
    cancelled = true;
    off();
  };
}

function useFollowed<T>(get: (() => Promise<T>) | undefined, on: ((listener: (value: T) => void) => Unsubscribe) | undefined, label: string): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    if (!get || !on) return;
    return followLatest(get, on, setValue, label);
    // The bridge's methods are fixed for the window's lifetime.
  }, [get, on, label]);
  return value;
}

/** The codes without a known position, in requests of at most `max` codes (map:places refuses more). */
export function missingPlaceChunks(codes: readonly string[], known: ReadonlyMap<string, unknown>, max: number = MAP_MAX_PLACE_CODES): string[][] {
  const missing = codes.filter((c) => c.length > 0 && !known.has(c));
  const chunks: string[][] = [];
  for (let i = 0; i < missing.length; i += max) chunks.push(missing.slice(i, i + max));
  return chunks;
}

/**
 * Ask main where the codes not known yet are: one map:places call per chunk,
 * each reply handed to `add`. Returns the cancel function (no `add` after it).
 */
export function fetchMissingPlaces(
  getMapPlaces: (codes: string[]) => Promise<MapPlace[]>,
  codes: readonly string[],
  known: ReadonlyMap<string, unknown>,
  add: (found: MapPlace[]) => void,
): () => void {
  let cancelled = false;
  for (const chunk of missingPlaceChunks(codes, known)) {
    getMapPlaces(chunk).then(
      (found) => {
        if (!cancelled && found.length > 0) add(found);
      },
      (err: unknown) => console.error('map:places failed', err),
    );
  }
  return () => {
    cancelled = true;
  };
}

export function usePlayerLayers(api: PlayerLayersApi | undefined): PlayerLayersData {
  const crew = useFollowed<CrewState>(api?.getCrew, api?.onCrewUpdated, 'crew:get');
  const crewRuns = useFollowed<CrewRunsState>(api?.getCrewRuns, api?.onCrewRunsUpdated, 'crewRuns:get');
  const labs = useFollowed<LabsView>(api?.getLabs, api?.onLabsUpdated, 'labs:get');
  const aircraft = useFollowed<AircraftState>(api?.getAircraft, api?.onAircraftUpdated, 'aircraft:get');
  const members = useMemo<CrewMarkerMember[]>(
    () => (crew?.ranks ?? []).flatMap((r) => r.members.map((m) => ({ id: m.id, name: m.name, stationCode: m.stationCode }))),
    [crew],
  );
  // The codes the layers need a position for; asked for only when the set changes, and only the ones not known yet.
  const codesKey = useMemo(() => {
    const codes = new Set<string>();
    for (const m of members) codes.add(m.stationCode);
    for (const l of labs?.labs ?? []) codes.add(l.code);
    for (const o of aircraft?.owned ?? []) codes.add(o.locationCode);
    return [...codes].filter((c) => c.length > 0).sort().join('\n');
  }, [members, labs, aircraft]);
  const [places, setPlaces] = useState<ReadonlyMap<string, LatLon>>(new Map());
  const getMapPlaces = api?.getMapPlaces;
  useEffect(() => {
    if (!getMapPlaces || codesKey === '') return;
    return fetchMissingPlaces(getMapPlaces, codesKey.split('\n'), places, (found) =>
      setPlaces((prev) => {
        const next = new Map(prev);
        for (const p of found) next.set(p.code, { latDeg: p.latDeg, lonDeg: p.lonDeg });
        return next;
      }),
    );
    // `places` is read, not followed: a reply adds to it, and asking again for the same codes would loop.
  }, [getMapPlaces, codesKey]);
  return { members, crewRuns, labs, aircraft, places };
}
