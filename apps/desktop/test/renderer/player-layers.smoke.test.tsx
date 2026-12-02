import { balance, FACTIONS, MAP_PLAYER_STYLE, MAP_PLAYER_TEXT, RIVAL_ORGS } from '@smuggler/content';
import type { AirportInfluenceView, CrewRunView, LatLon } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { setLayersVisible } from '../../src/renderer/src/map/map-style';
import { MapView } from '../../src/renderer/src/map/MapView';
import {
  ensurePlayerLayers,
  flaskImage,
  holdRingImage,
  PLAYER_ICON_IDS,
  PLAYER_LAYER_GROUPS,
  PLAYER_LAYER_IDS,
  PLAYER_LAYERS_BEFORE_ID,
  PLAYER_SOURCE_IDS,
  playerLayerSpecs,
  starImage,
  STRONG_RING_DASHES,
  type MaskImage,
  type PlayerLayerMap,
} from '../../src/renderer/src/map/player-layers';
import { crewGeoJson, crewInitials, factionMapColour, fleetGeoJson, labProductColour, labsGeoJson, territoryGeoJson } from '../../src/renderer/src/map/player-layers-geo';
import { PLAYER_LAYERS_ALL_ON, PlayerLayerToggles } from '../../src/renderer/src/map/PlayerLayerToggles';

// The Map tab's §12 player layers: the pure GeoJSON builders, the layer specs and icons, the toggles. All data SYNTHETIC
// (Z… codes near 0°/0°).

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const PLACES = new Map<string, LatLon>([
  ['ZHOM', { latDeg: 0, lonDeg: 0 }],
  ['ZFAR', { latDeg: 1, lonDeg: 1 }],
  ['ZBUY', { latDeg: 2, lonDeg: 3 }],
]);
const run = (over: Partial<CrewRunView['path']> = {}): Pick<CrewRunView, 'id' | 'memberId' | 'memberName' | 'path'> => ({
  id: 'crewrun:crew-1:1',
  memberId: 'crew-1',
  memberName: 'Ana de la Cruz',
  path: { start: { latDeg: 0, lonDeg: 0 }, pickup: { latDeg: 1, lonDeg: 1 }, dest: { latDeg: 2, lonDeg: 3 }, position: { latDeg: 0.5, lonDeg: 0.5 }, ...over },
});
const MEMBERS = [
  { id: 'crew-1', name: 'Ana de la Cruz', stationCode: 'ZHOM' },
  { id: 'crew-2', name: 'Bo', stationCode: 'ZFAR' },
  { id: 'crew-3', name: 'Lost Member', stationCode: 'ZNOWHERE' },
];

describe('crew layer', () => {
  it('flying: green frame at the run’s position, amber route legs start → pickup → buyer; idle: red frame at the station', () => {
    const geo = crewGeoJson(MEMBERS, [run()], PLACES);
    expect(geo.points.features.map((f) => f.properties)).toEqual([
      { memberId: 'crew-1', initials: 'AC', name: 'Ana de la Cruz', flying: true, frame: MAP_PLAYER_STYLE.crew.flyingFrame },
      { memberId: 'crew-2', initials: 'B', name: 'Bo', flying: false, frame: MAP_PLAYER_STYLE.crew.idleFrame },
    ]);
    expect(geo.points.features[0]!.geometry.coordinates).toEqual([0.5, 0.5]);
    expect(geo.points.features[1]!.geometry.coordinates).toEqual([1, 1]);
    // Two legs, each a great circle from its start to its end; the member with no known station is left out.
    expect(geo.routes.features).toHaveLength(2);
    expect(geo.routes.features[0]!.geometry.coordinates[0]).toEqual([0, 0]);
    expect(geo.routes.features[1]!.geometry.coordinates.at(-1)).toEqual([3, 2]);
  });

  it('a stash dispatch from the station (start = pickup) draws one leg; no position yet draws at the start; nothing without data', () => {
    const geo = crewGeoJson(MEMBERS, [run({ pickup: { latDeg: 0, lonDeg: 0 }, position: null })], PLACES);
    expect(geo.routes.features).toHaveLength(1);
    expect(geo.points.features[0]!.geometry.coordinates).toEqual([0, 0]);
    expect(crewGeoJson([], [], new Map())).toEqual({ points: { type: 'FeatureCollection', features: [] }, routes: { type: 'FeatureCollection', features: [] } });
    expect(crewInitials('  ')).toBe('?');
    expect(crewInitials('éva  nagy')).toBe('ÉN');
  });
});

describe('fleet and labs layers', () => {
  it('one gold star per field with parked aircraft; not the one on your run, not a crew-flown one', () => {
    const owned = [
      { id: 'a1', name: 'Cessna 152', locationCode: 'ZHOM', onActiveRun: false },
      { id: 'a2', name: 'Cessna 172', locationCode: 'ZHOM', onActiveRun: false },
      { id: 'a3', name: 'King Air', locationCode: 'ZFAR', onActiveRun: true },
      { id: 'a4', name: 'Caravan', locationCode: 'ZBUY', onActiveRun: false },
      { id: 'a5', name: 'Nowhere', locationCode: 'ZNOWHERE', onActiveRun: false },
    ];
    const geo = fleetGeoJson(owned, new Set(['a4']), PLACES);
    expect(geo.features.map((f) => f.properties)).toEqual([{ code: 'ZHOM', count: 2, names: 'Cessna 152, Cessna 172' }]);
  });

  it('a flask per lab coloured by product, paused faded, side by side at one field', () => {
    const geo = labsGeoJson(
      [
        { id: 'l1', code: 'ZHOM', productId: 't1-herb-bales', status: 'running' },
        { id: 'l2', code: 'ZHOM', productId: 't3-forged-bonds', status: 'paused' },
        { id: 'l3', code: 'ZNOWHERE', productId: 't1-herb-bales', status: 'running' },
      ],
      PLACES,
    );
    expect(geo.features.map((f) => f.properties)).toEqual([
      { labId: 'l1', code: 'ZHOM', productId: 't1-herb-bales', colour: MAP_PLAYER_STYLE.labs.productColours['t1-herb-bales'], opacity: 1, offset: [-7, 0] },
      { labId: 'l2', code: 'ZHOM', productId: 't3-forged-bonds', colour: MAP_PLAYER_STYLE.labs.productColours['t3-forged-bonds'], opacity: MAP_PLAYER_STYLE.labs.pausedOpacity, offset: [7, 0] },
    ]);
    expect(labProductColour('t9-unknown')).toBe(MAP_PLAYER_STYLE.labs.otherColour);
  });
});

const airport = (code: string, factionId: string, influence: number, over: Partial<AirportInfluenceView> = {}): AirportInfluenceView => ({
  code,
  name: `Field ${code}`,
  latDeg: 0,
  lonDeg: 0,
  factions: [{ factionId, influence, decayPerDay: 0, inGrace: false, pinned: false }],
  controllerId: null,
  holdTier: 'none',
  perks: null,
  yours: false,
  challenged: false,
  contested: false,
  ...over,
});

describe('territory layer', () => {
  const t = MAP_PLAYER_STYLE.territory;
  const max = balance.territory.maxInfluence;
  const mine = FACTIONS[0]!.id;
  const rival = RIVAL_ORGS[0]!.id;

  it('yours green; others in their faction colour; size and opacity grow with influence; no position or no influence draws nothing', () => {
    const geo = territoryGeoJson([airport('ZA', mine, max), airport('ZB', rival, 0.25 * max), airport('ZC', rival, 0), airport('ZD', rival, 50, { latDeg: null })], mine);
    expect(geo.areas.features).toHaveLength(2);
    const [a, b] = geo.dots.features.map((f) => f.properties);
    expect(a).toMatchObject({ code: 'ZA', yours: true, colour: t.yoursColour, opacity: t.maxOpacity, dotPx: t.maxDotPx, hold: 'none' });
    expect(b).toMatchObject({ code: 'ZB', yours: false, colour: RIVAL_ORGS[0]!.colour });
    expect(b!.opacity).toBeCloseTo(t.minOpacity + 0.25 * (t.maxOpacity - t.minOpacity), 9);
    // Circle radius on the ground: min + share × (max − min) nm (the ring's first point is due north of the centre).
    const northNm = (f: (typeof geo.areas.features)[number]) => (f.geometry.coordinates[0]![0]![1] * 60);
    expect(northNm(geo.areas.features[0]!)).toBeCloseTo(t.maxRadiusNm, 1);
    expect(northNm(geo.areas.features[1]!)).toBeCloseTo(t.minRadiusNm + 0.25 * (t.maxRadiusNm - t.minRadiusNm), 1);
    // Influence over the maximum is clamped.
    expect(territoryGeoJson([airport('ZE', rival, 3 * max)], mine).dots.features[0]!.properties.opacity).toBe(t.maxOpacity);
    expect(territoryGeoJson(null, null)).toEqual({ areas: { type: 'FeatureCollection', features: [] }, dots: { type: 'FeatureCollection', features: [] } });
  });

  it('the hold ring follows main’s hold tier: dashed Strong, solid Fortified, none otherwise; in the controller’s colour', () => {
    const geo = territoryGeoJson(
      [
        airport('ZS', mine, 50, { holdTier: 'strong', controllerId: mine }),
        airport('ZF', rival, 90, { holdTier: 'fortified', controllerId: rival }),
        airport('ZC', mine, 30, { holdTier: 'controlled', controllerId: mine }),
      ],
      mine,
    );
    expect(geo.dots.features.map((f) => [f.properties.code, f.properties.hold, f.properties.ringColour])).toEqual([
      ['ZS', 'strong', t.yoursColour],
      ['ZF', 'fortified', RIVAL_ORGS[0]!.colour],
      ['ZC', 'none', t.yoursColour],
    ]);
    const hold = playerLayerSpecs(true).find((l) => l.id === 'territory-hold')!;
    expect(hold).toMatchObject({ filter: ['!=', ['get', 'hold'], 'none'] });
    expect(JSON.stringify(hold)).toContain(PLAYER_ICON_IDS.holdFortified);
    expect(JSON.stringify(hold)).toContain(PLAYER_ICON_IDS.holdStrong);
    // Solid ring vs dashed ring: the dashed one has gaps round the circle.
    const around = (img: MaskImage) => {
      const c = img.width / 2;
      const r = img.width * 0.42;
      let on = 0;
      for (let i = 0; i < 360; i += 1) {
        const x = Math.floor(c + r * Math.cos((i * Math.PI) / 180));
        const y = Math.floor(c + r * Math.sin((i * Math.PI) / 180));
        if (img.data[(y * img.width + x) * 4 + 3] === 255) on += 1;
      }
      return on;
    };
    expect(around(holdRingImage(null))).toBe(360);
    expect(around(holdRingImage(STRONG_RING_DASHES))).toBeGreaterThan(120);
    expect(around(holdRingImage(STRONG_RING_DASHES))).toBeLessThan(240);
  });

  it('zoomed out the circles collapse to dots: areas from the collapse zoom, dots below it, the hold ring at every zoom', () => {
    const specs = playerLayerSpecs(true);
    const byId = (id: string) => specs.find((l) => l.id === id)!;
    expect(byId('territory-area').minzoom).toBe(t.collapseBelowZoom);
    expect(byId('territory-outline').minzoom).toBe(t.collapseBelowZoom);
    expect(byId('territory-dot').maxzoom).toBe(t.collapseBelowZoom);
    expect(byId('territory-dot').minzoom).toBeUndefined();
    expect(byId('territory-hold').minzoom).toBeUndefined();
    expect(byId('territory-hold').maxzoom).toBeUndefined();
  });

  it('the styling numbers come from content (dot stroke, initials size, lab spacing)', () => {
    const specs = playerLayerSpecs(true);
    const byId = (id: string) => specs.find((l) => l.id === id)!;
    expect(byId('territory-dot')).toMatchObject({ paint: { 'circle-stroke-color': t.dotStroke, 'circle-stroke-width': t.dotStrokeWidthPx } });
    expect(byId('crew-initials')).toMatchObject({ layout: { 'text-size': MAP_PLAYER_STYLE.crew.initialsSizePx } });
    const spaced = labsGeoJson(
      [
        { id: 'l1', code: 'ZHOM', productId: 't1-herb-bales', status: 'running' },
        { id: 'l2', code: 'ZHOM', productId: 't1-herb-bales', status: 'running' },
      ],
      PLACES,
    );
    const half = MAP_PLAYER_STYLE.labs.spacingPx / 2;
    expect(spaced.features.map((f) => f.properties.offset)).toEqual([
      [-half, 0],
      [half, 0],
    ]);
  });

  it('faction colours: your side green, playable factions and rivals from content, anything else the unknown colour', () => {
    expect(factionMapColour('player', 'player')).toBe(t.yoursColour);
    expect(factionMapColour(FACTIONS[1]!.id, 'player')).toBe(FACTIONS[1]!.colour);
    expect(factionMapColour('nobody', null)).toBe(t.unknownColour);
  });
});

/** A fake map that records what is added and shown. */
function fakeMap(withJobOverlay = true) {
  const sources = new Map<string, unknown>();
  const layers: { id: string; before: string | undefined }[] = withJobOverlay ? [{ id: PLAYER_LAYERS_BEFORE_ID, before: undefined }] : [];
  const images = new Map<string, { sdf: boolean }>();
  const visibility = new Map<string, string>();
  const map: PlayerLayerMap & { setLayoutProperty(id: string, name: 'visibility', value: 'visible' | 'none'): void } = {
    getSource: (id) => sources.get(id),
    addSource: (id, s) => sources.set(id, s),
    getLayer: (id) => layers.find((l) => l.id === id),
    addLayer: (layer, before) => layers.push({ id: layer.id, before }),
    hasImage: (id) => images.has(id),
    addImage: (id, _img, o) => images.set(id, o),
    setLayoutProperty: (id, _name, value) => visibility.set(id, value),
  };
  return { map, sources, layers, images, visibility };
}

describe('layers, icons and toggles', () => {
  it('added once, below the job overlay (so the job route and the turf-war rings stay on top), with SDF icons; no initials without glyphs', () => {
    const f = fakeMap();
    ensurePlayerLayers(f.map, true);
    ensurePlayerLayers(f.map, true);
    expect([...f.sources.keys()].sort()).toEqual(Object.values(PLAYER_SOURCE_IDS).sort());
    const added = f.layers.filter((l) => l.id !== PLAYER_LAYERS_BEFORE_ID);
    expect(added.map((l) => l.id)).toEqual(PLAYER_LAYER_GROUPS.slice().reverse().flatMap((g) => PLAYER_LAYER_IDS[g]));
    expect(added.every((l) => l.before === PLAYER_LAYERS_BEFORE_ID)).toBe(true);
    expect([...f.images.values()].every((o) => o.sdf)).toBe(true);
    expect(f.images.size).toBe(4);
    const noText = fakeMap(false);
    ensurePlayerLayers(noText.map, false);
    expect(noText.layers.map((l) => l.id)).not.toContain('crew-initials');
    expect(noText.layers.every((l) => l.before === undefined)).toBe(true);
  });

  it('each toggle hides and shows only its own layers', () => {
    const all = PLAYER_LAYER_GROUPS.flatMap((g) => PLAYER_LAYER_IDS[g]);
    expect(new Set(all).size).toBe(all.length);
    for (const off of PLAYER_LAYER_GROUPS) {
      const f = fakeMap();
      ensurePlayerLayers(f.map, true);
      const on = { ...PLAYER_LAYERS_ALL_ON, [off]: false };
      for (const g of PLAYER_LAYER_GROUPS) setLayersVisible(f.map, PLAYER_LAYER_IDS[g], on[g]);
      const hidden = [...f.visibility].filter(([, v]) => v === 'none').map(([id]) => id);
      expect(hidden.sort()).toEqual([...PLAYER_LAYER_IDS[off]].sort());
    }
  });

  it('the toggle buttons: CREW, FLEET, LABS, TERRITORY with their state', () => {
    const html = renderToString(<PlayerLayerToggles on={{ ...PLAYER_LAYERS_ALL_ON, labs: false }} onToggle={() => {}} />);
    for (const g of PLAYER_LAYER_GROUPS) expect(html).toContain(MAP_PLAYER_TEXT[g].toggle);
    expect(html).toContain('data-player-layer="labs"');
    expect(html).toMatch(/aria-pressed="false"[^>]*data-player-layer="labs"/);
    expect(html).toContain(esc(MAP_PLAYER_TEXT.labs.offTitle));
    expect(html).toContain(esc(MAP_PLAYER_TEXT.crew.onTitle));
  });

  it('the icons are non-empty masks', () => {
    for (const img of [starImage(), flaskImage(), holdRingImage(null)]) {
      expect(img.data.length).toBe(img.width * img.height * 4);
      expect(img.data.some((v) => v === 255)).toBe(true);
    }
  });

  it('the Map tab renders with no bridge (no career, no data) and nothing breaks', () => {
    expect(renderToString(<MapView sample={null} />)).toContain('map-view');
  });
});
