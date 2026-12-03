/**
 * Dev/build script: the Map tab's openAIP airspace overlay (M4 item 4).
 *
 *   pnpm --filter @smuggler/mapdata gen:airspace              # build when missing or older than one AIRAC cycle
 *   pnpm --filter @smuggler/mapdata gen:airspace --refresh    # rebuild from fresh exports now
 *   pnpm --filter @smuggler/mapdata gen:airspace --optional   # warn instead of failing (used by `pnpm dev`)
 *
 * Source: openAIP's documented bulk export (https://www.openaip.net/docs,
 * "Data Exports"), the per-country `<cc>_asp.json` files in the public bucket
 * https://storage.openaip.net/openaip-system-exports/. They are downloaded
 * anonymously: no account, no API key, nothing secret is read or sent.
 * Downloads are cached in .cache/airspace/ (gitignored) with their ETags; a
 * refresh lists the bucket (a few requests) and downloads only the files that
 * changed.
 *
 * Output (gitignored): generated/airspace.pmtiles, Mapbox Vector Tiles
 * (gzip) for zooms AIRSPACE_TILING.minZoom..maxZoom, one layer "airspace",
 * built with geojson-vt and vt-pbf. Written to a temp name and renamed into
 * place when complete. Runs on Node's built-in TypeScript type stripping.
 *
 * Licence: CC BY-NC 4.0 (openAIP). See THIRD_PARTY_NOTICES.md.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import {
  AIRSPACE_FILE,
  AIRSPACE_GENERATOR_VERSION,
  AIRSPACE_TILING,
  exportFileUrl,
  exportListingUrl,
  isAirspaceArchiveCurrent,
  isAirspaceExportKey,
  parseAirspaceMetadata,
  parseExportListing,
  toAirspaceFeature,
  type AirspaceArchiveMetadata,
  type AirspaceFeature,
  type ExportObject,
} from '../src/airspace.ts';
import { decodeHeader, HEADER_BYTES } from '../src/pmtiles-format.ts';
import { fetchWithTimeout } from './airspace/fetch.ts';
import { buildAirspaceTiles } from './airspace/tiles.ts';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const generatedDir = join(pkgDir, 'generated');
const outPath = join(generatedDir, AIRSPACE_FILE);
const cacheDir = join(pkgDir, '.cache', 'airspace');
const etagsPath = join(cacheDir, 'etags.json');

/** [D] Parallel downloads from the export bucket (modest: a static file host, ~130 files). */
const DOWNLOAD_CONCURRENCY = 4;
/** [D] Most listing pages read (the bucket has ~5,200 objects, 1,000 per page). */
const MAX_LISTING_PAGES = 20;
/** A neutral client name (no personal details; see the project's privacy rule). */
const USER_AGENT = 'smuggler-map-tools/1';

const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;
const today = (): string => new Date().toISOString().slice(0, 10);

/** [D] Time allowed for one request, body included (a listing page or a small export file). */
const FETCH_TIMEOUT_MS = 60_000;
/** [D] Extra time per MB of an export file (the largest, the US file, is ~30 MB → 6 min in all). */
const FETCH_TIMEOUT_PER_MB_MS = 10_000;

let requests = 0;

function getText(url: string): Promise<string> {
  requests += 1;
  return fetchWithTimeout(url, FETCH_TIMEOUT_MS, (res) => res.text(), { 'User-Agent': USER_AGENT });
}

function getBytes(url: string, sizeBytes: number): Promise<Uint8Array> {
  requests += 1;
  const timeoutMs = FETCH_TIMEOUT_MS + Math.ceil(sizeBytes / 1e6) * FETCH_TIMEOUT_PER_MB_MS;
  return fetchWithTimeout(url, timeoutMs, async (res) => new Uint8Array(await res.arrayBuffer()), { 'User-Agent': USER_AGENT });
}

/** The metadata of the existing archive, or null when there is none (or it is not ours). */
async function readExistingMetadata(): Promise<AirspaceArchiveMetadata | null> {
  try {
    const buf = await readFile(outPath);
    const h = decodeHeader(new Uint8Array(buf.subarray(0, HEADER_BYTES)));
    const meta = buf.subarray(h.jsonMetadataOffset, h.jsonMetadataOffset + h.jsonMetadataLength);
    return parseAirspaceMetadata(JSON.parse(gunzipSync(meta).toString('utf8')) as unknown);
  } catch {
    return null;
  }
}

async function listExports(): Promise<ExportObject[]> {
  const out: ExportObject[] = [];
  let token: string | null = null;
  for (let page = 0; page < MAX_LISTING_PAGES; page++) {
    const { objects, next } = parseExportListing(await getText(exportListingUrl(token)));
    out.push(...objects.filter((o) => isAirspaceExportKey(o.key)));
    if (next === null) return out.sort((a, b) => a.key.localeCompare(b.key));
    token = next;
  }
  throw new Error(`openAIP export listing: more than ${MAX_LISTING_PAGES} pages`);
}

async function readEtags(): Promise<Record<string, string>> {
  try {
    const parsed = JSON.parse(await readFile(etagsPath, 'utf8')) as unknown;
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Downloads every export whose cached copy is missing or has another ETag. */
async function syncCache(objects: readonly ExportObject[]): Promise<number> {
  await mkdir(cacheDir, { recursive: true });
  const etags = await readEtags();
  const todo = objects.filter((o) => etags[o.key] !== o.etag || !existsSync(join(cacheDir, o.key)));
  let next = 0;
  let done = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const o = todo[next];
      next += 1;
      if (!o) return;
      const bytes = await getBytes(exportFileUrl(o.key), o.size);
      const dest = join(cacheDir, o.key);
      await writeFile(`${dest}.part`, bytes);
      await rename(`${dest}.part`, dest);
      etags[o.key] = o.etag;
      done += 1;
      process.stdout.write(`\r  downloaded ${done} of ${todo.length} files`);
    }
  };
  try {
    await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, () => worker()));
  } finally {
    if (done > 0) process.stdout.write('\n');
    await writeFile(etagsPath, `${JSON.stringify(etags, null, 2)}\n`, 'utf8');
  }
  return todo.length;
}

/** Reads the cached exports into tile features. */
async function readFeatures(objects: readonly ExportObject[]): Promise<{ features: AirspaceFeature[]; skipped: number; dataDate: string }> {
  const features: AirspaceFeature[] = [];
  let skipped = 0;
  for (const o of objects) {
    const records = JSON.parse(await readFile(join(cacheDir, o.key), 'utf8')) as unknown;
    if (!Array.isArray(records)) throw new Error(`${o.key}: not a JSON array of airspaces`);
    for (const r of records as unknown[]) {
      const f = toAirspaceFeature(r);
      if (f) features.push(f);
      else skipped += 1;
    }
  }
  // The data's date: the newest export file used (all are regenerated daily upstream).
  const dataDate = objects.reduce((d, o) => (o.modified > d ? o.modified : d), objects[0]?.modified ?? today());
  return { features, skipped, dataDate };
}

async function main(): Promise<void> {
  const refresh = process.argv.includes('--refresh');
  const existing = await readExistingMetadata();
  if (!refresh && isAirspaceArchiveCurrent(existing, today())) {
    console.log(`airspace: ${outPath} is current (openAIP data of ${existing?.dataDate ?? '?'}); not rebuilt`);
    return;
  }
  console.log('airspace: listing the openAIP airspace exports (anonymous; no API key)');
  const objects = await listExports();
  if (objects.length === 0) throw new Error('openAIP export listing: no <cc>_asp.json files');
  const downloaded = await syncCache(objects);
  console.log(`airspace: ${objects.length} country files (${mb(objects.reduce((s, o) => s + o.size, 0))}), ${downloaded} downloaded, ${requests} requests`);
  const { features, skipped, dataDate } = await readFeatures(objects);
  console.log(`airspace: ${features.length} airspaces drawn, ${skipped} left out (other types or malformed)`);
  await mkdir(generatedDir, { recursive: true });
  const metadata: AirspaceArchiveMetadata = {
    layer: 'openaip-airspace',
    generatorVersion: AIRSPACE_GENERATOR_VERSION,
    dataDate,
    built: today(),
    sources: objects.length,
    features: features.length,
    vectorLayer: 'airspace',
  };
  // buildAirspaceTiles checks the size budget before it replaces outPath, so an
  // over-budget build throws and keeps any working archive.
  const stats = buildAirspaceTiles(features, outPath, metadata, {
    progress: (done, total) => {
      if (done % 50 === 0 || done === total) process.stdout.write(`\r  tiled ${done} of ${total} areas`);
      if (done === total) process.stdout.write('\n');
    },
  });
  const perZoom = Object.entries(stats.perZoom).map(([z, n]) => `z${z} ${n}`);
  console.log(`airspace: ${stats.tiles} tiles (${perZoom.join(', ')}), ${mb(stats.bytes)} of a ${mb(AIRSPACE_TILING.budgetBytes)} budget → ${outPath}`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  if (process.argv.includes('--optional')) {
    console.warn(`airspace: ${message}\nairspace: continuing without airspace.pmtiles (the Map tab has no AIRSPACE layer).`);
    return;
  }
  console.error(message);
  process.exitCode = 1;
});
