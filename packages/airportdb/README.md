# @smuggler/airportdb

OurAirports pipeline (BUILD_PLAN §5). One generator builds both the map's
airport points (M0) and the read-only `airports.db` (M1).

## Generating the data

`pnpm --filter @smuggler/airportdb gen` (add `--refresh` to re-download).
The desktop `dev`, `build` and `dist` scripts run it first, so a clean
checkout needs network access once; after that it works offline from the cache.

1. **Download** `airports.csv`, `runways.csv`, `countries.csv` and
   `regions.csv` (OurAirports, public domain, ~17 MB together) into `.cache/`
   when missing (`scripts/ourairports-cache.ts`). A download goes to a temp
   file and is only renamed into place after its HTTP status, Content-Length
   (when sent), required header columns, final newline and data rows check
   out, so a truncated or HTML response is never cached. A cached file that
   fails the same checks stops the build and asks for `--refresh`. Offline with
   no cache, the build stops with a clear message; a failed `--refresh` falls
   back to the cache with a warning. A file's mtime is its download date.
2. **Map points** (`generated/airport-points.js`, `src/points.ts`): keeps
   `small_airport`, `medium_airport`, `large_airport` and `seaplane_base`, drops
   `closed`, `heliport` and `balloonport` and rows with no ident or bad
   coordinates; a compact columnar list the renderer imports as
   `@smuggler/airportdb/airport-points` (types in the committed
   `generated/airport-points.d.ts`). Unchanged from M0.
3. **airports.db** (`generated/airports.db`, `src/ourairports.ts` + `src/db/`):
   - Same type and coordinate rules as the map points. Heliports are never
     stored (deep dive §3: never helipads).
   - Synthetic idents (OurAirports-assigned `CC-NNNN` style local ids) are
     dropped unless the row has an ICAO or GPS code, which then becomes `code`.
   - Runways: closed runways and runways without a length are ignored. An
     airport left with no usable runway is dropped (it can never pass a runway
     check).
   - Surface text → `paved` / `unpaved` / `water` / `unknown`
     (`src/surface.ts`, the same categories as the sim facility decoder).
     Blank or unknown surfaces at a seaplane base count as water.
4. **Navaids** (`generated/navaid-points.js`, `src/navaids.ts`; M4 map layer):
   - Source: `navaids.csv` (~1.5 MB), cached and validated like the other files.
   - Kept types: `VOR`, `VOR-DME`, `VORTAC`, `TACAN`, `DME`, `NDB` and
     `NDB-DME`. Each point has its ident, name, frequency (`frequency_khz`),
     DME channel and position. Rows with no ident or bad coordinates are
     dropped. That leaves 11,008 navaids.
   - Output: a compact columnar list the renderer imports as
     `@smuggler/airportdb/navaid-points` (types in the committed
     `generated/navaid-points.d.ts`).
   - `navaidPointsToGeoJson` adds the chart frequency label: MHz for
     VOR/DME, kHz for NDBs, and the channel for TACANs.
   - Navaids are not stored in `airports.db`.

`.cache/` and the generated `*.js` / `*.db` files are gitignored. The packaged
app contains the bundled points and `airports.db`, never the CSVs.

## airports.db

Schema version 1 (`src/db/schema.ts`). The file is rebuilt from scratch on
every `gen` (temp file, then rename) and opened read-only by the app.

| Table | Contents |
|---|---|
| `meta` | `schema_version`, `source`, `source_date` (oldest CSV download date, UTC), `source_sha256` (hash of the four file hashes), per-file `source_<file>_date` / `source_<file>_sha256`, `airport_count`, `runway_count` |
| `airports` | `id` (OurAirports id), `ident`, `code` (ICAO, else GPS, else ident), `name`, `municipality`, `iso_country`, `iso_region`, `continent`, `lat_deg`, `lon_deg`, `elevation_ft`, `type` (small/medium/large/seaplane), `longest_runway_ft` (longest land runway; longest water lane for water-only fields), `has_paved`, `has_lighted`, `is_water` (every usable runway is water) |
| `runways` | `airport_id`, `le_ident`, `he_ident`, `length_ft`, `width_ft`, raw `surface`, `surface_category`, `lighted` (usable runways only) |
| `countries`, `regions` | code, name and continent / country, from the OurAirports files |
| `airports_rtree` | SQLite R*Tree over (lat, lon), one point per airport |

Price zone (M4) and region tier (M2) columns come later, with a schema version
bump. MSFS facility validation happens per ident at board-generation time.

### Read API (`@smuggler/airportdb/db`, Node / Electron main only)

`createAirportQueries(db)` over a handle opened with
`new Database(path, { readonly: true, fileMustExist: true })` (the desktop's
`src/main/db/airports-db.ts`) gives `info()`, `getAirport(ident)`,
`getByCode(code, near?)`, `getRunways(ident)` and `nearby(lat, lon, radiusNm, filter?)`.

`getByCode` resolves a player-facing code, which is not unique (GPS/local
codes repeat across countries): an airport whose ident equals the code wins;
else a single match; else, with `near`, the match nearest to that position;
else every match, by ident.

`nearby` looks up one or two lat/lon boxes in the R*Tree
(`boundingBoxesWithin` in @smuggler/shared, split at the antimeridian, all
longitudes when the circle covers a pole), then keeps airports within the exact
great-circle radius (`haversineNm`), nearest first. The filter
(`minRunwayFt`, `requirePaved`, `requireLighted`, `allowWater`, default off;
water lanes do not count unless `allowWater`) must hold on a single runway.

### Why better-sqlite3 writes the file

The generator writes the DB with the same `better-sqlite3` 13.2.0 the app reads
it with (a devDependency here, the desktop's runtime dependency). It is a
Node-API addon with a prebuilt win32-x64 binary that loads under plain Node and
Electron alike (`pnpm --filter desktop verify:native`), so it needs no rebuild,
and it guarantees the writer's SQLite (3.54, compiled with `ENABLE_RTREE`) is
the reader's. `node:sqlite` would avoid the dependency but is still
experimental in Node 22 and bundles its own SQLite build.

The scripts run on Node's built-in TypeScript type stripping
(`--experimental-strip-types`, Node >= 22.6). That is why the sources import
each other with the real `.ts` extension and import from other workspace
packages with `import type` only.
