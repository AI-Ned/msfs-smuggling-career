/**
 * Dev harness (M8 EFB cards): runs the desktop app's real EFB server
 * (src/main/efb/efb-server.ts) without Electron or MSFS and feeds it a
 * SYNTHETIC flight, so the tablet's cards and moving map can be checked in a
 * normal browser (apps/efb `pnpm harness`, then open
 * apps/efb/harness-out/index.html?port=<port>).
 *
 * Everything here is made up: placeholder airports ZORG / ZDST / ZBIG with
 * invented coordinates, a placeholder career and a straight-line flight. Nothing
 * connects to the sim.
 *
 * Usage (from apps/desktop): pnpm efb:demo
 * Env: SMUGGLER_EFB_PORT (default 47652), EFB_DEMO_SPEEDUP (default 20: sim seconds per real second),
 * EFB_DEMO_CARGO (the cargo card: `trade` (default) a loaded hold on a trade run plus a stash, `hold` a loaded
 * hold and a stash, `empty` an empty hold and a stash, `none` no cargo card), EFB_DEMO_MISSION (`watched` (default)
 * a watched job with its radar ring, `op` a placeholder Special Op whose overfly and hold points and radius rings
 * the map draws, coloured by step status as the flight passes them), EFB_DEMO_MAP_MODE (the tablet map mode, deep
 * dive §13: `simTerrain` (default), `plain`, `off`, or `cycle` to step through them every 10 s).
 */
import {
  EFB_MAP_MODES,
  EFB_PORT_ENV,
  INITIAL_SIM_STATUS,
  isEfbMapMode,
  resolveEfbPort,
  type EfbCareerCard,
  type EfbCargoCard,
  type EfbMissionDetails,
  type LatLon,
  type TelemetrySample,
} from '@smuggler/shared';
import { createEfbServer } from '../src/main/efb/efb-server.ts';

const ORIGIN: LatLon = { latDeg: 41.53, lonDeg: -93.66 };
const DEST: LatLon = { latDeg: 42.1, lonDeg: -92.6 };
const RING_CENTRE: LatLon = { latDeg: 41.95, lonDeg: -92.85 };
const CRUISE_KT = 140;
const TICK_MS = 250;
const speedup = Number(process.env['EFB_DEMO_SPEEDUP'] ?? '20') || 20;
const port = resolveEfbPort(process.env[EFB_PORT_ENV]);
const demoMission = process.env['EFB_DEMO_MISSION'] ?? 'watched';

const NM_PER_DEG_LAT = 60;
function distanceNm(a: LatLon, b: LatLon): number {
  const dLat = (b.latDeg - a.latDeg) * NM_PER_DEG_LAT;
  const dLon = (b.lonDeg - a.lonDeg) * NM_PER_DEG_LAT * Math.cos((a.latDeg * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}
const LEG_NM = distanceNm(ORIGIN, DEST);
const HEADING = (Math.atan2((DEST.lonDeg - ORIGIN.lonDeg) * Math.cos((ORIGIN.latDeg * Math.PI) / 180), DEST.latDeg - ORIGIN.latDeg) * 180) / Math.PI;

const career: EfbCareerCard = {
  callsign: 'DEMO-1',
  level: 7,
  title: 'Placeholder Title',
  cashUsd: 12_345,
  crashDebtUsd: 0,
  loanUsd: 2_300,
  totalXp: 4_100,
  xpIntoLevel: 250,
  xpToNext: 1_000,
};

/** The cargo card (M8): placeholder goods and numbers, not computed by the engine. */
function demoCargo(mode: string): EfbCargoCard | null {
  if (mode === 'none') return null;
  const stash = { code: 'ZORG', name: 'Demo Origin Field', lines: [{ commodityId: 't1-untaxed-smokes', units: 6, kg: 72, costUsd: 1_380 }] };
  if (mode === 'empty') return { hold: { name: 'Demo Hauler', capacityKg: 450, loadKg: 0, lines: [] }, stash, trade: null };
  const hold = {
    name: 'Demo Hauler',
    capacityKg: 450,
    loadKg: 140,
    lines: [
      { commodityId: 't1-herb-bales', units: 12, kg: 120, costUsd: 4_100 },
      { commodityId: 't1-pressed-resin', units: 4, kg: 20, costUsd: 2_350 },
    ],
  };
  if (mode === 'hold') return { hold, stash, trade: null };
  return {
    hold,
    stash,
    trade: { buyer: { code: 'ZDST', name: 'Demo Destination Field' }, sale: { revenueUsd: 6_300, costUsd: 4_100, profitUsd: 2_200, partial: true }, flags: ['unpaved'], hot: false },
  };
}

/** The Special Op's overfly and hold points (EFB_DEMO_MISSION=op), placeholder fields near the route. */
const OVERFLY: LatLon = { latDeg: 41.78, lonDeg: -93.2 };
const HOLD: LatLon = { latDeg: 41.98, lonDeg: -92.85 };

/**
 * A placeholder Special Op's step list at flight progress `f` (0 → 1): depart, overfly ZOVR, hold at ZHLD, a
 * reveal, land. Statuses follow the progress the way the engine's runner would; the step after the reveal
 * would carry no point until it is done (nothing here comes after it but the landing).
 */
function demoTemplate(f: number, airborne: boolean): NonNullable<EfbMissionDetails['template']> {
  // Depart until airborne; the overfly until 35% of the way; the hold until 62%; then the reveal is done and the
  // landing is current.
  const index = !airborne && f === 0 ? 0 : f < 0.35 ? 1 : f < 0.62 ? 2 : 4;
  const status = (i: number) => (i < index ? 'done' : i === index ? 'current' : 'pending') as 'done' | 'current' | 'pending';
  const base = { minAglFt: null, maxAglFt: null, holdSec: null, distanceNm: null, heldSec: null };
  return {
    name: 'Demo Operation',
    steps: [
      { ...base, kind: 'depart', status: status(0), place: 'ZORG', radiusNm: null },
      { ...base, kind: 'overfly', status: status(1), place: 'ZOVR', radiusNm: 2, maxAglFt: 1_500, point: OVERFLY },
      { ...base, kind: 'hold', status: status(2), place: 'ZHLD', radiusNm: 3, holdSec: 180, point: HOLD },
      { ...base, kind: 'reveal', status: status(3), place: index > 3 ? 'ZDST' : null, radiusNm: null },
      { ...base, kind: 'land', status: status(4), place: 'ZDST', radiusNm: null },
    ],
  };
}

function mission(status: 'accepted' | 'airborne' | 'landed', heat: number, f = 0): EfbMissionDetails {
  if (demoMission === 'op') {
    return {
      jobId: 'DEMO-OP-ZORG',
      tier: 2,
      commodityId: 't1-herb-bales',
      origin: { code: 'ZORG', name: 'Demo Origin Field' },
      destination: { code: 'ZDST', name: 'Demo Destination Field' },
      distanceNm: Math.round(LEG_NM),
      cargoKg: 60,
      payoutUsd: 4_800,
      xp: 200,
      aircraft: null,
      fuel: { expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null, reserveMinutes: 45, contingencyFraction: 0.1 },
      timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
      requirements: [{ kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 }],
      template: demoTemplate(f, status === 'airborne'),
      route: { origin: ORIGIN, destination: DEST, pickup: null, status, departed: status !== 'accepted' },
    };
  }
  return {
    jobId: 'DEMO-ZORG-ZDST',
    tier: 2,
    commodityId: 't1-herb-bales',
    origin: { code: 'ZORG', name: 'Demo Origin Field' },
    destination: { code: 'ZDST', name: 'Demo Destination Field' },
    distanceNm: Math.round(LEG_NM),
    cargoKg: 60,
    payoutUsd: 1_640,
    xp: 30,
    aircraft: null,
    fuel: { expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null, reserveMinutes: 45, contingencyFraction: 0.1 },
    timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
    requirements: [{ kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 }],
    mode: 'challenging',
    radar: { siteCode: 'ZBIG', siteName: 'Demo Radar Field', centre: RING_CENTRE, radiusNm: 12, type: 'across' },
    radarStatus: { status: heat > 0 ? 'heat' : 'waiting', siteCode: 'ZBIG', heat, spottedMultiplier: 0.75 },
    route: { origin: ORIGIN, destination: DEST, pickup: null, status, departed: status !== 'accepted' },
  };
}

function sample(at: LatLon, airborne: boolean, simMs: number, fuelKg: number): TelemetrySample {
  return {
    receivedAtMs: Date.now(),
    latDeg: at.latDeg,
    lonDeg: at.lonDeg,
    altMslFt: airborne ? 2_400 : 950,
    altAglFt: airborne ? 1_450 : 0,
    headingTrueDeg: (HEADING + 360) % 360,
    groundSpeedKt: airborne ? CRUISE_KT : 0,
    verticalSpeedFpm: airborne ? 120 : 0,
    gForce: 1.01,
    onGround: !airborne,
    touchdownNormalVelocityFpm: null,
    simRate: 1,
    fuelTotalKg: fuelKg,
    windSpeedKt: 8,
    visibilityM: 10_000,
    precip: 'none',
    simZuluMs: simMs,
    title: 'Demo Aircraft',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
  };
}

const server = createEfbServer({ port, appVersion: 'demo', log: (m) => console.warn(m), onClientCount: (n) => console.info(`[efb-demo] ${n} client(s)`) });
const address = await server.listen();
console.info(`[efb-demo] EFB server on ${address.address}:${address.port} (synthetic flight, x${speedup})`);
server.updateStatus({ ...INITIAL_SIM_STATUS, state: 'connected', simName: 'demo', inFlight: true });
server.updateCareer(career);
server.updateCargo(demoCargo(process.env['EFB_DEMO_CARGO'] ?? 'trade'));
const demoMapMode = process.env['EFB_DEMO_MAP_MODE'] ?? 'simTerrain';
if (isEfbMapMode(demoMapMode)) server.updateMapMode(demoMapMode);
if (demoMapMode === 'cycle') {
  let i = 0;
  server.updateMapMode(EFB_MAP_MODES[0]);
  setInterval(() => {
    i = (i + 1) % EFB_MAP_MODES.length;
    const mode = EFB_MAP_MODES[i] ?? 'simTerrain';
    console.info(`[efb-demo] map mode: ${mode}`);
    server.updateMapMode(mode);
  }, 10_000);
}

const simStart = Date.UTC(2026, 11, 2, 14, 0, 0);
let simSec = 0;
const GROUND_SEC = 60;
setInterval(() => {
  simSec += (TICK_MS / 1000) * speedup;
  const flownNm = Math.max(0, simSec - GROUND_SEC) * (CRUISE_KT / 3600);
  const f = Math.min(1, flownNm / LEG_NM);
  // A gentle dog-leg north of the straight line, so the flown trail stands apart from the route.
  const bow = 0.08 * Math.sin(f * Math.PI);
  const at = { latDeg: ORIGIN.latDeg + (DEST.latDeg - ORIGIN.latDeg) * f + bow, lonDeg: ORIGIN.lonDeg + (DEST.lonDeg - ORIGIN.lonDeg) * f };
  const airborne = simSec > GROUND_SEC && f < 1;
  // A fixed heat while inside the ring: enough to show the heat line (the real heat model is the engine's).
  const heat = airborne && distanceNm(at, RING_CENTRE) <= 12 ? 0.4 : 0;
  server.updateMission(mission(airborne ? 'airborne' : f >= 1 ? 'landed' : 'accepted', heat, f));
  server.updateSample(sample(at, airborne, simStart + simSec * 1000, 120 - flownNm * 0.2));
  // Loop the demo flight a minute (sim time) after arriving.
  if (simSec > GROUND_SEC + (LEG_NM / CRUISE_KT) * 3600 + 60) simSec = 0;
}, TICK_MS);
