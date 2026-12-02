import { CONTINENT_NAMES, FACTIONS, MAP_PLAYER_STYLE, MAP_TERRITORY_LIST_TEXT, TERRITORY_TEXT } from '@smuggler/content';
import { MAP_MAX_PLACE_CODES, PLAYER_INFLUENCE_ID, type MapPlace, type TerritoryRegionCount } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { territoryListRows } from '../../src/renderer/src/map/territory-list';
import { TerritoryFactionList } from '../../src/renderer/src/map/TerritoryFactionList';
import { fetchMissingPlaces, followLatest, missingPlaceChunks } from '../../src/renderer/src/map/use-player-layers';

// The Map's TERRITORY faction list (deep dive §12) and the player layers' data helpers (map:places chunking, push vs
// reply). All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const RIVAL_FACTION = FACTIONS[1]!;
const REGIONS: TerritoryRegionCount[] = [
  {
    regionId: 'EU',
    held: 3,
    factions: [
      { factionId: RIVAL_FACTION.id, airports: 2, yours: false },
      { factionId: PLAYER_INFLUENCE_ID, airports: 1, yours: true },
    ],
  },
  { regionId: null, held: 1, factions: [{ factionId: 'faction.unknown-to-this-build', airports: 1, yours: false }] },
];

/** Settle every pending promise callback. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('territoryListRows (pure)', () => {
  it('names regions and factions, colours them like the map, keeps main order; yours green', () => {
    const rows = territoryListRows(REGIONS, PLAYER_INFLUENCE_ID);
    expect(rows.map((r) => r.key)).toEqual(['EU', '?']);
    expect(rows[0]!.heading).toBe(MAP_TERRITORY_LIST_TEXT.region(CONTINENT_NAMES['EU']!, 3));
    expect(rows[0]!.factions).toEqual([
      { factionId: RIVAL_FACTION.id, name: RIVAL_FACTION.name, colour: RIVAL_FACTION.colour, airports: 2, count: '2 airports', yours: false },
      { factionId: PLAYER_INFLUENCE_ID, name: TERRITORY_TEXT.you, colour: MAP_PLAYER_STYLE.territory.yoursColour, airports: 1, count: '1 airport', yours: true },
    ]);
    // The unknown region and an unknown faction: placeholder region name, its id, the unknown colour.
    expect(rows[1]!.heading).toBe(MAP_TERRITORY_LIST_TEXT.region(MAP_TERRITORY_LIST_TEXT.unknownRegion, 1));
    expect(rows[1]!.factions[0]).toMatchObject({ name: 'faction.unknown-to-this-build', colour: MAP_PLAYER_STYLE.territory.unknownColour });
  });

  it('drops factions with no airport and regions left empty ([D]); nothing for no data', () => {
    const rows = territoryListRows([{ regionId: 'NA', held: 0, factions: [{ factionId: RIVAL_FACTION.id, airports: 0, yours: false }] }, ...REGIONS], null);
    expect(rows.map((r) => r.key)).toEqual(['EU', '?']);
    expect(territoryListRows(null, null)).toEqual([]);
    expect(territoryListRows([], PLAYER_INFLUENCE_ID)).toEqual([]);
  });

  it('an unlisted continent code shows as itself', () => {
    expect(territoryListRows([{ regionId: 'ZZ', held: 1, factions: [{ factionId: RIVAL_FACTION.id, airports: 1, yours: false }] }], null)[0]!.heading).toBe(
      MAP_TERRITORY_LIST_TEXT.region('ZZ', 1),
    );
  });
});

describe('TerritoryFactionList (smoke)', () => {
  it('closed: only the HOLDS button', () => {
    const html = renderToString(<TerritoryFactionList regions={REGIONS} sideId={PLAYER_INFLUENCE_ID} open={false} onToggleOpen={() => {}} />);
    expect(html).toContain(MAP_TERRITORY_LIST_TEXT.toggle);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(esc(MAP_TERRITORY_LIST_TEXT.showTitle));
    expect(html).not.toContain('map-territory-panel');
  });

  it('open: regions, factions with their counts, yours highlighted', () => {
    const html = renderToString(<TerritoryFactionList regions={REGIONS} sideId={PLAYER_INFLUENCE_ID} open onToggleOpen={() => {}} />);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain(esc(MAP_TERRITORY_LIST_TEXT.heading));
    expect(html).toContain(esc(MAP_TERRITORY_LIST_TEXT.region(CONTINENT_NAMES['EU']!, 3)));
    expect(html).toContain(esc(RIVAL_FACTION.name));
    expect(html).toContain('2 airports');
    expect(html).toMatch(new RegExp(`class="yours" data-faction="${PLAYER_INFLUENCE_ID}"`));
    expect(html).toContain(`data-faction="${RIVAL_FACTION.id}"`);
    expect(html).not.toContain(esc(MAP_TERRITORY_LIST_TEXT.empty));
  });

  it('open with nobody holding anything (or no career): the empty state', () => {
    for (const regions of [[], null]) {
      const html = renderToString(<TerritoryFactionList regions={regions} sideId={null} open onToggleOpen={() => {}} />);
      expect(html).toContain(esc(MAP_TERRITORY_LIST_TEXT.empty));
      expect(html).not.toContain('data-faction');
    }
  });
});

describe('the player layers data helpers', () => {
  it('map:places is asked only for missing codes, in chunks of at most MAP_MAX_PLACE_CODES', async () => {
    const codes = Array.from({ length: MAP_MAX_PLACE_CODES * 2 + 3 }, (_, i) => `Z${String(i).padStart(4, '0')}`);
    const known = new Map([[codes[0]!, { latDeg: 0, lonDeg: 0 }]]);
    expect(missingPlaceChunks(codes, known).map((c) => c.length)).toEqual([MAP_MAX_PLACE_CODES, MAP_MAX_PLACE_CODES, 2]);
    expect(missingPlaceChunks(['', codes[0]!], known)).toEqual([]);

    const calls: string[][] = [];
    const getMapPlaces = (asked: string[]): Promise<MapPlace[]> => {
      calls.push(asked);
      return Promise.resolve(asked.slice(0, 1).map((code) => ({ code, latDeg: 1, lonDeg: 2 })));
    };
    const added: MapPlace[] = [];
    fetchMissingPlaces(getMapPlaces, codes, known, (found) => added.push(...found));
    await flush();
    expect(calls.length).toBe(3);
    expect(calls.every((c) => c.length <= MAP_MAX_PLACE_CODES)).toBe(true);
    expect(calls.flat()).not.toContain(codes[0]);
    expect(new Set(calls.flat()).size).toBe(codes.length - 1);
    expect(added.map((p) => p.code)).toEqual([codes[1], codes[1 + MAP_MAX_PLACE_CODES], codes[1 + 2 * MAP_MAX_PLACE_CODES]]);

    // Nothing missing: no call. Cancelled: no reply is added.
    calls.length = 0;
    fetchMissingPlaces(getMapPlaces, [codes[0]!], known, () => {});
    const late: MapPlace[] = [];
    fetchMissingPlaces(getMapPlaces, ['ZLATE'], known, (found) => late.push(...found))();
    await flush();
    expect(calls).toEqual([['ZLATE']]);
    expect(late).toEqual([]);
  });

  it('followLatest: a push that arrives before the get reply wins; pushes after it apply; nothing after stop', async () => {
    const box: { listener: (v: string) => void } = { listener: () => {} };
    let resolveGet: (v: string) => void = () => {};
    let unsubscribed = 0;
    const seen: string[] = [];
    const stop = followLatest(
      () => new Promise<string>((resolve) => (resolveGet = resolve)),
      (l) => {
        box.listener = l;
        return () => {
          unsubscribed += 1;
        };
      },
      (v) => seen.push(v),
      'test:get',
    );
    box.listener('pushed');
    resolveGet('stale reply');
    await flush();
    expect(seen).toEqual(['pushed']);
    box.listener('newer');
    expect(seen).toEqual(['pushed', 'newer']);
    stop();
    box.listener('after stop');
    expect(seen).toEqual(['pushed', 'newer']);
    expect(unsubscribed).toBe(1);
  });

  it('followLatest: with no push first, the get reply is used', async () => {
    const seen: string[] = [];
    followLatest(
      () => Promise.resolve('reply'),
      () => () => {},
      (v) => seen.push(v),
      'test:get',
    );
    await flush();
    expect(seen).toEqual(['reply']);
  });
});
