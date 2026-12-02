import { AIRCRAFT_CATALOGUE, balance, CUSTOM_AIRCRAFT_RULES, type CatalogAircraft } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  M_PER_NM,
  type ActiveRun,
  type AircraftClassNumber,
  type BoardAirport,
  type BoardJob,
  type CustomAircraft,
  type CustomAircraftInput,
  type OwnedAircraft,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT_CLASSES,
  applyFlightEvent,
  assignMapping,
  buyAircraft,
  catalogEntry,
  classUnlockLevel,
  createCustomAircraft,
  customAircraftPriceUsd,
  customAircraftRentUsd,
  customCatalogEntry,
  customLimitsOf,
  DEFAULT_CATALOGUE,
  deleteCustomAircraft,
  initialRunState,
  LEDGER_CATEGORIES,
  matchTitle,
  NEW_CONDITION,
  parseCustomAircraft,
  planFailure,
  removeMapping,
  replayLedger,
  resaleValueUsd,
  sellAircraft,
  uniqueId,
  validateCustomAircraft,
  withCustomAircraft,
  type RunEngineState,
} from '../src/index.js';

// M2 task 2c: Showroom, buying, custom aircraft, REASSIGN, sale refusals (deep dive §2).

const T = 1_700_000_000_000;
const c152 = catalogEntry('cessna-152') as CatalogAircraft;
const L1 = 1;
const L8 = 8; // class 2 opens (unlock ladder)

const input = (over: Partial<CustomAircraftInput> = {}): CustomAircraftInput => ({
  name: 'Acme Bushhawk',
  msfsTitle: 'Acme Bushhawk 300',
  class: 1,
  cargoKg: 200,
  cruiseKt: 120,
  rangeNm: 600,
  minRunwayFt: null,
  ...over,
});

const custom = (over: Partial<CustomAircraft> = {}): CustomAircraft => ({ ...input(), id: 'custom-1', createdAtMs: T, ...over });

const owned = (id: string, catalogId: string, over: Partial<OwnedAircraft> = {}): OwnedAircraft => ({
  id,
  catalogId,
  locationCode: 'ZHOM',
  acquiredAtMs: T,
  source: 'purchase',
  condition: { ...NEW_CONDITION },
  ...over,
});

type Money = { cashUsd: number; crashDebtUsd: number };
const buyCtx = (over: Partial<Parameters<typeof buyAircraft<Money>>[0]> = {}) => ({
  catalogue: DEFAULT_CATALOGUE,
  owned: [] as OwnedAircraft[],
  career: { cashUsd: 50_000, crashDebtUsd: 0 } as Money,
  level: L1,
  runActive: false,
  locationCode: 'ZHOM' as string | null,
  nowMs: T,
  ...over,
});

describe('buyAircraft (Showroom BUY at the current location)', () => {
  it('buys a new aircraft (100/100/100) parked at the current location, paid from cash', () => {
    const r = buyAircraft(buyCtx(), 'cessna-152');
    expect(r).toEqual({
      ok: true,
      priceUsd: c152.priceUsd,
      career: { cashUsd: 50_000 - c152.priceUsd, crashDebtUsd: 0 },
      aircraft: { id: `owned-${T.toString(36)}`, catalogId: 'cessna-152', locationCode: 'ZHOM', acquiredAtMs: T, source: 'purchase', condition: NEW_CONDITION },
    });
  });

  it('cash must cover the price [D]: exactly the price buys, one dollar short is refused', () => {
    expect(buyAircraft(buyCtx({ career: { cashUsd: c152.priceUsd, crashDebtUsd: 0 } }), 'cessna-152')).toMatchObject({ ok: true, career: { cashUsd: 0 } });
    expect(buyAircraft(buyCtx({ career: { cashUsd: c152.priceUsd - 1, crashDebtUsd: 0 } }), 'cessna-152')).toEqual({ ok: false, reason: 'cannotAfford' });
  });

  it('refusals: unknown id, locked class (browsable, not buyable), active run [D], unknown location [D]', () => {
    expect(buyAircraft(buyCtx(), 'no-such-aircraft')).toEqual({ ok: false, reason: 'unknownAircraft' });
    expect(buyAircraft(buyCtx({ career: { cashUsd: 1e9, crashDebtUsd: 0 } }), 'diamond-da62')).toEqual({ ok: false, reason: 'classLocked' });
    expect(buyAircraft(buyCtx({ career: { cashUsd: 1e9, crashDebtUsd: 0 }, level: L8 }), 'diamond-da62')).toMatchObject({ ok: true });
    expect(buyAircraft(buyCtx({ runActive: true }), 'cessna-152')).toEqual({ ok: false, reason: 'runActive' });
    expect(buyAircraft(buyCtx({ locationCode: null }), 'cessna-152')).toEqual({ ok: false, reason: 'noLocation' });
  });

  it('a custom entry is bought at its class-average price; a second purchase in the same ms gets its own id', () => {
    const catalogue = withCustomAircraft([custom()]);
    const first = buyAircraft(buyCtx({ catalogue }), 'custom-1');
    expect(first).toMatchObject({ ok: true, priceUsd: balance.classes[1].customPriceUsd });
    if (!first.ok) throw new Error('expected a purchase');
    const second = buyAircraft(buyCtx({ catalogue, owned: [first.aircraft] }), 'custom-1');
    expect(second.ok && second.aircraft.id).toBe(`owned-${T.toString(36)}-2`);
  });

  it('uniqueId adds -2, -3 … when taken', () => {
    expect(uniqueId('x-', 35, new Set())).toBe('x-z');
    expect(uniqueId('x-', 35, new Set(['x-z', 'x-z-2']))).toBe('x-z-3');
  });

  it('ledger replay counts aircraftPurchase as cash', () => {
    expect(
      replayLedger([
        { category: LEDGER_CATEGORIES.careerStart, amountCents: 50_000_00 },
        { category: LEDGER_CATEGORIES.aircraftPurchase, amountCents: -11_000_00 },
      ]),
    ).toEqual({ cashUsd: 39_000, crashDebtUsd: 0, unknownCategories: [] });
  });
});

describe('custom aircraft: price, limits and validation', () => {
  it('price = the class-average price from balance; rent = round(price × rentFractionOfPrice)', () => {
    for (const cls of AIRCRAFT_CLASSES) {
      expect(customAircraftPriceUsd(cls)).toBe(balance.classes[cls].customPriceUsd);
      expect(customAircraftRentUsd(cls)).toBe(Math.round(balance.classes[cls].customPriceUsd * balance.aircraft.custom.rentFractionOfPrice));
      const entry = customCatalogEntry(custom({ class: cls }));
      expect(entry.priceUsd).toBe(balance.classes[cls].customPriceUsd);
    }
  });

  it('class unlock levels come from the ladder (1, 8, 16, 22, 30, 40)', () => {
    expect(AIRCRAFT_CLASSES.map(classUnlockLevel)).toEqual([1, 8, 16, 22, 30, 40]);
  });

  it('accepts every number at its class limits (inclusive) and refuses one above or below', () => {
    for (const cls of AIRCRAFT_CLASSES) {
      const lim = customLimitsOf(cls);
      const atMax = input({ class: cls, cargoKg: lim.maxCargoKg, cruiseKt: lim.maxCruiseKt, rangeNm: lim.maxRangeNm, minRunwayFt: lim.maxRunwayFt });
      const atMin = input({ class: cls, cargoKg: lim.minCargoKg, cruiseKt: lim.minCruiseKt, rangeNm: lim.minRangeNm, minRunwayFt: lim.minRunwayFt });
      expect(validateCustomAircraft(atMax), `class ${cls} at max`).toEqual({ ok: true, input: atMax });
      expect(validateCustomAircraft(atMin), `class ${cls} at min`).toEqual({ ok: true, input: atMin });
      const above = input({ class: cls, cargoKg: lim.maxCargoKg + 1, cruiseKt: lim.maxCruiseKt + 1, rangeNm: lim.maxRangeNm + 1, minRunwayFt: lim.maxRunwayFt + 1 });
      const below = input({ class: cls, cargoKg: lim.minCargoKg - 1, cruiseKt: lim.minCruiseKt - 1, rangeNm: lim.minRangeNm - 1, minRunwayFt: lim.minRunwayFt - 1 });
      expect(validateCustomAircraft(above)).toEqual({ ok: false, fields: ['cargoKg', 'cruiseKt', 'rangeNm', 'minRunwayFt'] });
      expect(validateCustomAircraft(below)).toEqual({ ok: false, fields: ['cargoKg', 'cruiseKt', 'rangeNm', 'minRunwayFt'] });
    }
  });

  it('class 1 limits [D]: cargo 1–350 kg, cruise 40–200 kt, range 50–1,000 nm, min runway 100–1,000 ft', () => {
    expect(customLimitsOf(1)).toEqual({ minCargoKg: 1, maxCargoKg: 350, minCruiseKt: 40, maxCruiseKt: 200, minRangeNm: 50, maxRangeNm: 1_000, minRunwayFt: 100, maxRunwayFt: 1_000 });
  });

  it('rounds numbers to whole units before checking; trims and collapses the name; keeps the title as entered (trimmed)', () => {
    expect(validateCustomAircraft({ ...input(), name: '  Acme   Bushhawk ', msfsTitle: ' Acme Bushhawk 300 ', cargoKg: 350.4 })).toEqual({
      ok: true,
      input: input({ cargoKg: 350 }),
    });
    expect(validateCustomAircraft({ ...input(), cargoKg: 350.5 })).toEqual({ ok: false, fields: ['cargoKg'] });
  });

  it('name 2–40 characters, title up to 256 (empty allowed), class 1–6, numbers finite', () => {
    const r = CUSTOM_AIRCRAFT_RULES;
    expect(validateCustomAircraft(input({ name: 'x'.repeat(r.nameMinLength) })).ok).toBe(true);
    expect(validateCustomAircraft(input({ name: 'x'.repeat(r.nameMaxLength) })).ok).toBe(true);
    expect(validateCustomAircraft(input({ name: 'x' }))).toEqual({ ok: false, fields: ['name'] });
    expect(validateCustomAircraft(input({ name: 'x'.repeat(r.nameMaxLength + 1) }))).toEqual({ ok: false, fields: ['name'] });
    expect(validateCustomAircraft(input({ name: 'Bad\u0007Name' }))).toEqual({ ok: false, fields: ['name'] });
    expect(validateCustomAircraft(input({ msfsTitle: '' })).ok).toBe(true);
    expect(validateCustomAircraft(input({ msfsTitle: 't'.repeat(r.titleMaxLength) })).ok).toBe(true);
    expect(validateCustomAircraft(input({ msfsTitle: 't'.repeat(r.titleMaxLength + 1) }))).toEqual({ ok: false, fields: ['msfsTitle'] });
    expect(validateCustomAircraft({ ...input(), class: 7 })).toEqual({ ok: false, fields: ['class'] });
    expect(validateCustomAircraft({ ...input(), class: '1' })).toEqual({ ok: false, fields: ['class'] });
    expect(validateCustomAircraft({ ...input(), cargoKg: Number.NaN, cruiseKt: '120', rangeNm: Infinity })).toEqual({ ok: false, fields: ['cargoKg', 'cruiseKt', 'rangeNm'] });
    expect(validateCustomAircraft(null)).toMatchObject({ ok: false });
    expect(validateCustomAircraft([input()])).toMatchObject({ ok: false });
  });

  it('createCustomAircraft: custom- id, unlocked classes only, no two entries with the same MSFS title', () => {
    const ctx = { level: L1, nowMs: T, takenIds: new Set(DEFAULT_CATALOGUE.map((e) => e.id)) };
    const made = createCustomAircraft([], input(), ctx);
    expect(made).toEqual({ ok: true, custom: { ...input(), id: `custom-${T.toString(36)}`, createdAtMs: T } });
    expect(createCustomAircraft([], input({ class: 2, cargoKg: 400, cruiseKt: 180, rangeNm: 900 }), ctx)).toEqual({ ok: false, reason: 'classLocked', fields: ['class'] });
    expect(createCustomAircraft([], input({ class: 2, cargoKg: 400, cruiseKt: 180, rangeNm: 900 }), { ...ctx, level: L8 }).ok).toBe(true);
    // Same title in another form ("ACME bushhawk-300") is taken; an empty title never is.
    expect(createCustomAircraft([custom()], input({ name: 'Other', msfsTitle: 'ACME bushhawk-300' }), ctx)).toEqual({ ok: false, reason: 'titleTaken', fields: ['msfsTitle'] });
    expect(createCustomAircraft([custom({ msfsTitle: '' })], input({ msfsTitle: '' }), ctx).ok).toBe(true);
    expect(createCustomAircraft([], { ...input(), cargoKg: 9_999 }, ctx)).toEqual({ ok: false, reason: 'invalid', fields: ['cargoKg'] });
    // An id already in use (same ms) gets a suffix.
    const again = createCustomAircraft([custom({ id: `custom-${T.toString(36)}`, msfsTitle: '' })], input(), ctx);
    expect(again.ok && again.custom.id).toBe(`custom-${T.toString(36)}-2`);
  });

  it('delete guard: only with no copy owned [C], never while the active run flies it [D]', () => {
    const list = [custom()];
    expect(deleteCustomAircraft(list, 'custom-1', { owned: [owned('owned-a', 'custom-1')], activeCatalogId: null })).toEqual({ ok: false, reason: 'owned' });
    expect(deleteCustomAircraft(list, 'custom-1', { owned: [], activeCatalogId: 'custom-1' })).toEqual({ ok: false, reason: 'inUse' });
    expect(deleteCustomAircraft(list, 'custom-2', { owned: [], activeCatalogId: null })).toEqual({ ok: false, reason: 'notFound' });
    expect(deleteCustomAircraft(list, 'custom-1', { owned: [owned('owned-a', 'cessna-152')], activeCatalogId: 'cessna-152' })).toEqual({ ok: true, custom: list[0] });
  });

  it('parseCustomAircraft checks the shape only, so a later balance change keeps an owned custom aircraft known', () => {
    const big = custom({ cargoKg: 9_999 });
    expect(parseCustomAircraft(big)).toEqual(big);
    expect(parseCustomAircraft({ ...big, id: 'cessna-152' })).toBeNull();
    expect(parseCustomAircraft({ ...big, class: 9 })).toBeNull();
    expect(parseCustomAircraft({ ...big, cruiseKt: 0 })).toBeNull();
  });
});

describe('custom aircraft in recognition and ASSIGN', () => {
  const rec = (title: string, catalogue = DEFAULT_CATALOGUE) => matchTitle(title, null, catalogue);

  it('a custom entry recognises exactly its MSFS title (normal form, M2 task 2d); without it the title is unrecognised', () => {
    const catalogue = withCustomAircraft([custom()]);
    expect(rec('Acme Bushhawk 300', DEFAULT_CATALOGUE)).toMatchObject({ state: 'unrecognised' });
    expect(rec('Acme Bushhawk 300', catalogue)).toMatchObject({ state: 'recognised', catalogId: 'custom-1', via: 'pattern' });
    expect(rec('ACME BushHawk-300', catalogue)).toMatchObject({ state: 'recognised', catalogId: 'custom-1' });
    // Exact, not a substring: a longer title containing it is not this custom aircraft.
    expect(rec('ACME BushHawk-300 (Floats)', catalogue)).toMatchObject({ state: 'unrecognised' });
    expect(rec('Acme Bushhawk 3000', catalogue)).toMatchObject({ state: 'unrecognised' });
  });

  it('a short custom title never claims longer titles that contain it (exact match only)', () => {
    const catalogue = withCustomAircraft([custom({ msfsTitle: 'C' })]);
    expect(rec('C', catalogue)).toMatchObject({ state: 'recognised', catalogId: 'custom-1' });
    expect(rec('Asobo C 152', catalogue)).toMatchObject({ catalogId: 'cessna-152' });
    expect(rec('Some C Thing', catalogue)).toMatchObject({ state: 'unrecognised' });
  });

  it('an exact custom title beats a shorter built-in pattern', () => {
    const catalogue = withCustomAircraft([custom({ msfsTitle: 'Cessna 172 Turbo Floats Mod' })]);
    expect(rec('Cessna 172 Turbo Floats Mod', DEFAULT_CATALOGUE)).toMatchObject({ catalogId: 'cessna-172' });
    expect(rec('Cessna 172 Turbo Floats Mod', catalogue)).toMatchObject({ catalogId: 'custom-1' });
  });

  it('a custom entry with no title is only recognised through ASSIGN', () => {
    const catalogue = withCustomAircraft([custom({ msfsTitle: '' })]);
    const r = rec('Payware Thing', catalogue);
    expect(r.state).toBe('unrecognised');
    const out = assignMapping([], r, 'custom-1', { onGround: true, runActive: false, level: L1 }, T, catalogue);
    expect(out.ok).toBe(true);
    if (out.ok) expect(matchTitle('Payware Thing', null, catalogue, out.mappings)).toMatchObject({ catalogId: 'custom-1', via: 'mapping' });
  });
});

describe('REASSIGN a pattern-recognised aircraft (2a carry-over; deep dive §2 [C])', () => {
  const byPattern = matchTitle('Boeing 737 Classic Payware', null);
  const ctx = { onGround: true, runActive: false, level: L1 };

  it('the title is recognised by pattern first', () => {
    expect(byPattern).toMatchObject({ state: 'recognised', via: 'pattern', catalogId: 'boeing-737-max8' });
  });

  it('guards: refused while airborne, during a run, and to a locked class', () => {
    expect(assignMapping([], byPattern, 'cessna-152', { ...ctx, onGround: false }, T)).toEqual({ ok: false, reason: 'airborne' });
    expect(assignMapping([], byPattern, 'cessna-152', { ...ctx, runActive: true }, T)).toEqual({ ok: false, reason: 'runActive' });
    expect(assignMapping([], byPattern, 'diamond-da62', ctx, T)).toEqual({ ok: false, reason: 'classLocked' });
    expect(assignMapping([], byPattern, 'nope', ctx, T)).toEqual({ ok: false, reason: 'unknownAircraft' });
  });

  it('allowed on the ground with no run: the mapping overrides the pattern; REMOVE then restores the pattern', () => {
    const catalogue = withCustomAircraft([custom({ msfsTitle: '' })]);
    const out = assignMapping([], byPattern, 'custom-1', ctx, T, catalogue);
    if (!out.ok) throw new Error(out.reason);
    const mapped = matchTitle('Boeing 737 Classic Payware', null, catalogue, out.mappings);
    expect(mapped).toMatchObject({ state: 'recognised', via: 'mapping', catalogId: 'custom-1' });
    expect(removeMapping(out.mappings, mapped, { ...ctx, onGround: false })).toEqual({ ok: false, reason: 'airborne' });
    const removed = removeMapping(out.mappings, mapped, ctx);
    if (!removed.ok) throw new Error(removed.reason);
    expect(matchTitle('Boeing 737 Classic Payware', null, catalogue, removed.mappings)).toMatchObject({ via: 'pattern', catalogId: 'boeing-737-max8' });
    // A pattern match has no mapping to remove.
    expect(removeMapping([], byPattern, ctx)).toEqual({ ok: false, reason: 'notMapped' });
  });
});

describe('sale refusals (deep dive §2 [C]; M2 task 2c)', () => {
  const ctx = (over: Partial<Parameters<typeof sellAircraft>[0]> = {}) => ({
    owned: [owned('owned-a', 'cessna-152'), owned('owned-b', 'removed-id')],
    activeOwnedId: null,
    career: { cashUsd: 0, crashDebtUsd: 0 },
    entryOf: (id: string) => catalogEntry(id),
    ...over,
  });

  it('unknown price (no catalogue or custom entry): refused, never sold for $0', () => {
    expect(sellAircraft(ctx(), 'owned-b')).toEqual({ ok: false, reason: 'unknownPrice' });
  });

  it('flying the active run: refused', () => {
    expect(sellAircraft(ctx({ activeOwnedId: 'owned-a' }), 'owned-a')).toEqual({ ok: false, reason: 'runActive' });
  });

  it('in the repair shop: refused', () => {
    expect(sellAircraft(ctx({ inRepairIds: ['owned-a'] }), 'owned-a')).toEqual({ ok: false, reason: 'inRepair' });
  });

  it('otherwise sold at 60% × wear factor; a custom aircraft sells off its class-average price', () => {
    expect(sellAircraft(ctx(), 'owned-a')).toMatchObject({ ok: true, proceedsUsd: Math.round(0.6 * c152.priceUsd) });
    const catalogue = withCustomAircraft([custom()]);
    const worn = owned('owned-c', 'custom-1', { condition: { engine: 50, gear: 100, airframe: 100 } });
    const r = sellAircraft({ ...ctx(), owned: [worn], entryOf: (id) => catalogEntry(id, catalogue) }, 'owned-c');
    expect(r).toMatchObject({ ok: true, proceedsUsd: resaleValueUsd({ priceUsd: balance.classes[1].customPriceUsd }, worn.condition) });
  });
});

describe('the run engine prices a custom rental from the catalogue it is given', () => {
  const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
  const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'O', latDeg: 0, lonDeg: 0 };
  const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'D', latDeg: 40 / NM_PER_DEG, lonDeg: 0 };
  const job: BoardJob = {
    id: 'J',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 50,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 40,
    payoutUsd: 100,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
  };
  const active: ActiveRun = {
    job,
    acceptedAtMs: T,
    forced: false,
    status: 'airborne',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: T,
    aircraft: { catalogId: 'custom-1', ownedAircraftId: null, rentUsd: 228, condition: null },
  };
  const state: RunEngineState = { ...initialRunState(), active, career: { cashUsd: 100_000, crashDebtUsd: 0, totalXp: 0, level: 1 } };
  const crash = { type: 'CrashDetected' as const, atMs: T + 1, kind: 'hardLanding' as const, ...DEST };

  it('the rental damage fee is 25% of the class-average price', () => {
    const catalogue = withCustomAircraft([custom()]);
    const out = applyFlightEvent(state, crash, undefined, catalogue);
    expect(out.crash?.rentalDamage?.feeUsd).toBe(Math.round(balance.classes[1].customPriceUsd * 0.25));
    // Without the custom entries the price is unknown (fee 0).
    expect(applyFlightEvent(state, crash).crash?.rentalDamage?.feeUsd).toBe(0);
  });

  it('the failure plan finds a custom owned aircraft in the catalogue it is given', () => {
    const ownedRun: ActiveRun = { ...active, aircraft: { catalogId: 'custom-1', ownedAircraftId: 'owned-a', rentUsd: 0, condition: { engine: 10, gear: 100, airframe: 100 } } };
    expect(planFailure({ careerId: 'c', active: ownedRun })).toMatchObject({ kind: 'none', reason: 'unknownAircraft' });
    // Known now: it gets a real roll (events enabled since M2 3b), so it is planned or the roll missed.
    const known = planFailure({ careerId: 'c', active: ownedRun, catalogue: withCustomAircraft([custom()]) });
    expect(known.kind === 'planned' || known.reason === 'rollMissed').toBe(true);
  });
});

describe('content: the catalogue fits its own class limits', () => {
  it('every built-in aircraft is within its class customMax (so an add-on of the class fits too)', () => {
    for (const e of AIRCRAFT_CATALOGUE as readonly CatalogAircraft[]) {
      const m = balance.classes[e.class as AircraftClassNumber].customMax;
      expect(e.cargoKg, e.id).toBeLessThanOrEqual(m.cargoKg);
      expect(e.cruiseKt, e.id).toBeLessThanOrEqual(m.cruiseKt);
      expect(e.rangeNm, e.id).toBeLessThanOrEqual(m.rangeNm);
    }
  });
});
