/**
 * Dev/build script: NOAA ETOPO 2022 → the app's terrain file (M3 item 3c).
 *
 *   pnpm --filter @smuggler/terrain gen              # use the cached GeoTIFF, download it when missing
 *   pnpm --filter @smuggler/terrain gen --refresh    # download a fresh copy first
 *   pnpm --filter @smuggler/terrain gen --optional   # (desktop dev and build) warn instead of failing when it can't be built
 *
 * The desktop `dist` script runs it without --optional, so an installer is
 * never built without the terrain file.
 *
 * Output (gitignored): packages/terrain/generated/terrain.pmtiles, Terrarium
 * PNG tiles z0–6 in one PMTiles v3 archive (src/dem-format.ts). Rebuilt only
 * when it is missing or stale (another source file, generator version or
 * setting; isDemCurrent). Written to a temp file, then renamed. Runs on Node's
 * built-in TypeScript type stripping, like the airportdb generator.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDemArchive } from '../src/build/archive.ts';
import {
  DEM_ATTRIBUTION,
  DEM_FLOOR_M,
  DEM_GENERATOR_VERSION,
  DEM_MAX_ZOOM,
  DEM_TILE_SIZE,
  ETOPO_FILE,
  ETOPO_URL,
  isDemCurrent,
  parseDemMetadata,
  type DemMetadata,
} from '../src/dem-format.ts';
import { PmtilesFileReader } from '../src/pmtiles.ts';
import { ensureEtopo } from './etopo-cache.ts';
import { readEtopoGrid } from './read-etopo.ts';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = join(pkgDir, '.cache');
const outPath = join(pkgDir, 'generated', 'terrain.pmtiles');

function existingMeta(): DemMetadata | null {
  if (!existsSync(outPath)) return null;
  try {
    const r = PmtilesFileReader.open(outPath);
    try {
      return parseDemMetadata(r.metadata());
    } finally {
      r.close();
    }
  } catch {
    return null;
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function mb(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

async function main(): Promise<void> {
  const refresh = process.argv.includes('--refresh');
  const source = await ensureEtopo(cacheDir, refresh);
  if (isDemCurrent(existingMeta(), source)) {
    console.log(`terrain: ${outPath} is up to date (same source, generator and settings); not rebuilt`);
    return;
  }
  const started = Date.now();
  console.log(`terrain: reading ${source.path}`);
  let lastPct = -1;
  const { grid, nodataCells } = await readEtopoGrid(source.path, (done, all) => {
    const pct = Math.floor((done / all) * 10) * 10;
    if (pct !== lastPct) console.log(`terrain: read ${pct}%`);
    lastPct = pct;
  });
  if (nodataCells > 0) console.warn(`terrain: ${nodataCells} source cells have no data (they take the floor value)`);
  const metadata: DemMetadata = {
    name: 'smuggler-terrain',
    description: 'ETOPO 2022 60 arc-second surface elevation, max-pooled to Web Mercator Terrarium tiles',
    attribution: DEM_ATTRIBUTION,
    encoding: 'terrarium',
    tileSize: DEM_TILE_SIZE,
    minzoom: 0,
    maxzoom: DEM_MAX_ZOOM,
    pooling: 'max',
    floorM: DEM_FLOOR_M,
    verticalDatum: 'EGM2008 (metres)',
    generator: 'packages/terrain/scripts/gen.ts',
    generatorVersion: DEM_GENERATOR_VERSION,
    source: {
      file: ETOPO_FILE,
      url: ETOPO_URL,
      bytes: source.bytes,
      mtimeMs: source.mtimeMs,
      sha256: await sha256Of(source.path),
      downloadedOn: source.downloadedOn,
    },
  };
  lastPct = -1;
  const { archive, stats } = buildDemArchive(grid, { maxZoom: DEM_MAX_ZOOM, tileSize: DEM_TILE_SIZE, floorM: DEM_FLOOR_M }, metadata, (done, all) => {
    const pct = Math.floor((done / all) * 10) * 10;
    if (pct !== lastPct) console.log(`terrain: tiles ${pct}%`);
    lastPct = pct;
  });
  await mkdir(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp`;
  try {
    await writeFile(tmp, archive);
    await rename(tmp, outPath);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  console.log(
    `terrain: ${stats.tiles} tiles (${stats.uniqueTiles} unique), ${mb(stats.bytes)}, highest pixel ${stats.maxM} m, ` +
      `${((Date.now() - started) / 1000).toFixed(0)} s → ${outPath}`,
  );
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  if (process.argv.includes('--optional')) {
    console.warn(`terrain: ${message}\nterrain: continuing without terrain.pmtiles (the app falls back to airport elevations).`);
    return;
  }
  console.error(message);
  process.exitCode = 1;
});
