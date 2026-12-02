import { balance, commodityById, type Commodity } from '@smuggler/content';
import { haversineNm, type BoardAirport, type CargoLine, type CargoState, type CrewMember, type CrewRun, type DispatchEntryView, type InfluenceEntry, type Lab, type Loan, type RivalWorld, type TurfWar } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  advanceCrewRuns,
  CREW_RUN_ID_PREFIX,
  crewAircraftBlockOf,
  crewBusyMemberIds,
  crewDispatchOpensAtLevel,
  crewFlightMs,
  crewFlownIds,
  crewMemberBlockOf,
  crewRunIdOf,
  crewRunPayoutDue,
  crewRunPosition,
  crewRunProgress,
  crewRunSplit,
  crewRunWear,
  crewUnlockLevel,
  DEFAULT_CREW_RUN_CONFIG,
  EMPTY_CARGO,
  emptyCrewRunWorld,
  holdOf,
  holdBlockOf,
  influenceAt,
  interceptChanceOf,
  labReleaseInfluence,
  isCrewDispatchOpen,
  loadStashForCrew,
  noTradePerks,
  parseCrewRun,
  planCrewRun,
  recallCrewRun,
  stashOf,
  tradeOpensAtLevel,
  withHold,
  withStash,
  type CareerMoney,
  type CargoAccess,
  type CrewDispatchAccess,
  type CrewDispatchAircraft,
  type CrewDispatchInput,
  type CrewRunConfig,
  type CrewRunEnv,
  type CrewRunState,
  type CrewRunWorld,
  type DailyMarket,
  type MarketGood,
  DEFAULT_RIVAL_CONFIG,
  emptyRivalWorld,
  rivalCatchUp,
  rivalTickIndexOf,
  turfWarLead,
  type RivalConfig,
  type RivalTickContext,
} from '../src/index.js';

// M6 item 3: crew dispatch runs. Airport codes are SYNTHETIC (Z…) on the equator; markets are hand-built (fixed prices).

const CAREER = 'career-crew-runs';
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 2, 8, 0, 0);
const HERB = 't1-herb-bales'; // tier 1, 10 kg
const RESIN = 't1-pressed-resin'; // tier 1, 5 kg
const SEALED = 't5-sealed-cases'; // tier 5, 25 kg

const commodity = (id: string): Commodity => {
  const c = commodityById(id);
  if (!c) throw new Error(`no commodity ${id}`);
  return c;
};
const good = (id: string, sellUsd: number): MarketGood => ({ commodity: commodity(id), swing: 0, midUsd: sellUsd, buyUsd: sellUsd, sellUsd });
const market = (code: string, goods: MarketGood[]): DailyMarket => ({ dateUtc: '2026-12-02', code, zone: 'international', zoneMultiplier: 1, hot: false, goods });
const airport = (code: string, lonDeg: number): BoardAirport => ({ ident: code, code, name: `Field ${code}`, latDeg: 0, lonDeg });

const ZAAA = airport('ZAAA', 0); // the member's station
const ZBBB = airport('ZBBB', 1); // the aircraft's field
const ZCCC = airport('ZCCC', 3); // the buyer

const cfgWith = (over: Partial<CrewRunConfig['crewRuns']>): CrewRunConfig => ({ ...DEFAULT_CREW_RUN_CONFIG, crewRuns: { ...DEFAULT_CREW_RUN_CONFIG.crewRuns, ...over } });
/** No success events, so a delivery's numbers are exact. */
const NO_EVENTS = { cashChance: 0, cashShare: 0, loyaltyChance: 0, loyaltyGain: 0, skillChance: 0, skillGain: 0 };

const member = (over: Partial<CrewMember> = {}): CrewMember => ({
  id: 'crew-m1',
  rank: 1,
  role: 'broker',
  name: 'Test Pilot',
  nickname: 'Tester',
  bio: '',
  skill: 0,
  loyalty: 60,
  stationCode: 'ZAAA',
  stationContinent: 'XX',
  recruitCostUsd: 1_000,
  hiredAtMs: 0,
  ...over,
});
const PLANE: CrewDispatchAircraft = { id: 'a1', locationCode: 'ZBBB', aircraftClass: 1, cruiseKt: 120, capacityKg: 1_000, grounded: false };
const ACCESS: CrewDispatchAccess = { hasCareer: true, level: 20, activeOwnedId: null, runs: [] };
const herbs = (units: number): CargoLine => ({ commodityId: HERB, units, costUsd: units * 100 });
const HOLD: CargoState = withHold(EMPTY_CARGO, 'a1', [herbs(10)]);

const entry = (code: string, over: Partial<DispatchEntryView> = {}): DispatchEntryView => ({
  code,
  name: `Field ${code}`,
  distanceNm: 120,
  revenueUsd: 5_000,
  costUsd: 1_000,
  profitUsd: 4_000,
  partial: false,
  takes: [HERB],
  leaves: [],
  longestRunwayFt: 6_000,
  flags: [],
  hot: null,
  ...over,
});

const input = (over: Partial<CrewDispatchInput> = {}): CrewDispatchInput => ({
  access: ACCESS,
  nowMs: T0,
  cargo: HOLD,
  source: { kind: 'hold', ownedAircraftId: 'a1' },
  aircraft: PLANE,
  member: member(),
  start: ZAAA,
  pickup: ZBBB,
  dest: ZCCC,
  buyerFor: () => entry('ZCCC'),
  ...over,
});

/** A run in flight (hand-built: the rolls under test use its id). */
const run = (over: Partial<CrewRun> = {}): CrewRun => ({
  id: crewRunIdOf('crew-m1', T0),
  memberId: 'crew-m1',
  ownedAircraftId: 'a1',
  startCode: 'ZAAA',
  pickupCode: 'ZBBB',
  destCode: 'ZCCC',
  ferryNm: 60,
  routeNm: 120,
  cruiseKt: 120,
  tier: 1,
  interceptChance: 0,
  departAtMs: T0,
  arriveAtMs: T0 + 1.5 * HOUR,
  ...over,
});

const BUYER = market('ZCCC', [good(HERB, 500)]);
/** A lab at the buyer (M7: its pin on your influence there). */
const LAB_AT_ZCCC: Lab = { id: 'lab-1', line: 1, tier: 1, code: 'ZCCC', status: 'running', periodStartMs: T0, carryUnits: 0, investedUsd: 5_000, builtAtMs: T0 };
const env = (over: Partial<CrewRunEnv> = {}): CrewRunEnv => ({
  marketAt: (code) => (code === 'ZCCC' ? BUYER : null),
  perksAt: noTradePerks,
  sideId: 'player',
  decay: { baseCode: null },
  continentOf: (code) => (code === 'ZCCC' ? 'YY' : 'XX'),
  ...over,
});
const MONEY: CareerMoney = { cashUsd: 10_000, crashDebtUsd: 0 };
const state = (over: Partial<CrewRunState<typeof MONEY>> = {}): CrewRunState<typeof MONEY> => ({ career: MONEY, cargo: HOLD, roster: [member()], influence: [], ...over });
const world = (runs: CrewRun[], lastTickMs: number | null = T0): CrewRunWorld => ({ careerId: CAREER, runs, lastTickMs });

/** Settles one run at its arrival and returns that settlement (throws when it didn't land). */
function land(r: CrewRun, s: CrewRunState<typeof MONEY> = state(), cfg: CrewRunConfig = cfgWith({ successEvents: NO_EVENTS }), e: CrewRunEnv = env()) {
  const out = advanceCrewRuns(world([r]), s, r.arriveAtMs, e, cfg);
  const settled = out.settlements[0];
  if (!settled) throw new Error('the run did not land');
  return { out, settled };
}

describe('crew dispatch opens with the crew and trading', () => {
  it('opens at the later of the Crew tab and the Economy tab levels', () => {
    const at = crewDispatchOpensAtLevel();
    expect(at).toBe(Math.max(crewUnlockLevel(), tradeOpensAtLevel()));
    expect(isCrewDispatchOpen(at - 1)).toBe(false);
    expect(isCrewDispatchOpen(at)).toBe(true);
  });
});

describe('interception chance (§8 [C] base by tier, skill cut, 2%–50% clamp)', () => {
  it('reads the tier bases at skill 0 and halves them at skill 100', () => {
    expect(balance.crewRuns.interceptBaseByTier).toEqual({ 1: 0.15, 2: 0.2, 3: 0.25, 4: 0.3, 5: 0.4 });
    expect(interceptChanceOf(1, 0)).toBeCloseTo(0.15, 12);
    expect(interceptChanceOf(5, 0)).toBeCloseTo(0.4, 12);
    expect(interceptChanceOf(1, 100)).toBeCloseTo(0.075, 12);
    expect(interceptChanceOf(5, 100)).toBeCloseTo(0.2, 12);
    expect(interceptChanceOf(3, 50)).toBeCloseTo(0.25 * 0.75, 12);
  });

  it('clamps skill and tier into range, and the chance into [min, max]', () => {
    expect(interceptChanceOf(1, 150)).toBeCloseTo(interceptChanceOf(1, 100), 12);
    expect(interceptChanceOf(1, -10)).toBeCloseTo(0.15, 12);
    expect(interceptChanceOf(1, Number.NaN)).toBeCloseTo(0.15, 12);
    expect(interceptChanceOf(0, 0)).toBeCloseTo(0.15, 12);
    expect(interceptChanceOf(9, 0)).toBeCloseTo(0.4, 12);
    const low = cfgWith({ interceptBaseByTier: { 1: 0.01, 2: 0.2, 3: 0.25, 4: 0.3, 5: 0.9 } });
    expect(interceptChanceOf(1, 0, low)).toBe(0.02);
    expect(interceptChanceOf(5, 0, low)).toBe(0.5);
  });
});

describe('flight time and the 75/25 split', () => {
  it('flies the pickup leg plus the route at the cruise speed in real time', () => {
    expect(crewFlightMs(0, 120, 120)).toBe(HOUR);
    expect(crewFlightMs(60, 120, 120)).toBe(1.5 * HOUR);
    expect(crewFlightMs(-5, 120, 120)).toBe(HOUR);
    expect(crewFlightMs(60, 120, 0)).toBe(0);
    expect(crewFlightMs(0, 120, 120, cfgWith({ timeScale: 0.5 }))).toBe(0.5 * HOUR);
  });

  it('gives the pilot round(25%) and you the rest, whole dollars that add up', () => {
    expect(balance.crewRuns.pilotShare).toBe(0.25);
    expect(crewRunSplit(5_000)).toEqual({ pilotUsd: 1_250, playerUsd: 3_750 });
    expect(crewRunSplit(2)).toEqual({ pilotUsd: 1, playerUsd: 1 }); // 0.5 rounds up
    expect(crewRunSplit(1)).toEqual({ pilotUsd: 0, playerUsd: 1 });
    expect(crewRunSplit(0)).toEqual({ pilotUsd: 0, playerUsd: 0 });
    expect(crewRunSplit(1_001)).toEqual({ pilotUsd: 250, playerUsd: 751 });
  });
});

describe('planning a crew run: refusals', () => {
  it('refuses before the career, trading and the crew are open', () => {
    expect(planCrewRun(input({ access: { ...ACCESS, hasCareer: false } }))).toEqual({ ok: false, reason: 'noCareer' });
    expect(planCrewRun(input({ access: { ...ACCESS, level: tradeOpensAtLevel() - 1 } }))).toEqual({ ok: false, reason: 'tradeLocked' });
    expect(planCrewRun(input({ access: { ...ACCESS, level: crewUnlockLevel() - 1 } }))).toEqual({ ok: false, reason: 'crewLocked' });
    expect(planCrewRun(input({ access: { ...ACCESS, level: crewDispatchOpensAtLevel() } })).ok).toBe(true);
  });

  it('refuses an aircraft that is not owned, unknown, on your run, already crew-flown or grounded', () => {
    expect(planCrewRun(input({ aircraft: null }))).toEqual({ ok: false, reason: 'notOwned' });
    expect(planCrewRun(input({ aircraft: { ...PLANE, aircraftClass: null } }))).toEqual({ ok: false, reason: 'unknownAircraft' });
    expect(planCrewRun(input({ aircraft: { ...PLANE, cruiseKt: 0 } }))).toEqual({ ok: false, reason: 'unknownAircraft' });
    expect(planCrewRun(input({ access: { ...ACCESS, activeOwnedId: 'a1' } }))).toEqual({ ok: false, reason: 'onMission' });
    expect(planCrewRun(input({ access: { ...ACCESS, runs: [{ ownedAircraftId: 'a1', memberId: 'crew-m2' }] } }))).toEqual({ ok: false, reason: 'crewFlown' });
    expect(planCrewRun(input({ aircraft: { ...PLANE, grounded: true } }))).toEqual({ ok: false, reason: 'grounded' });
    expect(planCrewRun(input({ source: { kind: 'hold', ownedAircraftId: 'a2' } }))).toEqual({ ok: false, reason: 'notOwned' });
    // Another aircraft's run doesn't block this one.
    expect(planCrewRun(input({ access: { ...ACCESS, runs: [{ ownedAircraftId: 'a2', memberId: 'crew-m2' }] } })).ok).toBe(true);
  });

  it('refuses a missing or busy member, and an aircraft above their rank’s max class (§8 [C] 2 / 4 / 6)', () => {
    expect(planCrewRun(input({ member: null }))).toEqual({ ok: false, reason: 'memberNotFound' });
    expect(planCrewRun(input({ access: { ...ACCESS, runs: [{ ownedAircraftId: 'a2', memberId: 'crew-m1' }] } }))).toEqual({ ok: false, reason: 'memberBusy' });
    expect(balance.crew.maxClass).toEqual({ 1: 2, 2: 4, 3: 6 });
    expect(planCrewRun(input({ aircraft: { ...PLANE, aircraftClass: 2 } })).ok).toBe(true);
    expect(planCrewRun(input({ aircraft: { ...PLANE, aircraftClass: 3 } }))).toEqual({ ok: false, reason: 'classTooHigh' });
    expect(planCrewRun(input({ aircraft: { ...PLANE, aircraftClass: 3 }, member: member({ rank: 2 }) })).ok).toBe(true);
    expect(planCrewRun(input({ aircraft: { ...PLANE, aircraftClass: 6 }, member: member({ rank: 2 }) }))).toEqual({ ok: false, reason: 'classTooHigh' });
    expect(planCrewRun(input({ aircraft: { ...PLANE, aircraftClass: 6 }, member: member({ rank: 3 }) })).ok).toBe(true);
    expect(crewMemberBlockOf(ACCESS, member(), 2)).toBeNull();
  });

  it('refuses an empty hold, an unknown field, no buyer and a short runway (crew fly unverified and unpaved strips)', () => {
    expect(planCrewRun(input({ cargo: EMPTY_CARGO }))).toEqual({ ok: false, reason: 'emptyHold' });
    expect(planCrewRun(input({ start: null }))).toEqual({ ok: false, reason: 'unknownAirport' });
    expect(planCrewRun(input({ dest: null }))).toEqual({ ok: false, reason: 'unknownAirport' });
    expect(planCrewRun(input({ pickup: ZAAA }))).toEqual({ ok: false, reason: 'unknownAirport' });
    expect(planCrewRun(input({ buyerFor: () => null }))).toEqual({ ok: false, reason: 'noBuyer' });
    expect(planCrewRun(input({ buyerFor: () => entry('ZAAA') }))).toEqual({ ok: false, reason: 'noBuyer' });
    expect(planCrewRun(input({ buyerFor: () => entry('ZCCC', { flags: ['short'] }) }))).toEqual({ ok: false, reason: 'shortRunway' });
    expect(planCrewRun(input({ buyerFor: () => entry('ZCCC', { flags: ['stripUnverified', 'unpaved'] }) })).ok).toBe(true);
  });

  it('refuses a stash dispatch from an aircraft parked elsewhere, an empty stash, and goods that do not fit', () => {
    const stash = withStash(EMPTY_CARGO, 'ZBBB', [herbs(5)]);
    const src = { kind: 'stash' as const, code: 'ZBBB', ownedAircraftId: 'a1' };
    expect(planCrewRun(input({ cargo: stash, source: { ...src, code: 'ZAAA' } }))).toEqual({ ok: false, reason: 'notAtStash' });
    expect(planCrewRun(input({ cargo: EMPTY_CARGO, source: src }))).toEqual({ ok: false, reason: 'notInStash' });
    expect(planCrewRun(input({ cargo: stash, source: src, aircraft: { ...PLANE, capacityKg: 5 } }))).toEqual({ ok: false, reason: 'nothingFits' });
  });
});

describe('planning a crew run: the run and the estimate', () => {
  it('ferries from the member’s station to the aircraft, then flies the route; the ETA is the cruise time', () => {
    const r = planCrewRun(input());
    if (!r.ok) throw new Error(r.reason);
    const ferryNm = haversineNm(ZAAA, ZBBB);
    const routeNm = haversineNm(ZBBB, ZCCC);
    expect(r.run).toEqual({
      id: `${CREW_RUN_ID_PREFIX}crew-m1:${T0}`,
      memberId: 'crew-m1',
      ownedAircraftId: 'a1',
      startCode: 'ZAAA',
      pickupCode: 'ZBBB',
      destCode: 'ZCCC',
      ferryNm,
      routeNm,
      cruiseKt: 120,
      tier: 1,
      interceptChance: 0.15,
      departAtMs: T0,
      arriveAtMs: T0 + crewFlightMs(ferryNm, routeNm, 120),
    });
    expect(r.quote).toMatchObject({ ferryNm, routeNm, cruiseKt: 120, revenueUsd: 5_000, pilotUsd: 1_250, playerUsd: 3_750, interceptChance: 0.15, loaded: [] });
    expect(r.quote.flightMs).toBe(r.run.arriveAtMs - T0);
    expect(r.quote.lines).toEqual([herbs(10)]);
    // The hold is unchanged: the goods ride in it.
    expect(r.cargo).toBe(HOLD);
  });

  it('has no pickup leg when the member is stationed at the aircraft', () => {
    const r = planCrewRun(input({ member: member({ stationCode: 'ZBBB' }), start: ZBBB }));
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.ferryNm).toBe(0);
    expect(r.run.arriveAtMs - T0).toBe(crewFlightMs(0, haversineNm(ZBBB, ZCCC), 120));
  });

  it('takes the highest tier aboard and the member’s skill for the interception chance', () => {
    const cargo = withHold(EMPTY_CARGO, 'a1', [herbs(1), { commodityId: SEALED, units: 1, costUsd: 30_000 }]);
    const r = planCrewRun(input({ cargo, member: member({ skill: 100 }) }));
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.tier).toBe(5);
    expect(r.run.interceptChance).toBeCloseTo(0.2, 12);
  });

  it('loads a stash into the aircraft parked there: in stash order, what fits (the lab seam)', () => {
    const stash = withStash(EMPTY_CARGO, 'ZBBB', [herbs(5), { commodityId: RESIN, units: 10, costUsd: 1_500 }]);
    // 60 kg: 5 herb bales (50 kg), then 2 of the resin (10 kg).
    const r = planCrewRun(input({ cargo: stash, source: { kind: 'stash', code: 'ZBBB', ownedAircraftId: 'a1' }, aircraft: { ...PLANE, capacityKg: 60 } }));
    if (!r.ok) throw new Error(r.reason);
    expect(r.quote.loaded.map((l) => [l.commodityId, l.units])).toEqual([
      [HERB, 5],
      [RESIN, 2],
    ]);
    expect(holdOf(r.cargo, 'a1').map((l) => [l.commodityId, l.units])).toEqual([
      [HERB, 5],
      [RESIN, 2],
    ]);
    expect(stashOf(r.cargo, 'ZBBB').map((l) => [l.commodityId, l.units])).toEqual([[RESIN, 8]]);
    // The cost basis moves with the units (cents exact).
    const total = (c: CargoState) => [...holdOf(c, 'a1'), ...stashOf(c, 'ZBBB')].reduce((s, l) => s + l.costUsd, 0);
    expect(total(r.cargo)).toBeCloseTo(total(stash), 6);
  });

  it('loadStashForCrew adds to what the hold already carries', () => {
    const cargo = withStash(withHold(EMPTY_CARGO, 'a1', [herbs(2)]), 'ZBBB', [herbs(3)]);
    const out = loadStashForCrew(cargo, 'ZBBB', 'a1', 1_000);
    expect(holdOf(out.cargo, 'a1')).toEqual([{ commodityId: HERB, units: 5, costUsd: 500 }]);
    expect(stashOf(out.cargo, 'ZBBB')).toEqual([]);
    expect(out.loaded).toEqual([herbs(3)]);
  });

  it('lists crew-flown aircraft and busy members', () => {
    const runs = [run(), run({ id: 'crewrun:crew-m2:1', memberId: 'crew-m2', ownedAircraftId: 'a2' })];
    expect(crewFlownIds(runs)).toEqual(['a1', 'a2']);
    expect(crewBusyMemberIds(runs)).toEqual(['crew-m1', 'crew-m2']);
    expect(crewAircraftBlockOf({ ...ACCESS, runs }, PLANE)).toBe('crewFlown');
  });
});

describe('the aircraft is busy while crew-flown: no Load / Unload / Buy at its hold', () => {
  it('holdBlockOf reads crewFlown for that aircraft only', () => {
    const access: CargoAccess = { hasCareer: true, level: 20, runActive: false, locationCode: 'ZBBB', activeOwnedId: null, crewFlownIds: ['a1'] };
    expect(holdBlockOf(access, { id: 'a1', locationCode: 'ZBBB' })).toBe('crewFlown');
    expect(holdBlockOf(access, { id: 'a2', locationCode: 'ZBBB' })).toBeNull();
    expect(holdBlockOf({ ...access, crewFlownIds: [] }, { id: 'a1', locationCode: 'ZBBB' })).toBeNull();
  });
});

describe('arrival: delivered', () => {
  it('sells to the buyer at arrival, splits 25/75, keeps unsold goods aboard and moves the aircraft and member', () => {
    const cargo = withHold(EMPTY_CARGO, 'a1', [herbs(10), { commodityId: RESIN, units: 4, costUsd: 600 }]);
    const { out, settled } = land(run(), state({ cargo }));
    expect(settled.result).toMatchObject({
      outcome: 'delivered',
      endedAtMs: T0 + 1.5 * HOUR,
      revenueUsd: 5_000,
      pilotUsd: 1_250,
      playerUsd: 3_750,
      bonusUsd: 0,
      debtRepaidUsd: 0,
      toCashUsd: 3_750,
      bonusEvent: null,
      lost: [],
      kept: [{ commodityId: RESIN, units: 4, costUsd: 600 }],
      aircraftDamaged: false,
      betrayal: null,
      loyaltyBefore: 60,
      loyaltyAfter: 60 + balance.crewRuns.loyalty.delivered,
    });
    expect(settled.result.sold).toEqual([{ commodityId: HERB, units: 10, unitPriceUsd: 500, revenueUsd: 5_000, costUsd: 1_000 }]);
    expect(out.state.career.cashUsd).toBe(13_750);
    expect(holdOf(out.state.cargo, 'a1')).toEqual([{ commodityId: RESIN, units: 4, costUsd: 600 }]);
    expect(settled.aircraftMove).toEqual({ ownedAircraftId: 'a1', locationCode: 'ZCCC' });
    expect(settled.member).toMatchObject({ id: 'crew-m1', stationCode: 'ZCCC', stationContinent: 'YY', loyalty: 62, skill: 0 });
    expect(out.state.roster).toEqual([settled.member]);
    expect(settled.memberLeft).toBe(false);
    expect(out.world.runs).toEqual([]);
  });

  it('pays crash debt first from your share, then cash, and never touches the loan', () => {
    // A stand-in loan: the split must carry it through untouched (its fields don't matter here).
    const loan = { id: 'loan-1', remainingUsd: 50_000 } as unknown as Loan;
    const s = state({ career: { cashUsd: 100, crashDebtUsd: 1_000.5, loan } });
    const { out, settled } = land(run(), s);
    expect(settled.result.debtRepaidUsd).toBe(1_000.5);
    expect(settled.result.toCashUsd).toBe(2_749.5);
    expect(out.state.career).toMatchObject({ cashUsd: 2_849.5, crashDebtUsd: 0, loan });
    const big = land(run(), state({ career: { cashUsd: 0, crashDebtUsd: 9_000 } }));
    expect(big.settled.result.debtRepaidUsd).toBe(3_750);
    expect(big.out.state.career).toEqual({ cashUsd: 0, crashDebtUsd: 5_250 });
  });

  it('keeps everything aboard when the buyer’s market is unknown (no revenue, no split)', () => {
    const { out, settled } = land(run(), state(), undefined, env({ marketAt: () => null }));
    expect(settled.result).toMatchObject({ outcome: 'delivered', revenueUsd: 0, pilotUsd: 0, playerUsd: 0, kept: [herbs(10)] });
    expect(holdOf(out.state.cargo, 'a1')).toEqual([herbs(10)]);
  });

  it('success events (§8 [C] small extra cash, loyalty, or a rare skill bump) at the configured bands', () => {
    const always = (over: Partial<typeof NO_EVENTS>) => cfgWith({ successEvents: { ...NO_EVENTS, ...over } });
    const cash = land(run(), state(), always({ cashChance: 1, cashShare: 0.1 })).settled.result;
    expect(cash).toMatchObject({ bonusEvent: 'cash', bonusUsd: 500, toCashUsd: 4_250, pilotUsd: 1_250 });
    const loyal = land(run(), state(), always({ loyaltyChance: 1, loyaltyGain: 5 })).settled.result;
    expect(loyal).toMatchObject({ bonusEvent: 'loyalty', bonusUsd: 0, loyaltyAfter: 60 + balance.crewRuns.loyalty.delivered + 5 });
    const skill = land(run(), state(), always({ skillChance: 1, skillGain: 2 })).settled.result;
    expect(skill).toMatchObject({ bonusEvent: 'skill', skillAfter: 2 });
    // Nothing sold: no event.
    expect(land(run(), state(), always({ cashChance: 1, cashShare: 0.1 }), env({ marketAt: () => null })).settled.result.bonusEvent).toBeNull();
    // Loyalty and skill stay within 0–100.
    const top = land(run(), state({ roster: [member({ loyalty: 99, skill: 99 })] }), always({ loyaltyChance: 1, loyaltyGain: 5 })).settled.result;
    expect(top.loyaltyAfter).toBe(100);
  });

  it('builds your side’s influence like a crew run (§7 [C] +3 pickup, +5 buyer, −5 to rivals at the buyer)', () => {
    const at = T0 + 1.5 * HOUR;
    const rival: InfluenceEntry = { code: 'ZCCC', factionId: 'rival-x', value: 30, asOfMs: at, graceUntilMs: at };
    const { out, settled } = land(run(), state({ influence: [rival] }));
    const value = (code: string, factionId: string) => out.state.influence.find((e) => e.code === code && e.factionId === factionId)?.value;
    expect(value('ZBBB', 'player')).toBe(balance.territory.gains.crewRunOrigin);
    expect(value('ZCCC', 'player')).toBe(balance.territory.gains.crewRunDestination);
    expect(value('ZCCC', 'rival-x')).toBe(30 + balance.territory.gains.crewRunRivalAtDestination);
    expect(balance.territory.gains.crewRunOrigin).toBe(3);
    expect(balance.territory.gains.crewRunDestination).toBe(5);
    expect(balance.territory.gains.crewRunRivalAtDestination).toBe(-5);
    expect(settled.influence.map((e) => `${e.code}/${e.factionId}`).sort()).toEqual(['ZBBB/player', 'ZCCC/player', 'ZCCC/rival-x']);
    expect(settled.influence.every((e) => e.asOfMs === at)).toBe(true);
  });

  it('wears the aircraft by one flight of the route (§2 [C] crew runs wear aircraft)', () => {
    const { settled } = land(run({ routeNm: 220, cruiseKt: 110 }));
    expect(settled.wear).toEqual(crewRunWear(220, 110, false));
    const w = balance.wear;
    expect(crewRunWear(220, 110, false)).toEqual({ engine: w.engine.perFlight + w.engine.perSimHour * 2, gear: w.gear.minPerLanding, airframe: w.airframe.perFlight });
    expect(crewRunWear(220, 110, false)).toEqual({ engine: 2.5, gear: 0.3, airframe: 0.2 });
    expect(crewRunWear(220, 110, true).airframe).toBeCloseTo(0.2 + balance.crewRuns.damageAirframeHit, 12);
    expect(crewRunWear(220, 0, false).engine).toBe(w.engine.perFlight);
  });
});

describe('arrival: intercepted and seized', () => {
  it('loses the goods, pays nothing, costs loyalty and moves no influence at interception chance 1', () => {
    const { out, settled } = land(run({ interceptChance: 1 }), state(), cfgWith({ damageChance: 0, successEvents: NO_EVENTS }));
    expect(settled.result).toMatchObject({
      outcome: 'intercepted',
      revenueUsd: 0,
      pilotUsd: 0,
      playerUsd: 0,
      toCashUsd: 0,
      sold: [],
      lost: [herbs(10)],
      kept: [],
      aircraftDamaged: false,
      loyaltyAfter: 60 + balance.crewRuns.loyalty.intercepted,
    });
    expect(holdOf(out.state.cargo, 'a1')).toEqual([]);
    expect(out.state.career).toEqual(MONEY);
    expect(settled.influence).toEqual([]);
    expect(out.state.influence).toEqual([]);
    expect(settled.wear).toEqual(crewRunWear(120, 120, false));
    // The aircraft still lands at the buyer's field and the member with it.
    expect(settled.aircraftMove).toEqual({ ownedAircraftId: 'a1', locationCode: 'ZCCC' });
    expect(settled.member?.stationCode).toBe('ZCCC');
  });

  it('is seized (the aircraft damaged) when the damage roll hits', () => {
    const { settled } = land(run({ interceptChance: 1 }), state(), cfgWith({ damageChance: 1, successEvents: NO_EVENTS }));
    expect(settled.result.outcome).toBe('seized');
    expect(settled.result.aircraftDamaged).toBe(true);
    expect(settled.wear).toEqual(crewRunWear(120, 120, true));
  });

  it('is never intercepted at chance 0', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(land(run({ id: crewRunIdOf('crew-m1', T0 + i), interceptChance: 0 })).settled.result.outcome).toBe('delivered');
    }
  });

  it('matches the chance over many seeded runs (roughly), and a run’s fate is fixed by its id', () => {
    let hits = 0;
    const n = 2_000;
    for (let i = 0; i < n; i += 1) {
      const r = run({ id: crewRunIdOf('crew-m1', T0 + i), interceptChance: 0.25 });
      if (land(r).settled.result.outcome !== 'delivered') hits += 1;
    }
    expect(hits / n).toBeGreaterThan(0.21);
    expect(hits / n).toBeLessThan(0.29);
    const r = run({ interceptChance: 0.25 });
    expect(land(r).settled.result).toEqual(land(r).settled.result);
  });
});

describe('loyalty and betrayal (§8 [C] below 20)', () => {
  const betray = (chance: number) => cfgWith({ successEvents: NO_EVENTS, betrayal: { ...DEFAULT_CREW_RUN_CONFIG.crewRuns.betrayal, chance } });

  it('never betrays at loyalty 20 after the run; can at 19', () => {
    const at20 = land(run(), state({ roster: [member({ loyalty: 20 - balance.crewRuns.loyalty.delivered })] }), betray(1)).settled;
    expect(at20.result.loyaltyAfter).toBe(20);
    expect(at20.result.betrayal).toBeNull();
    const at19 = land(run(), state({ roster: [member({ loyalty: 19 - balance.crewRuns.loyalty.delivered })] }), betray(1)).settled;
    expect(at19.result.loyaltyAfter).toBe(19);
    expect(at19.result.betrayal).not.toBeNull();
    expect(at19.memberLeft).toBe(true);
    expect(at19.member).toBeNull();
    // Below the line but the roll misses: they stay.
    const stays = land(run(), state({ roster: [member({ loyalty: 5 })] }), betray(0)).settled;
    expect(stays.result.betrayal).toBeNull();
    expect(stays.member?.loyalty).toBe(5 + balance.crewRuns.loyalty.delivered);
  });

  it('an interception’s loyalty loss can push a member under the line', () => {
    const r = land(run({ interceptChance: 1 }), state({ roster: [member({ loyalty: 30 })] }), cfgWith({ damageChance: 0, betrayal: { ...DEFAULT_CREW_RUN_CONFIG.crewRuns.betrayal, chance: 1 } })).settled;
    expect(r.result.loyaltyAfter).toBe(15);
    expect(r.result.betrayal).not.toBeNull();
  });

  /** A run id whose betrayal is `kind` (searching the seeded rolls). */
  function runWith(kind: string, roster: CrewMember[], extraInFlight: CrewRun[] = [], influence: InfluenceEntry[] = [], envOver: Partial<CrewRunEnv> = {}) {
    for (let i = 0; i < 500; i += 1) {
      const r = run({ id: crewRunIdOf('crew-m1', T0 + i) });
      const out = advanceCrewRuns(world([r, ...extraInFlight]), state({ roster, influence }), r.arriveAtMs, env(envOver), betray(1));
      if (out.settlements[0]?.result.betrayal === kind) return out;
    }
    throw new Error(`no run id gives ${kind}`);
  }

  it('a defector leaves the crew and takes nothing else', () => {
    const out = runWith('defect', [member({ loyalty: 5 }), member({ id: 'crew-m2', loyalty: 80 })]);
    expect(out.state.roster.map((m) => m.id)).toEqual(['crew-m2']);
    expect(out.settlements[0]?.result.outcome).toBe('delivered');
    expect(out.state.career.cashUsd).toBe(MONEY.cashUsd + 3_750);
  });

  it('an informant raises your other runs’ interception chance (capped at the max)', () => {
    const other = run({ id: 'crewrun:crew-m2:1', memberId: 'crew-m2', ownedAircraftId: 'a2', interceptChance: 0.15, arriveAtMs: T0 + 10 * HOUR });
    const near = run({ id: 'crewrun:crew-m3:1', memberId: 'crew-m3', ownedAircraftId: 'a3', interceptChance: 0.45, arriveAtMs: T0 + 10 * HOUR });
    const out = runWith('informant', [member({ loyalty: 5 })], [other, near]);
    const chance = (id: string) => out.world.runs.find((r) => r.id === id)?.interceptChance;
    expect(chance(other.id)).toBeCloseTo(0.15 + balance.crewRuns.betrayal.informantInterceptAdd, 12);
    expect(chance(near.id)).toBe(balance.crewRuns.interceptMax);
    expect(out.changedInFlight.map((r) => r.id).sort()).toEqual([near.id, other.id].sort());
  });

  it('a saboteur knocks your influence at the buyer down after the delivery’s gain', () => {
    const at = T0 + 1.5 * HOUR;
    const mine: InfluenceEntry = { code: 'ZCCC', factionId: 'player', value: 50, asOfMs: at, graceUntilMs: at };
    const out = runWith('sabotage', [member({ loyalty: 5 })], [], [mine]);
    const value = out.state.influence.find((e) => e.code === 'ZCCC' && e.factionId === 'player')?.value;
    expect(value).toBe(50 + balance.crewRuns.betrayal.sabotageInfluence + balance.territory.gains.crewRunDestination);
    const changed = out.settlements[0]?.influence.filter((e) => e.code === 'ZCCC' && e.factionId === 'player') ?? [];
    expect(changed).toHaveLength(1);
    expect(changed[0]?.value).toBe(value);
  });

  it('at a lab-pinned buyer the saboteur hits the value stored under the pin: the field reads 100 until the lab goes, then the lowered value (M7)', () => {
    const at = T0 + 1.5 * HOUR;
    const pinned = { baseCode: null, labCodes: ['ZCCC'] };
    const mine: InfluenceEntry = { code: 'ZCCC', factionId: 'player', value: 50, asOfMs: at, graceUntilMs: at };
    const out = runWith('sabotage', [member({ loyalty: 5 })], [], [mine], { decay: pinned });
    const stored = out.state.influence.find((e) => e.code === 'ZCCC' && e.factionId === 'player');
    expect(stored).toBeDefined();
    // The stored value drops: the delivery's gain, then the saboteur's knock.
    expect(stored?.value).toBe(50 + balance.territory.gains.crewRunDestination + balance.crewRuns.betrayal.sabotageInfluence);
    expect(out.settlements[0]?.influence.filter((e) => e.code === 'ZCCC' && e.factionId === 'player').map((e) => e.value)).toEqual([stored?.value]);
    // While the lab stands the field still reads 100.
    expect(influenceAt(stored!, at, pinned)).toBe(balance.territory.maxInfluence);
    // Released (the last lab there goes): the field reads the lowered value.
    const released = labReleaseInfluence(out.state.influence, { labs: [LAB_AT_ZCCC] }, { labs: [] }, at, pinned);
    expect(released.map((e) => e.value)).toEqual([stored?.value]);
    expect(influenceAt(released[0]!, at, { baseCode: null })).toBe(stored?.value);
  });
});

describe('real-time progress, the tick and the capped catch-up', () => {
  it('reports progress and the phase: the pickup leg, then the route', () => {
    const r = run(); // 60 nm ferry + 120 nm route over 1.5 h: the first third is the ferry.
    expect(crewRunProgress(r, T0 - 1)).toEqual({ progress: 0, phase: 'ferry' });
    expect(crewRunProgress(r, T0 + 0.25 * HOUR)).toEqual({ progress: 0.25 / 1.5, phase: 'ferry' });
    expect(crewRunProgress(r, T0 + 0.5 * HOUR).phase).toBe('route');
    expect(crewRunProgress(r, T0 + 3 * HOUR)).toEqual({ progress: 1, phase: 'route' });
    expect(crewRunProgress(run({ ferryNm: 0 }), T0).phase).toBe('route');
    expect(crewRunProgress(run({ arriveAtMs: T0 }), T0).progress).toBe(1);
  });

  it('places the run along start → pickup → buyer', () => {
    const r = run();
    const at = (ms: number) => crewRunPosition(r, ms, ZAAA, ZBBB, ZCCC);
    expect(at(T0)?.lonDeg).toBeCloseTo(0, 6);
    expect(at(T0 + 0.5 * HOUR)?.lonDeg).toBeCloseTo(1, 6);
    expect(at(T0 + 1.5 * HOUR)?.lonDeg).toBeCloseTo(3, 6);
    expect(at(T0 + HOUR)?.lonDeg).toBeCloseTo(2, 3);
    expect(crewRunPosition(r, T0, null, ZBBB, ZCCC)).toBeNull();
    expect(crewRunPosition(r, T0 + HOUR, null, ZBBB, ZCCC)?.lonDeg).toBeCloseTo(2, 3);
    expect(crewRunPosition(r, T0, ZAAA, null, ZCCC)).toBeNull();
  });

  it('a run lands exactly at its arrival, not a millisecond before', () => {
    const r = run();
    expect(advanceCrewRuns(world([r]), state(), r.arriveAtMs - 1, env()).settlements).toEqual([]);
    expect(advanceCrewRuns(world([r]), state(), r.arriveAtMs, env()).settlements).toHaveLength(1);
  });

  it('many 1-minute ticks give the same result as one catch-up', () => {
    const roster = [member(), member({ id: 'crew-m2', loyalty: 18, skill: 40, stationCode: 'ZBBB' }), member({ id: 'crew-m3', loyalty: 25 })];
    const cargo = withHold(withHold(withHold(EMPTY_CARGO, 'a1', [herbs(10)]), 'a2', [herbs(4)]), 'a3', [herbs(7), { commodityId: RESIN, units: 3, costUsd: 300 }]);
    const runs = [
      run({ interceptChance: 0.3 }),
      run({ id: 'crewrun:crew-m2:5', memberId: 'crew-m2', ownedAircraftId: 'a2', interceptChance: 0.4, arriveAtMs: T0 + 2 * HOUR }),
      run({ id: 'crewrun:crew-m3:9', memberId: 'crew-m3', ownedAircraftId: 'a3', interceptChance: 0.2, arriveAtMs: T0 + 4.25 * HOUR }),
    ];
    const s0 = state({ cargo, roster, career: { cashUsd: 500, crashDebtUsd: 2_000 } });
    const end = T0 + 5 * HOUR;
    const once = advanceCrewRuns(world(runs), s0, end, env());

    let w = world(runs);
    let s = s0;
    const settlements = [];
    for (let t = T0 + 60_000; t <= end; t += balance.crewRuns.tickMs) {
      const step = advanceCrewRuns(w, s, t, env());
      w = step.world;
      s = step.state;
      settlements.push(...step.settlements);
    }
    expect(once.settlements).toHaveLength(3);
    expect(settlements).toEqual(once.settlements);
    expect(s).toEqual(once.state);
    expect(w).toEqual(once.world);
  });

  it('settles runs due together earliest first, ties by id', () => {
    const a = run({ id: 'crewrun:crew-m2:1', memberId: 'crew-m2', ownedAircraftId: 'a2', arriveAtMs: T0 + HOUR });
    const b = run({ id: 'crewrun:crew-m1:1', arriveAtMs: T0 + HOUR });
    const c = run({ id: 'crewrun:crew-m0:1', memberId: 'crew-m0', ownedAircraftId: 'a0', arriveAtMs: T0 + 0.5 * HOUR });
    const out = advanceCrewRuns(world([a, b, c]), state(), T0 + 2 * HOUR, env());
    expect(out.settlements.map((x) => x.run.id)).toEqual([c.id, b.id, a.id]);
  });

  it('catches up at most 24 h: the time beyond pauses every run in flight', () => {
    expect(balance.crewRuns.catchUpCapHours).toBe(24);
    const r = run({ arriveAtMs: T0 + 30 * HOUR });
    // Exactly 24 h away: nothing is skipped.
    const exact = advanceCrewRuns(world([r]), state(), T0 + 24 * HOUR, env());
    expect(exact.skippedMs).toBe(0);
    expect(exact.changedInFlight).toEqual([]);
    expect(exact.world.runs[0]?.arriveAtMs).toBe(T0 + 30 * HOUR);
    expect(exact.world.lastTickMs).toBe(T0 + 24 * HOUR);
    // 1 ms more: 1 ms skipped, the run arrives 1 ms later.
    const over = advanceCrewRuns(world([r]), state(), T0 + 24 * HOUR + 1, env());
    expect(over.skippedMs).toBe(1);
    expect(over.world.runs[0]).toMatchObject({ departAtMs: T0 + 1, arriveAtMs: T0 + 30 * HOUR + 1 });
    expect(over.changedInFlight.map((x) => x.id)).toEqual([r.id]);
    // Two days away: only one is flown, so a run due in 30 h is still 6 h out.
    const away = advanceCrewRuns(world([r]), state(), T0 + 48 * HOUR, env());
    expect(away.settlements).toEqual([]);
    expect(away.world.runs[0]?.arriveAtMs).toBe(T0 + 54 * HOUR);
    // A run due inside the capped window lands at its (shifted) arrival.
    const soon = run({ arriveAtMs: T0 + 2 * HOUR });
    const back = advanceCrewRuns(world([soon]), state(), T0 + 48 * HOUR, env());
    expect(back.skippedMs).toBe(24 * HOUR);
    expect(back.settlements[0]?.result.endedAtMs).toBe(T0 + 26 * HOUR);
  });

  it('the first tick (no clock yet) skips nothing; the clock never runs backwards', () => {
    const r = run({ arriveAtMs: T0 + 100 * HOUR });
    const first = advanceCrewRuns(world([r], null), state(), T0 + 50 * HOUR, env());
    expect(first.skippedMs).toBe(0);
    expect(first.world.lastTickMs).toBe(T0 + 50 * HOUR);
    const back = advanceCrewRuns(world([r], T0 + 10 * HOUR), state(), T0, env());
    expect(back.world.lastTickMs).toBe(T0 + 10 * HOUR);
    expect(back.skippedMs).toBe(0);
    expect(emptyCrewRunWorld(CAREER)).toEqual({ careerId: CAREER, runs: [], lastTickMs: null });
  });
});

describe('Recall Pilot (§8 [C] cancelled for no payout)', () => {
  it('ends the run now with nothing moved, paid or worn; the member loses a little loyalty', () => {
    const r = run();
    const out = recallCrewRun(world([r]), [member()], r.id, T0 + 600_000);
    if (!out) throw new Error('not found');
    expect(out.world.runs).toEqual([]);
    expect(out.settlement).toMatchObject({ aircraftMove: null, wear: null, influence: [], memberLeft: false });
    expect(out.settlement.result).toMatchObject({ outcome: 'recalled', endedAtMs: T0 + 600_000, revenueUsd: 0, toCashUsd: 0, loyaltyAfter: 60 + balance.crewRuns.loyalty.recalled });
    expect(out.roster[0]).toMatchObject({ stationCode: 'ZAAA', loyalty: 57 });
    expect(recallCrewRun(world([r]), [member()], 'crewrun:nobody:1', T0)).toBeNull();
  });

  it('a run at or past its ETA has landed: no recall (1 ms before still recalls)', () => {
    const r = run();
    expect(recallCrewRun(world([r]), [member()], r.id, r.arriveAtMs - 1)).not.toBeNull();
    expect(recallCrewRun(world([r]), [member()], r.id, r.arriveAtMs)).toBeNull();
    expect(recallCrewRun(world([r]), [member()], r.id, r.arriveAtMs + HOUR)).toBeNull();
  });

  it('can end in a betrayal below 20, but never sabotage (the member never reached the buyer)', () => {
    const cfg = cfgWith({ betrayal: { ...DEFAULT_CREW_RUN_CONFIG.crewRuns.betrayal, chance: 1 } });
    const kinds = new Set<string | null>();
    for (let i = 0; i < 200; i += 1) {
      const r = run({ id: crewRunIdOf('crew-m1', T0 + i) });
      const out = recallCrewRun(world([r]), [member({ loyalty: 22 })], r.id, T0, cfg);
      kinds.add(out?.settlement.result.betrayal ?? 'none');
    }
    expect(kinds.has('sabotage')).toBe(false);
    expect(kinds.has('none')).toBe(false);
    expect([...kinds].sort()).toEqual(['defect', 'informant']);
  });
});

describe('payout due and loading saved runs', () => {
  it('payout due is your 75% at the buyer’s price today', () => {
    expect(crewRunPayoutDue([herbs(10)], BUYER, noTradePerks, 'ZCCC')).toBe(3_750);
    expect(crewRunPayoutDue([herbs(10)], null, noTradePerks, 'ZCCC')).toBe(0);
  });

  it('parseCrewRun accepts a stored run and rejects malformed ones', () => {
    const r = run();
    expect(parseCrewRun(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(parseCrewRun(null)).toBeNull();
    expect(parseCrewRun([])).toBeNull();
    expect(parseCrewRun({ ...r, id: 'job:1' })).toBeNull();
    expect(parseCrewRun({ ...r, tier: 6 })).toBeNull();
    expect(parseCrewRun({ ...r, cruiseKt: 0 })).toBeNull();
    expect(parseCrewRun({ ...r, interceptChance: 1.5 })).toBeNull();
    expect(parseCrewRun({ ...r, arriveAtMs: r.departAtMs - 1 })).toBeNull();
    expect(parseCrewRun({ ...r, destCode: '' })).toBeNull();
  });

  it('a run id is the prefix, the member and the whole dispatch ms', () => {
    expect(crewRunIdOf('crew-m1', 12.7)).toBe('crewrun:crew-m1:12');
  });
});

describe('crew runs and turf wars (M5 item 3b)', () => {
  const COPPER = 'rival.copperhead';
  const MIN = 60_000;
  const DECAY = { baseCode: null };
  /** No pushes and no attacks: only the wars already on resolve. */
  const QUIET: RivalConfig = {
    ...DEFAULT_RIVAL_CONFIG,
    rivals: { ...balance.rivals, pushesPerDay: 0, attacks: { ...balance.rivals.attacks, perDay: { neutral: 0, wary: 0, hostile: 0, atWar: 0 } } },
  };
  const ctx = (crew: readonly CrewMember[]): RivalTickContext => ({ factionId: 'faction.saltwater', level: 20, sideId: 'player', decay: DECAY, crew });
  /** An entry that holds its value (grace for 30 days). */
  const held = (code: string, factionId: string, value: number, asOfMs: number): InfluenceEntry => ({ code, factionId, value, asOfMs, graceUntilMs: asOfMs + 720 * HOUR });
  const war = (code: string, deadlineMs: number): TurfWar => ({ code, rivalId: COPPER, startedAtMs: T0 - 24 * HOUR, deadlineMs });
  /** The rival world with `wars`, its clock one tick before `atMs`: one rivalCatchUp at `atMs` runs that tick. */
  const rivalWorld = (wars: TurfWar[], atMs: number): RivalWorld => ({ ...emptyRivalWorld(CAREER), lastTickMinute: rivalTickIndexOf(atMs, QUIET) - 1, wars });
  const at = T0 + 1.5 * HOUR; // run()'s arrival
  /** A war at `code` lost at `atMs` (the deadline is now and the rival leads there). */
  const loseWarAt = (code: string, atMs: number, crew: readonly CrewMember[]) =>
    rivalCatchUp(rivalWorld([war(code, atMs)], atMs), [held(code, COPPER, 50, at)], {}, atMs, ctx(crew), QUIET);

  it('[D] a delivery into a war airport moves the usual +3/+5/−5, not the +20 push, and that counts toward the war lead', () => {
    // A war at the buyer (ZCCC): you 40, the rival 15, a lead of 25 (short of the 30 that wins).
    const w = war('ZCCC', at + 7 * 24 * HOUR);
    const influence = [held('ZCCC', 'player', 40, at), held('ZCCC', COPPER, 15, at)];
    const lead = (entries: readonly InfluenceEntry[], t: number) => turfWarLead(entries, w, t, { sideId: 'player', decay: DECAY }, QUIET);
    expect(balance.rivals.attacks.winLead).toBe(30);
    expect(lead(influence, at)).toBe(25);
    expect(rivalCatchUp(rivalWorld([w], at + MIN), influence, {}, at + MIN, ctx([]), QUIET).events).toEqual([]);

    const { out } = land(run(), state({ influence }));
    const value = (code: string, factionId: string) => out.state.influence.find((e) => e.code === code && e.factionId === factionId)?.value;
    // The crew run gains, not the turf-war push (+20 is for the player's missions only).
    expect(value('ZCCC', 'player')).toBe(40 + balance.territory.gains.crewRunDestination);
    expect(value('ZCCC', COPPER)).toBe(15 + balance.territory.gains.crewRunRivalAtDestination);
    expect(value('ZCCC', 'player')).not.toBe(40 + balance.territory.gains.turfWarPush);
    expect(value('ZBBB', 'player')).toBe(balance.territory.gains.crewRunOrigin);
    // The lead moves +10 (45 − 10 = 35 ≥ 30): the next rival tick wins the war.
    expect(lead(out.state.influence, at)).toBe(35);
    const after = rivalCatchUp(rivalWorld([w], at + MIN), out.state.influence, {}, at + MIN, ctx(out.state.roster), QUIET);
    expect(after.events.map((e) => e.kind)).toEqual(['won']);
    expect(after.world.wars).toEqual([]);
  });

  it('[D] a war lost first, then an interception: the losses add up (60 − 10 − 15 = 35)', () => {
    // The member is stationed at the run's start (ZAAA) until it lands; the war there is lost.
    const lost = loseWarAt('ZAAA', at, [member()]);
    expect(lost.events.map((e) => e.kind)).toEqual(['lost']);
    expect(balance.rivals.attacks.lossCrewLoyalty).toBe(10);
    expect(lost.crewLoyalty).toEqual([{ memberId: 'crew-m1', loyalty: 50 }]);
    const roster = [member({ loyalty: lost.crewLoyalty[0]!.loyalty })];
    const { settled } = land(run({ interceptChance: 1 }), state({ roster }), cfgWith({ damageChance: 0, successEvents: NO_EVENTS }));
    expect(settled.result).toMatchObject({ outcome: 'intercepted', loyaltyBefore: 50, loyaltyAfter: 50 + balance.crewRuns.loyalty.intercepted });
    expect(settled.result.loyaltyAfter).toBe(35);
  });

  it('[D] a delivery first, then a war lost at the buyer: the member landed there, so it hits (60 + 2 − 10 = 52)', () => {
    const { out } = land(run());
    expect(out.state.roster.find((m) => m.id === 'crew-m1')).toMatchObject({ loyalty: 62, stationCode: 'ZCCC' });
    expect(loseWarAt('ZCCC', at + MIN, out.state.roster).crewLoyalty).toEqual([{ memberId: 'crew-m1', loyalty: 52 }]);
    // A war lost at the start field after the landing no longer touches them.
    const atStart = loseWarAt('ZAAA', at + MIN, out.state.roster);
    expect(atStart.events.map((e) => e.kind)).toEqual(['lost']);
    expect(atStart.crewLoyalty).toEqual([]);
  });

  it('[D] the betrayal line reads the loyalty with the war loss in it (30 − 10 = 20: a delivery keeps them, an interception does not)', () => {
    const lossFrom = (loyalty: number) => loseWarAt('ZAAA', at, [member({ loyalty })]).crewLoyalty[0]!.loyalty;
    const sure = cfgWith({ damageChance: 0, successEvents: NO_EVENTS, betrayal: { ...DEFAULT_CREW_RUN_CONFIG.crewRuns.betrayal, chance: 1 } });
    expect(lossFrom(30)).toBe(20);
    const delivered = land(run(), state({ roster: [member({ loyalty: lossFrom(30) })] }), sure).settled;
    expect(delivered.result).toMatchObject({ loyaltyAfter: 22, betrayal: null });
    const intercepted = land(run({ interceptChance: 1 }), state({ roster: [member({ loyalty: lossFrom(30) })] }), sure).settled;
    expect(intercepted.result.loyaltyAfter).toBe(5);
    expect(intercepted.result.betrayal).not.toBeNull();
    expect(intercepted.memberLeft).toBe(true);
  });
});
