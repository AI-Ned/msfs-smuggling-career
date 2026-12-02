/**
 * User-run script: open flightmaps VFR charts → a local raster PMTiles file
 * for the Map tab's optional OFM VFR layer (M4 Map phase 2). Never run by the
 * build, `pnpm dev` or CI; the output is gitignored and never bundled.
 *
 *   pnpm --filter @smuggler/mapdata charts:ofm -- --regions ED,LOVV,LSAS
 *   pnpm --filter @smuggler/mapdata charts:ofm -- --regions all
 *   pnpm --filter @smuggler/mapdata charts:ofm -- --regions list
 *   options: --airac 2612      a specific cycle (default: the one in effect today; falls back one cycle when not published)
 *            --out <folder>    where to write ofm.pmtiles (default packages/mapdata/generated/charts;
 *                              the installed app reads %APPDATA%/<app>/charts)
 *            --refresh         rebuild even when the archive is current
 *
 * For each region it reads the region's publication list for the cycle (the
 * XML its openflightmaps.org download page uses), downloads the 256 px
 * MBTiles chart tiles (no account or key; cached in .cache/charts/ofm/<cycle>/)
 * and merges them into one archive. Where regions overlap, the region named
 * first stays on top.
 *
 * Licence: OFMA General Users' License. Attribution must read "Contains
 * information from the open flightmaps database, see www.openflightmaps.org";
 * users must report errors to the OFMA (see THIRD_PARTY_NOTICES.md).
 */
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  airacFromIdent,
  airacOn,
  CHART_FILES,
  CHARTS_GENERATOR_VERSION,
  OFM_REGIONS,
  ofmMbtilesUrlFrom,
  ofmPublicationUrl,
  previousAirac,
  resolveOfmRegions,
  utcDate,
  type AiracCycle,
  type ChartArchiveMetadata,
} from '../src/charts.ts';
import { TileType } from '../src/pmtiles-format.ts';
import { argValue, cacheDir, downloadCached, fetchTextOr404, isArchiveCurrent, mb, outDirOf } from './charts/common.ts';
import { readMbtiles } from './charts/mbtiles.ts';
import { TileStore } from './charts/tile-store.ts';

const TILE_TYPES: Record<string, number> = { png: TileType.png, jpg: TileType.jpeg, jpeg: TileType.jpeg, webp: TileType.webp };

async function main(argv: readonly string[]): Promise<void> {
  const regionsArg = argValue(argv, '--regions');
  if (!regionsArg) {
    console.log('Usage: pnpm --filter @smuggler/mapdata charts:ofm -- --regions <CODE,CODE,...|all|list> [--airac YYNN] [--out <folder>] [--refresh]');
    process.exitCode = 1;
    return;
  }
  if (regionsArg.trim().toLowerCase() === 'list') {
    console.log(OFM_REGIONS.map((r) => `${r.code}\t${r.name}`).join('\n'));
    return;
  }
  const regions = resolveOfmRegions(regionsArg);
  const airacArg = argValue(argv, '--airac');
  let cycle: AiracCycle = airacOn(utcDate(new Date()));
  if (airacArg !== undefined) {
    const given = airacFromIdent(airacArg);
    if (!given) throw new Error('--airac must be a real cycle, e.g. 2612');
    cycle = given;
  }
  const first = regions[0] as (typeof regions)[number];
  if ((await fetchTextOr404(ofmPublicationUrl(first.code, cycle.ident))) === null && airacArg === undefined) {
    const prev = previousAirac(cycle);
    console.log(`charts:ofm: AIRAC ${cycle.ident} is not published yet; using ${prev.ident}`);
    cycle = prev;
  }
  const outDir = outDirOf(argv);
  const outPath = join(outDir, CHART_FILES.ofm);
  const codes = regions.map((r) => r.code);
  if (!argv.includes('--refresh') && isArchiveCurrent(outPath, 'ofm', cycle.ident, codes)) {
    console.log(`charts:ofm: ${outPath} is up to date (AIRAC ${cycle.ident}: ${codes.join(', ')}); not rebuilt`);
    return;
  }

  await mkdir(outDir, { recursive: true });
  const store = new TileStore(`${outPath}.tiles.tmp`);
  const included: string[] = [];
  let tileType: number | null = null;
  try {
    for (const region of regions) {
      const xml = await fetchTextOr404(ofmPublicationUrl(region.code, cycle.ident));
      const url = xml === null ? null : ofmMbtilesUrlFrom(xml);
      if (url === null) {
        console.log(`charts:ofm: ${region.code} (${region.name}) publishes no chart tiles for AIRAC ${cycle.ident}; skipped`);
        continue;
      }
      const file = join(cacheDir, 'ofm', cycle.ident, `${region.code}.mbtiles`);
      const how = await downloadCached(url, file);
      let n = 0;
      const info = readMbtiles(file, (z, x, y, data) => {
        store.put(z, x, y, data);
        n++;
      });
      const type = TILE_TYPES[info.format ?? 'png'];
      if (type === undefined) throw new Error(`${region.code}: unsupported tile format ${info.format}`);
      if (tileType !== null && type !== tileType) throw new Error(`${region.code}: tile format ${info.format} differs from the other regions`);
      tileType = type;
      included.push(region.code);
      console.log(`charts:ofm: ${region.code} (${region.name}): ${how} ${file}, ${n} tiles`);
    }
    if (included.length === 0) throw new Error(`none of ${codes.join(', ')} publishes chart tiles for AIRAC ${cycle.ident}`);
    const metadata: ChartArchiveMetadata = {
      layer: 'ofm',
      generatorVersion: CHARTS_GENERATOR_VERSION,
      cycle: cycle.ident,
      effective: cycle.effective,
      sources: included,
      // Regions without tiles this cycle are left out of `sources`; keep the request so a rerun sees the archive as current.
      requested: codes,
      built: new Date().toISOString(),
    };
    const stats = store.finish(outPath, {
      tileType: tileType ?? TileType.png,
      metadata: { ...metadata, attribution: 'Contains information from the open flightmaps database, see www.openflightmaps.org' },
    });
    console.log(`charts:ofm: wrote ${outPath}: ${stats.tiles} tiles (${stats.uniqueTiles} unique), ${mb(stats.bytes)}, z${stats.minZoom}–${stats.maxZoom}, AIRAC ${cycle.ident}`);
  } finally {
    store.dispose();
  }
}

main(process.argv.slice(2)).catch(async (err: unknown) => {
  console.error(`charts:ofm failed: ${err instanceof Error ? err.message : String(err)}`);
  await rm(join(outDirOf(process.argv.slice(2)), `${CHART_FILES.ofm}.tmp`), { force: true }).catch(() => {});
  process.exitCode = 1;
});
