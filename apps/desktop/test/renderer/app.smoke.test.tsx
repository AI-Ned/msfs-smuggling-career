import { AIRCRAFT_TEXT, HANGAR_TEXT, balance, catalogAircraftById, BACKSTORY_CARDS, TUTORIAL_TEXT, DB_RECOVERY_TEXT, DB_STATUS_TEXT, FACTIONS, LEVEL_TEXT, ONBOARDING_TEXT, PILOT_TEXT, PORTRAITS, LOGBOOK_TEXT, MAP_TERRAIN_TEXT, MAP_TEXT, MISSIONS_TEXT, MONEY_TEXT, RUN_TEXT, SIDEBAR_TABS, SIM_STATUS_TEXT, TELEMETRY_TEXT, TEMPLATE_TEXT, PICKUP_TEXT } from '@smuggler/content';
import { INITIAL_SIM_STATUS, TUTORIAL_JOB_ID, type AircraftState, type OwnedAircraftView, type RentOffer, type TutorialRoute, type TutorialView, type AppInfo, type BoardState, type CareerIdentity, type DbRecoveryOffer, type LogbookRow, type CrashReport, type Debrief, type PublicRunState, type SimStatus, type TelemetrySample } from '@smuggler/shared';
import { fleetOrderOptions } from '@smuggler/engine';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AircraftPanel, RentModal } from '../../src/renderer/src/aircraft/AircraftPanel';
import { HangarView } from '../../src/renderer/src/aircraft/HangarTab';
import { App } from '../../src/renderer/src/App';
import { LogbookView } from '../../src/renderer/src/career/CareerTab';
import { Onboarding } from '../../src/renderer/src/career/Onboarding';
import { PortraitView } from '../../src/renderer/src/career/PortraitView';
import { RecoveryDialog } from '../../src/renderer/src/career/RecoveryDialog';
import {
  airportDataTooltip,
  fmtDateTimeUtc,
  fmtBonus,
  fmtDistanceNm,
  fmtDistanceTenthNm,
  fmtKgWithLb,
  fmtUsd,
  fmtXp,
  fmtXpDelta,
} from '../../src/renderer/src/format';
import { MapView, type MapViewApi } from '../../src/renderer/src/map/MapView';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { LevelBadge } from '../../src/renderer/src/career/LevelBadge';
import { MoneyChip } from '../../src/renderer/src/career/MoneyChip';
import { CrashPanel } from '../../src/renderer/src/run/CrashPanel';
import { DebriefPanel, fuelHelpText } from '../../src/renderer/src/run/DebriefPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';
import { HandlerMessagePanel, TutorialFailurePanel } from '../../src/renderer/src/run/TutorialPanels';
import { StoryCards } from '../../src/renderer/src/career/StoryCards';
import { startFailureText, TutorialCard } from '../../src/renderer/src/missions/TutorialCard';
import { SimStatusChip } from '../../src/renderer/src/SimStatusChip';
import { TelemetryReadout } from '../../src/renderer/src/TelemetryReadout';

// Render smoke test without a DOM: server-side rendering runs the component
// tree once (effects do not run), which catches render-time crashes and checks
// the shell's static structure.
describe('App shell (render smoke test)', () => {
  it('renders the status bar, all 11 sidebar tabs and the DB indicator', () => {
    const html = renderToString(<App api={undefined} />);
    expect(html).toContain('Dark Strip');
    expect(html).not.toContain('working title');
    for (const tab of SIDEBAR_TABS) expect(html).toContain(`>${tab.label}</button>`);
    expect(SIDEBAR_TABS).toHaveLength(11);
    expect(html).toContain(DB_STATUS_TEXT.checking);
    expect(DB_STATUS_TEXT.checking).toBe('DB: checking...');
  });

  it('starts with "Sim: not connected" (the sim is not running at launch)', () => {
    const html = renderToString(<App api={undefined} />);
    expect(SIM_STATUS_TEXT.disconnected).toBe('Sim: not connected');
    expect(html).toContain(SIM_STATUS_TEXT.disconnected);
  });

  it('puts the map next to the readout on the Map tab', () => {
    const html = renderToString(<App api={undefined} initialTab="map" />);
    expect(html).toContain(`aria-label="${MAP_TEXT.regionLabel}"`);
    expect(html).toContain(MAP_TEXT.follow);
    expect(renderToString(<App api={undefined} initialTab="career" />)).not.toContain(MAP_TEXT.regionLabel);
  });

  it('shows the live readout panel on the Map tab only', () => {
    expect(renderToString(<App api={undefined} initialTab="map" />)).toContain(TELEMETRY_TEXT.heading);
    expect(renderToString(<App api={undefined} initialTab="career" />)).not.toContain(TELEMETRY_TEXT.heading);
  });
});

const CONNECTED: SimStatus = { ...INITIAL_SIM_STATUS, state: 'connected', simName: 'SunRise' };

const SAMPLE: TelemetrySample = {
  receivedAtMs: 0,
  latDeg: 47.45,
  lonDeg: -122.31,
  altMslFt: 4500,
  altAglFt: 4067,
  headingTrueDeg: 90,
  groundSpeedKt: 142,
  verticalSpeedFpm: -600,
  gForce: 1.02,
  onGround: false,
  touchdownNormalVelocityFpm: 180,
  simRate: 4,
  fuelTotalKg: 136,
  windSpeedKt: 22,
  visibilityM: 4828,
  precip: 'rain',
  simZuluMs: Date.UTC(2026, 10, 29, 12, 34, 56),
  title: 'Generic Trainer',
  liveryName: null,
  atcModel: 'MODEL',
  paused: true,
  pauseEx1Flags: 4,
};

describe('SimStatusChip', () => {
  it('shows each connection state', () => {
    expect(renderToString(<SimStatusChip status={INITIAL_SIM_STATUS} />)).toContain(SIM_STATUS_TEXT.disconnected);
    expect(renderToString(<SimStatusChip status={{ ...INITIAL_SIM_STATUS, state: 'connecting' }} />)).toContain(
      SIM_STATUS_TEXT.connecting,
    );
    expect(renderToString(<SimStatusChip status={CONNECTED} />)).toContain(SIM_STATUS_TEXT.connected);
  });
});

describe('TelemetryReadout', () => {
  it('asks to connect the sim when disconnected', () => {
    const html = renderToString(<TelemetryReadout status={INITIAL_SIM_STATUS} sample={SAMPLE} />);
    expect(html).toContain(TELEMETRY_TEXT.notConnected);
  });

  it('waits for the first sample once connected', () => {
    const html = renderToString(<TelemetryReadout status={CONNECTED} sample={null} />);
    expect(html).toContain(TELEMETRY_TEXT.waiting);
  });

  it('renders the sample with display units', () => {
    const html = renderToString(<TelemetryReadout status={CONNECTED} sample={SAMPLE} />);
    expect(html).toContain('47.4500° N, 122.3100° W');
    expect(html).toContain('-600 fpm');
    expect(html).toContain('180 fpm');
    expect(html).toContain('×4.00');
    expect(html).toContain('3.0 sm'); // 4828 m
    expect(html).toContain('2026-11-29 12:34:56Z');
    expect(html).toContain('Generic Trainer');
    expect(html).toContain(`${TELEMETRY_TEXT.yes} (4)`);
    expect(html).toContain(TELEMETRY_TEXT.precip.rain);
  });

  it('lists SimVars the sim rejected', () => {
    const html = renderToString(
      <TelemetryReadout status={{ ...CONNECTED, unsupportedVars: ['LIVERY NAME'] }} sample={SAMPLE} />,
    );
    expect(html).toContain('LIVERY NAME');
  });
});

// Without a DOM, effects do not run: MapLibre is never imported and no WebGL
// context is requested, so this only checks the static markup renders.
describe('MapView (render smoke test, no WebGL)', () => {
  it('renders the container, FOLLOW toggle (off) and the loading message', () => {
    const html = renderToString(<MapView sample={SAMPLE} />);
    expect(html).toContain('class="map-canvas"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain(MAP_TEXT.loading);
  });

  it('renders the NAVAIDS layer toggle, on by default', () => {
    const html = renderToString(<MapView sample={SAMPLE} />);
    expect(html).toContain(`title="${MAP_TEXT.navaidsOnTitle}">${MAP_TEXT.navaids}</button>`);
    expect(html).toMatch(/class="map-toggle active" aria-pressed="true"[^>]*>NAVAIDS</);
    // The basemap note only appears once the map knows the file is missing.
    expect(html).not.toContain(MAP_TEXT.basemapMissing);
  });

  it('shows no TERRAIN toggle until the map knows the terrain tiles loaded (M4 item 4)', () => {
    const noTiles: MapViewApi = {
      getBasemapStatus: async () => ({ available: false, maxZoom: null, build: null, glyphs: false }),
      readBasemap: async () => null,
      readGlyphs: async () => null,
      getMapLayers: async () => ({ markers: { discoveredIdents: [], locationIdent: null }, job: null }),
      getMapAirport: async () => null,
      onMapUpdated: () => () => {},
      charterTravel: () => Promise.reject(new Error('not used in this test')),
      onTravelUpdated: () => () => {},
      onMarketUpdated: () => () => {},
      getTerritory: () => Promise.reject(new Error('not used in this test')),
      onTerritoryUpdated: () => () => {},
      getTerrainStatus: async () => ({ available: false, maxZoom: null, tileSize: null }),
      readTerrainTile: async () => null,
      getOnlineSettings: () => Promise.reject(new Error('not used in this test')),
      onOnlineUpdated: () => () => {},
      getLivePlayers: () => Promise.reject(new Error('not used in this test')),
    };
    const html = renderToString(<MapView sample={SAMPLE} api={noTiles} />);
    expect(html).not.toContain(`>${MAP_TERRAIN_TEXT.toggle}</button>`);
    expect(html).toContain(`>${MAP_TEXT.navaids}</button>`);
  });
});

describe('airportDataTooltip (DB indicator tooltip line)', () => {
  it('shows the OurAirports source date and row counts', () => {
    expect(
      airportDataTooltip({ ok: true, path: 'x', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 28152, runwayCount: 33677 }),
    ).toBe('Airport data: OurAirports 2026-11-29 · 28,152 airports, 33,677 runways');
  });

  it('shows the error when airports.db could not be opened', () => {
    expect(airportDataTooltip({ ok: false, path: 'x', error: 'unable to open database file' })).toBe(
      'Airport data unavailable: unable to open database file',
    );
  });
});

const BOARD_STATE: BoardState = {
  originSource: 'devDefault',
  validating: true,
  error: null,
  fleetOrders: { selected: 'any', options: fleetOrderOptions(1) },
  board: {
    fleetOrder: 'any',
    widenedToNm: null,
    shortBecause: null,
    origin: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines Intl', latDeg: 41.53, lonDeg: -93.66 },
    level: 1,
    unlockedTiers: [1],
    refreshCounter: 0,
    band: { minNm: 15, maxNm: 100 },
    targetSize: 12,
    shortfallReason: 'fewDestinations',
    jobs: [
      {
        id: 'KDSM-0-0-ZZGI',
        slot: 0,
        starter: true,
        tier: 1,
        commodityId: 't1-herb-bales',
        cargoKg: 60,
        requiredClass: 1,
        origin: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines Intl', latDeg: 41.53, lonDeg: -93.66 },
        destination: { ident: 'ZZGI', code: 'ZZGI', name: 'Synthetic Strip', latDeg: 41.2, lonDeg: -94.4 },
        distanceNm: 44.6,
        payoutUsd: 1234,
        xp: 245,
        payVariance: 1,
        validation: 'msfs',
      },
      {
        id: 'KDSM-0-1-ZZLONG7',
        slot: 1,
        starter: false,
        tier: 1,
        commodityId: 't1-grey-phones',
        cargoKg: 96,
        requiredClass: 1,
        origin: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines Intl', latDeg: 41.53, lonDeg: -93.66 },
        destination: { ident: 'ZZLONG7', code: 'ZZLONG7', name: 'Long Code Field', latDeg: 42.5, lonDeg: -93.5 },
        distanceNm: 80.2,
        payoutUsd: 2500,
        xp: 441,
        payVariance: 1,
        validation: 'notValidated',
      },
    ],
  },
};

describe('Missions tab (render smoke test)', () => {
  it('shows the loading state inside the app shell without the preload bridge', () => {
    const html = renderToString(<App api={undefined} initialTab="missions" />);
    expect(html).toContain(MISSIONS_TEXT.heading);
    expect(html).toContain(MISSIONS_TEXT.loading);
    expect(html).toContain(MISSIONS_TEXT.refresh);
  });

  it('renders job cards with cargo, tier, payout, XP, kg (lb), class, destination, distance and badges', () => {
    const html = renderToString(<MissionBoardView state={BOARD_STATE} onRefresh={() => {}} />);
    expect(html).toContain('Herb Bales');
    expect(html).toContain('Grey-Market Phones');
    expect(html).toContain('>T1<');
    expect(html).toContain('$1,234');
    expect(html).toContain('245 XP');
    expect(html).toContain('60 kg (132 lb)');
    expect(html).toContain('Class 1 · Light Single');
    expect(html).toContain('ZZGI');
    expect(html).toContain('Synthetic Strip');
    expect(html).toContain('45 nm');
    expect(html).toContain(MISSIONS_TEXT.starter);
    expect(html).toContain(`>${MISSIONS_TEXT.validation.msfs}<`);
    expect(html).toContain(`>${MISSIONS_TEXT.validation.notValidated}<`);
    expect(html).toContain(MISSIONS_TEXT.validating);
    expect(html).toContain(MISSIONS_TEXT.originSource.devDefault);
    expect(html).toContain(MISSIONS_TEXT.shortfall.fewDestinations(2, 12));
    expect(html.match(/class="badge starter"/g)).toHaveLength(1);
  });

  it('shows an error from main', () => {
    const html = renderToString(<MissionBoardView state={{ ...BOARD_STATE, board: null, error: 'airports.db is not available' }} />);
    expect(html).toContain(MISSIONS_TEXT.error('airports.db is not available'));
  });
});

describe('mission formatters', () => {
  it('converts kg to lb at the UI edge and rounds', () => {
    expect(fmtKgWithLb(100)).toBe('100 kg (220 lb)');
    expect(fmtUsd(12345.6)).toBe('$12,346');
    expect(fmtXp(550)).toBe('550 XP');
    expect(fmtDistanceNm(99.5)).toBe('100 nm');
  });
});

const JOB = BOARD_STATE.board!.jobs[0]!;

const RUN_STATE: PublicRunState = {
  active: { job: JOB, acceptedAtMs: 0, forced: true, status: 'airborne', crashed: true, stopsEnRoute: 1, firstTakeoffAtMs: 0 },
  status: 'airborne',
  liveDistanceNm: 12.34,
  lastDebrief: null,
  lastCrash: null,
  career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 70, level: 2, title: 'Errand Flyer', arcLabel: 'On the Hook', xpIntoLevel: 10, xpToNext: 93 },
  tutorial: null,
  mission: null,
  modifierStatus: null,
  modifierExplainer: null,
  divertCall: null,
  templateCall: null,
  templateChecklist: null,
  radarStatus: null,
};

// §18.3 [C] example in the §18.6 row order: 30 base + butter 8 + fuel 0 + efficient 3 = 41 XP.
const DEBRIEF: Debrief = {
  jobId: JOB.id,
  originCode: 'KDSM',
  destinationCode: 'ZZGI',
  completedAtMs: 1,
  baseXp: 30,
  rows: [
    { kind: 'base', xp: 30 },
    { kind: 'landing', grade: 'butter', vsFpm: 45, bonus: 0.25, xp: 8 },
    { kind: 'fuel', grade: 'notGraded', burnKg: null, expectedKg: null, ratio: null, bonus: 0, xp: 0 },
    { kind: 'time', grade: 'efficient', airborneSec: 1800, benchmarkSec: 2400, bonus: 0.1, xp: 3 },
  ],
  totalXp: 41,
  cashUsd: 640,
  debtRepaidUsd: 0,
  loanRepaidUsd: 0,
  toCashUsd: 640,
  levelUp: null,
  aircraftWear: null,
};

describe('Active run banner (render smoke test)', () => {
  it('shows route codes, payout, XP, live distance, the step checklist and ABANDON', () => {
    const html = renderToString(<RunBanner state={RUN_STATE} onAbandon={() => {}} />);
    expect(html).toContain(RUN_TEXT.banner.heading);
    expect(html).toContain(RUN_TEXT.banner.route('KDSM', 'ZZGI'));
    expect(html).toContain('$1,234');
    expect(html).toContain('245 XP');
    expect(html).toContain(RUN_TEXT.banner.toGo('12.3 nm'));
    for (const step of RUN_TEXT.steps) expect(html).toContain(`>${step.label}</li>`);
    expect(html).toMatch(/class="done"[^>]*>Accepted<\/li>/);
    expect(html).toMatch(/class="current" aria-current="step">Airborne<\/li>/);
    expect(html).toContain(RUN_TEXT.banner.crashed);
    expect(html).toContain(RUN_TEXT.banner.forced);
    expect(html).toContain(RUN_TEXT.banner.stopsEnRoute(1));
    expect(html).toContain(RUN_TEXT.banner.abandon);
  });

  it('shows an unknown distance, and nothing without an active run', () => {
    expect(renderToString(<RunBanner state={{ ...RUN_STATE, liveDistanceNm: null }} />)).toContain(RUN_TEXT.banner.toGoUnknown);
    expect(renderToString(<RunBanner state={{ ...RUN_STATE, active: null, status: null }} />)).toBe('');
    expect(renderToString(<RunBanner state={null} />)).toBe('');
  });
});

describe('Debrief panel (render smoke test)', () => {
  it('the fuel row shows "Used X of ~Y expected", its grade and the "?" baseline tooltip from balance', () => {
    const rows = DEBRIEF.rows.map((r) =>
      r.kind === 'fuel' ? { kind: 'fuel' as const, grade: 'efficient' as const, burnKg: 9.6, expectedKg: 14.67, ratio: 9.6 / 14.67, bonus: 0.05, xp: 1 } : r,
    );
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, rows }} />);
    const t = RUN_TEXT.debrief;
    expect(html).toContain(t.detail.fuel('10 kg', '15 kg'));
    expect(html).toContain('+5%');
    expect(html).toContain(`aria-label="${t.fuelHelpLabel}"`);
    // The tooltip states the baseline with balance's numbers (10 min overhead, +5%, ×1.3, 30%).
    const help = fuelHelpText();
    expect(help).toBe(t.fuelHelp('10 min', '+5%', '×1.3', '30%'));
    expect(html).toContain('10 min for taxi, climb and approach');
  });

  it('a WASTEFUL fuel row is labelled; a debrief row of the replaced remaining-fuel shape still renders its grade', () => {
    const t = RUN_TEXT.debrief;
    const wasteful = DEBRIEF.rows.map((r) => (r.kind === 'fuel' ? { ...r, grade: 'wasteful' as const, burnKg: 30, expectedKg: 15, ratio: 2 } : r));
    expect(renderToString(<DebriefPanel debrief={{ ...DEBRIEF, rows: wasteful }} />)).toContain(t.grades.wasteful);
    // An old-shape row ({ grade: 'good', remainingFraction }) as an older build would have sent it.
    const legacyRow = { kind: 'fuel', grade: 'good', remainingFraction: 0.25, bonus: 0.05, xp: 1 } as unknown as Debrief['rows'][number];
    const legacy = DEBRIEF.rows.map((r) => (r.kind === 'fuel' ? legacyRow : r));
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, rows: legacy }} />);
    expect(html).toContain(t.grades.good);
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('NaN');
  });

  it('shows base, landing, time, fuel, total XP, cash and CONTINUE', () => {
    const html = renderToString(<DebriefPanel debrief={DEBRIEF} onContinue={() => {}} />);
    const t = RUN_TEXT.debrief;
    for (const label of [t.rows.base, t.rows.landing, t.rows.time, t.rows.fuel, t.total, t.cash, t.continue]) expect(html).toContain(label);
    expect(html).toContain(t.grades.butter);
    expect(html).toContain(t.grades.efficient);
    expect(html).toContain(t.grades.notGraded);
    expect(html).toContain('+25%');
    expect(html).toContain('+8 XP');
    expect(html).toContain('+3 XP');
    expect(html).toContain('41 XP');
    expect(html).toContain('$640');
    expect(html).toContain(t.detail.vs('45 fpm'));
    expect(html).toContain(t.detail.time('30 min', '40 min'));
    // No class pace row below L22 (M8 item 4b): the debrief has no classRate.
    expect(html).not.toContain(t.rows.classRate);
  });

  it('the class pace row (M8 item 4b, from L22): rate and class from content, the XP it added', () => {
    const t = RUN_TEXT.debrief;
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, totalXp: 67, classRate: { aircraftClass: 3, rate: 1.64, xp: 26 } }} />);
    expect(html).toContain(t.rows.classRate);
    expect(html).toContain(t.detail.classRate(`${RUN_TEXT.units.multiplier}1.64`, MISSIONS_TEXT.aircraftClass(3)));
    expect(html).toContain('+26 XP');
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('NaN');
  });
});

const CRASH: CrashReport = {
  jobId: JOB.id,
  originCode: 'KDSM',
  destinationCode: 'ZZGI',
  cause: 'hardLanding',
  crashedAtMs: 2,
  distanceToDestinationNm: 0.42,
  jobFailed: true,
  tier: 2,
  payoutUsd: 1_000,
  crashMultiplier: 1.5,
  penaltyUsd: 1_500,
  fromCashUsd: 400,
  debtAddedUsd: 1_100,
  rentalDamage: null,
  aircraftWear: null,
};

describe('Crash report and crash debt (render smoke test)', () => {
  const t = RUN_TEXT.crash;

  it('a failed job shows the cause, distance, payout × tier multiplier, penalty, cash part and debt added', () => {
    const html = renderToString(<CrashPanel crash={CRASH} onContinue={() => {}} />);
    expect(html).toContain(t.heading);
    expect(html).toContain(t.jobFailed);
    expect(html).toContain(t.failedText('3 nm'));
    expect(html).toContain(t.causes.hardLanding);
    expect(html).toContain('0.4 nm');
    expect(html).toContain(t.multiplier(2));
    expect(html).toContain('×1.5');
    for (const usd of ['$1,000', '$1,500', '$400', '$1,100']) expect(html).toContain(usd);
    expect(html).toContain(t.debtNote);
    expect(html).toContain(t.continue);
  });

  it('a crash away from the destination says the job is still on, with no penalty rows', () => {
    const html = renderToString(
      <CrashPanel crash={{ ...CRASH, cause: 'midAir', jobFailed: false, distanceToDestinationNm: 12.3, penaltyUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 }} />,
    );
    expect(html).toContain(t.jobStillOn);
    expect(html).toContain('You crashed more than 3 nm from the destination. No penalty: the job is still on'); // SSR escapes the apostrophe later on
    expect(html).toContain(t.causes.midAir);
    expect(html).not.toContain(t.penalty);
    expect(html).not.toContain(t.debtNote);
  });

  it('the header money chip shows cash, and DEBT only while crash debt is owed', () => {
    const debt = renderToString(<MoneyChip career={{ ...RUN_STATE.career, cashUsd: 0, crashDebtUsd: 1_100 }} />);
    expect(debt).toContain('$0');
    expect(debt).toContain(MONEY_TEXT.debt('$1,100'));
    const clear = renderToString(<MoneyChip career={{ ...RUN_STATE.career, cashUsd: 2_345 }} />);
    expect(clear).toContain('$2,345');
    expect(clear).not.toContain('DEBT');
    expect(renderToString(<MoneyChip career={null} />)).toBe('');
  });

  it('the debrief shows the payout waterfall when a payout paid off crash debt', () => {
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, debtRepaidUsd: 200, toCashUsd: 440 }} />);
    expect(html).toContain(RUN_TEXT.debrief.debtRepaid);
    expect(html).toContain('$200');
    expect(html).toContain(RUN_TEXT.debrief.toCash);
    expect(html).toContain('$440');
    expect(renderToString(<DebriefPanel debrief={DEBRIEF} />)).not.toContain(RUN_TEXT.debrief.debtRepaid);
  });

  it('the banner crash mark explains the job is still on', () => {
    const html = renderToString(<RunBanner state={RUN_STATE} />);
    expect(html).toContain(RUN_TEXT.banner.crashed);
    expect(html).toContain('the job is still on');
  });
});

describe('Level-up and level badge (render smoke test)', () => {
  it('the debrief shows rows in the landing → fuel → time order and no level-up line without one', () => {
    const html = renderToString(<DebriefPanel debrief={DEBRIEF} />);
    const t = RUN_TEXT.debrief;
    expect(html.indexOf(t.rows.landing)).toBeLessThan(html.indexOf(t.rows.fuel));
    expect(html.indexOf(t.rows.fuel)).toBeLessThan(html.indexOf(t.rows.time));
    expect(html).not.toContain(LEVEL_TEXT.levelUp.heading);
  });

  it('the debrief shows the level-up line with the new unlocks by label', () => {
    const levelUp = { fromLevel: 7, toLevel: 8, title: 'Contraband Pilot', unlockIds: ['tier.2', 'class.2'] };
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, levelUp }} />);
    expect(html).toContain(LEVEL_TEXT.levelUp.heading);
    expect(html).toContain(LEVEL_TEXT.levelUp.line(7, 8, 'Contraband Pilot'));
    expect(html).toContain('Tier 2 cargo, Light Twin aircraft');
  });

  it('the badge shows "LVL n · title" and the XP bar; MAX at the cap; nothing without a career', () => {
    const html = renderToString(<LevelBadge career={RUN_STATE.career} />);
    expect(html).toContain(LEVEL_TEXT.badge(2, 'Errand Flyer'));
    expect(html).toContain('aria-valuenow="11"');
    expect(html).toContain(LEVEL_TEXT.progress('10', '93'));
    const maxed = renderToString(<LevelBadge career={{ ...RUN_STATE.career, level: 50, xpToNext: null, xpIntoLevel: 1234 }} />);
    expect(maxed).toContain(LEVEL_TEXT.maxed('1,234'));
    expect(renderToString(<LevelBadge career={null} />)).toBe('');
  });
});

describe('Job card ACCEPT (render smoke test)', () => {
  it('ACCEPT is enabled with a handler and no active run', () => {
    const html = renderToString(<MissionBoardView state={BOARD_STATE} onAccept={() => {}} />);
    expect(html.match(/<button type="button" class="accept" title="[^"]*">ACCEPT<\/button>/g)).toHaveLength(2);
  });

  it('ACCEPT is disabled while a run is active', () => {
    const html = renderToString(<MissionBoardView state={BOARD_STATE} onAccept={() => {}} runActive />);
    expect(html).toContain(RUN_TEXT.acceptBlockedTitle);
    expect(html.match(/class="accept"[^>]*disabled=""/g)).toHaveLength(2);
  });

  it('shows the WRONG LOCATION confirm on the pending job only', () => {
    const away = renderToString(<MissionBoardView state={BOARD_STATE} onAccept={() => {}} pending={{ jobId: JOB.id, distanceNm: 42.04 }} />);
    expect(away).toContain(RUN_TEXT.wrongLocation.heading);
    expect(away).toContain(RUN_TEXT.wrongLocation.away('KDSM', '42.0 nm'));
    expect(away).toContain(RUN_TEXT.wrongLocation.acceptAnyway);
    expect(away.match(/class="wrong-location"/g)).toHaveLength(1);
    const unknown = renderToString(<MissionBoardView state={BOARD_STATE} pending={{ jobId: JOB.id, distanceNm: null }} />);
    expect(unknown).toContain(RUN_TEXT.wrongLocation.unknown('KDSM').replace("'", '&#x27;')); // React escapes the apostrophe
  });
});

describe('run formatters', () => {
  it('formats bonuses, XP deltas and tenths of a nm', () => {
    expect(fmtBonus(0.25)).toBe('+25%');
    expect(fmtBonus(-0.05)).toBe('−5%');
    expect(fmtBonus(0)).toBe('0%');
    expect(fmtXpDelta(8)).toBe('+8 XP');
    expect(fmtXpDelta(-2)).toBe('−2 XP');
    expect(fmtXpDelta(0)).toBe('0 XP');
    expect(fmtDistanceTenthNm(2.96)).toBe('3.0 nm');
  });
});

const LOG_BASE: LogbookRow = {
  id: 1,
  jobId: 'job-1',
  outcome: 'completed',
  originCode: 'KDSM',
  destinationCode: 'KAMW',
  tier: 1,
  distanceNm: 26.4,
  acceptedAtMs: 0,
  takeoffAtMs: 1,
  landingAtMs: 2,
  stopAtMs: 3,
  endedAtMs: Date.UTC(2026, 10, 30, 10, 15),
  landingGrade: 'butter',
  timeGrade: 'notTimed',
  fuelGrade: 'good',
  vsFpm: 45,
  xp: 41,
  payoutUsd: 512,
  debtRepaidUsd: 0,
  crashCause: null,
  crashPenaltyUsd: 0,
};

describe('Career tab: logbook (render smoke test)', () => {
  it('the Career tab shows the logbook (empty without the preload bridge)', () => {
    const html = renderToString(<App api={undefined} initialTab="career" />);
    expect(html).toContain(`aria-label="${LOGBOOK_TEXT.label}"`);
    expect(html).toContain(LOGBOOK_TEXT.empty);
  });

  it('lists rows in the order given (newest first) with outcome, grades, XP, payout and penalty', () => {
    const rows: LogbookRow[] = [
      // M3 task 3a: a Pickup Run that reached its buyer without the load.
      { ...LOG_BASE, id: 5, jobId: 'pk-x', outcome: 'pickupMissing', destinationCode: 'KDSM', landingGrade: null, timeGrade: null, fuelGrade: null, xp: 0, payoutUsd: 0, pickupCode: 'KPKP' },
      // M3 task 2b: a scripted operation that failed at its destination, logged under its name.
      { ...LOG_BASE, id: 4, jobId: 'op-x', outcome: 'opFailed', destinationCode: 'KDSM', landingGrade: null, timeGrade: null, fuelGrade: null, xp: 0, payoutUsd: 0, templateId: 'x', templateName: 'Operation Synthetic' },
      { ...LOG_BASE, id: 3, jobId: 'job-3', outcome: 'abandoned', destinationCode: 'KOTM', landingGrade: null, timeGrade: null, fuelGrade: null, xp: 0, payoutUsd: 0 },
      { ...LOG_BASE, id: 2, jobId: 'job-2', outcome: 'crashFailed', destinationCode: 'KIOW', landingGrade: null, timeGrade: null, fuelGrade: null, xp: 0, payoutUsd: 0, crashCause: 'hardLanding', crashPenaltyUsd: 1_500 },
      LOG_BASE,
    ];
    const html = renderToString(<LogbookView rows={rows} />);
    expect(html).not.toContain(LOGBOOK_TEXT.empty);
    const order = ['KOTM', 'KIOW', 'KAMW'].map((code) => html.indexOf(LOGBOOK_TEXT.route('KDSM', code)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const o of Object.values(LOGBOOK_TEXT.outcomes)) expect(html).toContain(o);
    expect(html).toContain(TEMPLATE_TEXT.logbookTag('Operation Synthetic'));
    expect(html).toContain(PICKUP_TEXT.logbookTag('KPKP'));
    expect(html).toContain(RUN_TEXT.debrief.grades.butter);
    expect(html).toContain(RUN_TEXT.debrief.grades.notTimed);
    // LOG_BASE carries a fuel grade of the replaced band ('good'): older rows still render.
    expect(html).toContain(RUN_TEXT.debrief.grades.good);
    expect(html).toContain('$1,500');
    expect(html).toContain('$512');
    expect(html).toContain('41 XP');
    expect(html).toContain(fmtDateTimeUtc(LOG_BASE.endedAtMs));
    expect(fmtDateTimeUtc(LOG_BASE.endedAtMs)).toBe('2026-11-30 10:15');
  });
});

describe('Career tab: logbook fuel grades', () => {
  it('renders the new grades and both legacy grades', () => {
    const rows: LogbookRow[] = [
      { ...LOG_BASE, id: 5, fuelGrade: 'efficient' },
      { ...LOG_BASE, id: 6, fuelGrade: 'wasteful' },
      { ...LOG_BASE, id: 7, fuelGrade: 'outside' },
      { ...LOG_BASE, id: 8, fuelGrade: 'good' },
    ];
    const html = renderToString(<LogbookView rows={rows} />);
    const g = RUN_TEXT.debrief.grades;
    for (const label of [g.efficient, g.wasteful, g.outside, g.good]) expect(html).toContain(label);
  });
});

describe('Save-file recovery dialog (render smoke test)', () => {
  const offer: DbRecoveryOffer = {
    reason: 'database disk image is malformed',
    backup: { fileName: 'player-20261130T100000000Z.db', takenAtMs: Date.UTC(2026, 10, 30, 10, 0) },
    backupsDir: 'C:\\Users\\pilot\\AppData\\Roaming\\desktop\\backups',
  };

  it('offers RESTORE BACKUP and NOT NOW, with the backup time and where the damaged file goes', () => {
    const html = renderToString(
      <RecoveryDialog offer={offer} onRestore={async () => ({ ok: false, error: 'x' })} onStartNew={async () => ({ ok: false, error: 'y' })} onDismiss={() => {}} />,
    );
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain(DB_RECOVERY_TEXT.heading);
    expect(html).toContain(DB_RECOVERY_TEXT.restore);
    expect(html).toContain(DB_RECOVERY_TEXT.notNow);
    expect(html).toContain(DB_RECOVERY_TEXT.backup('2026-11-30 10:00'));
    expect(html).toContain(DB_RECOVERY_TEXT.reason(offer.reason));
  });

  it('START NEW CAREER is offered only when there is no healthy backup', () => {
    const withBackup = renderToString(<RecoveryDialog offer={offer} onRestore={undefined} onStartNew={async () => ({ ok: true, damagedCopy: null })} onDismiss={() => {}} />);
    expect(withBackup).not.toContain(DB_RECOVERY_TEXT.startNew);
  });

  it('without a healthy backup there is nothing to restore; START NEW CAREER says where the damaged file goes', () => {
    const html = renderToString(
      <RecoveryDialog offer={{ ...offer, backup: null }} onRestore={undefined} onStartNew={async () => ({ ok: true, damagedCopy: null })} onDismiss={() => {}} />,
    );
    expect(html).toContain(DB_RECOVERY_TEXT.noBackup);
    expect(html).not.toContain(DB_RECOVERY_TEXT.restore);
    expect(html).toContain(DB_RECOVERY_TEXT.startNew);
    expect(html).toContain(DB_RECOVERY_TEXT.startNewNote(offer.backupsDir));
    expect(html).toContain(DB_RECOVERY_TEXT.notNow);
  });
});

const INFO_OK: AppInfo = {
  version: '0.0.1',
  userDataPath: 'C:/synthetic',
  db: { ok: true, schemaVersion: 3, path: 'C:/synthetic/player.db' },
  airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
};
const IDENTITY: CareerIdentity = {
  careerId: 'synthetic-career',
  factionId: FACTIONS[2].id,
  mode: 'challenging',
  pilotName: 'Sam Rivera',
  callsign: 'NIGHTJAR',
  portraitId: PORTRAITS[3].id,
  createdAtMs: Date.UTC(2026, 10, 30, 12, 0),
};

describe('Onboarding gate (render smoke test)', () => {
  it('with a healthy save and no career, onboarding shows instead of the dashboard', () => {
    const html = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={null} />);
    expect(html).toContain(`aria-label="${ONBOARDING_TEXT.label}"`);
    expect(html).toContain(ONBOARDING_TEXT.faction.heading);
    for (const f of FACTIONS) {
      expect(html).toContain(f.name);
      expect(html).toContain(f.blurb);
    }
    for (const tab of SIDEBAR_TABS) expect(html).not.toContain(`>${tab.label}</button>`);
  });

  it('with a career, the dashboard shows with the pilot chip and no onboarding', () => {
    const html = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} />);
    for (const tab of SIDEBAR_TABS) expect(html).toContain(`>${tab.label}</button>`);
    expect(html).not.toContain(ONBOARDING_TEXT.faction.heading);
    expect(html).toContain(PILOT_TEXT.chip(IDENTITY.callsign, FACTIONS[2].name));
  });

  it('a damaged save shows the dashboard (with its recovery dialog), never onboarding', () => {
    const damaged: AppInfo = {
      ...INFO_OK,
      db: { ok: false, schemaVersion: null, path: 'x', error: 'bad', recovery: { reason: 'bad', backup: null, backupsDir: 'b' } },
    };
    const html = renderToString(<App api={undefined} initialInfo={damaged} initialIdentity={null} />);
    expect(html).not.toContain(ONBOARDING_TEXT.faction.heading);
    expect(html).toContain(DB_RECOVERY_TEXT.startNew);
  });

  it('while the identity is still loading nothing jumps to onboarding', () => {
    expect(renderToString(<App api={undefined} initialInfo={INFO_OK} />)).not.toContain(ONBOARDING_TEXT.faction.heading);
  });
});

describe('Onboarding steps (render smoke test)', () => {
  it('faction step: NEXT is disabled until a faction is picked; the pick is marked', () => {
    const empty = renderToString(<Onboarding onCreate={undefined} onCreated={() => {}} />);
    expect(empty).toContain(`disabled="">${ONBOARDING_TEXT.next}</button>`);
    const picked = renderToString(<Onboarding onCreate={undefined} onCreated={() => {}} initialDraft={{ factionId: FACTIONS[1].id }} />);
    expect(picked).not.toContain(`disabled="">${ONBOARDING_TEXT.next}</button>`);
    expect(picked).toContain(ONBOARDING_TEXT.faction.selected);
    expect(picked).toContain(ONBOARDING_TEXT.faction.home(FACTIONS[1].homeLabel, FACTIONS[1].homeCode));
  });

  it('pilot step: name, callsign and every built-in portrait', () => {
    const html = renderToString(<Onboarding onCreate={undefined} onCreated={() => {}} initialStep="pilot" />);
    expect(html).toContain(ONBOARDING_TEXT.pilot.heading);
    expect(html).toContain(ONBOARDING_TEXT.pilot.name);
    expect(html).toContain(ONBOARDING_TEXT.pilot.callsign);
    for (const p of PORTRAITS) expect(html).toContain(`aria-label="${p.label}"`);
  });

  it('confirm step: the normalised summary, the permanent-faction warning and an enabled START CAREER', () => {
    const html = renderToString(
      <Onboarding
        onCreate={async () => ({ ok: false, reason: 'dbUnavailable' })}
        onCreated={() => {}}
        initialStep="confirm"
        initialDraft={{ factionId: FACTIONS[0].id, mode: 'normal', pilotName: ' Sam  Rivera ', callsign: 'nightjar', portraitId: PORTRAITS[0].id }}
      />,
    );
    expect(html).toContain(FACTIONS[0].name);
    expect(html).toContain('Sam Rivera');
    expect(html).toContain('NIGHTJAR');
    expect(html).toContain(ONBOARDING_TEXT.confirm.permanent);
    expect(html).toContain(`>${ONBOARDING_TEXT.confirm.create}</button>`);
    expect(html).not.toContain(`disabled="">${ONBOARDING_TEXT.confirm.create}</button>`);
  });

  it('portraits render as inline SVG; an unknown id draws an empty frame', () => {
    expect(renderToString(<PortraitView portraitId={PORTRAITS[0].id} />)).toContain('<circle');
    expect(renderToString(<PortraitView portraitId="nope" />)).not.toContain('<circle');
  });
});

// The first flight (M2 task 1b): backstory → tutorial card → debrief → handler card → dashboard.
// Effects don't run in renderToString, so each stage is rendered from the state main would push.
describe('First flight flow (render smoke test)', () => {
  const faction = FACTIONS[2];
  const ROUTE: TutorialRoute = {
    origin: { ident: faction.tutorialRoute.originCode, code: faction.tutorialRoute.originCode, name: 'Synthetic Origin Field', latDeg: 48, lonDeg: 1.4 },
    destination: { ident: faction.homeCode, code: faction.homeCode, name: 'Synthetic Home Field', latDeg: 48.75, lonDeg: 2.1 },
    distanceNm: 54.6,
    ceilingFtAgl: 1200,
    ceilingGraceSec: 15,
    rewardUsd: 500,
    baseXp: 30,
    cargoKg: 50,
  };
  const pending: TutorialView = { status: 'pending', attempts: 0, route: ROUTE, ceiling: null, lastFailure: null };
  const idleRun: PublicRunState = { ...RUN_STATE, active: null, status: null, liveDistanceNm: null, tutorial: pending };
  const tutorialJob = { ...JOB, id: TUTORIAL_JOB_ID, origin: ROUTE.origin, destination: ROUTE.destination, payoutUsd: 500, xp: 30 };
  const activeRun = (ceiling: TutorialView['ceiling']): PublicRunState => ({
    ...RUN_STATE,
    active: { job: tutorialJob, acceptedAtMs: 0, forced: false, status: 'airborne', crashed: false, stopsEnRoute: 0, firstTakeoffAtMs: 0 },
    tutorial: { ...pending, status: 'active', attempts: 1, ceiling },
  });

  it('1. backstory cards: our own hook, the faction flavour, then the route and the ceiling', () => {
    const first = renderToString(<StoryCards identity={IDENTITY} onDone={() => {}} />);
    expect(first).toContain(BACKSTORY_CARDS[0]!.heading);
    expect(first).toContain(TUTORIAL_TEXT.story.next);
    const flavourCard = renderToString(<StoryCards identity={IDENTITY} onDone={() => {}} initialIndex={2} />);
    expect(flavourCard).toContain(faction.name);
    const last = renderToString(<StoryCards identity={IDENTITY} onDone={() => {}} initialIndex={BACKSTORY_CARDS.length - 1} />);
    expect(last).toContain(faction.tutorialRoute.originCode);
    expect(last).toContain(faction.homeCode);
    expect(last).toContain('1,200 ft');
    expect(last).toContain(TUTORIAL_TEXT.story.begin);
  });

  it('2. the Missions tab shows the tutorial card instead of the board: route, ceiling, "position at ORIGIN", START; no skip', () => {
    const html = renderToString(<App api={undefined} initialTab="missions" initialInfo={INFO_OK} initialIdentity={IDENTITY} initialRun={idleRun} />);
    expect(html).toContain(TUTORIAL_TEXT.card.heading);
    expect(html).toContain(TUTORIAL_TEXT.card.positionAt(ROUTE.origin.code));
    expect(html).toContain(TUTORIAL_TEXT.card.route(ROUTE.origin.code, ROUTE.destination.code));
    expect(html).toContain(TUTORIAL_TEXT.card.ceiling('1,200 ft'));
    expect(html).toContain('$500');
    expect(html).toContain('30 XP');
    expect(html).toContain('50 kg (110 lb)');
    expect(html).toContain(TUTORIAL_TEXT.cargoLabel);
    expect(html).toContain(`>${TUTORIAL_TEXT.card.start}</button>`);
    expect(html).not.toContain(MISSIONS_TEXT.heading);
    expect(html.toLowerCase()).not.toContain('skip');
    // Unresolvable route: says so, no START.
    const missing = renderToString(<TutorialCard view={{ ...pending, route: null }} />);
    expect(missing).toContain(TUTORIAL_TEXT.card.routeUnavailable);
    expect(missing).not.toContain(`>${TUTORIAL_TEXT.card.start}</button>`);
  });

  it('3. during the attempt the banner shows the live ceiling: OK below, a warning above', () => {
    const below = renderToString(<RunBanner state={activeRun({ aglFt: 850, airborne: true, above: false, aboveSec: 0 })} />);
    expect(below).toContain(TUTORIAL_TEXT.ceiling.ok('850 ft', '1,200 ft'));
    const above = renderToString(<RunBanner state={activeRun({ aglFt: 1450, airborne: true, above: true, aboveSec: 6.4 })} />);
    expect(above).toContain(TUTORIAL_TEXT.ceiling.warning('1,450 ft', '6', '15'));
    expect(above).toContain('role="alert"');
    expect(renderToString(<RunBanner state={activeRun({ aglFt: 0, airborne: false, above: false, aboveSec: 0 })} />)).toContain(
      TUTORIAL_TEXT.ceiling.onGround('1,200 ft'),
    );
    expect(renderToString(<TutorialCard view={{ ...pending, status: 'active', attempts: 1 }} />)).toContain(TUTORIAL_TEXT.card.activeNote);
  });

  it('a failed attempt shows its notice (no penalty) and the card offers RETRY', () => {
    const failed: PublicRunState = { ...idleRun, tutorial: { ...pending, attempts: 1, lastFailure: { cause: 'spotted', atMs: 5, aboveSec: 15.5 } } };
    const html = renderToString(<App api={undefined} initialTab="missions" initialInfo={INFO_OK} initialIdentity={IDENTITY} initialRun={failed} />);
    expect(html).toContain(TUTORIAL_TEXT.failure.spottedHeading);
    expect(html).toContain(TUTORIAL_TEXT.failure.noPenalty);
    expect(html).toContain(`>${TUTORIAL_TEXT.card.retry}</button>`);
    expect(html).toContain(TUTORIAL_TEXT.card.attempts(1));
    expect(renderToString(<TutorialFailurePanel failure={{ cause: 'crash', crashCause: 'midAir', atMs: 1 }} />)).toContain(TUTORIAL_TEXT.failure.crash);
  });

  it('4. arrival shows the debrief first (not the handler card yet)', () => {
    const debrief: Debrief = { ...DEBRIEF, jobId: TUTORIAL_JOB_ID, cashUsd: 500, toCashUsd: 500 };
    const done: PublicRunState = { ...idleRun, status: 'complete', lastDebrief: debrief, tutorial: { ...pending, status: 'completed', attempts: 1 } };
    const html = renderToString(<App api={undefined} initialTab="missions" initialInfo={INFO_OK} initialIdentity={IDENTITY} initialRun={done} />);
    expect(html).toContain(`aria-label="${RUN_TEXT.debrief.label}"`);
    expect(html).toContain('41 XP');
    expect(html).not.toContain(TUTORIAL_TEXT.handler.starterHeading);
  });

  it('5. then the handler card: the welcome in the handler voice and the starter aircraft note', () => {
    const html = renderToString(<HandlerMessagePanel factionId={faction.id} onContinue={() => {}} />);
    expect(html).toContain(TUTORIAL_TEXT.handler.heading(faction.handlerName));
    expect(html).toContain(faction.story.welcome.replace(/'/g, '&#x27;'));
    // The starter note names the owned C152 and where it is parked (the faction home).
    expect(html).toContain(TUTORIAL_TEXT.handler.starterNote('Cessna 152', faction.homeCode));
    expect(catalogAircraftById(balance.aircraft.starterCatalogId)?.name).toBe('Cessna 152');
    expect(html).toContain(TUTORIAL_TEXT.handler.continue);
  });

  it('6. then the dashboard: with the tutorial completed the Missions tab is the board again', () => {
    const open: PublicRunState = { ...idleRun, tutorial: { ...pending, status: 'completed', attempts: 1 } };
    const html = renderToString(<App api={undefined} initialTab="missions" initialInfo={INFO_OK} initialIdentity={IDENTITY} initialRun={open} />);
    expect(html).toContain(MISSIONS_TEXT.heading);
    expect(html).toContain(MISSIONS_TEXT.loading);
    expect(html).not.toContain(TUTORIAL_TEXT.card.heading);
    for (const tab of SIDEBAR_TABS) expect(html).toContain(`>${tab.label}</button>`);
  });

  it('START refusals read as plain sentences', () => {
    const st = idleRun;
    expect(startFailureText({ ok: false, reason: 'notAtOrigin', distanceNm: 12.34, state: st }, 'LFOC')).toBe(TUTORIAL_TEXT.startFailure.notAtOrigin('LFOC', '12.3 nm'));
    expect(startFailureText({ ok: false, reason: 'notAtOrigin', distanceNm: null, state: st }, 'LFOC')).toBe(TUTORIAL_TEXT.startFailure.positionUnknown('LFOC'));
    expect(startFailureText({ ok: false, reason: 'notOnGround', distanceNm: null, state: st }, 'LFOC')).toBe(TUTORIAL_TEXT.startFailure.notOnGround);
  });
});

describe('Aircraft status chip and rent confirmation (render smoke test; M2 task 2a)', () => {
  const STARTER = { id: 'starter-1', catalogId: 'cessna-152', locationCode: 'ZHOM', acquiredAtMs: 1, source: 'starterGrant', condition: { engine: 100, gear: 100, airframe: 100 } };
  const STARTER_VIEW: OwnedAircraftView = {
    ...STARTER,
    name: 'Cessna 152',
    label: 'airworthy',
    repairQuote: { engine: 0, gear: 0, airframe: 0, all: 0 },
    resaleUsd: 6_600,
    sale: { proceedsUsd: 6_600, debtRepaidUsd: 0, toCashUsd: 6_600 },
    saleBlocked: null,
    onActiveRun: false,
  };
  const base: AircraftState = {
    recognition: { state: 'notConnected' },
    mapping: null,
    assignableIds: ['cessna-152', 'cessna-172'],
    owned: [],
    canRemap: false,
    customAircraft: [],
  };
  const esc = (text: string) => text.replace(/'/g, '&#x27;');

  it('Not connected: the chip says so, no ASSIGN; owned aircraft are on the Hangar tab (M2 task 2c), not here', () => {
    const html = renderToString(<AircraftPanel state={{ ...base, owned: [STARTER_VIEW] }} />);
    expect(html).toContain(AIRCRAFT_TEXT.notConnected);
    expect(html).not.toContain(`>${AIRCRAFT_TEXT.assign}</button>`);
    expect(html).not.toContain(HANGAR_TEXT.location('ZHOM'));
    const hangar = renderToString(<HangarView state={{ ...base, owned: [STARTER_VIEW] }} />);
    expect(hangar).toContain('Cessna 152');
    expect(hangar).toContain(HANGAR_TEXT.location('ZHOM'));
    expect(renderToString(<HangarView state={null} />)).toContain(HANGAR_TEXT.empty);
  });

  it('Recognised: name and class, REASSIGN; an assigned aircraft also offers REMOVE ASSIGNMENT', () => {
    const byPattern = renderToString(
      <AircraftPanel state={{ ...base, canRemap: true, recognition: { state: 'recognised', catalogId: 'cessna-172', via: 'pattern', title: 'Cessna Skyhawk', livery: null } }} />,
    );
    expect(byPattern).toContain(AIRCRAFT_TEXT.recognised('Cessna 172 Skyhawk', MISSIONS_TEXT.aircraftClass(1)));
    expect(byPattern).not.toContain(AIRCRAFT_TEXT.unassign);
    // REASSIGN for a pattern-recognised aircraft (the 2a carry-over), listing the other assignable aircraft.
    expect(byPattern).toContain(`>${AIRCRAFT_TEXT.reassign}</button>`);
    expect(byPattern).toContain('<option value="cessna-152">Cessna 152</option>');
    expect(byPattern).not.toContain('<option value="cessna-172">');
    const byMapping = renderToString(
      <AircraftPanel state={{ ...base, canRemap: true, recognition: { state: 'recognised', catalogId: 'cessna-172', via: 'mapping', title: 'Addon', livery: 'Red' } }} onUnassign={() => {}} />,
    );
    expect(byMapping).toContain(AIRCRAFT_TEXT.viaMapping);
    expect(byMapping).toContain(`>${AIRCRAFT_TEXT.unassign}</button>`);
    expect(byMapping).toContain(`>${AIRCRAFT_TEXT.reassign}</button>`);
  });

  it('Unrecognised: the title and livery, an ASSIGN dropdown of the unlocked catalogue, COPY NAME', () => {
    const html = renderToString(
      <AircraftPanel
        state={{ ...base, canRemap: true, recognition: { state: 'unrecognised', title: 'Payware Bushplane Mk2', livery: 'Yellow' } }}
        onAssign={() => {}}
        onCopy={() => {}}
        onCreateCustom={() => {}}
      />,
    );
    expect(html).toContain(AIRCRAFT_TEXT.unrecognised);
    expect(html).toContain(`>${AIRCRAFT_TEXT.createCustom}</button>`);
    expect(html).toContain(AIRCRAFT_TEXT.title('Payware Bushplane Mk2'));
    expect(html).toContain(AIRCRAFT_TEXT.livery('Yellow'));
    expect(html).toContain('<option value="cessna-152">Cessna 152</option>');
    expect(html).toContain('<option value="cessna-172">Cessna 172 Skyhawk</option>');
    expect(html).not.toContain('diamond-da62');
    expect(html).toContain(`>${AIRCRAFT_TEXT.assign}</button>`);
    expect(html).toContain(`>${AIRCRAFT_TEXT.copyName}</button>`);
    expect(html).toContain('role="alert"');
  });

  it('a refused assignment shows why', () => {
    const html = renderToString(<AircraftPanel state={base} failure="airborne" />);
    expect(html).toContain(esc(AIRCRAFT_TEXT.failure.airborne));
  });

  it('the rent modal: fee, no refund, the owned alternative, confirm; disabled with the cash shown when it can not be afforded', () => {
    const offer: RentOffer = { catalogId: 'cessna-172', rentUsd: 190, ownedAlternative: STARTER };
    const html = renderToString(<RentModal offer={offer} cannotAfford={false} cashUsd={500} onConfirm={() => {}} onCancel={() => {}} />);
    expect(html).toContain(`aria-label="${RUN_TEXT.rent.label}"`);
    expect(html).toContain(esc(RUN_TEXT.rent.body('Cessna 172 Skyhawk', '$190')));
    expect(html).toContain(RUN_TEXT.rent.alternative('Cessna 152', 'ZHOM'));
    expect(html).toContain(`>${RUN_TEXT.rent.confirm('$190')}</button>`);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>RENT FOR/);
    const short = renderToString(<RentModal offer={{ ...offer, ownedAlternative: null }} cannotAfford cashUsd={120} onConfirm={() => {}} />);
    expect(short).toContain(RUN_TEXT.rent.cannotAfford('$120'));
    expect(short).toMatch(/<button[^>]*disabled[^>]*>RENT FOR \$190<\/button>/);
    expect(short).not.toContain(RUN_TEXT.rent.alternative('Cessna 152', 'ZHOM'));
  });

  it('the Missions board shows the aircraft chip (not connected until main answers)', () => {
    const open: PublicRunState = { ...RUN_STATE, active: null, status: null, tutorial: null };
    const html = renderToString(<App api={undefined} initialTab="missions" initialInfo={INFO_OK} initialIdentity={IDENTITY} initialRun={open} />);
    expect(html).toContain(`aria-label="${AIRCRAFT_TEXT.label}"`);
    expect(html).toContain(AIRCRAFT_TEXT.notConnected);
  });

  it('every new accept refusal has a sentence', () => {
    for (const reason of [
      'aircraftNotConnected',
      'aircraftUnrecognised',
      'classLocked',
      'classTooLow',
      'overweight',
      'rentNotConfirmed',
      'cannotAffordRent',
      'aircraftGrounded',
    ] as const) {
      expect(RUN_TEXT.failure[reason].length).toBeGreaterThan(10);
    }
  });

  it('owned aircraft show condition, label, REPAIR per worn part, REPAIR ALL and SELL (M2 task 2b; on the Hangar tab since 2c)', () => {
    const worn: OwnedAircraftView = {
      ...STARTER_VIEW,
      condition: { engine: 100, gear: 45.4, airframe: 0 },
      label: 'grounded',
      repairQuote: { engine: 0, gear: 360, airframe: 660, all: 1_020 },
      resaleUsd: 1_980,
      sale: { proceedsUsd: 1_980, debtRepaidUsd: 0, toCashUsd: 1_980 },
    };
    const html = renderToString(<HangarView state={{ ...base, owned: [worn] }} onRepair={() => {}} onSell={() => {}} />);
    expect(html).toContain(AIRCRAFT_TEXT.labels.grounded);
    expect(html).toContain(AIRCRAFT_TEXT.partCondition(AIRCRAFT_TEXT.parts.gear, '45%'));
    expect(html).toContain(AIRCRAFT_TEXT.partCondition(AIRCRAFT_TEXT.parts.airframe, '0%'));
    expect(html).toContain(`>${AIRCRAFT_TEXT.repair(AIRCRAFT_TEXT.parts.gear, '$360')}</button>`);
    expect(html).toContain(`>${AIRCRAFT_TEXT.repair(AIRCRAFT_TEXT.parts.airframe, '$660')}</button>`);
    expect(html).not.toContain(AIRCRAFT_TEXT.repair(AIRCRAFT_TEXT.parts.engine, '$0'));
    expect(html).toContain(`>${AIRCRAFT_TEXT.repairAll('$1,020')}</button>`);
    expect(html).toContain(`>${AIRCRAFT_TEXT.sell('$1,980')}</button>`);
    // A new aircraft offers no repairs; one flying the active run has every button disabled.
    const fresh = renderToString(<HangarView state={{ ...base, owned: [STARTER_VIEW] }} onRepair={() => {}} onSell={() => {}} />);
    expect(fresh).toContain(AIRCRAFT_TEXT.labels.airworthy);
    expect(fresh).not.toContain('REPAIR');
    const flying = renderToString(
      <HangarView state={{ ...base, owned: [{ ...worn, onActiveRun: true, sale: null, saleBlocked: 'runActive' }] }} onRepair={() => {}} onSell={() => {}} />,
    );
    expect(flying).toContain(AIRCRAFT_TEXT.onActiveRun);
    expect(flying).toMatch(/<button[^>]*disabled[^>]*>SELL \$1,980<\/button>/);
    expect(flying).toMatch(/<button[^>]*disabled[^>]*>REPAIR ALL \$1,020<\/button>/);
    // A refused repair or sale says why.
    expect(renderToString(<HangarView state={base} hangarFailure={{ reason: 'cannotAfford', message: null }} />)).toContain(esc(AIRCRAFT_TEXT.hangarFailure.cannotAfford));
  });
});

describe('Aircraft wear and rental damage rows (render smoke test; M2 task 2b)', () => {
  it('the debrief shows an "Aircraft wear" row for an owned aircraft, none otherwise', () => {
    const wear = { ownedAircraftId: 'starter-1', crash: false, wear: { engine: 0.75, gear: 10, airframe: 0.2 } };
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, aircraftWear: wear }} />);
    expect(html).toContain(RUN_TEXT.debrief.aircraftWear);
    expect(html).toContain(RUN_TEXT.debrief.wearDetail('0.8', '10.0', '0.2'));
    expect(renderToString(<DebriefPanel debrief={DEBRIEF} />)).not.toContain(RUN_TEXT.debrief.aircraftWear);
  });

  it('the crash report shows the rental damage fee (cash and debt parts) or the owned aircraft wear', () => {
    const t = RUN_TEXT.crash;
    const rental = renderToString(
      <CrashPanel crash={{ ...CRASH, fromCashUsd: 400, debtAddedUsd: 0, rentalDamage: { catalogId: 'cessna-172', feeUsd: 4_125, fromCashUsd: 0, debtAddedUsd: 4_125 } }} />,
    );
    expect(rental).toContain(t.rentalDamage('Cessna 172 Skyhawk'));
    expect(rental).toContain('$4,125');
    expect(rental).toContain(t.rentalDebtAdded);
    expect(rental).toContain(t.debtNote);
    const owned = renderToString(<CrashPanel crash={{ ...CRASH, aircraftWear: { ownedAircraftId: 'starter-1', crash: true, wear: { engine: 60, gear: 60, airframe: 60 } } }} />);
    expect(owned).toContain(t.aircraftWear);
    expect(owned).toContain(RUN_TEXT.debrief.wearDetail('60.0', '60.0', '60.0'));
    expect(owned).not.toContain(t.rentalDamage('Cessna 152'));
  });
});
