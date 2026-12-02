import { TERRAIN_TEXT } from '@smuggler/content';
import type { TerrainTilesStatus } from '@smuggler/shared';
import type { AddProtocolAction, RequestParameters } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import {
  loadTerrainStatus,
  parseTerrainUrl,
  registerTerrainProtocol,
  TERRAIN_PROTOCOL,
  TERRAIN_TILES_URL,
  terrainProtocol,
  terrainSourceOf,
} from '../../src/renderer/src/map/basemap-protocol';

// The Map tab's terrain tiles (M4 item 4) through the `smuggler-terrain` protocol.
// The bridge is faked; main's side is test/main/map-data.test.ts. Tile bytes are SYNTHETIC.

const params = (url: string): RequestParameters => ({ url });
const run = (handler: AddProtocolAction, url: string) => handler(params(url), new AbortController());

describe('parseTerrainUrl', () => {
  it('reads z/x/y from the tile URL template', () => {
    expect(TERRAIN_TILES_URL).toBe('smuggler-terrain://{z}/{x}/{y}');
    expect(parseTerrainUrl('smuggler-terrain://6/12/24')).toEqual({ z: 6, x: 12, y: 24 });
    expect(parseTerrainUrl('smuggler-terrain://0/0/0.png')).toEqual({ z: 0, x: 0, y: 0 });
  });

  it('rejects anything else (no paths, no other protocols)', () => {
    for (const url of ['smuggler-terrain://6/12', 'smuggler-terrain://../../etc/passwd', 'smuggler-terrain://6/-1/2', 'pmtiles://x/0/0/0', 'smuggler-terrain://a/b/c']) {
      expect(parseTerrainUrl(url)).toBeNull();
    }
  });
});

describe('terrainProtocol', () => {
  it('returns the tile bytes from main', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const api = { readTerrainTile: vi.fn(async () => png) };
    const res = await run(terrainProtocol(api), 'smuggler-terrain://3/2/1');
    expect(new Uint8Array(res.data as ArrayBuffer)).toEqual(png);
    expect(api.readTerrainTile).toHaveBeenCalledWith(3, 2, 1);
  });

  it('answers empty data (MapLibre: no DEM there) for a missing tile, unavailable tiles, a failed call or a bad URL', async () => {
    const cases: { api: { readTerrainTile: (z: number, x: number, y: number) => Promise<Uint8Array | null> }; url: string }[] = [
      { api: { readTerrainTile: async () => new Uint8Array(0) }, url: 'smuggler-terrain://6/0/0' },
      { api: { readTerrainTile: async () => null }, url: 'smuggler-terrain://6/0/0' },
      { api: { readTerrainTile: () => Promise.reject(new Error('ipc closed')) }, url: 'smuggler-terrain://6/0/0' },
      { api: { readTerrainTile: vi.fn(async () => new Uint8Array([1])) }, url: 'smuggler-terrain://nope' },
    ];
    for (const c of cases) {
      const res = await run(terrainProtocol(c.api), c.url);
      expect(res.data).toBeInstanceOf(ArrayBuffer);
      expect((res.data as ArrayBuffer).byteLength).toBe(0);
    }
    expect(cases[3]?.api.readTerrainTile).not.toHaveBeenCalled();
  });

  it('registers under its own protocol name (replacing an earlier handler)', () => {
    const handlers = new Map<string, AddProtocolAction>();
    const host = { addProtocol: (name: string, action: AddProtocolAction) => handlers.set(name, action), removeProtocol: vi.fn() };
    registerTerrainProtocol(host, { readTerrainTile: async () => null });
    expect([...handlers.keys()]).toEqual([TERRAIN_PROTOCOL]);
    expect(host.removeProtocol).toHaveBeenCalledWith(TERRAIN_PROTOCOL);
  });
});

describe('loadTerrainStatus and terrainSourceOf (tiles absent → no terrain, no errors)', () => {
  const available: TerrainTilesStatus = { available: true, maxZoom: 6, tileSize: 256 };

  it('without the bridge, without the terrain calls, or when the call fails: unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await loadTerrainStatus(undefined)).toEqual({ available: false, maxZoom: null, tileSize: null });
      expect(await loadTerrainStatus({})).toEqual({ available: false, maxZoom: null, tileSize: null });
      expect(await loadTerrainStatus({ getTerrainStatus: () => Promise.reject(new Error('no handler')) })).toEqual({ available: false, maxZoom: null, tileSize: null });
      expect(await loadTerrainStatus({ getTerrainStatus: async () => available })).toEqual(available);
    } finally {
      warn.mockRestore();
    }
  });

  it('the style input only when available, credited "ETOPO 2022, NOAA NCEI"', () => {
    expect(terrainSourceOf(available)).toEqual({ tiles: TERRAIN_TILES_URL, maxZoom: 6, tileSize: 256, attribution: TERRAIN_TEXT.attribution });
    expect(terrainSourceOf({ available: false, maxZoom: null, tileSize: null })).toBeNull();
  });
});
