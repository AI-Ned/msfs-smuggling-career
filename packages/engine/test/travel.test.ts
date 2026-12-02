import { balance } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type AircraftRecognition, type OwnedAircraft } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  charterFareUsd,
  charterQuote,
  charterTravel,
  discoveredAirports,
  ferryAircraft,
  ferryBlocked,
  ferryFeeUsd,
  ferryQuote,
  homeTurfRescue,
  homeTurfRescueCause,
  homeTurfRescueEligible,
  LEDGER_CATEGORIES,
  NEW_CONDITION,
  outsideUnlockedRegions,
  replayLedger,
  rescueAircraftOf,
  type FerryContext,
  type LogbookVisit,
  type RegionContext,
  type TravelConfig,
  type TravelContext,
  type TravelPoint,
} from '../src/index.js';

// M2 task 2d: discovery, fares, charter, ferry, the region hook and the rescue.
// Airports are synthetic points on the equator (1° of longitude ≈ 60.04 nm).

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const at = (code: string, nmEast: number): TravelPoint => ({ code, name: `Field ${code}`, latDeg: 0, lonDeg: nmEast / NM_PER_DEG });

const HOME = at('ZHOM', 0);
const NEAR = at('ZNEA', 20);
const MID = at('ZMID', 100);
const FAR = at('ZFAR', 300);
const POINTS = [HOME, NEAR, MID, FAR];
const resolve = (code: string): TravelPoint | null => POINTS.find((p) => p.code === code) ?? null;

const money = (cashUsd: number, crashDebtUsd = 0) => ({ cashUsd, crashDebtUsd });

function travelCtx(over: Partial<TravelContext<{ cashUsd: number; crashDebtUsd: number }>> = {}): TravelContext<{ cashUsd: number; crashDebtUsd: number }> {
  return { career: money(10_000), runActive: false, location: HOME, discovered: POINTS, regions: null, ...over };
}

const owned = (over: Partial<OwnedAircraft> = {}): OwnedAircraft => ({
  id: 'owned-1',
  catalogId: 'cessna-152',
  locationCode: 'ZNEA',
  acquiredAtMs: 0,
  source: 'purchase',
  condition: { ...NEW_CONDITION },
  ...over,
});

function ferryCtx(over: Partial<FerryContext<{ cashUsd: number; crashDebtUsd: number }>> = {}): FerryContext<{ cashUsd: number; crashDebtUsd: number }> {
  return {
    ...travelCtx(),
    owned: [owned()],
    activeOwnedId: null,
    classOf: (id) => (id === 'cessna-152' ? 1 : id === 'king-air' ? 3 : null),
    resolve,
    ...over,
  };
}

describe('discoveredAirports (minimal M2 discovery)', () => {
  const visit = (v: Partial<LogbookVisit>): LogbookVisit => ({ originCode: 'ZORI', destinationCode: 'ZDST', outcome: 'completed', takeoffAtMs: 1, ...v });

  it('always has the home, then the location and the tutorial ends', () => {
    expect(discoveredAirports({ homeCode: 'ZHOM', locationCode: null, tutorialRoute: null, logbook: [] })).toEqual(['ZHOM']);
    expect(
      discoveredAirports({ homeCode: 'ZHOM', locationCode: 'ZLOC', tutorialRoute: { originCode: 'ZTUT', destinationCode: 'ZHOM' }, logbook: [] }),
    ).toEqual(['ZHOM', 'ZLOC', 'ZTUT']);
  });

  it('adds takeoff origins and completed destinations; an abandoned run before takeoff adds nothing', () => {
    const codes = discoveredAirports({
      homeCode: 'ZHOM',
      locationCode: null,
      tutorialRoute: null,
      logbook: [
        visit({ originCode: 'ZA1', destinationCode: 'ZB1', outcome: 'completed' }),
        visit({ originCode: 'ZA2', destinationCode: 'ZB2', outcome: 'crashFailed', takeoffAtMs: 5 }),
        visit({ originCode: 'ZA3', destinationCode: 'ZB3', outcome: 'abandoned', takeoffAtMs: 9 }),
        visit({ originCode: 'ZA4', destinationCode: 'ZB4', outcome: 'abandoned', takeoffAtMs: null }),
        visit({ originCode: 'ZA1', destinationCode: 'ZB1', outcome: 'completed' }),
      ],
    });
    expect(codes).toEqual(['ZHOM', 'ZA1', 'ZB1', 'ZA2', 'ZA3']);
    expect(codes).not.toContain('ZB2'); // crashed: never landed there
    expect(codes).not.toContain('ZB3');
    expect(codes).not.toContain('ZA4');
    expect(codes).not.toContain('ZB4');
  });

  it('is empty without a career and anything else', () => {
    expect(discoveredAirports({ homeCode: null, locationCode: null, tutorialRoute: null, logbook: [] })).toEqual([]);
  });
});

describe('fares (balance.travel, [D])', () => {
  const t = balance.travel;

  it('charter: base + per nm, never below the minimum', () => {
    expect(charterFareUsd(0)).toBe(t.charterMinUsd);
    const atMin = (t.charterMinUsd - t.charterBaseUsd) / t.charterPerNmUsd;
    expect(charterFareUsd(atMin)).toBe(t.charterMinUsd);
    expect(charterFareUsd(atMin + 10)).toBe(Math.round(t.charterBaseUsd + t.charterPerNmUsd * (atMin + 10)));
    expect(charterFareUsd(100)).toBe(300);
    expect(charterFareUsd(300)).toBe(600);
  });

  it('class-1 ferry: a short C152 ferry costs the $678 minimum ([S] calibration)', () => {
    expect(ferryFeeUsd(0, 1)).toBe(678);
    expect(ferryFeeUsd(20, 1)).toBe(678);
    expect(ferryFeeUsd(31.2, 1)).toBe(678);
    expect(ferryFeeUsd(31.6, 1)).toBe(679);
    expect(ferryFeeUsd(100, 1)).toBe(850);
  });

  it('scales up by class at every distance', () => {
    for (const nm of [0, 20, 100, 500, 2_000]) {
      const fees = ([1, 2, 3, 4, 5, 6] as const).map((c) => ferryFeeUsd(nm, c));
      for (let i = 1; i < fees.length; i++) expect(fees[i]).toBeGreaterThan(fees[i - 1]!);
    }
    expect(ferryFeeUsd(0, 6)).toBe(t.ferryMinUsd[6]);
  });

  it('reads a modified balance (whole dollars)', () => {
    const cfg: TravelConfig = { travel: { ...t, charterBaseUsd: 0, charterPerNmUsd: 0.333, charterMinUsd: 1 } };
    expect(charterFareUsd(10, cfg)).toBe(3);
    expect(Number.isInteger(ferryFeeUsd(12.345, 2))).toBe(true);
  });
});

describe('outsideUnlockedRegions (region-ladder hook)', () => {
  const stub: RegionContext = { isInUnlockedRegion: (code) => code !== 'ZFAR' };

  it('is false with no region data', () => {
    expect(outsideUnlockedRegions('ZFAR', null)).toBe(false);
  });

  it('follows the stub when region data exists', () => {
    expect(outsideUnlockedRegions('ZFAR', stub)).toBe(true);
    expect(outsideUnlockedRegions('ZMID', stub)).toBe(false);
  });

  it('a charter outside the regions needs TRAVEL ANYWAY; inside it does not', () => {
    expect(charterTravel(travelCtx({ regions: stub }), 'ZFAR')).toEqual({ ok: false, reason: 'outsideRegions' });
    expect(charterTravel(travelCtx({ regions: stub, confirmOutsideRegions: true }), 'ZFAR').ok).toBe(true);
    expect(charterTravel(travelCtx({ regions: stub }), 'ZMID').ok).toBe(true);
    const q = charterQuote(travelCtx({ regions: stub }), 'ZFAR');
    expect(q).toMatchObject({ outsideRegions: true, refusal: 'outsideRegions' });
  });

  it('a ferry outside the regions needs FERRY ANYWAY', () => {
    expect(ferryAircraft(ferryCtx({ regions: stub }), 'owned-1', 'ZFAR')).toEqual({ ok: false, reason: 'outsideRegions' });
    expect(ferryAircraft(ferryCtx({ regions: stub, confirmOutsideRegions: true }), 'owned-1', 'ZFAR').ok).toBe(true);
  });

  it('money is checked before the region, so ANYWAY is never offered for a fare you cannot pay', () => {
    expect(charterTravel(travelCtx({ regions: stub, career: money(0) }), 'ZFAR')).toEqual({ ok: false, reason: 'cannotAfford' });
  });
});

describe('charterTravel', () => {
  it('moves you for the fare from cash', () => {
    const out = charterTravel(travelCtx({ career: money(1_000) }), 'ZMID');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.destination.code).toBe('ZMID');
    expect(out.distanceNm).toBeCloseTo(100, 6);
    expect(out.costUsd).toBe(300);
    expect(out.career).toEqual(money(700));
  });

  it('refuses during a run, with no location, to an undiscovered or unknown airport, and to where you are', () => {
    expect(charterTravel(travelCtx({ runActive: true }), 'ZMID')).toEqual({ ok: false, reason: 'runActive' });
    expect(charterTravel(travelCtx({ location: null }), 'ZMID')).toEqual({ ok: false, reason: 'unknownLocation' });
    expect(charterTravel(travelCtx({ discovered: [HOME, NEAR] }), 'ZMID')).toEqual({ ok: false, reason: 'unknownDestination' });
    expect(charterTravel(travelCtx(), 'ZNOPE')).toEqual({ ok: false, reason: 'unknownDestination' });
    expect(charterTravel(travelCtx(), 'ZHOM')).toEqual({ ok: false, reason: 'sameLocation' });
  });

  it('the debt rule: debt with enough cash travels; debt short of the fare is debtBlocked; no debt short is cannotAfford', () => {
    const fare = charterFareUsd(100);
    expect(charterTravel(travelCtx({ career: money(fare, 5_000) }), 'ZMID')).toMatchObject({ ok: true, career: money(0, 5_000) });
    expect(charterTravel(travelCtx({ career: money(fare - 1, 5_000) }), 'ZMID')).toEqual({ ok: false, reason: 'debtBlocked' });
    expect(charterTravel(travelCtx({ career: money(fare - 1, 0) }), 'ZMID')).toEqual({ ok: false, reason: 'cannotAfford' });
  });

  it('the quote prices a destination even when it is refused', () => {
    expect(charterQuote(travelCtx({ career: money(0, 1) }), 'ZMID')).toMatchObject({ costUsd: 300, refusal: 'debtBlocked' });
    expect(charterQuote(travelCtx({ runActive: true }), 'ZMID')).toMatchObject({ costUsd: 300, refusal: 'runActive' });
  });
});

describe('ferryAircraft', () => {
  it('moves the owned aircraft from where it is parked (not where you are) for distance × class', () => {
    const out = ferryAircraft(ferryCtx({ location: FAR }), 'owned-1', 'ZMID');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.from.code).toBe('ZNEA');
    expect(out.distanceNm).toBeCloseTo(80, 6);
    expect(out.costUsd).toBe(ferryFeeUsd(80, 1));
    expect(out.aircraft).toMatchObject({ id: 'owned-1', locationCode: 'ZMID' });
    expect(out.career.cashUsd).toBe(10_000 - ferryFeeUsd(80, 1));
  });

  it('a bigger class pays more for the same hop', () => {
    const c1 = ferryAircraft(ferryCtx(), 'owned-1', 'ZMID');
    const c3 = ferryAircraft(ferryCtx({ owned: [owned({ catalogId: 'king-air' })] }), 'owned-1', 'ZMID');
    expect(c1.ok && c3.ok).toBe(true);
    if (c1.ok && c3.ok) expect(c3.costUsd).toBeGreaterThan(c1.costUsd);
  });

  it('refuses: notOwned, onActiveRun, grounded, unknownAircraft, unknownLocation, unknownDestination, sameLocation', () => {
    expect(ferryAircraft(ferryCtx(), 'owned-x', 'ZMID')).toEqual({ ok: false, reason: 'notOwned' });
    expect(ferryAircraft(ferryCtx({ activeOwnedId: 'owned-1' }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'onActiveRun' });
    const grounded = owned({ condition: { engine: 0, gear: 100, airframe: 100 } });
    expect(ferryAircraft(ferryCtx({ owned: [grounded] }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'grounded' });
    expect(ferryAircraft(ferryCtx({ owned: [owned({ catalogId: 'gone' })] }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'unknownAircraft' });
    expect(ferryAircraft(ferryCtx({ owned: [owned({ locationCode: 'ZLOST' })] }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'unknownLocation' });
    expect(ferryAircraft(ferryCtx({ discovered: [HOME, NEAR] }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'unknownDestination' });
    expect(ferryAircraft(ferryCtx(), 'owned-1', 'ZNEA')).toEqual({ ok: false, reason: 'sameLocation' });
  });

  it('no ferry with trade goods aboard (M4 item 3, [D]: the instant ferry would move them for free); another aircraft’s goods do not block it', () => {
    expect(ferryAircraft(ferryCtx({ cargoAboardIds: ['owned-1'] }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'cargoAboard' });
    expect(ferryBlocked(ferryCtx({ cargoAboardIds: ['owned-1'] }), 'owned-1')).toBe('cargoAboard');
    expect(ferryAircraft(ferryCtx({ cargoAboardIds: ['owned-2'] }), 'owned-1', 'ZMID').ok).toBe(true);
    expect(ferryBlocked(ferryCtx({ cargoAboardIds: [] }), 'owned-1')).toBeNull();
  });

  it('no ferry while a crew member flies it on a dispatch run (M6 item 3); another aircraft’s run does not block it', () => {
    expect(ferryAircraft(ferryCtx({ crewFlownIds: ['owned-1'] }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'crewFlown' });
    expect(ferryBlocked(ferryCtx({ crewFlownIds: ['owned-1'] }), 'owned-1')).toBe('crewFlown');
    expect(ferryAircraft(ferryCtx({ crewFlownIds: ['owned-2'] }), 'owned-1', 'ZMID').ok).toBe(true);
  });

  it('a different aircraft may be ferried during a run; a NEEDS WORK one may be ferried', () => {
    const other = owned({ id: 'owned-2' });
    expect(ferryAircraft(ferryCtx({ owned: [owned(), other], activeOwnedId: 'owned-1', runActive: true }), 'owned-2', 'ZMID').ok).toBe(true);
    const worn = owned({ condition: { engine: 1, gear: 100, airframe: 100 } });
    expect(ferryAircraft(ferryCtx({ owned: [worn] }), 'owned-1', 'ZMID').ok).toBe(true);
  });

  it('the debt rule applies to the fee too', () => {
    const fee = ferryFeeUsd(80, 1);
    expect(ferryAircraft(ferryCtx({ career: money(fee, 1) }), 'owned-1', 'ZMID').ok).toBe(true);
    expect(ferryAircraft(ferryCtx({ career: money(fee - 1, 1) }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'debtBlocked' });
    expect(ferryAircraft(ferryCtx({ career: money(fee - 1, 0) }), 'owned-1', 'ZMID')).toEqual({ ok: false, reason: 'cannotAfford' });
  });

  it('the quote still prices a grounded aircraft (the UI shows the reason)', () => {
    const grounded = owned({ condition: { engine: 100, gear: 0, airframe: 100 } });
    expect(ferryQuote(ferryCtx({ owned: [grounded] }), 'owned-1', 'ZMID')).toMatchObject({ refusal: 'grounded', costUsd: ferryFeeUsd(80, 1) });
  });
});

describe('"set up at home turf" rescue', () => {
  const recognised: AircraftRecognition = { state: 'recognised', catalogId: 'cessna-152', via: 'pattern', title: 'Cessna 152', livery: null };
  const base = { homeCode: 'ZHOM', locationCode: 'ZFAR', boardJobCount: 0, runActive: false, home: HOME, recognition: recognised };

  it('is offered only with an empty board away from home', () => {
    expect(homeTurfRescueEligible({ homeCode: 'ZHOM', locationCode: 'ZFAR', boardJobCount: 0 })).toBe(true);
    expect(homeTurfRescueEligible({ homeCode: 'ZHOM', locationCode: 'ZFAR', boardJobCount: 1 })).toBe(false);
    expect(homeTurfRescueEligible({ homeCode: 'ZHOM', locationCode: 'ZHOM', boardJobCount: 0 })).toBe(false);
    expect(homeTurfRescueEligible({ homeCode: 'ZHOM', locationCode: 'ZFAR', boardJobCount: null })).toBe(false);
    expect(homeTurfRescueEligible({ homeCode: null, locationCode: 'ZFAR', boardJobCount: 0 })).toBe(false);
  });

  it('out of territory (M2 2e-1): offered with an empty board outside the unlocked regions, with that cause', () => {
    const away = { homeCode: 'ZHOM', locationCode: 'ZFAR', boardJobCount: 0 };
    expect(homeTurfRescueCause({ ...away, outOfTerritory: true })).toBe('outOfTerritory');
    expect(homeTurfRescueEligible({ ...away, outOfTerritory: true })).toBe(true);
    // [D] An empty board inside your regions offers it too, as the plain case.
    expect(homeTurfRescueCause({ ...away, outOfTerritory: false })).toBe('emptyBoard');
    expect(homeTurfRescueCause(away)).toBe('emptyBoard');
    // Out of territory with jobs on the board, or at home: not offered.
    expect(homeTurfRescueCause({ ...away, boardJobCount: 2, outOfTerritory: true })).toBeNull();
    expect(homeTurfRescueCause({ ...away, locationCode: 'ZHOM', outOfTerritory: true })).toBeNull();
    expect(homeTurfRescueCause({ ...away, boardJobCount: null, outOfTerritory: true })).toBeNull();
    expect(homeTurfRescue({ ...base, outOfTerritory: true, owned: [] })).toEqual({ ok: true, home: HOME, aircraft: null });
  });

  it('takes the recognised owned aircraft parked here, not grounded', () => {
    const here = owned({ locationCode: 'ZFAR' });
    expect(rescueAircraftOf(recognised, [owned(), here], 'ZFAR')?.locationCode).toBe('ZFAR');
    expect(rescueAircraftOf(recognised, [owned({ locationCode: 'ZFAR', condition: { engine: 0, gear: 9, airframe: 9 } })], 'ZFAR')).toBeNull();
    expect(rescueAircraftOf(recognised, [owned({ locationCode: 'ZFAR', catalogId: 'king-air' })], 'ZFAR')).toBeNull();
    expect(rescueAircraftOf({ state: 'notConnected' }, [here], 'ZFAR')).toBeNull();
  });

  it('moves you and that aircraft home for free; none when there is no current aircraft', () => {
    const out = homeTurfRescue({ ...base, owned: [owned({ locationCode: 'ZFAR' })] });
    expect(out).toEqual({ ok: true, home: HOME, aircraft: { ...owned({ locationCode: 'ZFAR' }), locationCode: 'ZHOM' } });
    expect(homeTurfRescue({ ...base, owned: [owned()] })).toEqual({ ok: true, home: HOME, aircraft: null });
  });

  it('refuses during a run, when not offered, and when home is not resolvable', () => {
    expect(homeTurfRescue({ ...base, owned: [], runActive: true })).toEqual({ ok: false, reason: 'runActive' });
    expect(homeTurfRescue({ ...base, owned: [], boardJobCount: 3 })).toEqual({ ok: false, reason: 'notEligible' });
    expect(homeTurfRescue({ ...base, owned: [], home: null })).toEqual({ ok: false, reason: 'unknownDestination' });
  });
});

describe('ledger categories of travel', () => {
  it('travelFare and aircraftFerry count as cash', () => {
    const r = replayLedger([
      { category: LEDGER_CATEGORIES.careerStart, amountCents: 100_000 },
      { category: LEDGER_CATEGORIES.travelFare, amountCents: -30_000 },
      { category: LEDGER_CATEGORIES.aircraftFerry, amountCents: -67_800 },
    ]);
    expect(r).toEqual({ cashUsd: 22, crashDebtUsd: 0, unknownCategories: [] });
  });
});
