/**
 * Hit offers on the board (M5 item 4; deep dive §3 "Hits (L20+)" [C]; the
 * rules for targets and effects are rivals/hits.ts). Pure; numbers from
 * balance.hits.
 *
 * Price ([C] payout, [D] XP): the rank's fixed payout (balance.hits.payoutUsd;
 * no pay variance) and the board's XP for the distance at balance.hits.xpTier
 * × balance.hits.xpMultiplier, rounded. A hit never gets a modifier, radar,
 * pickup, divert or contested step; the territory, crew and reward-card steps
 * of the pay chain apply at completion like on any job.
 *
 * The draw (generate.ts drawHitOffers): after every other board stream, up to
 * balance.hits.offersPerBoard offers, one per rival, each on its own stream
 * hashSeed(boardSeed, 'hit', i). Offer i picks a rival among those with a
 * field that fits (one the rival controls, from the band's min to its max ×
 * bandMaxFactor, suiting the class, not excluded or full), then the field.
 */
import { HIT_COMMODITY_ID, type BoardClass } from '@smuggler/content';
import type { BoardAirport, BoardJob, JobTerrain, RunwayLighting } from '@smuggler/shared';
import type { BoardHitTarget } from '../rivals/hits.js';
import { DEFAULT_BOARD_CONFIG, jobXp, type BoardConfig, type JobPrice } from './rules.js';

/** A hit's price (see the module notes). */
export function priceHitJob(args: { distanceNm: number; rank: BoardHitTarget['rank']; level: number }, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): JobPrice {
  const h = cfg.hits;
  return {
    payoutUsd: h.payoutUsd[args.rank],
    xp: Math.round(jobXp({ distanceNm: args.distanceNm, tier: h.xpTier, level: args.level }, cfg) * h.xpMultiplier),
  };
}

/** The class a hit needs: the ordered class under Fleet Orders, else balance.hits.requiredClass. */
export function hitClassOf(order: BoardClass | 'any', cfg: BoardConfig = DEFAULT_BOARD_CONFIG): BoardClass {
  return order === 'any' ? cfg.hits.requiredClass : order;
}

/** A hit job on `target` to `destination` (generate.ts drawHitOffers). */
export function hitJobOf(
  args: {
    id: string;
    slot: number;
    target: BoardHitTarget;
    cls: BoardClass;
    origin: BoardAirport;
    destination: BoardAirport;
    distanceNm: number;
    level: number;
    lighting: RunwayLighting;
    terrain: JobTerrain | null;
  },
  cfg: BoardConfig = DEFAULT_BOARD_CONFIG,
): BoardJob {
  const { target } = args;
  return {
    id: args.id,
    slot: args.slot,
    starter: false,
    tier: cfg.hits.xpTier,
    commodityId: HIT_COMMODITY_ID,
    cargoKg: cfg.hits.passengerKg,
    requiredClass: args.cls,
    origin: args.origin,
    destination: args.destination,
    distanceNm: args.distanceNm,
    // No variance: the rank's payout is fixed. Kept at 1 so a re-price (relocateDestination) is the same sum.
    payVariance: 1,
    validation: 'notValidated',
    ...priceHitJob({ distanceNm: args.distanceNm, rank: target.rank, level: args.level }, cfg),
    destinationLighting: args.lighting,
    ...(args.terrain ? { terrain: args.terrain } : {}),
    hit: { rivalId: target.rivalId, rivalName: target.rivalName, rank: target.rank, targetName: target.targetName, effect: { ...target.effect } },
  };
}
