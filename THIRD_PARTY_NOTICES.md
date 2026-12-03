# Third-party notices

Data and libraries bundled with or used to build the app. Licences of other npm
dependencies are in their own packages under `node_modules`.

## Data

### OurAirports: `airports.csv`
- Source: https://ourairports.com/data/ (downloaded from the mirror
  https://davidmegginson.github.io/ourairports-data/airports.csv).
- Licence: **public domain** ("all of our data is released to the Public Domain").
- Use: `packages/airportdb/scripts/build-airport-points.ts` downloads it into the
  gitignored `packages/airportdb/.cache/` and generates the map's airport points
  (`packages/airportdb/generated/airport-points.js`, gitignored), which the
  renderer build bundles. The raw CSV is not committed. The test fixture
  `packages/airportdb/test/fixtures/airports-sample.csv` holds 7 real rows plus
  synthetic rows.
- Attribution shown on the map: "OurAirports (public domain)".

### OurAirports: `navaids.csv`
- Source: https://ourairports.com/data/ (mirror
  https://davidmegginson.github.io/ourairports-data/navaids.csv).
- Licence: **public domain**, like the other OurAirports files.
- Use: `packages/airportdb/scripts/gen.ts` caches it in `packages/airportdb/.cache/`
  and generates the map's navaids layer (`packages/airportdb/generated/navaid-points.js`,
  gitignored): VOR, VOR-DME, VORTAC, TACAN, DME, NDB and NDB-DME with ident,
  name, frequency and position. The test fixture
  `packages/airportdb/test/fixtures/navaids-sample.csv` holds 6 real rows plus
  synthetic rows.
- Attribution shown on the map: "OurAirports (public domain)".

### OpenStreetMap data via Protomaps: the offline basemap (`basemap.pmtiles`)
- What it is: an **unmodified extract of zooms 0–7** (a Derivative Database
  under the ODbL) of the Protomaps OpenStreetMap planet build
  **`20261202.pmtiles`** (tile schema 4.15.2). The source build is named in
  `basemap.json`, which ships next to the file.
- What was changed: nothing in the tiles. The tile bytes are copied byte for
  byte. Only the PMTiles directories and metadata are rewritten, so the extract
  ends at zoom 7.
- Where to get the source:
  - Protomaps daily builds: https://build.protomaps.com/ (for this file,
    https://build.protomaps.com/20261202.pmtiles), listed at
    https://build-metadata.protomaps.dev/builds.json and documented at
    https://docs.protomaps.com/basemaps/downloads. Daily builds are kept about
    a week, plus the latest build of each version.
  - The underlying OpenStreetMap data: https://planet.openstreetmap.org/.
- How it is made: `packages/mapdata/scripts/gen.ts` reads the build with HTTP
  range requests and writes `packages/mapdata/generated/basemap.pmtiles`
  (gitignored, ~191 MB). The installer ships it as `resources/map/basemap.pmtiles`.
- Licence: the data is © OpenStreetMap contributors and is distributed under
  the **Open Data Commons Open Database License (ODbL) 1.0**:
  - https://opendatacommons.org/licenses/odbl/1-0/
  - https://www.openstreetmap.org/copyright
- Other parts of the file:
  - At zooms 0–5, land, water and landcover come from Natural Earth (public
    domain).
  - The Protomaps basemap tile schema/design is CC0, and the Protomaps code is
    BSD-3-Clause. We use only the data. The chart style is our own.
- Attribution shown on the map: "© OpenStreetMap contributors (ODbL,
  openstreetmap.org/copyright) · Protomaps · Natural Earth".

### Noto Sans glyphs (map labels)
- Source: protomaps/basemaps-assets at commit `028c18f713baecad011301ff7a69acc39bcc2ae7`
  (https://github.com/protomaps/basemaps-assets, `fonts/`): the SDF glyph PBFs
  of Noto Sans Regular, Medium and Italic, all 256 BMP ranges (~12 MB).
- Licence: **SIL Open Font License 1.1**, "Copyright 2022 The Noto Project
  Authors". The licence text is downloaded with the glyphs and shipped
  next to them as `resources/map/glyphs/OFL.txt`.
- Use: `packages/mapdata/scripts/gen.ts` downloads them into
  `packages/mapdata/generated/glyphs/` (gitignored); the main process serves
  them to the map's text labels.

### Natural Earth: 1:110m land polygons (`ne_110m_land`)
- Source: https://www.naturalearthdata.com/ (file taken from
  https://github.com/nvkelso/natural-earth-vector, `geojson/ne_110m_land.geojson`,
  version 5.2.0-pre), unmodified.
- Licence: **public domain** ("Natural Earth is in the public domain").
- Use: `apps/desktop/src/renderer/src/map/data/ne_110m_land.json` (~138 kB), the
  map's land/coastline fallback when the offline basemap file is missing; and an
  identical copy, `apps/efb/src/map/data/ne_110m_land.json`, bundled into the EFB
  tablet app for its Plain map mode (land and coastlines; deep dive §13).
- Attribution shown on the map: "Natural Earth (public domain)".

## Libraries

### Electron 45.5.0 (`electron`)
- Source: https://github.com/electron/electron
- Licence: MIT, "Copyright (c) Electron contributors, Copyright (c) 2013-2020
  GitHub Inc.". Electron includes Chromium, Node.js and their dependencies
  under their own licences. The installer ships `LICENSE.electron.txt` and
  `LICENSES.chromium.html` (added by electron-builder) next to the app.
- Use: the desktop app's runtime.

### React 18.3.1 (`react`, `react-dom`, `scheduler`)
- Source: https://github.com/facebook/react
- Licence: MIT, "Copyright (c) Facebook, Inc. and its affiliates". Full text:
  `node_modules/react/LICENSE`.
- Use: bundled into the renderer (the desktop UI).

### better-sqlite3 13.2.0 (`better-sqlite3`) and SQLite
- Source: https://github.com/WiseLibs/better-sqlite3
- Licence: MIT, "Copyright (c) 2017 Joshua Wise". It embeds **SQLite**, which
  is in the **public domain** (https://www.sqlite.org/copyright.html).
- Use: the desktop main process (`airports.db` read-only, `player.db`).
  Shipped in the installer with its prebuilt Windows binary. The chart
  scripts also use it (see below).

### node-simconnect 4.2.1 (`node-simconnect`)
- Source: https://github.com/EvenAR/node-simconnect (npm `node-simconnect`).
- Licence: **GNU Lesser General Public License v3.0 or later**
  (LGPL-3.0-or-later). The LGPL-3.0 builds on the GNU General Public License
  v3.0, and both full texts ship with the app: `resources/licenses/LGPL-3.0.txt`
  and `resources/licenses/GPL-3.0.txt` in the installed app
  (`licenses/` in the source repository). The package's own copy is
  `node_modules/node-simconnect/LICENSE` inside the app.
- Use: the desktop main process's read-only SimConnect link. It is shipped
  **unmodified** as a separate module and loaded at runtime with `require()`
  (it is not bundled into our code), so it can be replaced with another
  compatible version. Its source is available at the link above.

### electron-updater 6.8.11 (`electron-updater`)
- Source: https://github.com/electron-userland/electron-builder
  (`packages/electron-updater`).
- Licence: MIT. Full text: `node_modules/electron-updater/LICENSE`.
- Use: the desktop main process checks GitHub Releases for updates.
- Its runtime dependencies are shipped too, each with its licence file:
  `builder-util-runtime`, `fs-extra`, `jsonfile`, `universalify`, `js-yaml`,
  `lazy-val`, `lodash.escaperegexp`, `lodash.isequal`, `tiny-typed-emitter`,
  `debug` and `ms` (MIT); `semver` and `ini` (ISC); `graceful-fs` and `sax`
  (Blue Oak Model License 1.0.0); `argparse` (Python-2.0, a dependency of
  `js-yaml`).

### Other runtime packages
- `node-addon-api` (MIT), a dependency of better-sqlite3.

### MapLibre GL JS 6.20.0 (`maplibre-gl`)
- Source: https://github.com/maplibre/maplibre-gl-js
- Licence: BSD-3-Clause, "Copyright (c) 2023, MapLibre contributors". It also
  contains code from mapbox-gl-js v1.13 and earlier, BSD-3-Clause,
  "Copyright (c) 2020, Mapbox". The full text, including the licences of
  bundled sub-components, is `node_modules/maplibre-gl/LICENSE.txt`.
- Use: bundled into the renderer (Map tab).

### PMTiles 4.5.0 (`pmtiles`)
- Source: https://github.com/protomaps/PMTiles (npm `pmtiles`), with its
  dependency `fflate`.
- Licence: **BSD-3-Clause**, as declared in its `package.json`. The npm
  package ships no separate LICENSE file, so the full text from the
  repository's `LICENSE` is reproduced below. `fflate` 0.8.3 is MIT.
- Use:
  - Bundled into the renderer, where its MapLibre protocol reads the bundled
    basemap.
  - `packages/mapdata` writes the extract with its own PMTiles v3 encoder and
    uses the library only in tests.

```
Copyright 2021 Protomaps LLC

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### ws 8.23.1 (`ws`)
- Source: https://github.com/websockets/ws
- Licence: MIT, "Copyright (c) 2011 Einar Otto Stangvik, (c) 2013 Arnout
  Kazemier and contributors, (c) 2016 Luigi Pinca and contributors". Full text:
  `node_modules/ws/LICENSE`.
- Use: the desktop main process's loopback EFB server (`apps/desktop/src/main/efb`).
  Shipped in the installer as a runtime dependency.

### Microsoft Flight Simulator EFB API 1.0.2 (`@microsoft/msfs-efb-api`)
- Source: public npm package published by Microsoft (author "Asobo Studio").
- Licence: **MIT**, as declared in its `package.json`. The npm package ships
  no separate LICENSE file.
- Use: bundled into the EFB app (`apps/efb/dist/SmugglerEfbApp.js`).

### Microsoft Flight Simulator SDK (JS) 2.1.1 (`@microsoft/msfs-sdk`)
- Source: public npm package published by Microsoft.
- Licence: **MIT**, as declared in its `package.json`.
- Use: compile-time only (types and JSX for the EFB app). It is **not** bundled;
  the sim provides it at runtime as the global `msfssdk`.

## MSFS 2024 SDK sample: EFB Template App

- Source: MSFS 2024 SDK 1.8.2, `Samples/DevmodeProjects/EFB/PackageSources/TemplateApp`
  (installed with the SDK's Samples package; not downloaded from elsewhere).
- Licence, as found:
  - The sample's own `package.json` (and the bundled `efb_api` package's)
    declares `"license": "MIT"`, with author "Asobo Studio". No separate
    licence file ships with the sample.
  - The SDK's only licence document, `<SDK>/Licenses/MSFS SDK EULA.pdf`
    (Microsoft Software License Terms, 11/2019), §1(b) "Sample Content": sample
    content may be used "solely internally and for assisting with the Purpose"
    (developing MSFS add-ons), and "external distribution, display, or
    performance of the sample content" is prohibited.
- What we took: the app structure only. That is an `App` subclass registered
  with `Efb.use()` that renders one `AppView`; the esbuild/Sass/PostCSS build
  setup (`apps/efb/build.mjs`, adapted from `build.js`); the compiler options in
  `apps/efb/tsconfig.json`; and the fspackagetool project/package-definition
  XML shape (`apps/efb/msfs/`).
- What we did not take:
  - the sample's art (`app-icon.svg`, `ContentInfo/thumbnail.jpg`); our icon is
    original, and there is no thumbnail;
  - its sample pages and popup;
  - the SDK's vendored `efb_api` build and `microsoft-msfs-sdk-2.1.1.tgz`. We use
    Microsoft's public MIT npm packages above instead.
- Decision for the public release (2026-12-02): the EFB app is published with
  this attribution under the template's declared MIT licence ("Asobo Studio").
  Only the template's structure and build configuration were adapted; none of
  its art, pages or vendored packages are included. The template is published
  for building MSFS add-ons, which is what this app is.

## Terrain (M3 item 3c)

### NOAA ETOPO 2022: 60 arc-second global surface elevation
- Source: NOAA National Centers for Environmental Information, ETOPO 2022 v1,
  `ETOPO_2022_v1_60s_N90W180_surface.tif`
  (https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/).
- Licence: **public domain** (a US government work).
- Use: `packages/terrain/scripts/gen.ts` downloads it into the gitignored
  `packages/terrain/.cache/`. It then builds `terrain.pmtiles` (Terrarium
  tiles, z0–6, max-pooled), which ships with the app in `resources/`. The raw
  GeoTIFF is not shipped or committed.
- Attribution shown with terrain figures (and on the M4 map):
  "ETOPO 2022, NOAA NCEI".

### Build- and test-time libraries (not shipped)
- **geotiff 3.0.5** (`geotiff`), MIT, "Copyright (c) 2015 EOX IT Services
  GmbH". It reads the ETOPO GeoTIFF in `packages/terrain/scripts`.
- **pngjs 7.0.0** (`pngjs`), MIT, "Copyright (c) 2015 Luke Page & Original
  Contributors". It encodes the Terrarium PNG tiles at build time. The app
  decodes them with its own reader (`packages/terrain/src/png-decode.ts`).
- **pmtiles 4.5.0** (`pmtiles`), BSD-3-Clause. The terrain package uses it only
  in its tests, to cross-check our PMTiles writer and reader against the
  official implementation; the terrain reader in the app is our own. (The map
  ships it separately; see "PMTiles 4.5.0" under Libraries.)

## Optional real-chart layers (M4 Map phase 2)

Neither chart set is bundled, committed or downloaded by the app, the build or
CI. The user runs a script in `packages/mapdata` that downloads the charts
and builds a local PMTiles file (`generated/charts/`, git-ignored; the
installed app reads `%APPDATA%/<app>/charts/`). The Map tab shows a toggle only
for a file that is present. Each layer is off by default, credited on the map,
and labelled **NOT FOR NAVIGATION** while it is on.

### FAA VFR Sectional Charts (US)
- Source: FAA Aeronautical Information Services, digital sectional raster
  charts (GeoTIFF), current 56-day edition
  (https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/vfr/;
  files under `https://aeronav.faa.gov/visual/<MM-DD-YYYY>/sectional-files/`).
- Licence: a **US government work**, not subject to copyright in the US.
- Use: `pnpm --filter @smuggler/mapdata charts:faa` reprojects each chart to
  Web Mercator and cuts away its collar. The cut uses the neat-line corners in
  the FAA *Interagency Air Committee Specification 2* (IAC 2), Table 1.3,
  "Corner Coordinates - Sectional Charts". It then tiles the result into
  `faa-sectional.pmtiles`.
- Attribution shown on the map: "FAA VFR Sectional Charts, edition <date>
  (US Government) · not for navigation". The note while the layer is on names
  the edition.

### open flightmaps VFR charts
- Source: open flightmaps association (OFMA), https://www.openflightmaps.org.
  The script reads the per-region publication list
  (`https://snapshots.openflightmaps.org/publicationServices/<REGION>_<AIRAC>.xml`)
  and downloads the region's 256 px Web Mercator MBTiles linked there. No
  account or API key is involved.
- Licence: the OFMA **General Users' License**. Free use, including
  commercial use, provided that:
  - the attribution below is shown;
  - users report errors they find to OFMA (the licence asks apps to give their
    users a way to do this);
  - the data is not used as the primary means of navigation.
- Open point before any public release: confirm these licence terms against
  the full GUL text (its PDF link returned 404 on 2026-12-02; the terms above
  come from the OFMA website and FAQ). Also confirm that the rendered chart
  tiles, which the FAQ says may carry their own copyright, may be used this way.
- Use: `pnpm --filter @smuggler/mapdata charts:ofm -- --regions <codes>`
  copies the chosen regions' tiles into `ofm.pmtiles` for the current AIRAC
  cycle. Tiles are copied as published. The exception is a tile where two
  chosen regions overlap: there the two are composited (the first region on
  top) and re-encoded as one PNG.
- Attribution shown on the map, exactly as the licence requires: "Contains
  information from the open flightmaps database, see www.openflightmaps.org".
  While the layer is on, the note adds NOT FOR NAVIGATION, the AIRAC cycle, and
  "Spotted a chart error? Report it to open flightmaps at
  www.openflightmaps.org."

### Libraries used by the chart scripts (not shipped by them)
- **geotiff 3.0.5** and **pngjs 7.0.0** (see above). They read the FAA
  GeoTIFFs and composite tiles where two charts or regions meet.
- **better-sqlite3 13.2.0** (`better-sqlite3`), MIT, "Copyright (c) 2017
  Joshua Wise". It reads the open flightmaps MBTiles (SQLite) read-only. The
  app already uses it for its own databases.

## Airspace overlay (M4 item 4)

### openAIP airspace data (`airspace.pmtiles`)
- Source: openAIP, https://www.openaip.net. The build reads openAIP's
  documented bulk exports (https://www.openaip.net/docs, "Data Exports"): the
  per-country `<cc>_asp.json` files in the public bucket
  `https://storage.openaip.net/openaip-system-exports/`, downloaded
  anonymously. No openAIP account or API key is used, stored or shipped.
- Licence: **Creative Commons Attribution-NonCommercial 4.0 International
  (CC BY-NC 4.0)**, https://creativecommons.org/licenses/by-nc/4.0/. This
  data is **not** covered by the app's MIT licence. Non-commercial use only:
  the app is free; anyone who sells a build or a fork that contains this file
  needs openAIP's permission.
- What was changed: an adaptation. Only some airspace types are kept (CTR,
  TMA, CTA in classes A–D, ATZ/MATZ/HTZ, restricted, danger and prohibited
  areas, TMZ/RMZ, TRA/TSA/MTA, alert and warning areas; see `AIRSPACE_TYPES`
  in `packages/mapdata/src/airspace.ts`); the limits are rewritten as chart
  text (SFC, 1500 AGL, 2500, FL95, UNL); names are cut at 40 characters; the
  polygons are clipped and simplified into vector tiles for zooms 6–9.
- How it is made: `pnpm --filter @smuggler/mapdata gen:airspace` caches the
  exports in the gitignored `packages/mapdata/.cache/airspace/` and writes
  `packages/mapdata/generated/airspace.pmtiles` (gitignored, ~14 MB). The
  installer ships it as `resources/map/airspace.pmtiles`. The raw exports are
  not shipped or committed.
- Attribution shown on the map while the layer is drawn: "Airspace: openAIP,
  www.openaip.net (CC BY-NC 4.0) · not for navigation". The layer is off by
  default; while it is on, the note adds NOT FOR NAVIGATION and the data's
  date.

### Libraries used by the airspace build (not shipped by it)
- **@maplibre/geojson-vt 7.0.1** (`@maplibre/geojson-vt`), ISC per its
  package.json, with an MIT LICENSE file, "Copyright (c) 2025 MapLibre
  contributors". It clips and simplifies the polygons per tile. (MapLibre GL
  JS, which the app ships, also depends on it.)
- **@maplibre/vt-pbf 4.3.3** (`@maplibre/vt-pbf`), MIT, "Copyright (c) 2025
  MapLibre contributors, Copyright (c) 2015 Anand Thakker". It encodes the
  Mapbox Vector Tiles.
- **@mapbox/vector-tile 3.0.0** and **pbf 5.2.1**, BSD-3-Clause, "Copyright
  (c) Mapbox". Tests only: they decode the tiles with the reader MapLibre uses.
