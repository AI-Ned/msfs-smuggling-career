/**
 * A shared route as a job (M9 2c-ii; deep dive §11 shared routes [C]: a
 * friend's code is flown "as a real mission with their own cargo"). Pure.
 *
 * The route gives only the origin and the destination; everything else is the
 * importer's own, through the board's seams:
 * - [D] tier: drawn from the importer's unlocked tiers whose minimum class can
 *   land at the destination (suitsClass, the board's runway rule); none: the
 *   route can't be flown at this level (`noSuitableClass`);
 * - class: the tier's minimum class, as on the board;
 * - commodity, load and pay variance: drawn like a board slot (the tier's
 *   goods, balance.board.loadFraction*, balance.pay.variance*);
 * - distance: great-circle origin → destination; pay and XP: priceJob at the
 *   importer's level (no modifier, radar or pickup [D]: the standings compare
 *   the same plain flight);
 * - terrain and lighting: as the board measures them.
 *
 * Determinism: one stream per career and code, hashSeed(careerId,
 * 'sharedRoute', code), so importing the same code again gives the same job
 * (no re-rolling the pay) for that career at that level: a level-up opens
 * tiers and raises the pay, which changes the draw. The job id carries the code and both airports
 * (sharedRouteOfJobId), plus the import time so each flight is its own job.
 */
import { commoditiesOfTier, type BoardTier } from '@smuggler/content';
import { createRng, hashSeed, haversineNm, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { measureJobTerrain, type TerrainConfig, type TerrainLookup } from '../terrain/terrain.js';
import { lightingOf, suitsClass, type DestinationCandidate } from './generate.js';
import { DEFAULT_BOARD_CONFIG, priceJob, type BoardConfig } from './rules.js';

/** Every shared-route job's id starts with this: `route:<code>:<origin code>:<destination code>:<import ms>`. */
export const SHARED_ROUTE_JOB_ID_PREFIX = 'route:';

export interface SharedRouteJobInput {
  /** The route code (already normalised). */
  code: string;
  origin: BoardAirport;
  /** The destination with its runways (the class rule). */
  destination: DestinationCandidate;
  /** The importer's level and open tiers. */
  level: number;
  unlockedTiers: readonly BoardTier[];
  careerId: string;
  /** When it was imported (part of the job id). */
  nowMs: number;
  /** The host's terrain lookup; absent: no terrain on the job. */
  terrain?: TerrainLookup;
  terrainCfg?: TerrainConfig;
}

export type SharedRouteJobResult = { ok: true; job: BoardJob } | { ok: false; reason: 'noSuitableClass' | 'sameAirport' };

/** The importer's job for a shared route (see the module notes). */
export function sharedRouteJobOf(input: SharedRouteJobInput, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): SharedRouteJobResult {
  const { origin, destination, level } = input;
  if (origin.ident === destination.ident || origin.code === destination.code) return { ok: false, reason: 'sameAirport' };
  const tiers = [...input.unlockedTiers].sort((a, b) => a - b).filter((t) => suitsClass(destination, cfg.board.tiers[t].minClass, level, cfg));
  // [D] Deliberate: no unlocked class can land there, so the route isn't offered at this level (the importer may
  // still look at its standings); the board's runway rule, not a looser one, keeps imports honest.
  if (tiers.length === 0) return { ok: false, reason: 'noSuitableClass' };
  const rng = createRng(hashSeed(input.careerId, 'sharedRoute', input.code));
  const tier = tiers[rng.nextInt(0, tiers.length)];
  if (tier === undefined) return { ok: false, reason: 'noSuitableClass' };
  const cls = cfg.board.tiers[tier].minClass;
  const commodities = commoditiesOfTier(tier);
  const commodity = commodities[rng.nextInt(0, commodities.length)];
  if (!commodity) throw new Error(`no commodities for tier ${tier}`);
  const b = cfg.board;
  const targetKg = cfg.classes[cls].placeholderCargoKg * (b.loadFractionMin + rng.next() * (b.loadFractionMax - b.loadFractionMin));
  const units = Math.max(1, Math.floor(targetKg / commodity.unitKg));
  const cargoKg = units * commodity.unitKg;
  const payVariance = cfg.pay.varianceMin + rng.next() * (cfg.pay.varianceMax - cfg.pay.varianceMin);
  const to: BoardAirport = { ident: destination.ident, code: destination.code, name: destination.name, latDeg: destination.latDeg, lonDeg: destination.lonDeg };
  const from: BoardAirport = { ident: origin.ident, code: origin.code, name: origin.name, latDeg: origin.latDeg, lonDeg: origin.lonDeg };
  const distanceNm = haversineNm(from, to);
  const terrain = measureJobTerrain(input.terrain, [from, to], cls, input.terrainCfg);
  return {
    ok: true,
    job: {
      id: `${SHARED_ROUTE_JOB_ID_PREFIX}${input.code}:${from.code}:${to.code}:${input.nowMs}`,
      slot: 0,
      starter: false,
      tier,
      commodityId: commodity.id,
      cargoKg,
      requiredClass: cls,
      origin: from,
      destination: to,
      distanceNm,
      payVariance,
      validation: 'notValidated',
      ...priceJob({ distanceNm, tier, cargoKg, payVariance, level }, cfg),
      destinationLighting: lightingOf(destination),
      ...(terrain ? { terrain } : {}),
      sharedRoute: { code: input.code },
    },
  };
}

/** The route a shared-route job id names (its code and both airports), or null for any other job. */
export function sharedRouteOfJobId(jobId: string): { code: string; originCode: string; destinationCode: string } | null {
  if (!jobId.startsWith(SHARED_ROUTE_JOB_ID_PREFIX)) return null;
  const parts = jobId.slice(SHARED_ROUTE_JOB_ID_PREFIX.length).split(':');
  if (parts.length !== 4) return null;
  const [code, originCode, destinationCode, ms] = parts;
  if (!code || !originCode || !destinationCode || !ms || !/^\d+$/.test(ms)) return null;
  return { code, originCode, destinationCode };
}
