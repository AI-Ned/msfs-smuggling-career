# Dark Strip

**Dark Strip** is a free, open-source smuggling-career companion for
**Microsoft Flight Simulator 2024** (repository: `msfs-smuggling-career`).
A desktop app runs next to the sim, reads your flight (read-only) and
turns it into a career: take jobs, fly them in MSFS, land
well, get paid, and grow from a single-engine bush plane to a fleet. An
in-sim **EFB tablet app** shows the active job, a moving map and your career
without leaving the cockpit. Optional online features (leaderboards, a live
map, route share codes and multiplayer crews) use a hosted server and are off
by default.

The factions, characters and art are placeholders and may change.

## Features

- **Career**: a job board built from real airports, 50 levels, career arcs,
  reward cards, a loan, and a tutorial.
- **Flight tracking**: departure, en-route and landing checks against the
  live sim, with landing grades, crash rules and a fuel-efficiency grade.
- **Heat and radar**: radar rings, radar ceilings over real terrain, heat
  calls and diverts.
- **Aircraft**: buy, rent and maintain aircraft by class, with optional,
  opt-in in-sim failures based on aircraft condition.
- **Trade**: daily markets per airport, holds and stashes, trade runs.
- **Territory and rivals**: AI rival factions, turf wars, contested jobs.
- **Crew and labs**: hire a crew for dispatch runs, run labs and safehouses,
  and track it all in Finances.
- **Map**: an offline chart-style map with terrain shading, airports and
  navaids, an airspace overlay (openAIP), plus optional real VFR chart
  layers you download yourself.
- **EFB tablet app**: career, active job, route status, live performance,
  cargo and a moving map inside MSFS 2024.
- **Sandbox options** per career for free play (sandbox careers stay offline).
- **Online (optional)**: leaderboards, a live map, route share codes and
  multiplayer crews, on a hosted server the app uses by default (no setup
  beyond a display name). Crews is 18+ and in beta. All of it is opt-in and
  off by default.

## Requirements

- Windows 10 or 11, 64-bit.
- Microsoft Flight Simulator 2024 (the desktop app connects with
  SimConnect; the app also runs without the sim, for planning).
- About 1 GB of free disk space (the offline map and terrain data are
  bundled).

## Install from Releases

1. Open the [Releases page](https://github.com/AI-Ned/msfs-smuggling-career/releases)
   and download the latest `smuggler-setup-<version>.exe` (the Dark Strip
   installer; the file keeps the project's code name).
2. Run the installer. The installer is signed with a **self-signed**
   certificate, so Windows SmartScreen may warn that the publisher is
   unknown. Choose **More info**, then **Run anyway**. See
   [docs/RELEASING.md](docs/RELEASING.md) for how to check or trust the
   certificate.
3. Start **Dark Strip** from the Start menu. It checks GitHub Releases for
   updates at launch, downloads them in the background and installs them
   when you quit. You can turn the check off in **Settings**.
4. Install the EFB tablet app into MSFS 2024 (below).

Dark Strip was called "Smuggler (working title)" up to version 0.0.2. Those
installs update in place: your career stays where it was
(`%APPDATA%\Smuggler (working title)`), and the Start menu and desktop
shortcuts get the new name. If you pinned the old app to the taskbar and
the pin no longer starts it, unpin it and pin Dark Strip again.

## Installing the EFB tablet app

The EFB app is a separate MSFS 2024 package that goes into your Community
folder. If a release has an EFB package attached, unzip it into the
Community folder. Otherwise build it yourself. Both steps, and how to find
the Community folder, are in [apps/efb/README.md](apps/efb/README.md).

The tablet talks to the desktop app over `127.0.0.1` only (a local
WebSocket on this PC). Start the desktop app before you load a flight.

## Build from source

You need Node.js 22.12 or newer and pnpm (enabled with corepack). The data
steps download public data sets once and cache them in git-ignored folders.

```
corepack enable
pnpm install

# Generated data (downloaded and built locally; not committed)
pnpm --filter @smuggler/airportdb gen   # airports, runways and navaids (OurAirports)
pnpm --filter @smuggler/terrain gen     # terrain tiles (NOAA ETOPO 2022; large download)
pnpm --filter @smuggler/mapdata gen     # offline basemap extract and map labels (Protomaps / OpenStreetMap)
pnpm --filter @smuggler/mapdata gen:airspace   # airspace overlay (openAIP public exports; no account or key)

# Run and check
pnpm dev                 # the desktop app in development mode
pnpm lint                # ESLint
pnpm -r typecheck        # TypeScript
pnpm test                # unit and integration tests

# Build
pnpm --filter desktop build   # production build of the desktop app
pnpm dist                     # Windows installer in apps/desktop/release (never publishes)
pnpm --filter @smuggler/efb build   # the EFB tablet app bundle
```

`pnpm dev` and `pnpm --filter desktop build` run the airport step for you,
and use the terrain, map and airspace data when present. `pnpm dist` runs all
four.

To try the online features against a local server instead of the hosted one,
run `pnpm --filter @smuggler/server dev` (a local `wrangler dev`), then set
**Settings → Online → Server URL** to `http://127.0.0.1:8787`. **RESET TO
DEFAULT** there puts the hosted server back.

Releasing (signing, GitHub Releases and the update feed) is described in
[docs/RELEASING.md](docs/RELEASING.md).

Code comments cite internal design notes (deep dive §n, BUILD_PLAN) that are
not published.

### Repository layout

| Path | What it is |
|---|---|
| `apps/desktop` | The Electron desktop app (main, preload and renderer) |
| `apps/efb` | The MSFS 2024 EFB tablet app |
| `apps/server` | The optional online server (Cloudflare Worker; runs locally with `wrangler dev`) |
| `packages/engine` | The game rules, as pure TypeScript |
| `packages/content` | Game content and balance numbers |
| `packages/sim` | The read-only SimConnect adapter |
| `packages/airportdb`, `packages/terrain`, `packages/mapdata` | Data pipelines for airports, terrain, the basemap and the airspace overlay |
| `packages/shared` | Shared types, IPC contracts and the seeded RNG |
| `tools/` | Telemetry fixtures, lint guards and release scripts |

## Privacy

- Your career is stored only on your PC (`player.db` in the app's data
  folder). The log file stays on your PC too, with your user name, home
  folder and pilot names masked.
- **Online features are opt-in** and off by default. Nothing is sent to an
  online server until you switch them on in **Settings → Online**. The
  default server is `https://smuggler-online.pycrawl.workers.dev` (a
  Cloudflare Worker); you can set another one there. Sandbox
  careers never go online. **Remove me** in Settings deletes your data from
  the server. When online is on, Cloudflare sees your connection's IP
  address, as it would for any web request; the server does not store it.
- The SimConnect link only **reads** from the sim. The one exception is the
  optional in-sim failures feature, which you switch on yourself and which
  clears every failure it set.
- The update check asks GitHub for the latest release and sends nothing
  about you or your career. You can turn it off in Settings.

## Licence

[MIT](LICENSE), Copyright (c) 2026 AI-Ned.

## Third-party data and notices

The app bundles or uses public data and open-source libraries, including
OurAirports (public domain), NOAA ETOPO 2022 (public domain), OpenStreetMap
data via Protomaps (ODbL), Natural Earth (public domain), Noto Sans glyphs
(SIL OFL 1.1), MapLibre GL JS (BSD-3-Clause) and Electron (MIT). The
airspace overlay uses openAIP airspace data (CC BY-NC 4.0, non-commercial;
not covered by the MIT licence). Optional chart layers come from the FAA and
open flightmaps. Full licences and
attributions are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), which
also ships with the installer.

node-simconnect (LGPL-3.0-or-later) is shipped unmodified as a separate
module; the LGPL-3.0 and GPL-3.0 texts are in [licenses/](licenses/) and
ship with the installer.

Chart and map layers are **not for navigation**.

## Disclaimer

This is an independent fan project. It is not affiliated with, endorsed by
or connected to Microsoft, Asobo Studio or any other flight-sim product or
company. Microsoft Flight Simulator is a trademark of Microsoft Corporation.
All factions, characters and events in the game are fictional.
