import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { argValue, isArchiveCurrent, outDirOf, readArchiveMetadata } from '../scripts/charts/common.ts';
import { buildChartTiles } from '../scripts/charts/faa-build.ts';
import { lccFromGeoKeys } from '../scripts/charts/faa-geotiff.ts';
import { readMbtiles } from '../scripts/charts/mbtiles.ts';
import { compositeUnder, decodeToRgba, encodePalettePng, isPng } from '../scripts/charts/png.ts';
import { TileStore } from '../scripts/charts/tile-store.ts';
import { extractZipEntry, pickSectionalTiff, readZipEntries, type ZipEntry } from '../scripts/charts/zip.ts';
import { TileType } from '../src/pmtiles-format.ts';
import type { ChartRaster, Projection } from '../src/chart-warp.ts';

// The user-run chart scripts' helpers (M4 Map phase 2). Everything here is SYNTHETIC and offline:
// hand-built ZIPs, PNGs, MBTiles and archives in a temp folder; no network.

/** In-memory Source for the reference reader (the pmtiles npm library). */
class BytesSource implements Source {
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  getKey(): string {
    return 'memory';
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    return { data: this.bytes.slice(offset, offset + length).buffer };
  }
}

/** A ZIP (APPNOTE 4.3) with stored or deflated entries; CRCs are left 0 (the reader does not check them). */
function makeZip(files: { name: string; data: Buffer; deflate: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const body = f.deflate ? deflateRawSync(f.data) : f.data;
    const name = Buffer.from(f.name, 'latin1');
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt16LE(f.deflate ? 8 : 0, 8);
    loc.writeUInt32LE(body.length, 18);
    loc.writeUInt32LE(f.data.length, 22);
    loc.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(f.deflate ? 8 : 0, 10);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(f.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    locals.push(loc, name, body);
    centrals.push(cen, name);
    offset += loc.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function greyPalette(): Uint8Array {
  const rgb = new Uint8Array(768);
  for (let i = 0; i < 256; i++) rgb.set([i, i, i], i * 3);
  return rgb;
}

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-charts-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('zip reader', () => {
  it('lists and extracts stored and deflated entries, and picks the one sectional GeoTIFF', () => {
    const tif = Buffer.from('II*\0 not really a tiff '.repeat(50));
    const zip = makeZip([
      { name: 'Hawaiian Islands SEC.htm', data: Buffer.from('<html></html>'), deflate: false },
      { name: 'Hawaiian Islands SEC.tif', data: tif, deflate: true },
      { name: 'Honolulu Inset SEC.tif', data: Buffer.from('inset'), deflate: false },
      { name: 'Hawaiian Islands SEC.tfw', data: Buffer.from('1\n0\n0\n-1\n0\n0\n'), deflate: true },
    ]);
    const entries = readZipEntries(zip);
    expect(entries.map((e) => [e.name, e.method])).toEqual([
      ['Hawaiian Islands SEC.htm', 0],
      ['Hawaiian Islands SEC.tif', 8],
      ['Honolulu Inset SEC.tif', 0],
      ['Hawaiian Islands SEC.tfw', 8],
    ]);
    const pick = pickSectionalTiff(entries);
    expect(pick.name).toBe('Hawaiian Islands SEC.tif');
    expect(extractZipEntry(zip, pick).equals(tif)).toBe(true);
    expect(extractZipEntry(zip, entries[0] as ZipEntry).toString()).toBe('<html></html>');
  });

  it('refuses a ZIP with no or two sectional TIFFs, and non-ZIP bytes', () => {
    const none = readZipEntries(makeZip([{ name: 'readme.txt', data: Buffer.from('x'), deflate: false }]));
    expect(() => pickSectionalTiff(none)).toThrow(/found 0/);
    const two = readZipEntries(
      makeZip([
        { name: 'A SEC.tif', data: Buffer.from('a'), deflate: false },
        { name: 'B SEC.tif', data: Buffer.from('b'), deflate: false },
      ]),
    );
    expect(() => pickSectionalTiff(two)).toThrow(/found 2/);
    expect(() => readZipEntries(Buffer.alloc(100))).toThrow(/end-of-central-directory/);
  });
});

describe('png helpers', () => {
  it('writes an indexed PNG with one transparent index that a standard decoder reads', () => {
    const size = 4;
    const indices = Uint8Array.from({ length: 16 }, (_, i) => (i < 8 ? 50 : 0));
    const png = encodePalettePng(indices, size, greyPalette(), 0);
    expect(isPng(png)).toBe(true);
    const back = PNG.sync.read(png);
    expect([back.width, back.height]).toEqual([4, 4]);
    expect([...back.data.subarray(0, 4)]).toEqual([50, 50, 50, 255]);
    expect(back.data[8 * 4 + 3]).toBe(0); // index 0: transparent
    expect(() => encodePalettePng(indices, 5, greyPalette(), 0)).toThrow(RangeError);
  });

  it('composites where two charts meet: the existing tile stays on top, the new one fills its gaps', () => {
    const size = 2;
    const top = encodePalettePng(Uint8Array.from([200, 0, 200, 0]), size, greyPalette(), 0); // left column chart, right column clear
    const under = encodePalettePng(Uint8Array.from([90, 90, 90, 0]), size, greyPalette(), 0);
    const merged = compositeUnder(top, under) as Buffer;
    const px = decodeToRgba(merged).data;
    expect([...px.subarray(0, 4)]).toEqual([200, 200, 200, 255]); // kept
    expect([...px.subarray(4, 8)]).toEqual([90, 90, 90, 255]); // filled from below
    expect(px[15]).toBe(0); // clear in both: still clear
    // Nothing to fill: the existing bytes come back unchanged.
    const full = encodePalettePng(Uint8Array.from([7, 7, 7, 7]), size, greyPalette(), 0);
    expect(Buffer.compare(compositeUnder(full, under) as Buffer, full)).toBe(0);
    // Not both PNG, or different sizes: nothing to composite.
    expect(compositeUnder(Buffer.from('jpeg?'), under)).toBeNull();
    expect(compositeUnder(top, encodePalettePng(new Uint8Array(9), 3, greyPalette(), 0))).toBeNull();
  });
});

describe('TileStore', () => {
  it('writes a clustered PMTiles archive the reference reader can read, with dedup, compositing and metadata', async () => {
    const store = new TileStore(join(dir, 'tiles.tmp'));
    const size = 2;
    const a = encodePalettePng(Uint8Array.from([10, 10, 10, 10]), size, greyPalette(), 0);
    const left = encodePalettePng(Uint8Array.from([20, 0, 20, 0]), size, greyPalette(), 0);
    const right = encodePalettePng(Uint8Array.from([0, 30, 0, 30]), size, greyPalette(), 0);
    store.put(5, 10, 12, a);
    store.put(5, 11, 12, a); // identical bytes: stored once
    store.put(4, 5, 6, a);
    store.put(5, 10, 13, left);
    store.put(5, 10, 13, right); // same z/x/y: composited
    expect(store.count).toBe(4);
    const out = join(dir, 'faa-sectional.pmtiles');
    const metadata = { layer: 'faa-sectional', generatorVersion: 1, cycle: '2026-10-29', effective: '2026-10-29', sources: ['Seattle'], built: '2026-12-02T00:00:00Z' };
    const stats = store.finish(out, { tileType: TileType.png, metadata });
    store.dispose();
    expect(stats).toMatchObject({ tiles: 4, uniqueTiles: 2, minZoom: 4, maxZoom: 5 }); // `a` three times + the merged tile

    const bytes = new Uint8Array(readFileSync(out));
    expect(stats.bytes).toBe(bytes.length);
    const reader = new PMTiles(new BytesSource(bytes));
    const header = await reader.getHeader();
    expect(header).toMatchObject({ minZoom: 4, maxZoom: 5, tileType: TileType.png, clustered: true, numAddressedTiles: 4 });
    // Bounds come from the z5 tiles: x 10–11, y 12–13.
    expect(header.minLon).toBeCloseTo((10 / 32) * 360 - 180, 6);
    expect(header.maxLon).toBeCloseTo((12 / 32) * 360 - 180, 6);
    expect(await reader.getMetadata()).toEqual(metadata);
    const t = await reader.getZxy(5, 11, 12);
    expect(Buffer.from(new Uint8Array(t?.data as ArrayBuffer)).equals(a)).toBe(true);
    const merged = await reader.getZxy(5, 10, 13);
    const px = decodeToRgba(new Uint8Array(merged?.data as ArrayBuffer)).data;
    expect([px[0], px[4]]).toEqual([20, 30]);
    expect(await reader.getZxy(5, 0, 0)).toBeUndefined();

    expect(readArchiveMetadata(out, 'faa-sectional')).toEqual(metadata);
    expect(readArchiveMetadata(out, 'ofm')).toBeNull();
    expect(isArchiveCurrent(out, 'faa-sectional', '2026-10-29', ['Seattle'])).toBe(true);
    expect(isArchiveCurrent(out, 'faa-sectional', '2026-12-24', ['Seattle'])).toBe(false);
    expect(isArchiveCurrent(out, 'faa-sectional', '2026-10-29', ['Seattle', 'Klamath_Falls'])).toBe(false);
    expect(isArchiveCurrent(join(dir, 'missing.pmtiles'), 'faa-sectional', '2026-10-29', ['Seattle'])).toBe(false);
  });

  it('"already current" compares the request, so a region with no tiles this cycle does not force a rebuild', () => {
    const store = new TileStore(join(dir, 'ofm.tmp'));
    store.put(4, 8, 5, encodePalettePng(new Uint8Array(4).fill(9), 2, greyPalette(), 0));
    const out = join(dir, 'ofm.pmtiles');
    // FA was asked for but publishes no tiles: it is requested, not a source.
    const metadata = { layer: 'ofm', generatorVersion: 1, cycle: '2612', effective: '2026-11-26', sources: ['EBBU'], requested: ['EBBU', 'FA'], built: '2026-12-02T00:00:00Z' };
    store.finish(out, { tileType: TileType.png, metadata });
    store.dispose();
    expect(readArchiveMetadata(out, 'ofm')?.requested).toEqual(['EBBU', 'FA']);
    expect(isArchiveCurrent(out, 'ofm', '2612', ['FA', 'EBBU'])).toBe(true);
    expect(isArchiveCurrent(out, 'ofm', '2612', ['EBBU', 'FA', 'EBBU'])).toBe(true);
    expect(isArchiveCurrent(out, 'ofm', '2612', ['EBBU'])).toBe(false);
    expect(isArchiveCurrent(out, 'ofm', '2613', ['EBBU', 'FA'])).toBe(false);
  });

  it('refuses to write an empty archive', () => {
    const store = new TileStore(join(dir, 'empty.tmp'));
    expect(() => store.finish(join(dir, 'x.pmtiles'), { tileType: TileType.png, metadata: {} })).toThrow(/no tiles/);
    store.dispose();
  });
});

describe('buildChartTiles', () => {
  it('warps the max zoom, builds parents down to the min zoom, and writes palette PNGs', () => {
    // SYNTHETIC chart: projected metres = degrees × 100 km over 0–2°E, 0–2°N; neat line 0.5–1.5°.
    const project: Projection = (lon, lat) => ({ x: lon * 100_000, y: lat * 100_000 });
    const raster: ChartRaster = { width: 200, height: 200, pixels: new Uint8Array(200 * 200).fill(60), originX: 0, originY: 200_000, resX: 1000, resY: -1000 };
    const corners = [
      { lat: 0.5, lon: 0.5 },
      { lat: 1.5, lon: 0.5 },
      { lat: 1.5, lon: 1.5 },
      { lat: 0.5, lon: 1.5 },
    ];
    const put: [number, number, number][] = [];
    const counts = buildChartTiles(
      raster,
      { rgb: greyPalette(), transparentIndex: 0 },
      project,
      corners,
      { minZoom: 5, maxZoom: 8, tileSize: 64, supersample: 2 },
      {
        put: (z, x, y, bytes) => {
          expect(isPng(bytes)).toBe(true);
          put.push([z, x, y]);
        },
      },
    );
    expect([...counts.keys()]).toEqual([8, 7, 6, 5]);
    for (const n of counts.values()) expect(n).toBeGreaterThan(0);
    // 1° at z8 is under a tile wide (1.40625°), so the chart touches at most 2×2 tiles there; one tile at z5.
    expect(counts.get(8)).toBeLessThanOrEqual(4);
    expect(counts.get(5)).toBe(1);
    expect(put).toContainEqual([5, 16, 15]);
  });
});

describe('lccFromGeoKeys', () => {
  // GeoKeys as an FAA sectional carries them (SYNTHETIC values in that shape: LCC 2SP, NAD83, metres).
  const keys = {
    GTModelTypeGeoKey: 1,
    GTRasterTypeGeoKey: 1,
    GeographicTypeGeoKey: 4269,
    ProjCoordTransGeoKey: 8,
    ProjLinearUnitsGeoKey: 9001,
    ProjStdParallel1GeoKey: 18.6667,
    ProjStdParallel2GeoKey: 21.3333,
    ProjFalseOriginLatGeoKey: 18,
    ProjFalseOriginLongGeoKey: -157,
    ProjFalseOriginEastingGeoKey: 0,
    ProjFalseOriginNorthingGeoKey: 0,
  };

  it('reads the projection parameters on GRS80', () => {
    expect(lccFromGeoKeys(keys)).toEqual({
      semiMajorM: 6378137,
      inverseFlattening: 298.257222101,
      stdParallel1Deg: 18.6667,
      stdParallel2Deg: 21.3333,
      originLatDeg: 18,
      centralMeridianDeg: -157,
      falseEastingM: 0,
      falseNorthingM: 0,
    });
  });

  it('refuses anything it would misplace', () => {
    expect(() => lccFromGeoKeys({ ...keys, ProjCoordTransGeoKey: 1 })).toThrow(/Lambert/);
    expect(() => lccFromGeoKeys({ ...keys, GTModelTypeGeoKey: 2 })).toThrow(/projected/);
    expect(() => lccFromGeoKeys({ ...keys, ProjLinearUnitsGeoKey: 9002 })).toThrow(/metres/);
    expect(() => lccFromGeoKeys({ ...keys, GeographicTypeGeoKey: 4267 })).toThrow(/ellipsoid/);
    const { ProjStdParallel2GeoKey: _drop, ...noParallel } = keys;
    expect(() => lccFromGeoKeys(noParallel)).toThrow(/ProjStdParallel2GeoKey/);
  });
});

describe('readMbtiles', () => {
  it('reads every tile with its TMS row flipped to XYZ, and the metadata', () => {
    const path = join(dir, 'region.mbtiles');
    const db = new Database(path);
    db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);');
    db.prepare('INSERT INTO metadata VALUES (?, ?)').run('format', 'PNG');
    db.prepare('INSERT INTO metadata VALUES (?, ?)').run('version', '2612');
    db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?)').run(10, 522, 683, Buffer.from([1, 2, 3]));
    db.close();
    const seen: [number, number, number, number[]][] = [];
    const info = readMbtiles(path, (z, x, y, data) => seen.push([z, x, y, [...data]]));
    expect(info).toEqual({ format: 'png', version: '2612' });
    expect(seen).toEqual([[10, 522, 340, [1, 2, 3]]]);
    expect(() => readMbtiles(join(dir, 'missing.mbtiles'), () => undefined)).toThrow();
  });
});

describe('script arguments', () => {
  it('reads --name value (a missing value is an error), and the output folder', () => {
    expect(argValue(['--refresh', '--charts', 'Seattle,Hawaiian_Islands'], '--charts')).toBe('Seattle,Hawaiian_Islands');
    expect(argValue(['--refresh'], '--charts')).toBeUndefined();
    expect(() => argValue(['--charts'], '--charts')).toThrow(/needs a value/);
    expect(() => argValue(['--charts', '--refresh'], '--charts')).toThrow(/needs a value/);
    expect(outDirOf(['--out', dir])).toBe(dir);
    expect(outDirOf([])).toMatch(/generated[\\/]charts$/);
  });
});
