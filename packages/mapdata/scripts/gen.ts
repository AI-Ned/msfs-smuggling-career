/**
 * Dev/build script: the offline map's bundled data.
 *
 *   pnpm --filter @smuggler/mapdata gen               # build what is missing (no network when current)
 *   pnpm --filter @smuggler/mapdata gen --refresh     # re-extract from the newest Protomaps v4 build
 *   pnpm --filter @smuggler/mapdata gen --build 20261202.pmtiles   # a specific build (kept ~1 week upstream)
 *   pnpm --filter @smuggler/mapdata gen --optional    # warn instead of failing (used by `pnpm dev`)
 *
 * Outputs (gitignored), in packages/mapdata/generated/:
 * - basemap.pmtiles: zooms 0..BASEMAP_MAX_ZOOM of the Protomaps daily planet
 *   build (OpenStreetMap, ODbL), extracted with HTTP range reads (src/extract.ts).
 * - basemap.json: the manifest (build, schema version, max zoom, size).
 * - glyphs/<font stack>/<range>.pbf + glyphs/OFL.txt: Noto Sans label glyphs
 *   (SIL OFL 1.1) from protomaps/basemaps-assets at a pinned commit.
 *
 * Every file is written to a temp name and renamed into place only when
 * complete, so an interrupted run never leaves a half-written file behind.
 * Runs on Node's built-in TypeScript type stripping (like packages/airportdb).
 */
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  BASEMAP_FILE,
  BASEMAP_GENERATOR_VERSION,
  BASEMAP_MANIFEST_FILE,
  BASEMAP_MAX_ZOOM,
  GLYPHS_DIR,
  isManifestCurrent,
  pickBuild,
  PROTOMAPS_BUILDS_BASE_URL,
  PROTOMAPS_BUILDS_INDEX_URL,
  PROTOMAPS_SCHEMA_MAJOR,
  type BasemapManifest,
  type ProtomapsBuild,
} from '../src/basemap.ts';
import { buildArchiveHead, collectEntriesBelow, extractMetadata, planPrefixExtract } from '../src/extract.ts';
import { allGlyphRangeNames, GLYPH_FONTSTACKS, GLYPHS_SOURCE_BASE_URL, GLYPHS_SOURCE_COMMIT } from '../src/glyphs.ts';
import { Compression, decodeDirectory, decodeHeader, ROOT_MAX_BYTES, tileCountThroughZoom, TileType } from '../src/pmtiles-format.ts';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const generatedDir = join(pkgDir, 'generated');
const basemapPath = join(generatedDir, BASEMAP_FILE);
const manifestPath = join(generatedDir, BASEMAP_MANIFEST_FILE);
const glyphsDir = join(generatedDir, GLYPHS_DIR);

/** Range-read chunk for the tile-data download. */
const CHUNK_BYTES = 8 * 1024 * 1024;
const GLYPH_CONCURRENCY = 8;

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

async function fileSize(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

async function readManifest(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

async function fetchRange(url: string, offset: number, length: number, etag: string | null): Promise<{ bytes: Uint8Array; etag: string | null }> {
  const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
  if (res.status !== 206) throw new Error(`${url}: expected HTTP 206 for a range read, got ${res.status}`);
  const got = res.headers.get('etag');
  if (etag !== null && got !== null && got !== etag) throw new Error(`${url}: the file changed during the download (ETag)`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length !== length) throw new Error(`${url}: short range read (${bytes.length} of ${length} bytes)`);
  return { bytes, etag: got };
}

async function latestBuild(wanted: string | undefined): Promise<ProtomapsBuild> {
  const res = await fetch(PROTOMAPS_BUILDS_INDEX_URL);
  if (!res.ok) throw new Error(`${PROTOMAPS_BUILDS_INDEX_URL}: HTTP ${res.status}`);
  const builds = (await res.json()) as ProtomapsBuild[];
  const build = pickBuild(builds, PROTOMAPS_SCHEMA_MAJOR, wanted);
  if (!build) {
    throw new Error(
      wanted
        ? `Protomaps build ${wanted} (schema v${PROTOMAPS_SCHEMA_MAJOR}) is not in the builds index (daily builds are kept about a week)`
        : `no Protomaps schema v${PROTOMAPS_SCHEMA_MAJOR} build in the builds index`,
    );
  }
  return build;
}

async function extractBasemap(build: ProtomapsBuild): Promise<void> {
  const url = `${PROTOMAPS_BUILDS_BASE_URL}${build.key}`;
  console.log(`mapdata: extracting zooms 0-${BASEMAP_MAX_ZOOM} from ${url} (schema ${build.version ?? '?'})`);
  const first = await fetchRange(url, 0, ROOT_MAX_BYTES, null);
  const etag = first.etag;
  const source = decodeHeader(first.bytes);
  if (!source.clustered) throw new Error('mapdata: the source archive is not clustered; a prefix extract would not work');
  if (source.internalCompression !== Compression.gzip) throw new Error('mapdata: only gzip directories are supported');
  if (source.tileType !== TileType.mvt) throw new Error('mapdata: the source is not a vector (MVT) archive');
  if (source.maxZoom < BASEMAP_MAX_ZOOM) throw new Error(`mapdata: the source only goes to zoom ${source.maxZoom}`);

  const root = decodeDirectory(
    gunzipSync(first.bytes.subarray(source.rootDirectoryOffset, source.rootDirectoryOffset + source.rootDirectoryLength)),
  );
  const entries = await collectEntriesBelow(root, tileCountThroughZoom(BASEMAP_MAX_ZOOM), async (offset, length) => {
    const leaf = await fetchRange(url, source.leafDirectoryOffset + offset, length, etag);
    return decodeDirectory(gunzipSync(leaf.bytes));
  });
  const plan = planPrefixExtract(entries, BASEMAP_MAX_ZOOM);
  let cumulative = 0;
  for (const z of plan.perZoom) {
    cumulative += z.uniqueBytes;
    console.log(`  z${z.zoom}: ${z.addressedTiles} tiles, ${mb(z.uniqueBytes)} (cumulative ${mb(cumulative)})`);
  }

  const metaBytes = await fetchRange(url, source.jsonMetadataOffset, source.jsonMetadataLength, etag);
  const metadataJson = extractMetadata(new TextDecoder().decode(gunzipSync(metaBytes.bytes)), BASEMAP_MAX_ZOOM, {
    source: url,
    note: `zooms 0-${BASEMAP_MAX_ZOOM} extracted by packages/mapdata/scripts/gen.ts`,
  });
  const head = buildArchiveHead(source, plan, new TextEncoder().encode(metadataJson), (raw) => gzipSync(raw));

  const tmp = `${basemapPath}.tmp`;
  await rm(tmp, { force: true });
  try {
    const out = createWriteStream(tmp);
    const write = (chunk: Uint8Array): Promise<void> =>
      new Promise((resolve, reject) => {
        out.write(chunk, (err) => (err ? reject(err) : resolve()));
      });
    await write(head.bytes);
    for (let at = 0; at < plan.dataLength; at += CHUNK_BYTES) {
      const length = Math.min(CHUNK_BYTES, plan.dataLength - at);
      const chunk = await fetchRange(url, source.tileDataOffset + at, length, etag);
      await write(chunk.bytes);
      process.stdout.write(`\r  downloaded ${mb(at + length)} of ${mb(plan.dataLength)}`);
    }
    process.stdout.write('\n');
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    await verifyArchive(tmp);
    await rename(tmp, basemapPath);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }

  const bytes = (await stat(basemapPath)).size;
  const manifest: BasemapManifest = {
    generatorVersion: BASEMAP_GENERATOR_VERSION,
    build: build.key,
    schemaVersion: build.version ?? 'unknown',
    maxZoom: BASEMAP_MAX_ZOOM,
    bytes,
    generatedOn: new Date().toISOString().slice(0, 10),
    glyphsCommit: GLYPHS_SOURCE_COMMIT,
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`mapdata: ${mb(bytes)} → ${basemapPath}`);
}

/** Re-reads the written file: header, root directory and the z0 tile must decode. */
async function verifyArchive(path: string): Promise<void> {
  const fh = await open(path, 'r');
  try {
    const headBuf = new Uint8Array(ROOT_MAX_BYTES);
    await fh.read(headBuf, 0, ROOT_MAX_BYTES, 0);
    const h = decodeHeader(headBuf);
    const root = decodeDirectory(gunzipSync(headBuf.subarray(h.rootDirectoryOffset, h.rootDirectoryOffset + h.rootDirectoryLength)));
    let z0 = root[0];
    if (z0 && z0.runLength === 0) {
      const leaf = new Uint8Array(z0.length);
      await fh.read(leaf, 0, z0.length, h.leafDirectoryOffset + z0.offset);
      z0 = decodeDirectory(gunzipSync(leaf))[0];
    }
    if (!z0 || z0.tileId !== 0) throw new Error('mapdata: verify failed, no z0 tile');
    const tile = new Uint8Array(z0.length);
    await fh.read(tile, 0, z0.length, h.tileDataOffset + z0.offset);
    if (h.tileCompression === Compression.gzip) gunzipSync(tile);
    const size = (await fh.stat()).size;
    if (size !== h.tileDataOffset + h.tileDataLength) throw new Error(`mapdata: verify failed, file is ${size} bytes, header says ${h.tileDataOffset + h.tileDataLength}`);
  } finally {
    await fh.close();
  }
}

async function downloadGlyphs(): Promise<void> {
  const jobs: { url: string; path: string }[] = [];
  for (const stack of GLYPH_FONTSTACKS) {
    for (const range of allGlyphRangeNames()) {
      const path = join(glyphsDir, stack, `${range}.pbf`);
      if (!existsSync(path)) jobs.push({ url: `${GLYPHS_SOURCE_BASE_URL}${encodeURIComponent(stack)}/${range}.pbf`, path });
    }
  }
  const licence = join(glyphsDir, 'OFL.txt');
  if (!existsSync(licence)) jobs.push({ url: `${GLYPHS_SOURCE_BASE_URL}OFL.txt`, path: licence });
  if (jobs.length === 0) {
    console.log(`mapdata: glyphs are complete in ${glyphsDir}`);
    return;
  }
  console.log(`mapdata: downloading ${jobs.length} glyph files (protomaps/basemaps-assets@${GLYPHS_SOURCE_COMMIT.slice(0, 7)}, SIL OFL 1.1)`);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const job = jobs[next];
      next += 1;
      if (!job) return;
      const res = await fetch(job.url);
      if (!res.ok) throw new Error(`${job.url}: HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      await mkdir(dirname(job.path), { recursive: true });
      await writeFile(`${job.path}.tmp`, bytes);
      await rename(`${job.path}.tmp`, job.path);
    }
  };
  await Promise.all(Array.from({ length: GLYPH_CONCURRENCY }, () => worker()));
  console.log(`mapdata: glyphs → ${glyphsDir}`);
}

async function main(): Promise<void> {
  const refresh = process.argv.includes('--refresh');
  const wanted = argValue('--build');
  await mkdir(generatedDir, { recursive: true });

  const manifest = await readManifest();
  const size = await fileSize(basemapPath);
  if (!refresh && wanted === undefined && isManifestCurrent(manifest, null, size)) {
    console.log(`mapdata: ${basemapPath} is up to date (${mb(size ?? 0)}); not rebuilt`);
  } else {
    const build = await latestBuild(wanted);
    if (isManifestCurrent(manifest, build.key, size)) console.log(`mapdata: ${basemapPath} already holds ${build.key}; not rebuilt`);
    else await extractBasemap(build);
  }
  await downloadGlyphs();
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  if (process.argv.includes('--optional')) {
    console.warn(`mapdata: ${message}\n  The map falls back to the bundled Natural Earth outline until "pnpm --filter @smuggler/mapdata gen" succeeds.`);
    return;
  }
  console.error(message);
  process.exitCode = 1;
});
