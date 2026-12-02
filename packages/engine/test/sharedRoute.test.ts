import { balance, commodityById, type BoardTier } from '@smuggler/content';
import { haversineNm, type BoardAirport } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  priceJob,
  SHARED_ROUTE_JOB_ID_PREFIX,
  sharedRouteJobOf,
  sharedRouteOfJobId,
  unlockedTiersAt,
  type DestinationCandidate,
  type SharedRouteJobInput,
} from '../src/index.js';

// A shared route flown as the importer's own job (M9 2c-ii; deep dive §11 shared routes).

const ORIGIN: BoardAirport = { ident: 'KDSM', code: 'KDSM', name: 'Des Moines Intl', latDeg: 41.534, lonDeg: -93.663 };
const PAVED_LONG: DestinationCandidate = {
  ident: 'KMKC',
  code: 'KMKC',
  name: 'Charles B. Wheeler Downtown',
  latDeg: 39.123,
  lonDeg: -94.593,
  kind: 'airport',
  runways: [{ lengthFt: 7000, surface: 'paved', lighted: true }],
};

function input(over: Partial<SharedRouteJobInput> = {}): SharedRouteJobInput {
  return { code: 'ABC234', origin: ORIGIN, destination: PAVED_LONG, level: 30, unlockedTiers: unlockedTiersAt(30), careerId: 'career-1', nowMs: 5_000, ...over };
}

describe('sharedRouteJobOf', () => {
  it("builds the importer's job: the route's airports, direct distance, the board's pricing at the importer's level", () => {
    const r = sharedRouteJobOf(input());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const job = r.job;
    expect(job.id).toBe(`${SHARED_ROUTE_JOB_ID_PREFIX}ABC234:KDSM:KMKC:5000`);
    expect(job.sharedRoute).toEqual({ code: 'ABC234' });
    expect(job.origin.code).toBe('KDSM');
    expect(job.destination.code).toBe('KMKC');
    expect(job.distanceNm).toBeCloseTo(haversineNm(ORIGIN, PAVED_LONG), 9);
    // A board tier (1-2 today): the builder only draws unlocked board tiers.
    const tier = job.tier as BoardTier;
    expect(job.requiredClass).toBe(balance.board.tiers[tier].minClass);
    expect(commodityById(job.commodityId)?.tier).toBe(job.tier);
    expect(job.cargoKg).toBeGreaterThan(0);
    expect(job.payVariance).toBeGreaterThanOrEqual(balance.pay.varianceMin);
    expect(job.payVariance).toBeLessThanOrEqual(balance.pay.varianceMax);
    const price = priceJob({ distanceNm: job.distanceNm, tier, cargoKg: job.cargoKg, payVariance: job.payVariance, level: 30 });
    expect({ payoutUsd: job.payoutUsd, xp: job.xp }).toEqual(price);
    expect(job.destinationLighting).toBe('lit');
    // A plain flight: no modifier, radar or pickup.
    expect(job.modifier).toBeUndefined();
    expect(job.radar).toBeUndefined();
    expect(job.pickup).toBeUndefined();
  });

  it('the same career and code give the same job (no re-rolling); the level changes the pay', () => {
    const a = sharedRouteJobOf(input());
    const b = sharedRouteJobOf(input({ nowMs: 9_999 }));
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const { id: _a, ...restA } = a.job;
    const { id: _b, ...restB } = b.job;
    expect(restA).toEqual(restB);
    const low = sharedRouteJobOf(input({ level: 1, unlockedTiers: unlockedTiersAt(1) }));
    expect(low.ok && low.job.tier).toBe(1);
    expect(low.ok && low.job.payoutUsd).not.toBe(a.job.payoutUsd);
  });

  it('only tiers whose class can land there: a short dirt strip at level 30 gives a tier-1 job; none fits: noSuitableClass', () => {
    const strip: DestinationCandidate = { ...PAVED_LONG, runways: [{ lengthFt: balance.classes[1].minRunwayFt, surface: 'unpaved' }] };
    const r = sharedRouteJobOf(input({ destination: strip }));
    expect(r.ok && r.job.requiredClass).toBe(1);
    const none: DestinationCandidate = { ...PAVED_LONG, runways: [{ lengthFt: 100, surface: 'paved' }] };
    expect(sharedRouteJobOf(input({ destination: none }))).toEqual({ ok: false, reason: 'noSuitableClass' });
    expect(sharedRouteJobOf(input({ destination: { ...PAVED_LONG, ident: 'KDSM', code: 'KDSM' } }))).toEqual({ ok: false, reason: 'sameAirport' });
  });
});

describe('sharedRouteOfJobId', () => {
  it('reads the code and both airports back; any other id is null', () => {
    expect(sharedRouteOfJobId('route:ABC234:KDSM:KMKC:5000')).toEqual({ code: 'ABC234', originCode: 'KDSM', destinationCode: 'KMKC' });
    for (const id of ['KDSM-3-0-KMKC', 'trade:o1:KMKC:5', 'tutorial', 'route:ABC234:KDSM:KMKC', 'route:ABC234:KDSM:KMKC:x', 'route::KDSM:KMKC:1']) {
      expect(sharedRouteOfJobId(id), id).toBeNull();
    }
  });
});
