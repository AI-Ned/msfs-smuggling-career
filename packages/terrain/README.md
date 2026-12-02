# @smuggler/terrain

The bundled terrain (M3 item 3c, BUILD_PLAN §0 "Decision (M3 item 3c)"). It has
two parts:

- a NOAA ETOPO 2022 pipeline that writes one PMTiles file of Terrarium
  elevation tiles;
- the route sampler that the desktop main process gives to the engine for the
  HIGH TERRAIN / OVER CEILING chips.

The M4 map hillshade reads the same file.

## Generating the data

Run `pnpm --filter @smuggler/terrain gen`. Add `--refresh` to download again.
`--optional` turns a failure into a warning and lets the script carry on.

- The desktop `dev` and `build` scripts use `--optional`. A fresh or offline
  checkout still builds and starts, and terrain falls back to the airports.
- The desktop `dist` script (the installer) runs it again without
  `--optional`, next to the map data. A release can never ship without the
  tiles; when the tiles are already current, that second run does nothing.

1. **Download** `ETOPO_2022_v1_60s_N90W180_surface.tif` (≈ 466 MB) into
   `.cache/` if it is missing (`scripts/etopo-cache.ts`).
   - Source: NOAA NCEI ETOPO 2022 v1, 60 arc-second global surface elevation
     (ice surface), GeoTIFF, heights above EGM2008.
   - The download goes to `.download` first. It is renamed into place only
     once its HTTP status, Content-Length and TIFF signature check out.
2. **Read** the grid in 1,024-row bands (`scripts/read-etopo.ts`, via
   `geotiff`). The georeferencing is checked: 21,600 × 10,800 cells of 1/60°
   from (−180°, 90°), with nodata read as missing.
3. **Pyramid** (`src/build/pyramid.ts`):
   - At z6, each Web Mercator pixel holds the **maximum** of every source cell
     it overlaps. Each parent pixel is then the maximum of its 2×2 children.
   - Heights below the **−500 m floor** are raised to it.
4. **Encode** each tile as an RGB Terrarium PNG (`src/png.ts`). Identical
   tiles, such as the open ocean, are stored once. Everything is written as
   one PMTiles v3 archive (`src/pmtiles.ts`), through a temp file that is then
   renamed.

The archive is skipped when it is already current: same source file size and
mtime, generator version and settings (`isDemCurrent`).

`.cache/` and `generated/` are git-ignored. The build takes about 2 minutes.

## The file (for the M4 hillshade)

| | |
|---|---|
| Dev path | `packages/terrain/generated/terrain.pmtiles` |
| Packaged path | `resources/terrain.pmtiles` (electron-builder `extraResources`; `apps/desktop/src/main/terrain/terrain-source.ts` `terrainPath`) |
| Format | PMTiles v3, tile type PNG, tile compression none, gzip directories, clustered |
| Zooms | z0–6 [D], 256 px tiles, 5,461 tiles (3,948 unique) |
| Encoding | **Terrarium**: `elevation_m = R × 256 + G + B / 256 − 32768`. Whole metres, so B = 0 |
| Heights | metres above the EGM2008 geoid (≈ mean sea level). Each pixel is the **max** of what it covers. Floor −500 m |
| Coverage | Web Mercator, ±85.05° |
| Metadata | JSON `DemMetadata` (`src/dem-format.ts`): `encoding: 'terrarium'`, `pooling: 'max'`, `floorM`, and the source file's size, mtime, SHA-256 and download date |
| Attribution | "ETOPO 2022, NOAA NCEI" (`DEM_ATTRIBUTION`; `TERRAIN_TEXT.attribution` in content) |

The Map tab (M4 item 4) uses it like this:

- Main reads tiles by z/x/y (`apps/desktop/src/main/map/map-data.ts` `TerrainTiles`, IPC `map:readTerrainTile`).
- The renderer's `smuggler-terrain://{z}/{x}/{y}` protocol fetches them (`basemap-protocol.ts`). A tile the archive doesn't hold answers empty data, which MapLibre treats as "no DEM here".
- The style adds this source, plus a `color-relief` tint and a `hillshade` layer (`map-style.ts` `terrainLayers`; numbers in `MAP_TERRAIN_STYLE` in content):

```ts
{ type: 'raster-dem', tiles: ['smuggler-terrain://{z}/{x}/{y}'], encoding: 'terrarium', tileSize: 256, minzoom: 0, maxzoom: 6 }
```

Without the file, the map loads without the terrain layers.

MapLibre overzooms beyond z6. Because the pixels are max-pooled, peaks look
slightly broad at high zoom. That is fine for a chart-style hillshade.

## Size and resolution ([D])

Measured on the real ETOPO 2022 60″ file on 2026-12-02 (budget ≤ 150 MB [D]):

| Max zoom | Floor | Archive |
|---|---|---|
| **z6** | **−500 m (chosen)** | **105.4 MB (105,385,020 bytes)**, 3,948 unique tiles |
| z6 | 0 m | 86.8 MB, 3,370 unique tiles (loses the Dead Sea and coastal shelves) |
| z6 | none (−11,000 m) | 257.1 MB, every tile unique (over budget) |

- **Resolution.** z6 at 256 px is about 2.4 km per pixel at the equator and
  1.2 km at 60°. That is about the source's own 1.85 km spacing, so z7 would
  only repeat source cells at about four times the size.
- **Source file.** The 30″ ETOPO file (1.59 GB) was rejected. At 60″, Everest
  reads 8,157 m (26,762 ft) rather than 8,849 m. Every chip threshold is far
  below that, and max pooling keeps each cell's highest value.

## The sampler (desktop main process)

`createTerrainLookup` (`src/route.ts`) works like this:

- It samples each great-circle leg every `balance.terrain.sampleSpacingNm`
  (0.5 nm [D]), endpoints included. It returns the highest point in feet,
  with source `dem`.
- `Dem.maxAlong` (`src/dem.ts`) uses branch and bound. A whole group of
  samples is skipped when its coarse-zoom maximum (z3) can't beat the best
  value so far. Because the pyramid is max-pooled, the result is exactly what
  reading every sample at z6 would give; a test checks this on real routes.
- Where the tiles have no data, the **airports.db proxy** fills in. That covers:
  - a file that is missing or won't open (`openTerrainSource` reports it as
    `demError`);
  - a missing tile;
  - a point beyond ±85°.

  The proxy takes the highest airport within `airportProxy.radiusNm` of points
  every `airportProxy.stepNm` along the route. The result is then source
  `airports`, and the UI calls it an estimate.
- **The lookup never throws.** The board build calls it for every job, so a
  terrain fault must not cost the player the board.
  - A read error after the file has opened turns the tiles off for that lookup
    for the rest of the session. Examples: a corrupt tile or leaf directory, a
    disk error, or the reader closed at quit. Every route, including the
    current one, then goes to the airports.db proxy (source `airports`).
    `onDemError` reports it once; the desktop logs it as `[terrain] elevation
    tiles failed …`.
  - If the proxy itself fails (e.g. airports.db closed at quit), that route
    just has no airport answer (`onProxyError`, logged once).
- With neither source available it returns `null`, and the job carries no
  terrain.

The engine (`packages/engine/src/terrain/terrain.ts`) turns that height into
the chips:

- HIGH TERRAIN: at least `highTerrainFtAtLeast` (7,000 ft [D]).
- OVER CEILING: above `safeCeilingFt[class]` [D].

## Tests

- `test/fixtures/synthetic-dem.ts` builds a **SYNTHETIC** fixture archive (not
  real data) through the real pipeline, with labelled RANGE, PLATEAU and HILL
  blocks. It is exported as `@smuggler/terrain/fixtures` for the desktop
  tests.
- `test/real-dem.test.ts` checks the generated archive. It is skipped when the
  file hasn't been generated.
