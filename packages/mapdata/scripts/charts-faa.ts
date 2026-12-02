/**
 * User-run script: FAA VFR sectional charts → a local raster PMTiles file for
 * the Map tab's optional FAA SECTIONAL layer (M4 Map phase 2). Never run by
 * the build, `pnpm dev` or CI; the output is gitignored and never bundled.
 *
 *   pnpm --filter @smuggler/mapdata charts:faa -- --charts Seattle,Los_Angeles
 *   pnpm --filter @smuggler/mapdata charts:faa -- --charts all          # every sectional (several GB of downloads)
 *   options: --edition 2026-10-29   a specific edition (default: the one in effect today; falls back one edition when not published)
 *            --out <folder>         where to write faa-sectional.pmtiles (default packages/mapdata/generated/charts;
 *                                   the installed app reads %APPDATA%/<app>/charts)
 *            --max-zoom 12          [D] default 11 (FAA_TILING)
 *            --refresh              rebuild even when the archive is current
 *
 * Steps per chart: download the edition's GeoTIFF ZIP from aeronav.faa.gov
 * (cached in .cache/charts/faa/<edition>/), read the colour-mapped GeoTIFF,
 * reproject it to Web Mercator clipped to the neat line (IAC 2 Table 1.3
 * corners; cuts the collar), and tile it. FAA charts are US Government works
 * (public domain); the layer is labelled "not for navigation".
 */
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CHART_FILES,
  CHARTS_GENERATOR_VERSION,
  FAA_TILING,
  faaEditionOn,
  faaSectionalZipUrl,
  previousFaaEdition,
  resolveFaaCharts,
  utcDate,
  type ChartArchiveMetadata,
} from '../src/charts.ts';
import { reserveTransparentIndex } from '../src/chart-warp.ts';
import { lambertConformalConic } from '../src/lcc.ts';
import { TileType } from '../src/pmtiles-format.ts';
import { argValue, cacheDir, downloadCached, isArchiveCurrent, mb, outDirOf, urlExists } from './charts/common.ts';
import { buildChartTiles } from './charts/faa-build.ts';
import { readSectionalGeoTiff } from './charts/faa-geotiff.ts';
import { TileStore } from './charts/tile-store.ts';
import { extractZipEntry, pickSectionalTiff, readZipEntries } from './charts/zip.ts';

async function main(argv: readonly string[]): Promise<void> {
  const chartsArg = argValue(argv, '--charts');
  if (!chartsArg) {
    console.log('Usage: pnpm --filter @smuggler/mapdata charts:faa -- --charts <Name,Name,...|all|list> [--edition YYYY-MM-DD] [--out <folder>] [--max-zoom N] [--refresh]');
    console.log('Example: --charts Seattle,Los_Angeles. Run with --charts list to see every sectional.');
    process.exitCode = 1;
    return;
  }
  if (chartsArg.trim().toLowerCase() === 'list') {
    const { FAA_SECTIONALS } = await import('../src/charts.ts');
    console.log(FAA_SECTIONALS.map((c) => c.stem).join('\n'));
    return;
  }
  const charts = resolveFaaCharts(chartsArg);
  const maxZoomArg = argValue(argv, '--max-zoom');
  const maxZoom = maxZoomArg === undefined ? FAA_TILING.maxZoom : Number(maxZoomArg);
  if (!Number.isInteger(maxZoom) || maxZoom < FAA_TILING.minZoom || maxZoom > 13) throw new Error(`--max-zoom must be ${FAA_TILING.minZoom}..13`);
  const outDir = outDirOf(argv);
  const outPath = join(outDir, CHART_FILES['faa-sectional']);

  let edition = argValue(argv, '--edition') ?? faaEditionOn(utcDate(new Date()));
  const first = charts[0] as (typeof charts)[number];
  if (!(await urlExists(faaSectionalZipUrl(edition, first.stem)))) {
    const prev = previousFaaEdition(edition);
    console.log(`charts:faa: edition ${edition} is not on aeronav.faa.gov; trying ${prev}`);
    if (!(await urlExists(faaSectionalZipUrl(prev, first.stem)))) throw new Error(`no FAA sectional edition ${edition} or ${prev} found`);
    edition = prev;
  }
  const stems = charts.map((c) => c.stem);
  if (!argv.includes('--refresh') && isArchiveCurrent(outPath, 'faa-sectional', edition, stems)) {
    console.log(`charts:faa: ${outPath} is up to date (edition ${edition}: ${stems.join(', ')}); not rebuilt`);
    return;
  }

  await mkdir(outDir, { recursive: true });
  const store = new TileStore(`${outPath}.tiles.tmp`);
  try {
    for (const [i, chart] of charts.entries()) {
      const zipPath = join(cacheDir, 'faa', edition, `${chart.stem}.zip`);
      const how = await downloadCached(faaSectionalZipUrl(edition, chart.stem), zipPath);
      console.log(`charts:faa: [${i + 1}/${charts.length}] ${chart.name}: ${how === 'cached' ? 'cached' : 'downloaded'} ${zipPath}`);
      const zip = await readFile(zipPath);
      const tif = extractZipEntry(zip, pickSectionalTiff(readZipEntries(zip)));
      const image = await readSectionalGeoTiff(tif);
      const palette = reserveTransparentIndex(image.raster.pixels, image.rgb);
      const project = lambertConformalConic(image.lcc);
      const started = Date.now();
      const counts = buildChartTiles(
        image.raster,
        palette,
        project,
        chart.corners,
        { minZoom: FAA_TILING.minZoom, maxZoom, tileSize: FAA_TILING.tileSize, supersample: FAA_TILING.supersample },
        store,
        (done, total) => process.stdout.write(`\r  z${maxZoom}: ${done}/${total} candidate tiles`),
      );
      const total = [...counts.values()].reduce((a, b) => a + b, 0);
      console.log(`\r  ${chart.name}: ${total} tiles (z${FAA_TILING.minZoom}–${maxZoom}) in ${((Date.now() - started) / 1000).toFixed(0)} s`);
    }
    const metadata: ChartArchiveMetadata = {
      layer: 'faa-sectional',
      generatorVersion: CHARTS_GENERATOR_VERSION,
      cycle: edition,
      effective: edition,
      sources: stems,
      built: new Date().toISOString(),
    };
    const stats = store.finish(outPath, { tileType: TileType.png, metadata: { ...metadata, attribution: 'FAA VFR Sectional Charts (US Government work)' } });
    console.log(`charts:faa: wrote ${outPath}: ${stats.tiles} tiles (${stats.uniqueTiles} unique), ${mb(stats.bytes)}, z${stats.minZoom}–${stats.maxZoom}, edition ${edition}`);
  } finally {
    store.dispose();
  }
}

main(process.argv.slice(2)).catch(async (err: unknown) => {
  console.error(`charts:faa failed: ${err instanceof Error ? err.message : String(err)}`);
  await rm(join(outDirOf(process.argv.slice(2)), `${CHART_FILES['faa-sectional']}.tmp`), { force: true }).catch(() => {});
  process.exitCode = 1;
});
