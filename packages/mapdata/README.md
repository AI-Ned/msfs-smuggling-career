# @smuggler/mapdata

The offline map's bundled data (M4 Map tab; BUILD_PLAN §0 "Decision (M4
basemap)"): a low-zoom planet extract of the Protomaps OpenStreetMap basemap
and the label glyphs. The airport and navaid points come from
`packages/airportdb`.

## Generating the data

`pnpm --filter @smuggler/mapdata gen`. Options:

- `--refresh`: re-extract from the newest Protomaps schema-v4 build.
- `--build 20261202.pmtiles`: use one specific build. Protomaps keeps daily
  builds for about a week, plus the latest build of each version.
- `--optional`: warn instead of failing. `pnpm dev` uses this, so an offline
  checkout still starts, with the Natural Earth fallback map.

The desktop `dist` script runs it without `--optional`. When
`generated/basemap.json` matches the file, the generator makes no network
requests. A first run downloads about 203 MB.

**New git worktrees:** don't download again. Copy the whole
`packages/mapdata/generated/` folder from the main checkout into the worktree
(`basemap.pmtiles`, `basemap.json` and `glyphs/`). `gen` then finds it current
and does nothing.

Outputs (all gitignored), in `generated/`:

| File | What |
|---|---|
| `basemap.pmtiles` | Zooms 0–`BASEMAP_MAX_ZOOM` (7, [D]) of the Protomaps daily planet build, ~191 MB |
| `basemap.json` | Manifest: build, schema version, max zoom, size, date, glyph commit |
| `glyphs/<font stack>/<range>.pbf`, `glyphs/OFL.txt` | Noto Sans Regular/Medium/Italic SDF glyphs, all 256 BMP ranges, ~12 MB (SIL OFL 1.1) |

electron-builder copies them to `resources/map/`. The main process
(`apps/desktop/src/main/map/map-data.ts`) serves them to the renderer over IPC.
The renderer never fetches a file or URL, so the CSP stays `connect-src 'self'`.

## How the extract works (`src/extract.ts`)

In a clustered PMTiles v3 archive, tiles are stored in tile-id order, and tile
ids count up zoom by zoom. So zooms 0..N are one byte prefix of the tile-data
section. The generator does this:

1. Reads the header and root directory, then only the leaf directories that
   cover ids below the first id of zoom N+1.
2. Clips a run of tiles that crosses the zoom boundary.
3. Downloads that data prefix in 8 MB HTTP range reads, byte for byte. Every
   kept offset stays valid.
4. Writes new directories (root plus leaves, with the header and root under
   16 KiB) and the source metadata. In the metadata, `maxzoom` is capped and the
   layers that only start above N (buildings) are dropped.

`src/pmtiles-format.ts` is our encoder and decoder for the v3 header and
directories (spec: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md).
The tests read a written extract back with the reference `pmtiles` npm reader.
Every file is written to a temp name and renamed into place when complete. The
extract is re-read (header, root, z0 tile, total size) before the rename.

## [D] max zoom and size

Measured on build 20261202 (schema 4.15.2). Cumulative unique tile bytes:

| Max zoom | Size |
|---|---|
| 5 | 15.1 MB |
| 6 | 45.2 MB |
| **7** | **191.1 MB** (chosen) |
| 8 | 565.3 MB |

Max zoom 7 is the highest that fits the ~300 MB [D] budget. MapLibre overzooms
z7 tiles above zoom 7. At z7 the tiles hold motorways and trunk/primary roads,
towns, rivers and lakes, landcover and built-up areas. Rail and minor roads only
appear in the source above z7. The style keeps a rail layer for them.

## Optional real-chart layers (M4 Map phase 2)

Real VFR charts as extra Map-tab layers. They are optional, off by default,
and never bundled: **you** run a script that downloads the charts and builds a
local file. The build, CI and the app never download them. Licences and
attributions: `THIRD_PARTY_NOTICES.md`, "Optional real-chart layers".

| Script | Output | Source |
|---|---|---|
| `pnpm --filter @smuggler/mapdata charts:faa -- --charts <names>` | `generated/charts/faa-sectional.pmtiles` | FAA VFR sectionals, current 56-day edition |
| `pnpm --filter @smuggler/mapdata charts:ofm -- --regions <codes>` | `generated/charts/ofm.pmtiles` | open flightmaps VFR charts, current AIRAC |

Options:

- `charts:faa --charts`: a comma list of sectional names (`Seattle,Los Angeles`),
  `all`, or `list` to print the names. Each sectional is roughly a 25–60 MB
  download. Building all of them takes a long time and writes several GB.
- `charts:faa --edition YYYY-MM-DD`: force an edition. The default is the
  edition in effect today, or the previous one while the new one is not yet
  posted.
- `charts:faa --max-zoom 6..13`: default 11 ([D] `FAA_TILING`, z6–11).
  Each extra zoom roughly quadruples the size.
- `charts:ofm --regions`: region codes (`ED,LOVV,EBBU`), `all`, or `list`.
  Regions with no MBTiles in a cycle are skipped with a note.
- `charts:ofm --airac NNNN`: force a cycle. The default is the cycle in effect
  today, or the previous one when today's is not yet published.
- Both: `--out <dir>` (default `generated/charts/`); `--refresh` rebuilds even
  when the archive is current. A run whose archive already holds the same cycle
  and the same charts or regions does nothing.

Downloads are cached in `.cache/charts/` (git-ignored) and reused; delete it to
download again. Outputs are written to a
temp name and renamed into place when complete.

**Where the app looks:** `pnpm dev` reads `packages/mapdata/generated/charts/`.
The installed app reads `%APPDATA%/<app>/charts/`, so copy the `.pmtiles` files
there. The main process (`ChartTiles` in
`apps/desktop/src/main/map/map-data.ts`) opens a file only if it exists and
carries our chart metadata. It serves tiles over IPC (`map:readChartTile`, with
the layer id and z/x/y validated). The renderer reads them through the
`smuggler-chart://` protocol, so the CSP stays `connect-src 'self'`.

How the FAA build works (`src/charts.ts`, `src/lcc.ts`, `src/chart-warp.ts`,
`scripts/charts/`):

1. Unzip the sectional and read its 8-bit palette GeoTIFF (Lambert Conformal
   Conic on NAD83).
2. Cut the collar with the chart's neat line. The corners come from FAA IAC 2,
   Table 1.3; Western Aleutian Islands is left out because it crosses the
   antimeridian.
3. Warp each Web Mercator tile at the max zoom: exact projection on a 16 px
   grid, bilinear in between, 3×3 supersampling quantised back to the chart
   palette.
4. Average 2×2 children into parents down to z6.
5. Write indexed PNGs with one transparent index. Where two charts share a
   tile, the first chart written stays on top.

open flightmaps: the region MBTiles tiles are copied as they are. Their TMS
rows are flipped to XYZ. Where two chosen regions overlap, the shared tiles are
composited the same way and re-encoded as RGBA PNGs.

[D] numbers: FAA z6–11, supersample 3, grid 16 px (`FAA_TILING` here, because
the scripts run on Node's type stripping and can't load `@smuggler/content`).
Layer opacity 0.95 and no fade (`MAP_CHART_STYLE` in `@smuggler/content`).
Measured: Hawaiian Islands, edition 29 Oct 2026, was a 27 MB download and
became 786 tiles (6.9 MB) in 45 s. open flightmaps EBBU, AIRAC 2612, was
6.7 MB and became 291 tiles (6.4 MB).

## openAIP airspace overlay (M4 item 4)

The Map tab's AIRSPACE layer: openAIP airspaces (CC BY-NC 4.0) as bundled
vector tiles. Unlike the chart layers it **is** bundled, because it is small
and needs no account.

`pnpm --filter @smuggler/mapdata gen:airspace`. Options:

- `--refresh`: rebuild now from fresh exports. Without it the archive is
  rebuilt only when it is missing, from an older generator, or at least 28 days
  old ([D] one AIRAC cycle, `AIRSPACE_TILING.maxAgeDays`). A current archive
  means no network request at all.
- `--optional`: warn instead of failing. `pnpm dev` uses this, so an offline
  checkout still starts (no AIRSPACE toggle then). The desktop `dist` script
  runs it without `--optional`.

**Source:** openAIP's documented bulk export (https://www.openaip.net/docs,
"Data Exports"): the per-country `<cc>_asp.json` files in the public bucket
`https://storage.openaip.net/openaip-system-exports/`. They are anonymous
downloads: **no openAIP account or API key** is needed, read or sent, so the
build and the public repository work for everyone. The script lists the
bucket (S3 ListObjectsV2, about 6 requests of 1,000 keys) and downloads only
the files whose ETag changed since the last run (4 at a time). They are cached
in `.cache/airspace/` (gitignored) with `etags.json`. A first run is 132 files,
about 102 MB, 138 requests in all.

**New git worktrees:** copy `generated/airspace.pmtiles` (and, to skip the
download on a refresh, `.cache/airspace/`) from the main checkout.

Output (gitignored): `generated/airspace.pmtiles`, gzip Mapbox Vector Tiles,
one layer `airspace`, zooms 6–9 (`AIRSPACE_TILING`, [D]), written to a temp
name and renamed when complete. electron-builder copies it to
`resources/map/airspace.pmtiles`; the main process (`AirspaceTiles` in
`apps/desktop/src/main/map/map-data.ts`) serves tiles over IPC
(`map:readAirspaceTile`, z/x/y validated) and the renderer reads them through
the `smuggler-airspace://` protocol, so the CSP stays `connect-src 'self'`.

How it is built (`src/airspace.ts`, `scripts/airspace.ts`,
`scripts/airspace/tiles.ts`):

1. Keep the drawn types (`AIRSPACE_TYPES`, [D]): CTR/MCTR, ATZ/MATZ/HTZ, TMA,
   CTA (classes A–D only, [D]: the US export files ~4,300 class E areas as
   CTAs), LTA, restricted, danger, prohibited, TMZ/RMZ, TRA/TSA/MTA, alert and
   warning areas. FIR/UIR/ACC/FIS sectors, ADIZ, airways and routes, gliding
   and sporting areas and type 0 "Other" are left out.
2. Turn each record into a feature with short properties: `ty` (openAIP type
   code), `c` (ICAO class letter, when it has one), `lo`/`hi` (chart text:
   `SFC`, `1500 AGL`, `2500` for ft MSL, `FL95`, `UNL` from 99,000 ft, [D]) and
   `n` (the name, at most 40 characters).
3. Split the planet by z6 tiles. For each z6 tile, a geojson-vt index over the
   features touching it (plus the tile buffer) is drilled down to z9; empty
   tiles are not written. vt-pbf encodes each tile; it is stored gzipped.
4. Fail when the file is over the [D] budget (`AIRSPACE_TILING.budgetBytes`,
   30 MB) rather than bundle it.

The look (colours by class and group, dashes, labels, the zooms drawn from) is
[D] in `@smuggler/content` (`MAP_AIRSPACE_STYLE`).

[D] numbers measured on the 2026-12-03 exports (132 files, 34,865 airspaces,
22,011 drawn), z6 up to:

| Max zoom | Tiles | Size |
|---|---|---|
| 8 | 20,260 | 7.4 MB |
| **9** | **73,663** | **13.9 MB** (chosen) |
| 10 | 273,242 | 27.8 MB |

A full build takes about 15 s plus the download.
