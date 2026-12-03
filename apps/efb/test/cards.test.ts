import { balance, CARGO_TEXT, EFB_TEXT, HIT_COMMODITY_ID, HIT_TEXT, LEVEL_TEXT, MISSION_DETAILS_TEXT, MISSIONS_TEXT, PICKUP_TEXT } from '@smuggler/content';
import type { EfbCareerCard, EfbCargoCard, EfbMissionDetails, EfbPosition, EfbRoute, LatLon } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  cardsView,
  cargoCard,
  careerCard,
  jobCard,
  performanceCard,
  radarCeilingLine,
  routeCard,
  routeStateOf,
  zuluClock,
  type RouteState,
} from '../src/cards/cards';
import type { EfbLinkState } from '../src/link/efb-link';
import { destinationPoint } from '../src/map/projection';

const C = EFB_TEXT.cards;
const ORIGIN: LatLon = { latDeg: 40, lonDeg: -90 };
const DEST: LatLon = destinationPoint(ORIGIN, 45, 60);
const PICKUP: LatLon = destinationPoint(ORIGIN, 0, 30);
const ARRIVAL = balance.arrival.radiusNm;
const ORIGIN_NM = balance.board.originMaxNm;

const MISSION: EfbMissionDetails = {
  jobId: 'ZORG-0-1-ZDST',
  tier: 2,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 60,
  cargoKg: 60,
  payoutUsd: 1640,
  xp: 30,
  aircraft: null,
  fuel: { expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
  requirements: [],
  route: { origin: ORIGIN, destination: DEST, pickup: null, status: 'accepted', departed: false },
};

const PICKUP_MISSION: EfbMissionDetails = {
  ...MISSION,
  pickup: { pickup: { code: 'ZZPK', name: 'Pickup Field' }, lighting: 'lit', firstLegNm: 30, secondLegNm: 45, multiplier: 1.15, status: 'pending' },
  route: { origin: ORIGIN, destination: DEST, pickup: PICKUP, status: 'accepted', departed: false },
};

function pos(at: LatLon, over: Partial<EfbPosition> = {}): EfbPosition {
  return { type: 'position', protocol: 3, latDeg: at.latDeg, lonDeg: at.lonDeg, headingTrueDeg: 45, altFt: 3500, gsKt: 120, simTime: null, ...over };
}

const CAREER: EfbCareerCard = { callsign: 'NIGHTJAR', level: 7, title: 'Runner', cashUsd: 12_345, crashDebtUsd: 0, loanUsd: 0, totalXp: 4_100, xpIntoLevel: 250, xpToNext: 1000 };

describe('career card', () => {
  it('without a career: the empty line, no rows', () => {
    expect(careerCard(null)).toEqual({ id: 'career', heading: C.career.heading, rows: [], empty: C.career.none });
    expect(careerCard(null, ['career', 'cargo'])).toEqual({ id: 'career', heading: C.career.heading, rows: [], empty: C.career.none });
  });

  it('from a desktop app that does not send the career card: "update the desktop app", not "no career yet"', () => {
    expect(careerCard(null, []).empty).toBe(C.needsNewerDesktop);
    // A card that arrived is shown whatever the feature list says.
    expect(careerCard(CAREER, []).rows).toHaveLength(3);
  });

  it('callsign, level and title, cash, and the XP bar', () => {
    const v = careerCard(CAREER);
    expect(v.rows).toEqual([
      { label: C.career.callsign, value: 'NIGHTJAR' },
      { label: C.career.level, value: C.career.levelValue(7, 'Runner') },
      { label: C.career.cash, value: '$12,345' },
    ]);
    expect(v.progress).toEqual({ fraction: 0.25, label: LEVEL_TEXT.progress('250', '1,000') });
  });

  it('shows crash debt and the loan only when something is owed ($0 hidden, $1 shown)', () => {
    expect(careerCard({ ...CAREER, crashDebtUsd: 0, loanUsd: 0 }).rows).toHaveLength(3);
    const owed = careerCard({ ...CAREER, crashDebtUsd: 1, loanUsd: 1 }).rows;
    expect(owed).toContainEqual({ label: C.career.crashDebt, value: '$1', tone: 'bad' });
    expect(owed).toContainEqual({ label: C.career.loan, value: '$1', tone: 'warn' });
  });

  it('at the max level the bar is full and says so', () => {
    expect(careerCard({ ...CAREER, xpToNext: null }).progress).toEqual({ fraction: 1, label: LEVEL_TEXT.maxed('250') });
  });
});

describe('active job card', () => {
  it('without a job: the empty line', () => {
    expect(jobCard(null).empty).toBe(C.job.none);
  });

  it('route with the pickup, tier, distance, pay and cargo', () => {
    const l = MISSION_DETAILS_TEXT.labels;
    const rows = jobCard(PICKUP_MISSION).rows;
    expect(rows.map((r) => r.label)).toEqual([l.from, PICKUP_TEXT.missionPickup, l.to, l.tier, l.distance, l.payout, l.cargo]);
    expect(rows.find((r) => r.label === l.tier)?.value).toBe('T2');
    expect(rows.find((r) => r.label === l.payout)?.value).toBe('$1,640');
    expect(rows.find((r) => r.label === l.distance)?.value).toBe('60 nm');
    expect(jobCard(MISSION).rows.map((r) => r.label)).not.toContain(PICKUP_TEXT.missionPickup);
  });
});

describe('route state (deep dive §13: ready / wrong airport / en route / pickup leg / at destination)', () => {
  const route = (over: Partial<EfbRoute> = {}): EfbRoute => ({ origin: ORIGIN, destination: DEST, pickup: null, status: 'accepted', departed: false, ...over });
  const near = (p: LatLon, nm: number) => destinationPoint(p, 200, nm);

  it.each<[string, EfbRoute, 'pending' | 'loaded' | 'lost' | null, LatLon | null, RouteState]>([
    ['no position', route(), null, null, 'unknown'],
    ['on the ground at the origin', route(), null, ORIGIN, 'ready'],
    ['exactly at the origin radius (inclusive)', route(), null, near(ORIGIN, ORIGIN_NM - 1e-9), 'ready'],
    ['just outside the origin radius', route(), null, near(ORIGIN, ORIGIN_NM + 0.01), 'wrongAirport'],
    ['airborne', route({ status: 'airborne', departed: true }), null, near(ORIGIN, 20), 'enRoute'],
    ['airborne over the destination (not stopped yet)', route({ status: 'airborne', departed: true }), null, DEST, 'enRoute'],
    ['rolling out at the destination', route({ status: 'landed', departed: true }), null, near(DEST, 1), 'atDestination'],
    ['stopped just inside the arrival radius', route({ departed: true }), null, near(DEST, ARRIVAL - 1e-9), 'atDestination'],
    ['on the ground just outside it (a fuel stop)', route({ departed: true }), null, near(DEST, ARRIVAL + 0.01), 'enRoute'],
    ['landed short (a fuel stop)', route({ status: 'landed', departed: true }), null, near(ORIGIN, 30), 'enRoute'],
    ['a Pickup Run airborne before loading', route({ status: 'airborne', departed: true, pickup: PICKUP }), 'pending', near(ORIGIN, 10), 'pickupLeg'],
    ['a Pickup Run ready at the origin', route({ pickup: PICKUP }), 'pending', ORIGIN, 'ready'],
    ['a Pickup Run loaded, on the ground at the pickup', route({ departed: true, pickup: PICKUP }), 'loaded', PICKUP, 'enRoute'],
    ['a Pickup Run whose load was lost flies on to the destination', route({ status: 'airborne', departed: true, pickup: PICKUP }), 'lost', near(PICKUP, 5), 'enRoute'],
    ['a pending load is never "at destination"', route({ departed: true, pickup: PICKUP }), 'pending', DEST, 'pickupLeg'],
  ])('%s', (_name, r, pickupStatus, at, expected) => {
    expect(routeStateOf(r, pickupStatus, at)).toBe(expected);
  });
});

describe('route status card', () => {
  it('without a job, and against an older desktop (no route block)', () => {
    expect(routeCard(null, null).empty).toBe(C.job.none);
    const { route: _route, ...older } = MISSION;
    expect(routeCard(older, pos(ORIGIN)).empty).toBe(C.needsNewerDesktop);
  });

  it('en route: next stop, distance to go and ETA with the sim clock', () => {
    const simTime = Date.UTC(2026, 11, 2, 14, 0, 0);
    const at = destinationPoint(DEST, 225, 30);
    const v = routeCard({ ...MISSION, route: { ...MISSION.route!, status: 'airborne', departed: true } }, pos(at, { gsKt: 120, simTime }));
    expect(v.status).toEqual({ text: C.route.state.enRoute, tone: 'good', hint: C.route.hint.enRoute('ZDST') });
    expect(v.rows).toEqual([
      { label: C.route.next, value: 'ZDST' },
      { label: C.route.toGo, value: '30.0 nm' },
      { label: C.route.eta, value: C.route.etaValue('15 min', '14:15Z') },
    ]);
  });

  it('the pickup leg measures to the pickup', () => {
    const v = routeCard({ ...PICKUP_MISSION, route: { ...PICKUP_MISSION.route!, status: 'airborne', departed: true } }, pos(destinationPoint(PICKUP, 180, 10)));
    expect(v.status?.text).toBe(C.route.state.pickupLeg);
    expect(v.rows[0]).toEqual({ label: C.route.next, value: 'ZZPK' });
    expect(v.rows[1]?.value).toBe('10.0 nm');
  });

  it(`ETA from ${balance.tracker.takeoffGsKtAbove} kt (the tracker's moving speed); slower reads "not moving"`, () => {
    const gs = balance.tracker.takeoffGsKtAbove;
    const at = destinationPoint(DEST, 225, gs);
    const moving = routeCard(MISSION, pos(at, { gsKt: gs }));
    expect(moving.rows[2]).toEqual({ label: C.route.eta, value: C.route.etaValue('60 min', null) });
    const slow = routeCard(MISSION, pos(at, { gsKt: gs - 0.1 }));
    expect(slow.rows[2]).toEqual({ label: C.route.eta, value: C.route.notMoving, tone: 'muted' });
  });

  it('the wrong airport names the origin', () => {
    const v = routeCard(MISSION, pos(destinationPoint(ORIGIN, 90, 20), { gsKt: 0 }));
    expect(v.status).toEqual({ text: C.route.state.wrongAirport, tone: 'bad', hint: C.route.hint.wrongAirport('ZORG') });
  });

  it('formats the zulu clock with leading zeros', () => {
    expect(zuluClock(Date.UTC(2026, 0, 1, 3, 7))).toBe('03:07Z');
  });
});

describe('live performance card', () => {
  it('without an aircraft: the empty line', () => {
    expect(performanceCard(null).empty).toBe(C.performance.noAircraft);
  });

  it('vertical speed (signed), G, altitude and height, fuel, ground speed and phase', () => {
    const t = C.performance;
    const v = performanceCard(pos(ORIGIN, { vsFpm: -1234.4, gForce: 1.024, altFt: 3500, aglFt: 1200, fuelKg: 100, gsKt: 120.4, onGround: false }));
    expect(v.empty).toBeUndefined();
    expect(v.rows).toEqual([
      { label: t.verticalSpeed, value: '-1,234 fpm' },
      { label: t.gForce, value: '1.02 G' },
      { label: t.altitude, value: '3,500 ft MSL' },
      { label: t.height, value: '1,200 ft AGL' },
      { label: t.fuel, value: '100 kg (220 lb)' },
      { label: t.groundSpeed, value: '120 kt' },
      { label: t.phase, value: t.airborne },
    ]);
    expect(performanceCard(pos(ORIGIN, { vsFpm: 450, onGround: true })).rows[0]?.value).toBe('+450 fpm');
    expect(performanceCard(pos(ORIGIN, { vsFpm: 0, onGround: true })).rows[0]?.value).toBe('0 fpm');
    expect(performanceCard(pos(ORIGIN, { vsFpm: null, onGround: true })).rows[0]?.value).toBe(EFB_TEXT.noValue);
  });

  it('against an older desktop (no performance fields) the rows show dashes and a hint', () => {
    const v = performanceCard(pos(ORIGIN));
    expect(v.empty).toBe(C.needsNewerDesktop);
    expect(v.rows[0]?.value).toBe(EFB_TEXT.noValue);
  });
});

describe('radar ceiling line (same rule as the engine: inside the ring and strictly above the ceiling)', () => {
  const ceiling = balance.radar.minAglFt;
  const radar = { siteCode: 'ZBIG', siteName: 'Big Field', centre: DEST, radiusNm: 12, type: 'destination' as const };
  const watched: EfbMissionDetails = { ...MISSION, radar };

  it('is absent on a job without radar', () => {
    expect(radarCeilingLine(MISSION, pos(DEST, { aglFt: 5000 }))).toBeNull();
    expect(radarCeilingLine(null, null)).toBeNull();
  });

  it.each([
    [`${ceiling} ft inside (at the ceiling: not seen)`, 0, ceiling, 'low'],
    [`${ceiling + 1} ft inside`, 0, ceiling + 1, 'exposed'],
    ['on the ring edge, above the ceiling', 12 - 1e-9, ceiling + 1, 'exposed'],
    ['just outside the ring, above the ceiling', 12.01, 5000, 'outside'],
  ] as const)('%s → %s', (_name, distanceNm, aglFt, expected) => {
    const at = destinationPoint(DEST, 90, distanceNm);
    expect(radarCeilingLine(watched, pos(at, { aglFt }))?.status).toBe(expected);
  });

  it('above the ceiling inside the ring does not read SEEN once spotted or not tracked (the watch no longer counts)', () => {
    const above = pos(DEST, { aglFt: ceiling + 1 });
    const pill = { siteCode: 'ZBIG', heat: 1, spottedMultiplier: 0.75 };
    const agl = `${ceiling + 1} ft`;
    const cap = `${ceiling} ft`;
    expect(radarCeilingLine({ ...watched, radarStatus: { ...pill, status: 'spotted' } }, above)).toEqual({ status: 'above', text: EFB_TEXT.map.ceiling.aboveSpotted(agl, cap) });
    expect(radarCeilingLine({ ...watched, radarStatus: { ...pill, status: 'notTracked', heat: 0 } }, above)).toEqual({
      status: 'above',
      text: EFB_TEXT.map.ceiling.aboveNotTracked(agl, cap),
    });
    // Still tracking (seen, heat, clear, waiting, or no pill): SEEN.
    for (const status of ['seen', 'heat', 'clear', 'waiting'] as const) {
      expect(radarCeilingLine({ ...watched, radarStatus: { ...pill, status } }, above)?.status).toBe('exposed');
    }
    expect(radarCeilingLine(watched, above)?.text).toBe(EFB_TEXT.map.ceiling.exposed(agl, cap));
    // At or below the ceiling it stays "under their radar" whatever the pill says.
    expect(radarCeilingLine({ ...watched, radarStatus: { ...pill, status: 'spotted' } }, pos(DEST, { aglFt: ceiling }))?.status).toBe('low');
  });

  it('without a height reads as the ceiling only', () => {
    expect(radarCeilingLine(watched, pos(DEST))).toEqual({ status: 'unknown', text: EFB_TEXT.map.ceiling.unknown(`${ceiling} ft`) });
    expect(radarCeilingLine(watched, null)?.status).toBe('unknown');
  });
});

describe('cargo card (deep dive §13 "Cargo hold", §6)', () => {
  const K = C.cargo;
  const HERB = { commodityId: 't1-herb-bales', units: 12, kg: 120, costUsd: 4_100 };
  const RESIN = { commodityId: 't1-pressed-resin', units: 4, kg: 20, costUsd: 2_350 };
  const LOADED: EfbCargoCard = { hold: { name: 'Placeholder Hauler', capacityKg: 450, loadKg: 140, lines: [HERB, RESIN] }, stash: null, trade: null };
  const BUYER = { code: 'ZDST', name: 'Destination Field' };

  it('nothing to show: the empty line (an empty hold with no stash here and no trade run sends no card)', () => {
    expect(cargoCard(null, ['career', 'cargo'])).toEqual({ id: 'cargo', heading: K.heading, rows: [], empty: K.none });
  });

  it('from a desktop app that does not send the cargo card: "update the desktop app"', () => {
    expect(cargoCard(null, ['career']).empty).toBe(C.needsNewerDesktop);
    expect(cargoCard(null, []).empty).toBe(C.needsNewerDesktop);
  });

  it('empty hold with goods in the stash here: the aircraft, its load against capacity, "hold empty", then the stash', () => {
    const v = cargoCard({ hold: { name: 'Placeholder Hauler', capacityKg: 450, loadKg: 0, lines: [] }, stash: { code: 'ZORG', name: 'Origin Field', lines: [HERB] }, trade: null });
    expect(v.status).toBeUndefined();
    expect(v.empty).toBeUndefined();
    expect(v.rows).toEqual([
      { label: K.sections.hold, value: '', section: true },
      { label: K.aircraft, value: 'Placeholder Hauler' },
      { label: K.load, value: CARGO_TEXT.load('0 kg (0 lb)', '450 kg (992 lb)') },
      { label: K.goods, value: CARGO_TEXT.holdEmpty, tone: 'muted' },
      { label: K.sections.stash('ZORG'), value: '', section: true },
      { label: 'Herb Bales', value: K.line('12', '120 kg (265 lb)', '$4,100') },
      { label: K.paid, value: '$4,100' },
    ]);
  });

  it('loaded hold: goods with units, weight and what you paid, kg against capacity, and the cost basis', () => {
    expect(cargoCard(LOADED).rows).toEqual([
      { label: K.sections.hold, value: '', section: true },
      { label: K.aircraft, value: 'Placeholder Hauler' },
      { label: K.load, value: CARGO_TEXT.load('140 kg (309 lb)', '450 kg (992 lb)') },
      { label: 'Herb Bales', value: K.line('12', '120 kg (265 lb)', '$4,100') },
      { label: 'Pressed Resin Blocks', value: K.line('4', '20 kg (44 lb)', '$2,350') },
      { label: K.paid, value: '$6,450' },
    ]);
  });

  it('no current aircraft of yours (a rental, or the loaded aircraft is not one you own here): a muted line', () => {
    const v = cargoCard({ hold: null, stash: { code: 'ZORG', name: 'Origin Field', lines: [HERB] }, trade: null });
    expect(v.rows[1]).toEqual({ label: K.aircraft, value: K.noCurrentAircraft, tone: 'muted' });
  });

  it('active trade run: the buyer, expected revenue and profit first, then the hold', () => {
    const v = cargoCard({ ...LOADED, trade: { buyer: BUYER, sale: { revenueUsd: 9_000, costUsd: 6_450, profitUsd: 2_550, partial: false }, flags: [], hot: false } });
    expect(v.status).toEqual({ text: K.tradeState('ZDST'), tone: 'good', hint: K.tradeHint });
    expect(v.rows.slice(0, 5)).toEqual([
      { label: K.sections.trade, value: '', section: true },
      { label: K.buyer, value: K.buyerValue('ZDST', 'Destination Field', null) },
      { label: K.revenue, value: '$9,000' },
      { label: K.profit, value: '$2,550', tone: 'good' },
      { label: K.sections.hold, value: '', section: true },
    ]);
  });

  it('a trade run to a short, unpaved, hot strip with a partial take and a loss: the flags, a warn status, a bad profit', () => {
    const v = cargoCard({
      ...LOADED,
      trade: { buyer: BUYER, sale: { revenueUsd: 1_000, costUsd: 4_100, profitUsd: -3_100, partial: true }, flags: ['short', 'unpaved'], hot: true },
    });
    expect(v.status?.tone).toBe('warn');
    expect(v.rows).toContainEqual({ label: K.buyer, value: K.buyerValue('ZDST', 'Destination Field', CARGO_TEXT.hot) });
    expect(v.rows).toContainEqual({ label: K.profit, value: '-$3,100', tone: 'bad' });
    expect(v.rows).toContainEqual({ label: K.partial, value: K.partialValue, tone: 'warn' });
    expect(v.rows).toContainEqual({ label: K.runway, value: `${CARGO_TEXT.flags.short} · ${CARGO_TEXT.flags.unpaved}`, tone: 'warn' });
  });

  it('a buyer that trades none of the goods today: a warning instead of revenue figures', () => {
    const v = cargoCard({ ...LOADED, trade: { buyer: BUYER, sale: null, flags: ['stripUnverified'], hot: null } });
    expect(v.status?.tone).toBe('warn');
    expect(v.rows).toContainEqual({ label: K.revenue, value: K.noSale, tone: 'warn' });
    expect(v.rows.some((r) => r.label === K.profit)).toBe(false);
    expect(v.rows).toContainEqual({ label: K.runway, value: CARGO_TEXT.flags.stripUnverified, tone: 'warn' });
  });

  it('an unknown commodity id (a newer desktop) reads as the unknown-goods name', () => {
    const v = cargoCard({ ...LOADED, hold: { name: 'Placeholder Hauler', capacityKg: 450, loadKg: 1, lines: [{ commodityId: 'zz-future', units: 1, kg: 1, costUsd: 1 }] } });
    expect(v.rows[3]?.label).toBe(MISSIONS_TEXT.unknownCommodity);
  });
});

describe('cards view', () => {
  const state: EfbLinkState = {
    connection: 'ws',
    appVersion: '1',
    simStatus: null,
    position: null,
    mission: null,
    career: null,
    cargo: null,
    features: ['career', 'cargo'],
    mapMode: 'simTerrain',
    lastError: null,
  };

  it('career, active job, route status, live performance and cargo, in that order', () => {
    expect(cardsView(state).map((c) => c.id)).toEqual(['career', 'job', 'route', 'performance', 'cargo']);
    expect(cardsView(state)[4]?.empty).toBe(C.cargo.none);
  });

  it('against an older desktop (no features): the career and cargo cards say "update the desktop app"', () => {
    const older = cardsView({ ...state, features: [] });
    expect(older[0]?.empty).toBe(C.needsNewerDesktop);
    expect(older[4]?.empty).toBe(C.needsNewerDesktop);
  });
});

describe('active job card: a hit (M5 item 4)', () => {
  it('shows one passenger as the cargo, never the unknown-cargo fallback', () => {
    const l = MISSION_DETAILS_TEXT.labels;
    const cargo = jobCard({ ...MISSION, commodityId: HIT_COMMODITY_ID, cargoKg: 80 }).rows.find((r) => r.label === l.cargo)?.value ?? '';
    expect(cargo.startsWith(HIT_TEXT.cargo)).toBe(true);
    expect(cargo).not.toContain(MISSIONS_TEXT.unknownCommodity);
  });
});
