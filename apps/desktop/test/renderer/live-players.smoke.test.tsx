import { FACTIONS, LIVE_MAP_TEXT, MAP_TEXT, ONLINE, REPORT_TEXT, SANDBOX_TEXT } from '@smuggler/content';
import type { BBox, LivePlayer, LiveViewState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveLayerControls } from '../../src/renderer/src/map/LiveLayerControls';
import {
  EMPTY_LIVE_PLAYERS,
  ensureLivePlayersLayer,
  LIVE_ARROW_IMAGE_ID,
  LIVE_PLAYERS_LAYER_IDS,
  LIVE_PLAYERS_SOURCE_ID,
  liveArrowImage,
  livePlayersGeoJson,
  livePlayersLayers,
  setLivePlayersData,
  type LiveLayerMap,
} from '../../src/renderer/src/map/live-players-layer';
import { setLayersVisible } from '../../src/renderer/src/map/map-style';
import { MapView } from '../../src/renderer/src/map/MapView';
import { createLivePoller, mapBBox } from '../../src/renderer/src/map/use-live-players';

// The Map tab's live layer (M9 2b): GeoJSON, layer specs, the poller and the LIVE toggle.

const faction = FACTIONS[0];
const p = (over: Partial<LivePlayer> = {}): LivePlayer => ({
  playerId: '1111222233334444',
  displayName: 'Top Dog',
  latDeg: 41.5,
  lonDeg: -93.6,
  headingDeg: 135,
  level: 12,
  factionId: faction.id,
  aircraftClass: 2,
  ageSec: 4,
  ...over,
});

describe('live players GeoJSON and layers', () => {
  it('one point per player, labelled callsign + level from content, faction colour (placeholder when unknown), heading', () => {
    const geo = livePlayersGeoJson([p(), p({ playerId: 'x', displayName: 'Night Owl', level: 3, factionId: 'not-ours', headingDeg: 0 }), p({ playerId: 'y', factionId: null })]);
    expect(geo.features).toHaveLength(3);
    expect(geo.features[0]).toEqual({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-93.6, 41.5] },
      properties: { id: '1111222233334444', label: LIVE_MAP_TEXT.label('Top Dog', 12), colour: faction.colour, heading: 135 },
    });
    expect(geo.features[0]?.properties.label).toBe('Top Dog L12');
    expect(geo.features[1]?.properties.colour).toBe(ONLINE.liveMap.unknownFactionColour);
    expect(geo.features[2]?.properties.colour).toBe(ONLINE.liveMap.unknownFactionColour);
    expect(livePlayersGeoJson([])).toEqual(EMPTY_LIVE_PLAYERS);
  });

  it('an arrow rotated by heading and coloured per feature; labels only with glyphs', () => {
    const [arrows, labels] = livePlayersLayers(true);
    expect(arrows).toMatchObject({ type: 'symbol', source: LIVE_PLAYERS_SOURCE_ID, layout: { 'icon-image': LIVE_ARROW_IMAGE_ID, 'icon-rotate': ['get', 'heading'], 'icon-rotation-alignment': 'map' } });
    expect(arrows?.type === 'symbol' && arrows.paint?.['icon-color']).toEqual(['get', 'colour']);
    expect(labels).toMatchObject({ type: 'symbol', layout: { 'text-field': ['get', 'label'] } });
    expect(livePlayersLayers(false).map((l) => l.id)).toEqual([LIVE_PLAYERS_LAYER_IDS[0]]);
    const img = liveArrowImage(32);
    expect(img.data.length).toBe(32 * 32 * 4);
    // Opaque at the arrow's middle, clear in the corners.
    expect(img.data[(16 * 32 + 16) * 4 + 3]).toBe(255);
    expect(img.data[3]).toBe(0);
  });

  it('is added once, the toggle hides it, and new data or an empty collection replaces the markers', () => {
    const layers = new Map<string, 'visible' | 'none'>();
    const sources = new Map<string, unknown>();
    const images = new Set<string>();
    const data: unknown[] = [];
    const map: LiveLayerMap = {
      getSource: (id) => (sources.has(id) ? { setData: (d: unknown) => data.push(d) } : undefined),
      addSource: (id, src) => sources.set(id, src),
      getLayer: (id) => (layers.has(id) ? { id } : undefined),
      addLayer: (layer) => layers.set(layer.id, 'visible'),
      hasImage: (id) => images.has(id),
      addImage: (id) => images.add(id),
      setLayoutProperty: (id, _name, value) => layers.set(id, value),
    };
    ensureLivePlayersLayer(map, true);
    ensureLivePlayersLayer(map, true);
    expect([...layers.keys()]).toEqual([...LIVE_PLAYERS_LAYER_IDS]);
    expect([...images]).toEqual([LIVE_ARROW_IMAGE_ID]);
    setLayersVisible(map, LIVE_PLAYERS_LAYER_IDS, false);
    expect([...layers.values()]).toEqual(['none', 'none']);
    setLayersVisible(map, LIVE_PLAYERS_LAYER_IDS, true);
    expect([...layers.values()]).toEqual(['visible', 'visible']);
    setLivePlayersData(map, livePlayersGeoJson([p()]));
    setLivePlayersData(map, EMPTY_LIVE_PLAYERS);
    expect(data).toEqual([livePlayersGeoJson([p()]), EMPTY_LIVE_PLAYERS]);
  });
});

describe('LIVE toggle and error chip (render smoke test)', () => {
  it('online off: no toggle, no chip', () => {
    expect(renderToString(<LiveLayerControls online={false} on state={{ status: 'error', message: 'x' }} onToggle={() => {}} />)).toBe('');
  });

  it('online on: the toggle, on by default; off shows the off title', () => {
    const on = renderToString(<LiveLayerControls online on state={null} onToggle={() => {}} />);
    expect(on).toContain(`class="map-toggle active" aria-pressed="true" title="${LIVE_MAP_TEXT.onTitle}">${LIVE_MAP_TEXT.toggle}</button>`);
    const off = renderToString(<LiveLayerControls online on={false} state={null} onToggle={() => {}} />);
    expect(off).toContain(`aria-pressed="false" title="${LIVE_MAP_TEXT.offTitle}"`);
  });

  it('M9 3c: players in view are listed under PLAYERS (n), each label with REPORT; none while LIVE is off', () => {
    const players: LivePlayer[] = [
      { playerId: 'b2b2b2b2b2b2b2b2', displayName: 'Wingman', latDeg: 1, lonDeg: 2, headingDeg: 0, level: 7, factionId: null, aircraftClass: 1, ageSec: 3 },
      { playerId: 'c3c3c3c3c3c3c3c3', displayName: 'Night Owl', latDeg: 1, lonDeg: 2, headingDeg: 0, level: 3, factionId: null, aircraftClass: 1, ageSec: 3 },
    ];
    const state: LiveViewState = { status: 'ok', players, fetchedAtMs: 0 };
    const closed = renderToString(<LiveLayerControls online on state={state} onToggle={() => {}} />);
    expect(closed).toContain(REPORT_TEXT.livePlayers(2));
    expect(closed).not.toContain(REPORT_TEXT.heading('Wingman'));
    const open = renderToString(<LiveLayerControls online on state={state} onToggle={() => {}} initialListOpen report={async () => ({ ok: true })} />);
    expect(open).toContain(LIVE_MAP_TEXT.label('Wingman', 7));
    expect(open).toContain(`aria-label="${REPORT_TEXT.heading('Wingman')}"`);
    expect(open).toContain(`aria-label="${REPORT_TEXT.heading('Night Owl')}"`);
    expect(renderToString(<LiveLayerControls online on={false} state={state} onToggle={() => {}} initialListOpen />)).not.toContain(REPORT_TEXT.livePlayers(2));
  });

  it('a sandbox career (offline): the plain offline line instead of the toggle, never the error chip', () => {
    const html = renderToString(<LiveLayerControls online sandboxOffline on state={{ status: 'error', message: 'x' }} onToggle={() => {}} />);
    expect(html).toContain(`>${SANDBOX_TEXT.offline}</span>`);
    expect(html).not.toContain(LIVE_MAP_TEXT.toggle);
    expect(html).not.toContain(LIVE_MAP_TEXT.errorChip);
    // Online off as well: nothing at all (as for any career).
    expect(renderToString(<LiveLayerControls online={false} sandboxOffline on state={null} onToggle={() => {}} />)).toBe('');
    // M9 3c: with players and a report function, still only the offline line (no PLAYERS list, no REPORT).
    const players: LivePlayer[] = [{ playerId: 'b2b2b2b2b2b2b2b2', displayName: 'Wingman', latDeg: 1, lonDeg: 2, headingDeg: 0, level: 7, factionId: null, aircraftClass: 1, ageSec: 3 }];
    const listed = renderToString(<LiveLayerControls online sandboxOffline on state={{ status: 'ok', players, fetchedAtMs: 0 }} onToggle={() => {}} initialListOpen report={async () => ({ ok: true })} />);
    expect(listed).toContain(SANDBOX_TEXT.offline);
    expect(listed).not.toContain(REPORT_TEXT.livePlayers(1));
    expect(listed).not.toContain('report-button');
  });

  it('an error shows the small chip with the reason in its title', () => {
    const html = renderToString(<LiveLayerControls online on state={{ status: 'error', message: 'ECONNREFUSED' }} onToggle={() => {}} />);
    expect(html).toContain(`>${LIVE_MAP_TEXT.errorChip}</span>`);
    expect(html).toContain(LIVE_MAP_TEXT.errorTitle('ECONNREFUSED'));
  });

  it('the Map tab without online settings yet: no LIVE toggle (and SSR polls nothing)', () => {
    let calls = 0;
    const html = renderToString(
      <MapView
        sample={null}
        api={{
          getBasemapStatus: async () => ({ available: false, maxZoom: null, build: null, glyphs: false }),
          readBasemap: async () => null,
          readGlyphs: async () => null,
          getMapLayers: async () => ({ markers: { discoveredIdents: [], locationIdent: null }, job: null }),
          getMapAirport: async () => null,
          onMapUpdated: () => () => {},
          charterTravel: () => Promise.reject(new Error('not used')),
          onTravelUpdated: () => () => {},
          onMarketUpdated: () => () => {},
          getTerritory: () => Promise.reject(new Error('not used')),
          onTerritoryUpdated: () => () => {},
          getOnlineSettings: () => Promise.reject(new Error('not used')),
          onOnlineUpdated: () => () => {},
          getLivePlayers: async () => {
            calls++;
            return { status: 'off' };
          },
        }}
      />,
    );
    expect(html).toContain(`>${MAP_TEXT.navaids}</button>`);
    expect(html).not.toContain(`>${LIVE_MAP_TEXT.toggle}</button>`);
    expect(calls).toBe(0);
  });
});

describe('the live poller', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const BOX: BBox = { west: -100, south: 30, east: -80, north: 50 };
  const OK: LiveViewState = { status: 'ok', players: [p()], fetchedAtMs: 1 };

  function poller(reply: () => Promise<LiveViewState> = async () => OK, hidden = false) {
    const asked: BBox[] = [];
    const states: (LiveViewState | null)[] = [];
    const logs: string[] = [];
    const poll = createLivePoller({
      fetch: (bbox) => {
        asked.push(bbox);
        return reply();
      },
      getBBox: () => BOX,
      onState: (s) => states.push(s),
      isHidden: () => hidden,
      timers: {
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      },
      log: (m) => logs.push(m),
    });
    return { poll, asked, states, logs };
  }

  it(`polls at start, then every ${ONLINE.liveMap.viewerRefreshSec} s, one request at a time; nothing before start`, async () => {
    const { poll, asked, states } = poller();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(0);
    poll.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([BOX]);
    await vi.advanceTimersByTimeAsync(ONLINE.liveMap.viewerRefreshSec * 1000 - 1);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(2);
    expect(states.at(-1)).toEqual(OK);
    poll.stop();
  });

  it('a pan or zoom asks once, debounced', async () => {
    const { poll, asked } = poller();
    poll.start();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 5; i++) {
      poll.moved();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(ONLINE.liveMap.viewerDebounceMs);
    expect(asked).toHaveLength(2);
    poll.stop();
  });

  it('stop: no more polls, a late reply is dropped, and the markers are cleared (null)', async () => {
    let release: (s: LiveViewState) => void = () => {};
    const { poll, asked, states } = poller(() => new Promise<LiveViewState>((r) => (release = r)));
    poll.start();
    poll.stop();
    release(OK);
    await vi.advanceTimersByTimeAsync(60_000);
    poll.moved();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(1);
    expect(states).toEqual([null]);
  });

  it('an error is reported and logged; the next tick simply asks again (no retry loop)', async () => {
    const { poll, asked, states, logs } = poller(async () => ({ status: 'error', message: 'down' }));
    poll.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual([{ status: 'error', message: 'down' }]);
    expect(logs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(ONLINE.liveMap.viewerRefreshSec * 1000 - 1);
    expect(asked).toHaveLength(1);
    poll.stop();
  });

  it('a move while a request is in flight polls once when it settles (not twice, not never)', async () => {
    let release: (s: LiveViewState) => void = () => {};
    let calls = 0;
    const { poll, asked } = poller(() => {
      calls++;
      return calls === 1 ? new Promise<LiveViewState>((r) => (release = r)) : Promise.resolve(OK);
    });
    poll.start();
    poll.moved();
    await vi.advanceTimersByTimeAsync(ONLINE.liveMap.viewerDebounceMs);
    poll.moved();
    await vi.advanceTimersByTimeAsync(ONLINE.liveMap.viewerDebounceMs);
    expect(asked).toHaveLength(1);
    release(OK);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(ONLINE.liveMap.viewerDebounceMs);
    expect(asked).toHaveLength(2);
    poll.stop();
  });

  it('the window showing again polls once; nothing after stop', async () => {
    const { poll, asked } = poller();
    poll.start();
    await vi.advanceTimersByTimeAsync(0);
    poll.visible();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(2);
    poll.stop();
    poll.visible();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(2);
  });

  it('a hidden window polls nothing', async () => {
    const { poll, asked } = poller(async () => OK, true);
    poll.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(0);
    poll.stop();
  });

  it('mapBBox reads the map bounds', () => {
    const bounds = { getWest: () => -100, getSouth: () => 30, getEast: () => -80, getNorth: () => 50 };
    expect(mapBBox({ getBounds: () => bounds } as unknown as Parameters<typeof mapBBox>[0])).toEqual(BOX);
  });
});
