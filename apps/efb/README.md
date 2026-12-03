# apps/efb: MSFS 2024 EFB tablet app

The in-sim tablet app (BUILD_PLAN §1 "EFB tile", M0). It connects to the desktop
app and has four views (tabs):

- **CARDS** (M8): career (callsign, level and title, cash, crash debt and loan
  when owed, XP bar), active job (route with the pickup, tier, distance, pay,
  cargo), route status (ready / not at the origin / en route / pickup leg / at
  destination, the next stop, distance to go and ETA with the sim clock) and
  live performance (vertical speed, G, altitude MSL and AGL, fuel, ground
  speed, on the ground or airborne) and cargo (the current aircraft's hold:
  goods, units, kg against capacity and what you paid; the stash at your
  field; on a trade run, the buyer, expected revenue and profit at today's
  prices and the SHORT / STRIP UNVERIFIED / UNPAVED flags). Read-only:
  buying, loading and selling stay on the desktop Cargo tab.
- **MAP** (M8): a moving map on a plain Canvas 2D, no map tiles (works
  offline): track-up follow (heading-up when slow, north-up without a
  heading), the route as great-circle legs with the current leg emphasised,
  the flown trail (recorded on the tablet; it starts over when the job
  changes or the app restarts), the job airports, range circles, a 25 nm
  scale bar, zoom (30/60/120/250/500 nm), and on a watched job the radar ring,
  the heat line and the radar ceiling line. Side panel: route status.
  Map modes (deep dive §13; chosen in the desktop app, Settings → MSFS, and
  picked up within a few seconds): **Sim terrain** (the default) shows the
  sim's own map (the SDK's Bing map component) behind the overlays once the
  sim has bound it, and the Plain map until then, with a note if it hasn't
  bound after 10 s or failed; **Plain** is a dark map with Natural Earth
  1:110m land and coastlines (bundled, offline); **Off** shows no map.
- **MISSION** (M2): the active job's Mission Details.
- **LINK** (M0): the link state (connecting / WebSocket / polling / offline),
  the desktop app version, the sim status and the live position; and the
  **desktop port** field (SAVE / DEFAULT), see below.

The channel is read-only: the tablet never sends commands to the desktop app.

The tablet is read-only towards the sim too, enforced by `pnpm lint`
(user-approved 2026-12-02). In `src/` and in the packages bundled into it
(`packages/shared/src`, `packages/content/src`) the root `eslint.config.js`
forbids SimVar writes, `Coherent.call`/`trigger`, key, H:, K: and B: events,
event-bus publishing and the write-capable msfs-sdk classes, and allows value
imports from the SDK packages only from a reviewed list. The list and the
reasons are in `packages/sim/efb-sim-write-api.json`; `tools/lint-guards`
proves every rule fires and classifies the pinned msfs-sdk 2.1.1, and
`test/in-sim-paths.test.ts` checks every bundled source file is covered.

## How it talks to the desktop app

- The desktop app (apps/desktop, `src/main/efb/efb-server.ts`) listens on
  **127.0.0.1** only, by default on port **47652** (`EFB_DEFAULT_PORT` in
  packages/shared).
- **The port is configurable** (Settings → EFB on the desktop, 1024–65535;
  `src/main/efb/efb-host.ts`). Changing it restarts the desktop's EFB server on
  the new port (a port in use is refused and the old one stays).
- **Design: the player sets the same port on both sides.** The tablet's LINK
  view has a "Desktop port" field (default 47652) kept in the sim's per-user
  DataStore (`src/link/port-setting.ts`), and the link connects to that port
  only. There is no port scan: a scan would knock on other local services,
  and could only find ports from a fixed list. Both sides use one rule
  (`parseEfbPortSetting` in packages/shared). The protocol is unchanged (v3).
- Env `SMUGGLER_EFB_PORT` (development and tests) overrides the desktop's port
  setting for that run; the tablet still uses its own port field.
- The tablet first tries `ws://127.0.0.1:<port>/efb/v1/ws`.
- If that socket is not open within 5 s, or it errors, the tablet polls
  `GET http://127.0.0.1:<port>/efb/v1/state` every second. Meanwhile it retries
  the WebSocket after 1, 2, 5 and then every 10 s.
- Once a socket opens, polling stops. This logic is `src/link/efb-link.ts`
  (pure, unit-tested).
- Wire format: `packages/shared/src/efb.ts` (protocol 3). The M8 cards use only
  optional additions within v3 (see the notes at the top of that file):
  performance fields on `position`, a `route` block on the mission, `career`
  and `cargo` messages (plus `career` and `cargo` in the polling snapshot),
  and a `features` list on `hello` naming the optional cards the desktop
  sends. An older desktop app simply leaves those cards empty with an
  "update the desktop app" line; an older EFB ignores the additions (the
  unknown `career` / `cargo` messages only land in its `lastError` diagnostics).
- The cargo card carries only the current aircraft's hold (the one flying
  the run, else the owned aircraft loaded in MSFS and parked at your field)
  and the stash at your field; never another aircraft's hold or another
  field's stash. The desktop sends it only once there is cargo to show.

## Build

The build doesn't need the MSFS SDK. It uses the public npm packages
`@microsoft/msfs-sdk` and `@microsoft/msfs-efb-api`.

**When bumping `@microsoft/msfs-efb-api`:** re-check the `TextBox` used for the
LINK view's Desktop port field. Its typings mark it `@internal`, so it may change
without notice; check that typing digits still works and doesn't trigger sim keybindings.

```
pnpm --filter @smuggler/efb build      # typecheck + bundle into apps/efb/dist
pnpm --filter @smuggler/efb test       # transport, formatting, cards, map, frame layout and package tests
```

## Browser harness (dev only; no MSFS)

The cards and the map can be checked in a normal browser against the
desktop app's real EFB server:

```
pnpm --filter desktop efb:demo         # the real EFB server fed a SYNTHETIC flight (default port 47652)
                                       # EFB_DEMO_CARGO=trade|hold|empty|none picks the cargo card (default trade)
                                       # EFB_DEMO_MAP_MODE=simTerrain|plain|off|cycle the tablet map mode (default simTerrain)
pnpm --filter @smuggler/efb harness    # builds harness/ into harness-out/ (gitignored, never packaged)
```

Then open `apps/efb/harness-out/index.html` from disk (add `?port=<n>` when
the server runs on another port via `SMUGGLER_EFB_PORT`, and `&view=cards` or
`&view=map` to show one view). It also works against the running desktop app.
Map modes: `&mapMode=simTerrain|plain|off` overrides the desktop's mode;
`&simMap=fake` adds a stand-in sim map layer (a gradient, "bound" after 2 s)
and `&simMap=stuck` one that never binds (the fallback note after 10 s).
Without `simMap`, Sim terrain shows the Plain map with the note at once.
Open it from disk (file://): the server refuses pages from http(s) origins.

## Package

### Without fspackagetool (recommended; MSFS can stay closed)

```
pnpm --filter @smuggler/efb pack:community
```

- This builds, then writes the Community package to
  `apps/efb/community-out/Packages/placeholder-smuggler-efb/` (gitignored), plus
  an empty `community-out/PackagesMetadata/placeholder-smuggler-efb/`, the same
  tree fspackagetool writes. It never starts MSFS and never needs the SDK.
- The package's only asset group is a plain **Copy**, so fspackagetool compiles
  nothing for it. `scripts/community-package.mjs` does what fspackagetool does
  for it: copies `dist/` to `html_ui/efb_ui/efb_apps/SmugglerEfbApp/`, gives the
  copies one build time, and writes `layout.json` (each file's lower-cased path,
  size and date as a Windows FILETIME) and `manifest.json` (from the package
  definition, plus the sim version fields and the total size).
- It was checked against the user's fspackagetool build of 2026-12-03: from the
  same files and build time it writes a byte-identical package
  (`test/community-package.test.ts`; that build's `layout.json`,
  `manifest.json` and tree are kept in `test/fixtures/reference-package/`).
- **No file needs fspackagetool today.** If the package definition ever gets an
  asset group that is not `Copy` (models, textures, anything fspackagetool
  compiles to `.spb` or similar) or reads another folder, the script refuses and
  names the group; use the fspackagetool route below then.
- The three manifest values that come from the sim version
  (`minimum_game_version` 1.9.24, `minimum_compatibility_version` 9.21.0.251,
  `builder`) are copied from that reference build. They are minimums, so newer
  sims load the package.

### With fspackagetool (only if the script refuses)

```
pnpm --filter @smuggler/efb package
```

- This builds, stages `msfs/` and `dist/` into `package-build/`, and runs the
  SDK's `fspackagetool.exe`. Both `package-build/` and `package-out/` are gitignored.
- The SDK folder comes from env `MSFS2024_SDK`, falling back to `C:\MSFS 2024 SDK`.
- Output: `apps/efb/package-out/Packages/placeholder-smuggler-efb/`.

**Close MSFS 2024 first.** In MSFS 2024, `fspackagetool.exe` doesn't compile
on its own. It starts `FlightSimulator2024.exe` in a `BuildAssetPackages` mode
(a partial sim instance) and waits for it to finish.

## Install into the sim (manual; the scripts never do this)

1. Close MSFS 2024.
2. Copy the folder `apps/efb/community-out/Packages/placeholder-smuggler-efb`
   (or, if you used fspackagetool, `apps/efb/package-out/Packages/placeholder-smuggler-efb`)
   into your MSFS 2024 Community folder, so that the Community folder holds
   `placeholder-smuggler-efb\layout.json`. If an older copy is already there,
   delete it first (don't merge folders). To find the Community folder:
   - **Steam**: usually `%APPDATA%\Microsoft Flight Simulator 2024\Packages\Community`.
   - **MS Store**: usually `%LOCALAPPDATA%\Packages\Microsoft.Limitless_8wekyb3d8bbwe\LocalCache\Packages\Community`.
   - **Custom install path**: check `InstalledPackagesPath` in `UserCfg.opt`.
3. Start the desktop app, then MSFS 2024, and load a flight.
4. Open the tablet. The app is called "Dark Strip" (the name comes from packages/content).
   The package folder keeps its old name, `placeholder-smuggler-efb`, so an
   update replaces the old copy instead of adding a second package.
5. To remove the app, delete that folder from Community.

## Debugging

- Use the Coherent GT debugger from the SDK (see the SDK docs, "Coherent GT
  Debugger"). The page is under
  `coui://html_ui/efb_ui/efb_apps/SmugglerEfbApp/`.
- The desktop app logs refused requests (wrong Host or a web Origin) with the
  `[efb]` prefix.

## Layout

| Path | Purpose |
|---|---|
| `src/SmugglerEfbApp.tsx` | App + AppView (structure from the SDK template); the class name is the app id |
| `src/link/efb-link.ts` | Transport: WebSocket first, polling fallback, backoff (pure) |
| `src/link/browser-io.ts` | Real WebSocket / XMLHttpRequest / timers for Coherent |
| `src/format.ts` | Turns the link state into display text (strings from packages/content) |
| `src/cards/cards.ts` | The M8 cards as rows (career, job, route status, performance, cargo) and the radar ceiling line (pure) |
| `src/map/` | Moving map: projection, trail recorder, display list (pure) and canvas drawing |
| `src/views/` | Plain-DOM views for the cards and the map, shared by the app and the harness |
| `harness/`, `build-harness.mjs` | Browser harness for the cards and the map (dev only) |
| `build.mjs` | esbuild + Sass + PostCSS bundle, adapted from the template's build.js |
| `msfs/` | fspackagetool project and package definition |
| `scripts/community-package.mjs` | Builds the Community package without fspackagetool (`pack:community`) |
| `scripts/package.mjs` | Stages and runs fspackagetool |
