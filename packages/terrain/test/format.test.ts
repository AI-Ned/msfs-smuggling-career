import { describe, expect, it } from 'vitest';
import { decodeTerrarium, encodeTerrarium, TERRARIUM_MAX_M, TERRARIUM_MIN_M } from '../src/terrarium.ts';
import { lonLatToPixel, MAX_MERCATOR_LAT, pixelXToLon, pixelYToLat } from '../src/mercator.ts';
import { encodeElevationPng } from '../src/png.ts';
import { decodeElevationPng } from '../src/png-decode.ts';
import { PNG } from 'pngjs';
import { DEM_FLOOR_M, DEM_GENERATOR_VERSION, DEM_MAX_ZOOM, DEM_TILE_SIZE, isDemCurrent, parseDemMetadata, type DemMetadata } from '../src/dem-format.ts';
import { isTiffSignature } from '../scripts/etopo-cache.ts';

function roundTrip(m: number): number {
  const b = new Uint8Array(3);
  encodeTerrarium(m, b, 0);
  return decodeTerrarium(b[0] as number, b[1] as number, b[2] as number);
}

describe('Terrarium encoding (tilezen formula)', () => {
  it('round-trips whole metres across the range, edges included', () => {
    for (const m of [TERRARIUM_MIN_M, -10994, -500, -1, 0, 1, 255, 256, 4300, 8157, 8848, TERRARIUM_MAX_M]) expect(roundTrip(m)).toBe(m);
  });
  it('rounds to whole metres and clamps outside the range', () => {
    expect(roundTrip(1234.4)).toBe(1234);
    expect(roundTrip(1234.5)).toBe(1235);
    expect(roundTrip(-40000)).toBe(TERRARIUM_MIN_M);
    expect(roundTrip(40000)).toBe(TERRARIUM_MAX_M);
  });
  it('matches the published formula: (R*256 + G + B/256) - 32768', () => {
    expect(decodeTerrarium(128, 0, 0)).toBe(0);
    expect(decodeTerrarium(128, 1, 128)).toBe(1.5);
    const b = new Uint8Array(3);
    encodeTerrarium(0, b, 0);
    expect([...b]).toEqual([128, 0, 0]);
  });
});

describe('Web Mercator tile math', () => {
  it('maps the null island and the edges', () => {
    expect(lonLatToPixel(0, 0, 0, 256)).toEqual({ x: 128, y: 128 });
    const nw = lonLatToPixel(MAX_MERCATOR_LAT, -180, 1, 256);
    expect(nw?.x).toBeCloseTo(0, 6);
    expect(nw?.y).toBeCloseTo(0, 6);
    // The bottom-right corner stays inside the last pixel.
    const se = lonLatToPixel(-MAX_MERCATOR_LAT, 179.999999, 0, 256);
    expect(se!.x).toBeLessThan(256);
    expect(se!.y).toBeLessThan(256);
  });
  it('has no pixel beyond the latitude limit', () => {
    expect(lonLatToPixel(85.06, 0, 6, 256)).toBeNull();
    expect(lonLatToPixel(-89, 10, 6, 256)).toBeNull();
    expect(lonLatToPixel(Number.NaN, 0, 6, 256)).toBeNull();
  });
  it('wraps longitude and inverts', () => {
    expect(lonLatToPixel(10, 190, 2, 256)!.x).toBeCloseTo(lonLatToPixel(10, -170, 2, 256)!.x, 9);
    const p = lonLatToPixel(39.75, -106, 6, 256)!;
    expect(pixelYToLat(p.y, 6, 256)).toBeCloseTo(39.75, 9);
    expect(pixelXToLon(p.x, 6, 256)).toBeCloseTo(-106, 9);
  });
});

describe('Terrarium PNG tiles', () => {
  it('round-trips a tile of elevations through an RGB PNG', () => {
    const size = 8;
    const px = new Int16Array(size * size).map((_, i) => (i % 2 === 0 ? -500 : 8157) - i);
    const png = encodeElevationPng(px, size);
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    // IHDR colour type 2 = truecolour RGB.
    expect(png[25]).toBe(2);
    const back = decodeElevationPng(png);
    expect(back.size).toBe(size);
    expect([...back.elevationsM]).toEqual([...px]);
  });
  it('refuses a wrong-sized input', () => {
    expect(() => encodeElevationPng(new Int16Array(3), 2)).toThrow(RangeError);
  });

  it('decodes every scanline filter the same as pngjs does (RGB and RGBA)', () => {
    const size = 16;
    // Varied heights so the filters have something to work on.
    const px = new Int16Array(size * size).map((_, i) => Math.round(1500 * Math.sin(i / 7) + 40 * (i % 13)));
    for (const filterType of [0, 1, 2, 3, 4]) {
      for (const colorType of [2, 6] as const) {
        const png = new PNG({ width: size, height: size });
        for (let i = 0; i < px.length; i++) {
          const v = (px[i] as number) + 32768;
          png.data[i * 4] = v >> 8;
          png.data[i * 4 + 1] = v & 0xff;
          png.data[i * 4 + 2] = 0;
          png.data[i * 4 + 3] = 255;
        }
        const bytes = PNG.sync.write(png, { colorType, filterType });
        expect([...decodeElevationPng(bytes).elevationsM]).toEqual([...px]);
      }
    }
  });

  it('refuses PNGs that are not 8-bit, non-interlaced truecolour squares', () => {
    expect(() => decodeElevationPng(Buffer.from('not a png at all'))).toThrow(/not a PNG/);
    const grey = new PNG({ width: 4, height: 4 });
    expect(() => decodeElevationPng(PNG.sync.write(grey, { colorType: 0 }))).toThrow(/unsupported/);
    const wide = new PNG({ width: 4, height: 2 });
    expect(() => decodeElevationPng(PNG.sync.write(wide, { colorType: 2 }))).toThrow(/square/);
  });
});

describe('the archive metadata and the up-to-date check', () => {
  const meta: DemMetadata = {
    name: 'x',
    description: 'x',
    attribution: 'ETOPO 2022, NOAA NCEI',
    encoding: 'terrarium',
    tileSize: DEM_TILE_SIZE,
    minzoom: 0,
    maxzoom: DEM_MAX_ZOOM,
    pooling: 'max',
    floorM: DEM_FLOOR_M,
    verticalDatum: 'EGM2008',
    generator: 'gen',
    generatorVersion: DEM_GENERATOR_VERSION,
    source: { file: 'f.tif', url: 'u', bytes: 465969062, mtimeMs: 1000, sha256: 'abc', downloadedOn: '2026-12-02' },
  };
  it('parses our metadata and rejects anything else', () => {
    expect(parseDemMetadata(meta)).toEqual(meta);
    expect(parseDemMetadata({ ...meta, encoding: 'mapbox' })).toBeNull();
    expect(parseDemMetadata({ ...meta, source: { ...meta.source, mtimeMs: 'x' } })).toBeNull();
    expect(parseDemMetadata(null)).toBeNull();
  });
  it('is current only for the same source file, generator and settings', () => {
    const src = { bytes: 465969062, mtimeMs: 1000 };
    expect(isDemCurrent(meta, src)).toBe(true);
    expect(isDemCurrent(null, src)).toBe(false);
    expect(isDemCurrent(meta, { ...src, mtimeMs: 1001 })).toBe(false);
    expect(isDemCurrent(meta, { ...src, bytes: 1 })).toBe(false);
    expect(isDemCurrent({ ...meta, generatorVersion: DEM_GENERATOR_VERSION - 1 }, src)).toBe(false);
    expect(isDemCurrent({ ...meta, floorM: 0 }, src)).toBe(false);
  });
  it('recognises TIFF signatures (so an HTML error page is never cached)', () => {
    expect(isTiffSignature(Uint8Array.from([0x49, 0x49, 42, 0]))).toBe(true);
    expect(isTiffSignature(Uint8Array.from([0x4d, 0x4d, 0, 42]))).toBe(true);
    expect(isTiffSignature(Uint8Array.from([0x49, 0x49, 43, 0]))).toBe(true);
    expect(isTiffSignature(Buffer.from('<htm'))).toBe(false);
    expect(isTiffSignature(Uint8Array.from([0x49]))).toBe(false);
  });
});
