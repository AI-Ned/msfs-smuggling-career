import { AIRCRAFT_CATALOGUE, balance, type CatalogAircraft } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type AircraftCondition, type AircraftMapping, type AircraftRecognition, type BoardAirport, type BoardJob, type OwnedAircraft } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  abandonRun,
  acceptJob,
  assignableCatalogue,
  assignMapping,
  checkAircraftForJob,
  initialRunState,
  isClassUnlocked,
  LEDGER_CATEGORIES,
  matchTitle,
  NEW_CONDITION,
  normaliseTitle,
  ownedMoveOnCompletion,
  parseActiveRun,
  removeMapping,
  replayLedger,
  savedRunOf,
  starterHandovers,
  starterLocationCode,
  type FleetAcceptContext,
  type RunEngineState,
} from '../src/index.js';

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 55,
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

const c = (id: string): CatalogAircraft => {
  const entry = (AIRCRAFT_CATALOGUE as readonly CatalogAircraft[]).find((a) => a.id === id);
  if (!entry) throw new Error(id);
  return entry;
};
const recognised = (catalogId: string): AircraftRecognition => ({ state: 'recognised', catalogId, via: 'pattern', title: 'T', livery: null });
const owned = (id: string, catalogId: string, locationCode: string, condition: AircraftCondition = { ...NEW_CONDITION }): OwnedAircraft => ({
  id,
  catalogId,
  locationCode,
  acquiredAtMs: 1,
  source: 'starterGrant',
  condition,
});

describe('normaliseTitle', () => {
  it('lower case, accents dropped, punctuation to spaces, letters and digits split', () => {
    expect(normaliseTitle('  Cessna 152 Asobo ')).toBe('cessna 152 asobo');
    expect(normaliseTitle('DA40NG')).toBe('da 40 ng');
    expect(normaliseTitle('DA-40 NG')).toBe('da 40 ng');
    expect(normaliseTitle('C152')).toBe('c 152');
    expect(normaliseTitle('Robin Cap10 (Asobo)')).toBe('robin cap 10 asobo');
    expect(normaliseTitle('Zlín Savage Cub')).toBe('zlin savage cub');
  });
});

describe('matchTitle (deep dive §2 Recognition)', () => {
  it('no title → notConnected', () => {
    expect(matchTitle(null, null)).toEqual({ state: 'notConnected' });
    expect(matchTitle('   ', 'x')).toEqual({ state: 'notConnected' });
  });

  it.each([
    ['Cessna 152 Asobo', 'cessna-152'],
    ['CESSNA 152 AEROBAT', 'cessna-152'],
    ['c152 trainer', 'cessna-152'],
    ['Cessna Skyhawk G1000 Asobo', 'cessna-172'],
    ['Cessna 172 Skyhawk Classic', 'cessna-172'],
    ['DA40NG Asobo', 'diamond-da40'],
    ['Diamond DA40 TDI', 'diamond-da40'],
    ['Zlin Aviation Savage Cub', 'zlin-savage-cub'],
    ['CubCrafters XCub', 'cubcrafters-xcub'],
    ['Cubcrafters X Cub Floats', 'cubcrafters-xcub'],
    ['CubCrafters NX Cub', 'cubcrafters-nxcub'],
    ['Icon A5', 'icon-a5'],
    ['JMB VL3 Asobo', 'jmb-vl3'],
    ['Flight Design CTLS', 'flight-design-ctls'],
    ['Robin Cap10', 'robin-cap10'],
    ['Pipistrel Virus SW121', 'pipistrel-virus'],
    ['Cessna 208B Grand Caravan EX', 'cessna-208b'],
    ['Daher TBM 930 Asobo', 'daher-tbm-930'],
    ['Cessna Citation CJ4', 'cessna-citation-cj4'],
    ['Cessna Citation Longitude', 'cessna-citation-longitude'],
    ['Airbus A320 Neo Asobo', 'airbus-a320neo'],
    ['Boeing 747-8i', 'boeing-747-8'],
  ])('"%s" → %s (variants, case, punctuation)', (title, id) => {
    expect(matchTitle(title, null)).toEqual({ state: 'recognised', catalogId: id, via: 'pattern', title, livery: null });
  });

  it('whole words only: "Cessna 1520" and "Supercubby" are unrecognised', () => {
    expect(matchTitle('Cessna 1520', null).state).toBe('unrecognised');
    expect(matchTitle('Generic Supercubby', null)).toEqual({ state: 'unrecognised', title: 'Generic Supercubby', livery: null });
  });

  it('the livery does not change pattern matching', () => {
    expect(matchTitle('Cessna 152 Asobo', 'Red Stripe')).toMatchObject({ state: 'recognised', catalogId: 'cessna-152', livery: 'Red Stripe' });
    expect(matchTitle('Cessna 152 Asobo', '')).toMatchObject({ state: 'recognised', catalogId: 'cessna-152' });
  });

  it('the longest matching pattern wins; a tie goes to the earlier entry', () => {
    const base = { class: 1, cargoKg: 1, cruiseKt: 1, rangeNm: 1, rentUsd: 1, priceUsd: 100, needsPaved: false } as const;
    const cat: CatalogAircraft[] = [
      { ...base, id: 'short', name: 'Short', msfsTitles: ['caravan'] },
      { ...base, id: 'long', name: 'Long', msfsTitles: ['grand caravan'] },
      { ...base, id: 'tie-a', name: 'A', msfsTitles: ['zz 1'] },
      { ...base, id: 'tie-b', name: 'B', msfsTitles: ['zz 1'] },
    ];
    expect(matchTitle('Grand Caravan EX', null, cat)).toMatchObject({ catalogId: 'long' });
    expect(matchTitle('Caravan 675', null, cat)).toMatchObject({ catalogId: 'short' });
    expect(matchTitle('ZZ1', null, cat)).toMatchObject({ catalogId: 'tie-a' });
  });

  it('a mapping for title + livery wins over the patterns, in normal form, for that livery only', () => {
    const mappings: AircraftMapping[] = [{ title: 'Cessna 152 Asobo', livery: 'Bush', catalogId: 'cessna-172', createdAtMs: 1 }];
    expect(matchTitle('CESSNA 152 asobo', 'bush', AIRCRAFT_CATALOGUE, mappings)).toEqual({
      state: 'recognised',
      catalogId: 'cessna-172',
      via: 'mapping',
      title: 'CESSNA 152 asobo',
      livery: 'bush',
    });
    expect(matchTitle('Cessna 152 Asobo', 'Other', AIRCRAFT_CATALOGUE, mappings)).toMatchObject({ catalogId: 'cessna-152', via: 'pattern' });
    expect(matchTitle('Cessna 152 Asobo', null, AIRCRAFT_CATALOGUE, mappings)).toMatchObject({ via: 'pattern' });
  });

  it('a mapping makes an unknown add-on recognised; a null livery matches a mapping stored with ""', () => {
    const mappings: AircraftMapping[] = [{ title: 'Payware Bushplane Mk2', livery: '', catalogId: 'cubcrafters-xcub', createdAtMs: 1 }];
    expect(matchTitle('Payware Bushplane Mk2', null)).toMatchObject({ state: 'unrecognised' });
    expect(matchTitle('Payware Bushplane Mk2', null, AIRCRAFT_CATALOGUE, mappings)).toMatchObject({ catalogId: 'cubcrafters-xcub', via: 'mapping' });
  });

  it('a mapping to a catalogue id that no longer exists is ignored', () => {
    const mappings: AircraftMapping[] = [{ title: 'Mystery', livery: '', catalogId: 'gone', createdAtMs: 1 }];
    expect(matchTitle('Mystery', null, AIRCRAFT_CATALOGUE, mappings)).toEqual({ state: 'unrecognised', title: 'Mystery', livery: null });
  });
});

describe('class unlocks come from the ladder (L1/8/16/22/30/40)', () => {
  it('isClassUnlocked at the edges', () => {
    for (const [cls, level] of [
      [1, 1],
      [2, 8],
      [3, 16],
      [4, 22],
      [5, 30],
      [6, 40],
    ] as const) {
      expect(isClassUnlocked(cls, level), `class ${cls} at L${level}`).toBe(true);
      if (level > 1) expect(isClassUnlocked(cls, level - 1), `class ${cls} at L${level - 1}`).toBe(false);
    }
  });

  it('assignableCatalogue lists only unlocked classes', () => {
    expect(new Set(assignableCatalogue(1).map((a) => a.class))).toEqual(new Set([1]));
    expect(new Set(assignableCatalogue(8).map((a) => a.class))).toEqual(new Set([1, 2]));
    expect(assignableCatalogue(50)).toHaveLength(AIRCRAFT_CATALOGUE.length);
  });
});

describe('assign / remove a mapping (deep dive §2: not airborne, not on a job, not to a locked class)', () => {
  const unknown: AircraftRecognition = { state: 'unrecognised', title: 'Payware Bushplane', livery: 'Yellow' };
  const ground = { onGround: true, runActive: false, level: 1 };

  it('assigns the current title + livery', () => {
    const r = assignMapping([], unknown, 'cessna-172', ground, 42);
    expect(r).toEqual({ ok: true, mappings: [{ title: 'Payware Bushplane', livery: 'Yellow', catalogId: 'cessna-172', createdAtMs: 42 }] });
  });

  it('reassigning replaces the mapping for the same aircraft (normal form), others are kept', () => {
    const other: AircraftMapping = { title: 'Other', livery: '', catalogId: 'icon-a5', createdAtMs: 1 };
    const old: AircraftMapping = { title: 'PAYWARE bushplane', livery: 'yellow', catalogId: 'cessna-152', createdAtMs: 1 };
    const r = assignMapping([other, old], unknown, 'cessna-172', ground, 42);
    expect(r.ok && r.mappings).toEqual([other, { title: 'Payware Bushplane', livery: 'Yellow', catalogId: 'cessna-172', createdAtMs: 42 }]);
  });

  it('refused while airborne, during a run, without a title, to an unknown id or to a locked class', () => {
    expect(assignMapping([], unknown, 'cessna-172', { ...ground, onGround: false }, 1)).toEqual({ ok: false, reason: 'airborne' });
    expect(assignMapping([], unknown, 'cessna-172', { ...ground, runActive: true }, 1)).toEqual({ ok: false, reason: 'runActive' });
    expect(assignMapping([], { state: 'notConnected' }, 'cessna-172', ground, 1)).toEqual({ ok: false, reason: 'notConnected' });
    expect(assignMapping([], unknown, 'nope', ground, 1)).toEqual({ ok: false, reason: 'unknownAircraft' });
    expect(assignMapping([], unknown, 'diamond-da62', { ...ground, level: 7 }, 1)).toEqual({ ok: false, reason: 'classLocked' });
    expect(assignMapping([], unknown, 'diamond-da62', { ...ground, level: 8 }, 1).ok).toBe(true);
  });

  it('[D] an unknown on-ground state does not count as airborne', () => {
    expect(assignMapping([], unknown, 'cessna-172', { ...ground, onGround: null }, 1).ok).toBe(true);
  });

  it('remove: drops the mapping; refused without one, while airborne or during a run', () => {
    const m: AircraftMapping = { title: 'Payware Bushplane', livery: 'Yellow', catalogId: 'cessna-172', createdAtMs: 1 };
    const mapped: AircraftRecognition = { state: 'recognised', catalogId: 'cessna-172', via: 'mapping', title: 'Payware Bushplane', livery: 'Yellow' };
    expect(removeMapping([m], mapped, ground)).toEqual({ ok: true, mappings: [] });
    expect(removeMapping([], mapped, ground)).toEqual({ ok: false, reason: 'notMapped' });
    expect(removeMapping([m], mapped, { ...ground, onGround: false })).toEqual({ ok: false, reason: 'airborne' });
    expect(removeMapping([m], mapped, { ...ground, runActive: true })).toEqual({ ok: false, reason: 'runActive' });
  });
});

describe('accept gating (deep dive §3 Accepting checks 2–5, §2 Rent vs own)', () => {
  const career = { level: 1, cashUsd: 1_000 };
  const fleet = (over: Partial<FleetAcceptContext> = {}): FleetAcceptContext => ({ recognition: recognised('cessna-172'), owned: [], confirmRent: false, ...over });

  it('not connected → aircraftNotConnected; unrecognised or an unknown catalogue id → aircraftUnrecognised', () => {
    expect(checkAircraftForJob(job(), fleet({ recognition: { state: 'notConnected' } }), career)).toEqual({ ok: false, reason: 'aircraftNotConnected', rent: null });
    expect(checkAircraftForJob(job(), fleet({ recognition: { state: 'unrecognised', title: 'X', livery: null } }), career)).toEqual({
      ok: false,
      reason: 'aircraftUnrecognised',
      rent: null,
    });
    expect(checkAircraftForJob(job(), fleet({ recognition: recognised('gone') }), career)).toEqual({ ok: false, reason: 'aircraftUnrecognised', rent: null });
  });

  it('a locked class is refused (class 2 at L7), even for a class-1 job; at L8 it may fly', () => {
    const twin = fleet({ recognition: recognised('diamond-da62'), confirmRent: true });
    expect(checkAircraftForJob(job(), twin, { level: 7, cashUsd: 10_000 })).toMatchObject({ ok: false, reason: 'classLocked' });
    expect(checkAircraftForJob(job(), twin, { level: 8, cashUsd: 10_000 })).toMatchObject({ ok: true });
  });

  it('[D] aircraft class ≥ job class: a class-1 aircraft can not fly a class-2 job; a class-2 can fly a class-1 job', () => {
    expect(checkAircraftForJob(job({ requiredClass: 2 }), fleet(), { level: 8, cashUsd: 10_000 })).toMatchObject({ ok: false, reason: 'classTooLow' });
    expect(checkAircraftForJob(job({ requiredClass: 2 }), fleet({ recognition: recognised('diamond-da62'), confirmRent: true }), { level: 8, cashUsd: 10_000 }).ok).toBe(true);
  });

  it('weight: cargo equal to the aircraft capacity fits; 0.1 kg more is overweight', () => {
    const cap = c('cessna-172').cargoKg;
    expect(checkAircraftForJob(job({ cargoKg: cap }), fleet({ confirmRent: true }), career).ok).toBe(true);
    expect(checkAircraftForJob(job({ cargoKg: cap + 0.1 }), fleet({ confirmRent: true }), career)).toEqual({ ok: false, reason: 'overweight', rent: null });
  });

  it('[D] an owned aircraft of that type parked at the origin pays no rent (no confirmation needed)', () => {
    const r = checkAircraftForJob(job(), fleet({ owned: [owned('a1', 'cessna-172', 'ZORG')] }), { level: 1, cashUsd: 0 });
    expect(r).toEqual({ ok: true, aircraft: { catalogId: 'cessna-172', ownedAircraftId: 'a1', rentUsd: 0, condition: NEW_CONDITION } });
  });

  it('owned elsewhere, or a different type at the origin, is a rental; the offer suggests an owned alternative (at the origin first)', () => {
    const away = owned('a1', 'cessna-172', 'ZELS');
    const otherHere = owned('a2', 'cessna-152', 'ZORG');
    const otherAway = owned('a3', 'diamond-da40', 'ZFAR');
    const r = checkAircraftForJob(job(), fleet({ owned: [away, otherAway, otherHere] }), career);
    expect(r).toEqual({ ok: false, reason: 'rentNotConfirmed', rent: { catalogId: 'cessna-172', rentUsd: c('cessna-172').rentUsd, ownedAlternative: otherHere } });
    const r2 = checkAircraftForJob(job(), fleet({ owned: [away, otherAway] }), career);
    expect(!r2.ok && r2.rent?.ownedAlternative).toEqual(otherAway);
    // An owned alternative must itself fit the job (the 152 can't carry 150 kg).
    const r3 = checkAircraftForJob(job({ cargoKg: 150 }), fleet({ owned: [otherHere] }), career);
    expect(!r3.ok && r3.rent?.ownedAlternative).toBeNull();
  });

  it('confirmed rental: ok with the fee; [D] cash below the fee is refused even when confirmed; cash equal to it is enough', () => {
    const fee = c('cessna-172').rentUsd;
    expect(checkAircraftForJob(job(), fleet({ confirmRent: true }), { level: 1, cashUsd: fee })).toEqual({
      ok: true,
      aircraft: { catalogId: 'cessna-172', ownedAircraftId: null, rentUsd: fee, condition: null },
    });
    const short = checkAircraftForJob(job(), fleet({ confirmRent: true }), { level: 1, cashUsd: fee - 0.01 });
    expect(short).toMatchObject({ ok: false, reason: 'cannotAffordRent', rent: { rentUsd: fee } });
    expect(checkAircraftForJob(job(), fleet(), { level: 1, cashUsd: 0 })).toMatchObject({ ok: false, reason: 'cannotAffordRent' });
  });
});

describe('acceptJob with the fleet check', () => {
  const at = { latDeg: 0, lonDeg: 0 };
  const withCash = (cashUsd: number): RunEngineState => {
    const s = initialRunState();
    return { ...s, career: { ...s.career, cashUsd } };
  };
  const fleet = (over: Partial<FleetAcceptContext> = {}): FleetAcceptContext => ({ recognition: recognised('cessna-172'), owned: [], confirmRent: false, ...over });

  it('the location check runs first (wrongLocation, no rent offer)', () => {
    const r = acceptJob(withCash(1_000), job(), { aircraft: north(10), nowMs: 5, fleet: fleet() });
    expect(r).toMatchObject({ ok: false, reason: 'wrongLocation', rent: null });
  });

  it('a refusal changes nothing and carries the offer', () => {
    const state = withCash(1_000);
    const r = acceptJob(state, job(), { aircraft: at, nowMs: 5, fleet: fleet() });
    expect(r).toMatchObject({ ok: false, reason: 'rentNotConfirmed', distanceNm: 0, rent: { catalogId: 'cessna-172' } });
    expect(r.state).toBe(state);
  });

  it('a confirmed rental charges the fee at accept and records the aircraft; abandon refunds nothing', () => {
    const fee = c('cessna-172').rentUsd;
    const r = acceptJob(withCash(1_000.5), job(), { aircraft: at, nowMs: 5, fleet: fleet({ confirmRent: true }) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rentUsd).toBe(fee);
    expect(r.state.career.cashUsd).toBe(1_000.5 - fee);
    expect(r.state.active?.aircraft).toEqual({ catalogId: 'cessna-172', ownedAircraftId: null, rentUsd: fee, condition: null });
    expect(abandonRun(r.state).career.cashUsd).toBe(1_000.5 - fee);
  });

  it('an owned aircraft at the origin: no rent, cash unchanged; it moves to the destination on completion', () => {
    const r = acceptJob(withCash(0), job(), { aircraft: at, nowMs: 5, fleet: fleet({ owned: [owned('a1', 'cessna-172', 'ZORG')] }) });
    expect(r).toMatchObject({ ok: true, rentUsd: 0 });
    if (!r.ok || !r.state.active) throw new Error('not accepted');
    expect(r.state.career.cashUsd).toBe(0);
    expect(ownedMoveOnCompletion(r.state.active)).toEqual({ ownedAircraftId: 'a1', locationCode: 'ZDST' });
  });

  it('a rental (or a run without an aircraft) moves nothing', () => {
    const rented = acceptJob(withCash(1_000), job(), { aircraft: at, nowMs: 5, fleet: fleet({ confirmRent: true }) });
    if (!rented.ok || !rented.state.active) throw new Error('not accepted');
    expect(ownedMoveOnCompletion(rented.state.active)).toBeNull();
    const plain = acceptJob(withCash(0), job(), { aircraft: at, nowMs: 5 });
    if (!plain.ok || !plain.state.active) throw new Error('not accepted');
    expect(plain.rentUsd).toBe(0);
    expect(plain.state.active.aircraft).toBeUndefined();
    expect(ownedMoveOnCompletion(plain.state.active)).toBeNull();
  });

  it('the run aircraft survives a save round-trip; a malformed one is dropped and the run kept', () => {
    const r = acceptJob(withCash(1_000), job(), { aircraft: at, nowMs: 5, fleet: fleet({ confirmRent: true }) });
    if (!r.ok) throw new Error('not accepted');
    const saved = JSON.parse(JSON.stringify(savedRunOf(r.state))) as { active: Record<string, unknown> };
    expect(parseActiveRun(saved.active)?.aircraft).toEqual(r.state.active?.aircraft);
    const broken = parseActiveRun({ ...saved.active, aircraft: { catalogId: 7 } });
    expect(broken).not.toBeNull();
    expect(broken?.aircraft).toBeUndefined();
  });
});

describe('ledger replay with aircraftRent', () => {
  it('rent rows reduce cash; debt is unaffected', () => {
    const r = replayLedger([
      { category: LEDGER_CATEGORIES.tutorialReward, amountCents: 50_000 },
      { category: LEDGER_CATEGORIES.aircraftRent, amountCents: -19_000 },
      { category: LEDGER_CATEGORIES.runPayout, amountCents: 64_000 },
    ]);
    expect(r).toEqual({ cashUsd: 500 - 190 + 640, crashDebtUsd: 0, unknownCategories: [] });
  });
});

describe('starter aircraft fulfilment (deep dive §18.3: a Cessna 152 after the tutorial)', () => {
  it('one owned starter per unfulfilled starterAircraft grant, ids from the grant', () => {
    const h = starterHandovers(
      [
        { id: 1, kind: 'starterAircraft', fulfilledAtMs: 5 },
        { id: 2, kind: 'starterAircraft', fulfilledAtMs: null },
        { id: 3, kind: 'somethingElse', fulfilledAtMs: null },
      ],
      'ZHOM',
      99,
    );
    expect(h).toEqual([
      {
        grantId: 2,
        aircraft: { id: 'starter-2', catalogId: balance.aircraft.starterCatalogId, locationCode: 'ZHOM', acquiredAtMs: 99, source: 'starterGrant', condition: NEW_CONDITION },
      },
    ]);
    expect(c(balance.aircraft.starterCatalogId).class).toBe(1);
  });

  it('[D] parked at the faction home, else the board origin, else the board fallback airport', () => {
    expect(starterLocationCode('ZHOM', 'ZBRD')).toBe('ZHOM');
    expect(starterLocationCode(null, 'ZBRD')).toBe('ZBRD');
    expect(starterLocationCode(null, null)).toBe(balance.board.devDefaultOriginCode);
  });
});
