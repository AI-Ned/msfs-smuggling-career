# @smuggler/sim

Read-only SimConnect adapter for MSFS 2024, the flight-tracker state machine
and the telemetry fixture replayer/recorder (BUILD_PLAN §4).

## What is here

| File | Purpose |
|---|---|
| `src/simvars.ts` | The SimVars read, with their SimConnect units |
| `src/decode.ts` | Decodes a tagged `simObjectData` packet into `RawTelemetry` |
| `src/map-raw.ts` | `mapRawToSample()`: pure unit conversion to `TelemetrySample` (in `@smuggler/shared`) |
| `src/adapter.ts` | `SimConnectAdapter`: connect, auto-reconnect with backoff, stream samples, sample-rate switch |
| `src/open-node-simconnect.ts` | The real opener (`node-simconnect` `open()`, protocol KittyHawk) |
| `src/facility-decode.ts` | Airport facility definition, pure decoders for AIRPORT/RUNWAY packets, SURFACE → paved/unpaved/water |
| `src/facilities.ts` | `FacilitiesClient`: airport list, per-airport runway data, `nearestAirports()`, timeouts on injected timers |
| `src/sample-rate.ts` | `selectSampleRate()`: near-ground preset below 200 ft AGL, 1 Hz otherwise |
| `src/failures/failure-controller.ts` | `FailureController`: the ONLY write path to the sim (whitelisted failure key events, read-back-gated clears, pending-clear rows); see "Failures" below |
| `src/probe/failure-probe.ts`, `scripts/probe-failures.ts` | The user-run failure spike (`probe:failures`) |
| `src/probe/airport-probe.ts` | `runAirportProbe()`: the read-only airport probe (one connect attempt, one position, nearest airports) and its pure report formatter |
| `scripts/probe-airports.ts` | The `probe:airports` command (see "Airport probe" below) |
| `src/tracker/` | The pure flight tracker (also exported as `@smuggler/sim/tracker`); see below |

## Flight tracker (`src/tracker`, M1)

Pure TypeScript: no node-simconnect, electron or Node built-ins, no clock and
no randomness (`test/tracker-purity.test.ts`). Every threshold comes from
`balance.tracker` / `balance.crash` in `@smuggler/content`.

`FlightTracker.update(sample)` returns the `FlightEvent`s that sample caused:
`OffBlock`, `TakeoffDetected`, `TouchdownDetected`, `CrashDetected`, `GoAround`,
`Stopped` (carries the `FlightRecord`), `RejectedTakeoff` (ends a flight instead of
`Stopped`; see the table) and `NotTracked`. `disconnect(atMs)` and
`flush()` close a flight's loose ends.

States: `DISCONNECTED → PARKED → TAXI → TAKEOFF_ROLL → AIRBORNE → (GO_AROUND) → LANDED → STOPPED`.

| Rule | Implementation |
|---|---|
| Clocks | Wall ms = `receivedAtMs`. Sim ms = Σ interval × SIMULATION RATE of the earlier sample, skipping intervals that start on a paused sample. Rule durations and `simAirborneSec` use sim ms; only the touchdown window uses wall ms. |
| Off-block | Parked/stopped and GS ≥ 5 kt starts a flight. |
| Takeoff | Continuously airborne for > 3 s (sim) with GS > 40 kt. `atMs` is the liftoff sample; the mid-air grace starts there. A bounce restarts the clock. |
| Touchdown | On-ground edge. Peak G over samples within ±0.5 s (wall). VS = the first PLANE TOUCHDOWN NORMAL VELOCITY at or after the edge, inside the window, that differs from the last airborne sample's value (the variable keeps the previous landing's value until the sim updates it). Positive = descent (user-confirmed 2026-11-30). If it never changes in the window, the last airborne VERTICAL SPEED is used (`vsSource: 'verticalSpeed'`). |
| Touchdown plausibility guard | [D] A refreshed value is distrusted when it is > 600 fpm, > 3× the last airborne descent rate (a climb counts as 0) **and** the peak G is < 1.2 (all strict; `balance.tracker.touchdownVarSuspect*`). The last airborne VERTICAL SPEED is used instead (`vsSource: 'verticalSpeed'`), and the event carries `rejectedTouchdownVarFpm` for the log. Without a last airborne VS or a G peak the value stands. It can't hide a hard-landing crash, which needs G > 2.5. Why: on 2026-12-02 a King Air settling back onto the runway ~18 s after liftoff logged 4,178 fpm at 0.84 G. That is exactly 60 × 69.6, so the sim may have returned ~70 fpm in fpm instead of ft/s for that contact, or a stale/garbage value; unconfirmed. Normal landings were confirmed in M0. |
| Bounces | Every on-ground edge after a bounce re-arms the capture (its own `TouchdownDetected`) until Stopped or a go-around. [D] The flight keeps the worst touchdown (highest descent rate) for grading; `landingAtMs` and `fuelAtLandingKg` stay at the first edge. |
| Hard-landing crash | VS > 800 fpm and peak G > 2.5, both strict, checked on every touchdown (bounces included). |
| Mid-air crash | G > 5.0, airborne, > 10 s (sim) after liftoff. One crash per flight. |
| Go-around | After a touchdown (touch-and-go), or a low pass (below 200 ft AGL after being at/above it): VS > 300 fpm, airborne, for ≥ 10 s (sim). Cancels the landing (`landingAtMs`, `touchdown`, `fuelAtLandingKg` reset). |
| Stopped | After landing, on the ground with GS < 5 kt. Arrival checks use `isWithinArrival(pos, dest)` (3 nm, inclusive). |
| Rejected takeoff | User decision 2026-12-02 (option c). A stop with no crash, at or within **3 nm** of the flight's liftoff point (the confirmed takeoff's `takeoffPosition`), after strictly less than **60 s** airborne (sim time, `simAirborneSec`), emits `RejectedTakeoff` (with `distanceNm` and the `FlightRecord`) **instead of** `Stopped`. Both [D], `balance.tracker.rejectedTakeoffRadiusNm` (= the landing-discovery radius) and `rejectedTakeoffAirborneSecBelow`. It is not a landing: no discovery by landing, no board origin move, no stop en route, no run completion or failure; the run engine puts an airborne/landed run back to `accepted` and forgets a first-takeoff time this flight set (the logbook reads it). A flight joined in the air has no liftoff point, so it always ends with `Stopped`. Exactly 60 s, or a landing back at the origin after a real circuit, is an ordinary `Stopped`. Moving again starts a new flight (`OffBlock`). |
| Slew guard | Jump > GS × sim dt + 2 nm marks the flight `notTracked` (`NotTracked{reason:'slew'}`); events continue. Joining in the air and disconnects also set `notTracked`. |

Fixtures: `replay(fixture)` and `parseFixture(json)` (format in
`tools/telemetry-fixtures/README.md`). `FlightRecorder` buffers a flight in
that format; the desktop app writes it when `SMUGGLER_RECORD_TELEMETRY=1`.

## Read-only rule

Everything below is read-only; the single exception is the FailureController
(see "Failures"). The adapter only uses `open`, `addToDataDefinition`, `requestDataOnSimObject`,
`subscribeToSystemEvent` and `close`. `FacilitiesClient` adds three facility
*reads*: `requestFacilitiesListEx1`, `addToFacilityDefinition` and
`requestFacilityData`. The `SimReadHandle` type contains nothing else. `test/readonly-guard.test.ts` also scans `src/`,
`scripts/` and `apps/desktop/src/main` and fails on any write or control API
(`setDataOnSimObject`, `transmitClientEvent*`, `aICreate*`, `setSystemState`,
`weather*Set*`, and similar), and on any process launch (`child_process`,
`spawn`/`exec`/`fork`) in `src/` and `scripts/`.

`sim-write-api.json` is the node-simconnect write list (shared by that scan,
the root ESLint rule and `tools/lint-guards`). Its sibling
`efb-sim-write-api.json` is the same idea for code that runs inside MSFS (the
EFB tablet; see apps/efb/README.md): the forbidden forms, the SDK import
allowlist and the classified msfs-sdk 2.1.1 writers, each with a justification.

## Failures: the one write path (user-approved 2026-11-30)

BUILD_PLAN §0 approves one exception to the read-only rule: the opt-in
condition-based failures (M2). `src/failures/failure-controller.ts` is the only
file that may call `mapClientEventToSimEvent` and `transmitClientEvent`; the
guard test enforces that, checks that every key-event-shaped string in that
file is in its `FAILURE_EVENT_WHITELIST` (equal to `@smuggler/shared`
`FAILURE_EVENT_NAMES`), and keeps every other write API forbidden there too.

- Whitelist (MSFS 2024 SDK "Aircraft Miscellaneous Events", no parameter):
  `TOGGLE_ENGINE1..4_FAILURE`, `TOGGLE_ELECTRICAL_FAILURE`,
  `TOGGLE_HYDRAULIC_FAILURE`, `TOGGLE_VACUUM_FAILURE`, `TOGGLE_PITOT_BLOCKAGE`,
  `TOGGLE_STATIC_PORT_BLOCKAGE`, `TOGGLE_LEFT/RIGHT/TOTAL_BRAKE_FAILURE`.
- Read-back (a separate read-only data definition, period ONCE): `ENG FAILED:N`
  for the engines, `PARTIAL PANEL VACUUM` and `PARTIAL PANEL PITOT`. The other
  events have no trusted failure flag; the game never sets them, and the spike
  only observes `PARTIAL PANEL ELECTRICAL` / `PARTIAL PANEL ALTIMETER` next to them.
- Every failure set is recorded first (player.db `sim_failures`); `clearAll()`
  toggles one back only when its read-back shows it active (a toggle on a
  failure the sim already reset would SET it). Rows survive a disconnect or
  restart and are cleared on the next connect.
- Switched off until the spike: `balance.failures.confirmedEvents` is empty.

### Failure spike (the user runs it; agents never do)

```powershell
pnpm --filter @smuggler/sim probe:failures          # dry run: plan + current read-back, sends nothing
pnpm --filter @smuggler/sim probe:failures --send   # toggles each event on, reads back, toggles off, reads back
```

`--send` refuses unless connected, on the ground with the parking brake set
(`--airborne` overrides that explicitly). It prints a table (event, accepted,
read-back var, before/after/restored) and clears everything on exit, Ctrl+C
(after the current event's toggle back) and errors. Exit codes: 0 OK, 1 sim
not running, 2 bad argument, 3 failed, 4 refused.

## Airport probe (read-only, for the manual checks)

```powershell
pnpm --filter @smuggler/sim probe:airports
```

Start MSFS 2024 yourself and load into a flight first: the command never starts
the sim or any other process. It:

1. makes **one** connect attempt through `SimConnectAdapter` (15 s timeout, no retry);
2. reads one aircraft position (10 s timeout);
3. requests the sim's nearest-airports list (`FacilitiesClient`);
4. reads the 10 nearest within 100 nm with `getAirport`;
5. prints each airport's ident, name, distance (nm) and, per runway, the
   length in ft, the surface (category and raw SURFACE value) and lighted yes/no;
6. disconnects and exits 0.

Names come from `packages/airportdb/generated/airports.db`, opened read-only
with Node's built-in `node:sqlite` (the script passes `--experimental-sqlite`, which
Node 22.12 needs and later versions ignore; the sim data it reads has no names). Run
`pnpm --filter @smuggler/airportdb gen` first if the file is missing; the probe
still runs without it.

Exit codes: 0 OK; 1 "MSFS 2024 is not running or SimConnect is unreachable;
start the sim and re-run" (no stack trace); 2 connected but no aircraft
position (load into a flight); 3 any other failure (e.g. the connection dropped).

It runs on Node's type stripping like the airportdb generator. The workspace
sources import siblings as `./x.js`, so `scripts/register-ts-resolve.mjs`
registers a small resolve hook (`scripts/ts-resolve-hook.mjs`) that retries a
missing relative `.js` import as `.ts`. No extra dependency.

## Library and protocol

- `node-simconnect` 4.2.1 (pure TypeScript/JS, no native build). It is CommonJS,
  so the desktop app lists it in `dependencies` and electron-vite keeps it
  external. The main process loads it from `node_modules` at runtime.
- Protocol: `Protocol.KittyHawk`. The protocol argument is the *lowest* version
  the client needs, and it is forward compatible. Every call used here exists
  since FSX SP2, so KittyHawk works on MSFS 2024 and MSFS 2020. `SunRise` is
  only needed for 2024-only APIs. `LIVERY NAME` is a SimVar, not an API, so it
  doesn't need SunRise.
- Data is requested with `DATA_REQUEST_FLAG_TAGGED`. A SimVar the sim rejects
  is then just missing from the packet, instead of shifting every later value.
  Rejections arrive as `exception` events. The adapter maps their `sendId` back
  to the SimVar name and reports it in `SimStatus.unsupportedVars`, which the
  app shows under the readout.

## Sample rate

- `SAMPLE_RATE_CRUISE`: `SIMCONNECT_PERIOD_SECOND`, 1 Hz (the default).
- `SAMPLE_RATE_NEAR_GROUND`: `SIMCONNECT_PERIOD_SIM_FRAME` with `interval: 2`
  (every 3rd sim frame).
- `adapter.setSampleRate()` re-sends the request with the same IDs, which
  changes the period of the running request (SimConnect docs). The desktop sim
  service calls `selectSampleRate()` on every sample and switches only when it
  returns a different preset (AGL < 200 ft → near ground).

## Findings on MSFS 2024 (live probe, 2026-11-29)

These come from a read-only run of this adapter against MSFS 2024 running on the
dev machine. The sim reported `SunRise`, and the user aircraft was taxiing.

| Variable | Result |
|---|---|
| All 22 SimVars in `SIM_VARS` | Accepted (no exceptions) |
| `TITLE` | `AT802 Firefighting` |
| `LIVERY NAME` | `Firefighting 02 Adaptive` (MSFS 2024 SDK 1.1.1+). MSFS 2020 would reject it, which shows up in `unsupportedVars`. |
| `ATC MODEL` | `ATCCOM.AC_MODEL AT-802.0.text`: a localisation key, not a clean model name |
| `Pause_EX1` | Sent immediately on subscribe (`0` = not paused) |
| `Sim` event | `1` while in a flight |
| 1 Hz (`SECOND`) | 6 samples in 6 s |
| `SIM_FRAME`, interval 2 | 73 samples in 3 s, about 24 Hz (41 ms spacing). The rate depends on the sim's frame rate: about 10 Hz at 30 fps and 20 Hz at 60 fps. |
| `PLANE TOUCHDOWN NORMAL VELOCITY` | Read fine; it was `0` with no landing yet. **Positive on landing (a descent rate)**, confirmed by the user's M0 check on 2026-11-30. `touchdownNormalVelocityFpm` keeps the sign as reported. |
| Pause toggling, sim rate ×4 | Not exercised in the probe (they need user input in the sim) |

So far, nothing indicates that the BUILD_PLAN §9 fallback (a C#/C++ SimConnect
sidecar over stdio) is needed for telemetry. If the touchdown variable turns out
to be unusable after a landing (for example, always 0), there are two options:

1. Compute touchdown VS in the tracker from the last airborne `VERTICAL SPEED`
   samples at the near-ground rate.
2. Fall back to the sidecar.

Known community-reported quirks in the pause events, which is why both `Pause`
and `Pause_EX1` are read and `Pause_EX1` wins once it arrives:

- `Pause_EX1` values can be inverted with the keyboard Pause key.
- `Pause_EX1` can be 0 for an Esc-menu pause.
- Photo mode sends no pause event.

## Facilities (airports and runways)

`FacilitiesClient` shares the adapter's connection: wire it with
`new SimConnectAdapter({ …, onHandle: (h) => (h ? client.attach(h) : client.detach()) })`.

- `listAirports()`: `SimConnect_RequestFacilitiesList_EX1(AIRPORT)`, which lists the
  sim's facility cache around the user aircraft. The list can arrive in several
  packets (`entryNumber` of `outOf`); the client waits for all of them.
- `getAirport(ident, region)`: `SimConnect_RequestFacilityData` with one
  definition, `OPEN AIRPORT`, `LATITUDE`, `LONGITUDE`, `ALTITUDE`, `N_RUNWAYS`,
  `OPEN RUNWAY`, `HEADING`, `LENGTH`, `WIDTH`, `SURFACE`, `PRIMARY/SECONDARY_NUMBER`,
  `PRIMARY/SECONDARY_DESIGNATOR`, `EDGE_LIGHTS`, `CENTER_LIGHTS`, `CLOSE RUNWAY`,
  `CLOSE AIRPORT`. The sim sends one packet for the airport, one per runway, then
  `facilityDataEnd`.
- `nearestAirports(origin, radiusNm, count)`: list → `nearestWithin()` (haversine,
  `@smuggler/shared`) → `getAirport()` for each, one at a time. Per-airport
  failures go to `failed` and don't fail the call.
- Every request has a timeout on injected timers (`DEFAULT_FACILITY_TIMEOUT_MS`,
  10 s). A missing reply rejects with `kind: 'timeout'`, a lost connection with
  `'disconnected'`, a SimConnect exception (e.g. unknown ident) with `'rejected'`.
  `FacilityRequestError.notFound` is `true` only when the sim answered that very
  data request with an exception or with no airport record ("no such airport");
  the desktop board drops such destinations (M1 item 3).
  If the sim rejects a definition member, every data request fails with
  `'rejected'` naming the member, because the packet layout would be wrong.
- `lighted` is `true` when `EDGE_LIGHTS` or `CENTER_LIGHTS` is above 0 (NONE). It is
  `null` only if neither byte arrives.
- SURFACE → category: the MSFS 2024 docs page doesn't list the enum, so the values
  come from the MSFS 2020 page for the same member. Judgement calls are noted in
  `src/facility-decode.ts`, and `surfaceRaw` is kept.

### Findings on MSFS 2024 (live probe, 2026-11-29)

This was a read-only probe through `SimConnectAdapter` + `FacilitiesClient`
(protocol KittyHawk; the sim reported `SunRise`). The user aircraft was on the
ground at KBHM (Birmingham, AL, USA).

| Question | Result |
|---|---|
| Airports listed around the aircraft | **435** in the cache. The farthest was 177 nm away. Within 5 / 10 / 25 / 50 / 100 nm: 7 / 15 / 32 / 84 / 253. |
| `nearestAirports(pos, 25 nm, 10)` | 10 of 10 OK in **224 ms** total |
| `nearestAirports(pos, 200 nm, 100)` | 100 of 100 OK, 0 failed, in **2.1 s** |
| Request timing | List: **14 ms**. `getAirport`: median **20.5 ms** (min 18.5, max 25.6) over 20 sequential requests. |
| Every definition member accepted? | Yes, with no exceptions, including the 2024-only `EDGE_LIGHTS`/`CENTER_LIGHTS` under protocol KittyHawk |
| Packet layout | Airport payload 28 bytes (3 × f64 + i32). Runway payload **34 bytes** (3 × f32 + 5 × i32 + 2 × INT8), which confirms INT8 is packed as 1 byte. |
| Lighting exposed? | **Yes**, from `EDGE_LIGHTS` / `CENTER_LIGHTS` (INT8). Over the 100 nearest airports: 24 paved runways lit, 2 paved unlit, every grass, dirt and water runway unlit. |
| Surfaces seen | ASPHALT (4), CONCRETE (0), SHORT GRASS (5), DIRT (12), WATER FSX (2) |
| Airports outside the cache | `getAirport('KSEA')` and `getAirport('EGLL')` worked from Alabama in about 20 ms. **Data requests are not limited to the cache; only the list is.** |
| Unknown ident | `getAirport('NOPE1')` → SimConnect exception `ERROR` after about 19 ms, so it rejects with `'rejected'`. It doesn't hang. |

Sample runway record (KBHM, elevation 185.9 m):

```json
{ "designation": "24/06", "headingDeg": 235.36, "lengthM": 3654.13, "widthM": 43.22,
  "surface": "paved", "surfaceRaw": 4, "lighted": true }
```

Quirks:

- **Many listed "airports" have no runways**: 51 of the 100 nearest around KBHM,
  e.g. AL49, AL66, AL38. These are most likely heliports, which have helipads but
  no runways (`N_HELIPADS` isn't requested yet). The M1 pipeline must filter on
  `runways.length > 0`, or read helipads too.
- **Idents in the list are at most 5 characters under KittyHawk.** node-simconnect
  reads a 6-byte ICAO field for protocols before SunRise and 9 bytes from SunRise
  on. In the probe, lengths were 3 (44), 4 (333) and 5 (58). It isn't verified
  whether the sim has longer idents that KittyHawk would truncate or drop.
- Runway designation order follows the sim's primary end (e.g. `24/06`, not `06/24`).
- Some list entries have an empty `region` (e.g. `7GA1`). `getAirport` works
  without a region for airports.
- The list covers only the cache (about 180 nm here). A whole-world list needs
  `SimConnect_RequestAllFacilities`, which node-simconnect only allows with
  protocol SunRise. That isn't tried here.
