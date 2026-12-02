import { RUN_TEXT, TRAVEL_TEXT } from '@smuggler/content';
import type { BoardState, CrashReport, CustomAircraft, Debrief, OwnedAircraftView, TravelDestinationView, TravelState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HangarView } from '../../src/renderer/src/aircraft/HangarTab';
import { rawNumber } from '../../src/renderer/src/aircraft/CustomAircraftForm';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { CrashPanel } from '../../src/renderer/src/run/CrashPanel';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { RelocateControl, TravelSection } from '../../src/renderer/src/travel/TravelSection';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for M2 task 2d. All data SYNTHETIC.

const esc = (text: string) => text.replace(/'/g, '&#x27;');

const dest = (over: Partial<TravelDestinationView> = {}): TravelDestinationView => ({
  code: 'ZVIS',
  name: 'Field ZVIS',
  distanceNm: 100,
  costUsd: 300,
  cashAfterUsd: 4_700,
  regionName: 'Region One',
  outsideRegions: false,
  refusal: null,
  ...over,
});

const VIEW: OwnedAircraftView = {
  id: 'owned-1',
  catalogId: 'custom-abc',
  locationCode: 'ZHOM',
  acquiredAtMs: 1,
  source: 'purchase',
  condition: { engine: 0, gear: 50, airframe: 50 },
  name: 'Acme Bushhawk',
  label: 'grounded',
  repairQuote: { engine: 100, gear: 50, airframe: 50, all: 200 },
  resaleUsd: 1_000,
  sale: { proceedsUsd: 1_000, debtRepaidUsd: 0, toCashUsd: 1_000 },
  saleBlocked: null,
  onActiveRun: false,
};

const TRAVEL: TravelState = {
  locationCode: 'ZHOM',
  locationName: 'Field ZHOM',
  cashUsd: 5_000,
  crashDebtUsd: 0,
  runActive: false,
  destinations: [dest(), dest({ code: 'ZFAR', name: 'Field ZFAR', distanceNm: 300, costUsd: 600, cashAfterUsd: 4_400, regionName: 'Region Two', outsideRegions: true })],
  ferries: [{ ownedId: 'owned-1', blocked: 'grounded', destinations: [dest({ costUsd: 850, cashAfterUsd: 4_150 })] }],
  rescue: { eligible: false, cause: null, homeCode: 'ZHOM', homeName: 'Field ZHOM', aircraftId: null, aircraftName: null },
};

describe('Travel section (Hangar)', () => {
  it('lists discovered destinations with distance, fare and the region flag', () => {
    const html = renderToString(<TravelSection state={TRAVEL} onCharter={() => {}} />);
    expect(html).toContain(TRAVEL_TEXT.heading);
    expect(html).toContain('ZVIS');
    expect(html).toContain('$300');
    expect(html).toContain('ZFAR');
    expect(html).toContain(TRAVEL_TEXT.outsideRegions);
    expect(html).toContain('data-travel-code="ZVIS"');
  });

  it('the REGION column names each region; the chip only on the outside destination (M2 2e-1)', () => {
    const html = renderToString(<TravelSection state={TRAVEL} onCharter={() => {}} />);
    const row = (code: string) => html.match(new RegExp(`<tr data-travel-code="${code}">.*?</tr>`))?.[0] ?? '';
    expect(row('ZVIS')).toContain('Region One');
    expect(row('ZVIS')).not.toContain(TRAVEL_TEXT.outsideRegions);
    expect(row('ZFAR')).toContain('Region Two');
    expect(row('ZFAR')).toContain(TRAVEL_TEXT.outsideRegions);
    // The outside destination is not refused: TRAVEL opens the ANYWAY confirmation.
    expect(row('ZFAR')).not.toMatch(/disabled=""/);
    const unknown = renderToString(<TravelSection state={{ ...TRAVEL, destinations: [dest({ regionName: null })] }} onCharter={() => {}} />);
    expect(unknown).toContain(TRAVEL_TEXT.noRegion);
  });

  it('the confirmation shows the fare and cash after; ANYWAY outside the regions', () => {
    const inside = renderToString(<TravelSection state={TRAVEL} onCharter={() => {}} initialPendingCode="ZVIS" />);
    expect(inside).toContain(TRAVEL_TEXT.confirm.travel('$300'));
    expect(inside).toContain('$4,700');
    expect(inside).toContain(esc(TRAVEL_TEXT.confirm.simNote));
    const outside = renderToString(<TravelSection state={TRAVEL} onCharter={() => {}} initialPendingCode="ZFAR" />);
    expect(outside).toContain(TRAVEL_TEXT.confirm.travelAnyway);
    expect(outside).toContain(TRAVEL_TEXT.confirm.outsideRegions);
  });

  it('a destination blocked by debt says "Pay down debt to travel"', () => {
    const state: TravelState = { ...TRAVEL, cashUsd: 10, crashDebtUsd: 2_000, destinations: [dest({ cashAfterUsd: -290, refusal: 'debtBlocked' })] };
    const html = renderToString(<TravelSection state={state} onCharter={() => {}} />);
    expect(html).toContain(TRAVEL_TEXT.failure.debtBlocked);
    expect(html).toContain('travel-debt-blocked');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>TRAVEL<\/button>/);
    // Standalone (block) messages use their own class, not the inline one (reviewer nit a).
    const modal = renderToString(<TravelSection state={state} onCharter={() => {}} initialPendingCode="ZVIS" />);
    expect(modal).toMatch(/<p class="travel-debt-message">/);
    expect(modal).not.toMatch(/<p class="travel-debt-blocked">/);
  });

  it('no location: no list, a notice', () => {
    const html = renderToString(<TravelSection state={{ ...TRAVEL, locationCode: null, locationName: null, destinations: [] }} />);
    expect(html).toContain(TRAVEL_TEXT.noLocation);
  });
});

describe('RELOCATE (ferry)', () => {
  it('is disabled with the reason for a grounded aircraft', () => {
    const html = renderToString(<RelocateControl aircraft={VIEW} options={TRAVEL.ferries[0]} onFerry={() => {}} />);
    expect(html).toContain(esc(TRAVEL_TEXT.failure.grounded));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>RELOCATE<\/button>/);
  });

  it('is disabled for the aircraft on the active run', () => {
    const html = renderToString(<RelocateControl aircraft={VIEW} options={{ ownedId: 'owned-1', blocked: 'onActiveRun', destinations: [] }} onFerry={() => {}} />);
    expect(html).toContain(TRAVEL_TEXT.failure.onActiveRun);
  });

  it('opens the fee confirmation with the aircraft name; FERRY ANYWAY outside the regions', () => {
    const ok = { ownedId: 'owned-1', blocked: null, destinations: [dest({ costUsd: 850, cashAfterUsd: 4_150 })] };
    const html = renderToString(<RelocateControl aircraft={{ ...VIEW, label: 'airworthy' }} options={ok} onFerry={() => {}} initialPendingCode="ZVIS" />);
    expect(html).toContain(TRAVEL_TEXT.confirm.ferry('$850'));
    expect(html).toContain('Acme Bushhawk');
    const outside = { ...ok, destinations: [dest({ costUsd: 850, outsideRegions: true })] };
    expect(renderToString(<RelocateControl aircraft={VIEW} options={outside} onFerry={() => {}} initialPendingCode="ZVIS" />)).toContain(TRAVEL_TEXT.confirm.ferryAnyway);
  });

  it('shows per owned row in the Hangar, with the Travel section', () => {
    const html = renderToString(
      <HangarView
        state={{ recognition: { state: 'notConnected' }, mapping: null, assignableIds: [], owned: [VIEW], canRemap: false, customAircraft: [] }}
        travel={TRAVEL}
      />,
    );
    expect(html).toContain(TRAVEL_TEXT.relocatePlaceholder);
    expect(html).toContain(TRAVEL_TEXT.heading);
  });
});

describe('"set up at home turf" on the Missions tab', () => {
  const empty: BoardState = {
    board: {
      origin: { ident: 'ZEMP', code: 'ZEMP', name: 'Field ZEMP', latDeg: 0, lonDeg: 0 },
      level: 1,
      unlockedTiers: [1],
      refreshCounter: 0,
      band: { minNm: 15, maxNm: 100 },
      targetSize: 12,
      jobs: [],
      shortfallReason: 'noDestinations',
      fleetOrder: 'any',
      widenedToNm: 200,
      shortBecause: null,
    },
    originSource: 'lastStop',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: [{ value: 'any', selectable: true, blockedBy: null, unlockLevel: null }] },
  };

  it('shows only when main offers it', () => {
    const offered = renderToString(
      <MissionBoardView state={empty} rescue={{ ...TRAVEL.rescue, eligible: true, aircraftId: 'owned-1', aircraftName: 'Cessna 152' }} onRescue={() => {}} />,
    );
    expect(offered).toContain(TRAVEL_TEXT.rescue.button);
    expect(offered).toContain(TRAVEL_TEXT.rescue.withAircraft('Cessna 152'));
    const notOffered = renderToString(<MissionBoardView state={empty} rescue={TRAVEL.rescue} onRescue={() => {}} />);
    expect(notOffered).not.toContain(TRAVEL_TEXT.rescue.button);
  });

  it('says "out of territory" when that is the cause; the plain copy for an empty board (M2 2e-1)', () => {
    const offer = (cause: 'outOfTerritory' | 'emptyBoard') =>
      renderToString(<MissionBoardView state={empty} rescue={{ ...TRAVEL.rescue, eligible: true, cause }} onRescue={() => {}} />);
    const out = offer('outOfTerritory');
    expect(out).toContain(TRAVEL_TEXT.rescue.outOfTerritoryHeading);
    expect(out).toContain(esc(TRAVEL_TEXT.rescue.outOfTerritoryBody('ZHOM', 'Field ZHOM')));
    expect(out).toContain(TRAVEL_TEXT.rescue.button);
    const plain = offer('emptyBoard');
    expect(plain).toContain(TRAVEL_TEXT.rescue.heading);
    expect(plain).not.toContain(TRAVEL_TEXT.rescue.outOfTerritoryHeading);
  });
});

describe('custom aircraft names in the crash report and debrief (fold-in a)', () => {
  const custom: CustomAircraft[] = [
    { id: 'custom-abc', name: 'Acme Bushhawk', msfsTitle: '', class: 1, cargoKg: 100, cruiseKt: 100, rangeNm: 400, minRunwayFt: null, createdAtMs: 1 },
  ];

  it('the rental damage row names the custom aircraft, not its id', () => {
    const crash: CrashReport = {
      jobId: 'j',
      originCode: 'ZHOM',
      destinationCode: 'ZVIS',
      cause: 'hardLanding',
      crashedAtMs: 1,
      distanceToDestinationNm: 1,
      jobFailed: true,
      tier: 1,
      payoutUsd: 500,
      crashMultiplier: 1,
      penaltyUsd: 500,
      fromCashUsd: 500,
      debtAddedUsd: 0,
      rentalDamage: { catalogId: 'custom-abc', feeUsd: 4_750, fromCashUsd: 4_750, debtAddedUsd: 0 },
      aircraftWear: null,
    };
    const html = renderToString(<CrashPanel crash={crash} custom={custom} />);
    expect(html).toContain(RUN_TEXT.crash.rentalDamage('Acme Bushhawk'));
    expect(html).not.toContain('custom-abc');
  });

  it('the debrief wear row names the owned aircraft', () => {
    const debrief: Debrief = {
      jobId: 'j',
      originCode: 'ZHOM',
      destinationCode: 'ZVIS',
      completedAtMs: 1,
      baseXp: 10,
      rows: [{ kind: 'base', xp: 10 }],
      totalXp: 10,
      cashUsd: 500,
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 500,
      levelUp: null,
      aircraftWear: { ownedAircraftId: 'owned-1', wear: { engine: 1, gear: 1, airframe: 1 }, crash: false },
    };
    expect(renderToString(<DebriefPanel debrief={debrief} owned={[VIEW]} />)).toContain(RUN_TEXT.debrief.aircraftWearOf('Acme Bushhawk'));
    expect(renderToString(<DebriefPanel debrief={debrief} />)).toContain(RUN_TEXT.debrief.aircraftWear);
  });

  it('a level-up announces the faction region by name (M2 2e-1)', () => {
    const debrief: Debrief = {
      jobId: 'j',
      originCode: 'ZHOM',
      destinationCode: 'ZVIS',
      completedAtMs: 1,
      baseXp: 10,
      rows: [{ kind: 'base', xp: 10 }],
      totalXp: 10,
      cashUsd: 500,
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 500,
      levelUp: { fromLevel: 5, toLevel: 6, title: 'T', unlockIds: ['region.2'] },
      aircraftWear: null,
    };
    expect(renderToString(<DebriefPanel debrief={debrief} factionId="faction.saltwater" />)).toContain('New region: Bahamas and the Southeast');
    expect(renderToString(<DebriefPanel debrief={debrief} />)).toContain('New region');
  });
});

describe('custom aircraft form sends raw values (fold-in b)', () => {
  it('never clamps; empty or unreadable becomes NaN for main to reject', () => {
    expect(rawNumber('99999')).toBe(99_999);
    expect(rawNumber('-5')).toBe(-5);
    expect(rawNumber('')).toBeNaN();
    expect(rawNumber('abc')).toBeNaN();
  });
});
