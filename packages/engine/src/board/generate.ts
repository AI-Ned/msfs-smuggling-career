/**
 * Mission board generation (deep dive §3 "Board generation", BUILD_PLAN §6 M1;
 * Fleet Orders, the sparse-region fallback and the region filter: M2 tasks
 * 2e-1 and 2e-2). Pure: destinations are injected (`candidates`), randomness
 * comes from the seeded RNG in @smuggler/shared, numbers from balance.
 *
 * Classes: a job's required class is its tier's minimum class (T1 → class 1,
 * T2 → class 2, and since M8 item 4b T3 → 3, T4 → 4, T5 → 5), or the ordered
 * class under Fleet Orders; its cargo is sized to that class's placeholder
 * capacity; and its destination must have a runway the class can use. The
 * open tiers come from the host (rules.ts unlockedTiersAt, or the sandbox's
 * boardTiersAt).
 *
 * Determinism: the board seed is hashSeed(careerId, 'board', originIdent,
 * refreshCounter). Each slot draws from its own stream,
 * hashSeed(boardSeed, 'slot', slot), in a fixed order (tier, commodity, load,
 * pay variance, then destination). Excluding a destination (MSFS doesn't have
 * it) therefore only redraws the destination of the slots that picked it; the
 * other slots keep their jobs unless a replacement takes their destination.
 * Every widening step redraws with the same streams.
 *
 * Reward cards (M2 5b; rewardCards/effects.ts): with a `cardBoost`, Busy Phone
 * adds job slots after the usual ones (the usual slots draw exactly as
 * without it), and Long Reach lets destinations also come from the next
 * region rung of the faction's ladder.
 *
 * Mission modifiers (M3; modifiers/modifiers.ts): each job then rolls for a
 * modifier on its own stream, hashSeed(boardSeed, 'modifier', slot), so the
 * slot streams (and every job field drawn before M3) are unchanged. The
 * destination counts as lit when any of its runways is lighted (airports.db);
 * `highTerrain` is the fallback HIGH TERRAIN hook when no `terrain` lookup measures the route (none: no route
 * counts as high terrain).
 *
 * Pickup Runs (M3 task 3a; deep dive §3 "Pickup Runs (L22+)" [C]): from the
 * PICKUP_UNLOCK_ID level, balance.pickup.jobsPerBoard pickup jobs follow the
 * usual slots (Busy Phone extras included), each on its own stream,
 * hashSeed(boardSeed, 'pickup', i), drawn after the usual board is final, so
 * the usual jobs are exactly what they would be without pickups. The pickup
 * comes from the board's band (as a destination would), the destination from
 * the same class's candidates; both suit the class, each leg is at least
 * balance.pickup.minLegNm, and [D] the second leg is at most the band max.
 * Priced on the legs summed, × balance.pickup.multiplier (rules.ts
 * pricePickupJob). Pickups never carry a modifier (job kind `pickup`).
 *
 * Runway lighting (M3 task 3b): every job carries its destination's (and a
 * pickup's) lighting from the candidate's runways (lightingOf).
 *
 * Watched jobs (M3 task 4b; radar/placement.ts): from the radar unlock level,
 * each usual job rolls for a radar ring on its own stream,
 * hashSeed(boardSeed, 'radar', slot), after its modifier, so nothing drawn
 * before 4b changes. The large airports come from the host's `radarSites`
 * lookup (none: no job is watched). The draw ignores the career mode.
 *
 * Terrain (M3 item 3c; terrain/terrain.ts): with the host's `terrain` lookup,
 * every job carries the highest point along its route (a pickup job's over
 * both legs) and its HIGH TERRAIN / OVER CEILING flags; HIGH TERRAIN takes
 * over the modifiers' `highTerrain` hook. The lookup draws no random numbers,
 * so every stream is unchanged; only combos on high-terrain routes go.
 *
 * Off-field drops (2026-12-02; modifiers/offField.ts): with the host's
 * `ground` sampler, a usual job the modifier roll left bare rolls for an
 * off-field drop on its own stream, hashSeed(boardSeed, 'offField', slot),
 * so every other draw is unchanged; without the sampler none is offered and
 * the board is exactly as before.
 *
 * Contested jobs (M5 item 3c; board/contested.ts): with `turfWars`, from the
 * contested-jobs unlock, the finished board's jobs into or out of a war
 * airport are re-priced × their multiplier (hashSeed(boardSeed, 'contested',
 * slot)); while none is, one job to a war airport that fits is added last
 * (hashSeed(boardSeed, 'contestedJob', i)). Every other stream and job is
 * unchanged, and without a war the board is exactly as before.
 *
 * Hits (M5 item 4; board/hits.ts, rivals/hits.ts): with `hitTargets`, from
 * the hits unlock, up to balance.hits.offersPerBoard no-cargo contracts to a
 * field a rival controls are added after everything else, each on its own
 * stream hashSeed(boardSeed, 'hit', i). They roll no modifier or radar and
 * are never contested. Without targets (or below the unlock) the board is
 * exactly as before.
 */
import { commoditiesOfTier, MODIFIERS, PICKUP_UNLOCK_ID, type AircraftClass, type BoardClass, type BoardTier, type RunwaySurface } from '@smuggler/content';
import {
  createRng,
  hashSeed,
  haversineNm,
  type BoardAirport,
  type BoardJob,
  type BoardShortBecause,
  type BoardShortfallReason,
  type FleetOrder,
  type JobRadar,
  type JobTerrain,
  type MissionBoard,
  type Rng,
  type RunwayLighting,
  type SandboxFlags,
} from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import { DEFAULT_REGIONS_CONFIG, isInUnlockedRegion, regionOf, type RegionAirport, type RegionsConfig } from '../regions/regions.js';
import { boardBoostView, nextRegionRung, type BoardCardBoost } from '../rewardCards/effects.js';
import { rollJobModifier } from '../modifiers/modifiers.js';
import { rollOffFieldDrop, type GroundSampler } from '../modifiers/offField.js';
import { placeRadar, type RadarSiteLookup } from '../radar/placement.js';
import { measureJobTerrain, ringOverHighGround, type TerrainConfig, type TerrainLookup } from '../terrain/terrain.js';
import { hitsUnlocked, type BoardHitTarget } from '../rivals/hits.js';
import { hitClassOf, hitJobOf, priceHitJob } from './hits.js';
import { nightDestinationOk, regionGateLevel } from '../sandbox/sandbox.js';
import { contestedCodesOf, contestedJobsUnlocked, contestedMultiplierOf, contestedPrice, markContested, warCodesOf, type BoardTurfWar } from './contested.js';
import { resolveFleetOrder, type BoardFleetOrder } from './fleet-orders.js';
import {
  boardSize,
  DEFAULT_BOARD_CONFIG,
  distanceBand,
  fleetOrdersBand,
  maxWidenedNm,
  priceJob,
  pricePickupJob,
  widenedBand,
  type BoardConfig,
  type DistanceBand,
} from './rules.js';

/** `heliport` never gets onto a board; `seaplane` (water bases) only from balance.board.waterFromLevel. */
export type CandidateKind = 'airport' | 'seaplane' | 'heliport';

export interface CandidateRunway {
  lengthFt: number;
  surface: RunwaySurface;
  /** The runway is lighted (airports.db); absent reads as unlit. Night modifiers need a lit destination. */
  lighted?: boolean;
}

/** A possible destination, injected by the host (from airports.db in the desktop app). */
export interface DestinationCandidate extends BoardAirport {
  kind: CandidateKind;
  runways: readonly CandidateRunway[];
  /** The airports.db region codes (needed only when the board filters by region). */
  isoCountry?: string;
  isoRegion?: string;
  continent?: string;
}

/** Region filtering for a career whose faction has a region ladder (M2 2e-1). */
export interface BoardRegionFilter {
  factionId: string;
  /** The ladders (tests pass their own); default the content ladders. */
  cfg?: RegionsConfig;
}

export interface BoardSeed {
  /** Career id (a placeholder until save/load, M1 item 7). */
  careerId: string;
  /** Incremented by every refresh and every regeneration after a run. */
  refreshCounter: number;
}

export interface GenerateBoardInput {
  origin: BoardAirport;
  level: number;
  /** Open tiers (non-empty). */
  unlockedTiers: readonly BoardTier[];
  /** Must cover boardSearchOf(level, unlockedTiers, fleetOrder). */
  candidates: readonly DestinationCandidate[];
  seed: BoardSeed;
  /** Destination idents to leave out (e.g. MSFS reported them missing). */
  excludedIdents?: ReadonlySet<string>;
  /** Fleet Orders (default ANY); one that isn't selectable at the level draws as ANY. */
  fleetOrder?: FleetOrder;
  /** Only destinations in the faction's regions open at the level; absent/null: no region filter. */
  regions?: BoardRegionFilter | null;
  /** Reward cards fired for this build (Busy Phone, Long Reach); absent/null: none. */
  cardBoost?: BoardCardBoost | null;
  /**
   * True when the route crosses high terrain (fallback when `terrain` gives no measurement);
   * combos never spawn on such a route. Absent: no route counts as high terrain.
   */
  highTerrain?: (origin: BoardAirport, destination: BoardAirport) => boolean;
  /**
   * Large airports near a point (M3 task 4b; the desktop's airports.db
   * lookup): the sites a watched job's radar ring can name. Called only for a
   * job that won the watch roll. Absent: no job is watched.
   */
  radarSites?: RadarSiteLookup;
  /**
   * The host's terrain lookup (M3 item 3c; terrain/terrain.ts): the highest
   * point along each job's route. Every job then carries `terrain` (HIGH
   * TERRAIN, and OVER CEILING for its required class); a route over high
   * terrain never gets a combo (this replaces `highTerrain`); a watched job's
   * terrain says whether its ring sits over high ground. Absent: no job
   * carries terrain and `highTerrain` decides.
   */
  terrain?: TerrainLookup;
  /** The terrain rules' balance block (tests); default balance.terrain. */
  terrainCfg?: TerrainConfig;
  /**
   * The host's ground elevations (2026-12-02; the bundled ETOPO tiles): an
   * off-field drop is offered only where the ground near the destination has
   * room to land (modifiers/offField.ts). Absent: none is offered.
   */
  ground?: GroundSampler;
  /**
   * The turf wars in progress (M5 item 3c; the RivalService's active wars):
   * from the contested-jobs unlock, jobs into or out of their airports are
   * contested (board/contested.ts). Absent or empty: no job is.
   */
  turfWars?: readonly BoardTurfWar[];
  /**
   * The open contracts (M5 item 4; rivals/hits.ts hitTargetsOf): from the
   * hits unlock, hit offers to a field each rival controls are added last.
   * Absent or empty: none.
   */
  hitTargets?: readonly BoardHitTarget[];
  /**
   * The career's sandbox options (M8 item 2; sandbox/sandbox.ts): with
   * `openAllRegions` every rung of the faction's ladder is open; with
   * `allowUnlitNightRuns` night modifiers may roll for an unlit
   * destination. (`openAllTiers` is the host's `unlockedTiers`.) Absent: all off.
   */
  sandbox?: SandboxFlags;
}

/**
 * Draws a slot makes before giving up on rejection sampling and picking from
 * the remaining pool. Not a gameplay number: it only bounds the work, and the
 * fallback keeps the result deterministic.
 */
const MAX_REJECTION_DRAWS = 32;

/** A destination the board may use, with its great-circle distance from the origin. */
export interface EligibleCandidate {
  candidate: DestinationCandidate;
  distanceNm: number;
}

type PoolEntry = EligibleCandidate;

/** The board seed for an origin and refresh counter. */
export function boardSeedOf(seed: BoardSeed, originIdent: string): number {
  return hashSeed(seed.careerId, 'board', originIdent, seed.refreshCounter);
}

/** True when the candidate has a runway the class may use at this level. */
export function suitsClass(c: DestinationCandidate, cls: AircraftClass, level: number, cfg: Pick<BoardConfig, 'board' | 'classes'> = DEFAULT_BOARD_CONFIG): boolean {
  if (c.kind === 'heliport') return false;
  const waterOk = level >= cfg.board.waterFromLevel;
  if (c.kind === 'seaplane' && !waterOk) return false;
  const rule = cfg.classes[cls];
  return c.runways.some(
    (r) =>
      r.lengthFt >= rule.minRunwayFt &&
      rule.surfaces.includes(r.surface) &&
      (r.surface !== 'water' || waterOk),
  );
}

/**
 * A candidate's runway lighting (M3 task 3b): `lit` when any runway is
 * lighted; `unlit` when it has runways and every one says unlighted;
 * otherwise (no runways, or a runway without the flag) `unknown`.
 */
export function lightingOf(c: Pick<DestinationCandidate, 'runways'>): RunwayLighting {
  if (c.runways.some((r) => r.lighted === true)) return 'lit';
  if (c.runways.length > 0 && c.runways.every((r) => r.lighted === false)) return 'unlit';
  return 'unknown';
}

/** True when pickup jobs are on the board at this level (the unlock ladder, PICKUP_UNLOCK_ID). */
export function pickupJobsUnlocked(level: number): boolean {
  return isUnlocked('feature', PICKUP_UNLOCK_ID, level);
}

function uniform(rng: Rng, min: number, max: number): number {
  return min + rng.next() * (max - min);
}

/** Picks a pool entry that isn't full or excluded: rejection sampling, then the remaining pool. */
function pickFrom(rng: Rng, pool: readonly PoolEntry[], available: (e: PoolEntry) => boolean): PoolEntry | null {
  if (pool.length === 0) return null;
  for (let i = 0; i < MAX_REJECTION_DRAWS; i++) {
    const e = pool[rng.nextInt(0, pool.length)];
    if (e && available(e)) return e;
  }
  const rest = pool.filter(available);
  if (rest.length === 0) return null;
  return rest[rng.nextInt(0, rest.length)] ?? null;
}

/**
 * The airports.db search the host must load candidates for (M2 task 2e-2):
 * every destination the board could use lies within `radiusNm` and has a
 * runway of at least `minRunwayFt`. It covers the sparse fallback's widest
 * step and, under Fleet Orders, the ANY board the "orders are the reason"
 * check compares against (same origin and level).
 */
export interface BoardSearch {
  radiusNm: number;
  minRunwayFt: number;
}

/** The ANY board's classes: the starter's and every open tier's minimum class. */
function anyClasses(unlockedTiers: readonly BoardTier[], cfg: BoardConfig): BoardClass[] {
  return [cfg.board.starterClass, ...unlockedTiers.map((t) => cfg.board.tiers[t].minClass)];
}

/** See BoardSearch. A requested order that isn't selectable searches as ANY. */
export function boardSearchOf(
  level: number,
  unlockedTiers: readonly BoardTier[],
  requested: FleetOrder = 'any',
  cfg: BoardConfig = DEFAULT_BOARD_CONFIG,
): BoardSearch {
  const order = resolveFleetOrder(requested, level, cfg).order;
  const anyRadius = maxWidenedNm(distanceBand(level, cfg), cfg);
  const anyRunway = Math.min(...anyClasses(unlockedTiers, cfg).map((c) => cfg.classes[c].minRunwayFt));
  if (order === 'any') return { radiusNm: anyRadius, minRunwayFt: anyRunway };
  return {
    radiusNm: Math.max(anyRadius, maxWidenedNm(fleetOrdersBand(order, cfg), cfg)),
    minRunwayFt: Math.min(anyRunway, cfg.classes[order].minRunwayFt),
  };
}

function regionCodesOf(c: DestinationCandidate): RegionAirport | null {
  if (c.isoCountry === undefined || c.isoRegion === undefined || c.continent === undefined) return null;
  return { isoCountry: c.isoCountry, isoRegion: c.isoRegion, continent: c.continent };
}

/**
 * The destinations a board from `origin` may ever use, with their distance,
 * sorted by ident (so input order doesn't matter): never the origin, never a
 * heliport, and, with `regions`, only airports in the regions open at `level`
 * (a candidate without its region codes counts as outside). The band and
 * runway rules apply per board on top. `reachRegionId` (Long Reach): airports
 * whose innermost rung is that one count as inside too.
 */
export function eligibleCandidates(
  origin: BoardAirport,
  candidates: readonly DestinationCandidate[],
  level: number,
  regions: BoardRegionFilter | null = null,
  reachRegionId: string | null = null,
): EligibleCandidate[] {
  const inRegion = (c: DestinationCandidate): boolean => {
    if (!regions) return true;
    const codes = regionCodesOf(c);
    if (codes === null) return false;
    const cfg = regions.cfg ?? DEFAULT_REGIONS_CONFIG;
    if (isInUnlockedRegion(regions.factionId, level, codes, cfg)) return true;
    return reachRegionId !== null && regionOf(regions.factionId, codes, cfg)?.id === reachRegionId;
  };
  return candidates
    .filter((c) => c.ident !== origin.ident && c.kind !== 'heliport' && inRegion(c))
    .map((candidate) => ({ candidate, distanceNm: haversineNm(origin, candidate) }))
    .sort((x, y) => (x.candidate.ident < y.candidate.ident ? -1 : x.candidate.ident > y.candidate.ident ? 1 : 0));
}

/** How one board is drawn: its orders, tiers, base band and size. */
interface BoardPlan {
  order: BoardFleetOrder;
  tiers: readonly BoardTier[];
  baseBand: DistanceBand;
  targetSize: number;
}

function planOf(order: BoardFleetOrder, level: number, unlockedTiers: readonly BoardTier[], cfg: BoardConfig, extraJobs = 0): BoardPlan {
  if (order === 'any') {
    return { order, tiers: unlockedTiers, baseBand: distanceBand(level, cfg), targetSize: boardSize(unlockedTiers.length, cfg) + extraJobs };
  }
  // [D] Under orders the tiers are the open ones the class may fly, and the board size follows their count.
  const tiers = unlockedTiers.filter((t) => cfg.board.tiers[t].minClass <= order);
  return { order, tiers, baseBand: fleetOrdersBand(order, cfg), targetSize: boardSize(tiers.length, cfg) + extraJobs };
}

/**
 * Builds a board of up to `targetSize` jobs from `origin`.
 *
 * ANY (deep dive §3 [C]): the level's distance band, tiers drawn from the open
 * ones, each job's class its tier's minimum class, and slot 0 the starter run
 * (T1, class 1, the short end of the band).
 *
 * Fleet Orders for class N (deep dive §3 [C]; M2 task 2e-2): every job needs
 * class N; tiers are the open ones whose minimum class is at most N; cargo is
 * sized to class N (its placeholderCargoKg × the usual load fraction, [D]
 * until loads come from the catalogue); the band is the class's Fleet Orders
 * band, not the level's; destinations must suit class N's runway and surface;
 * there is no starter run. An order that isn't selectable at the level draws
 * as ANY (the board's `fleetOrder` says which applied).
 *
 * Sparse fallback (BUILD_PLAN §0, approved; balance.board.sparse [D]): while
 * fewer than minJobs jobs fit, the band max widens step by step (widenedBand)
 * until they do or the steps run out; `widenedToNm` records it. Under orders,
 * when the board is still short of minJobs and ANY from the same origin and
 * level would give more jobs, `shortBecause` is 'fleetOrders'.
 *
 * Regions: with `regions`, only destinations in the regions open at the level
 * are used (widening never leaves them), and each job is tagged with its
 * destination's region.
 */
export function generateBoard(input: GenerateBoardInput, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): MissionBoard {
  const { origin, level, unlockedTiers } = input;
  if (unlockedTiers.length === 0) throw new RangeError('generateBoard needs at least one unlocked tier');
  const order = resolveFleetOrder(input.fleetOrder ?? 'any', level, cfg).order;
  const regions = input.regions ?? null;
  const boost = input.cardBoost ?? null;
  const extraJobs = boost?.extraJobs ?? 0;
  // The region ladder is read at the sandbox's gate level (every rung open under openAllRegions).
  const regionLevel = regionGateLevel(level, input.sandbox);
  const reachRegion = boost?.reach && regions ? nextRegionRung(regions.factionId, regionLevel, regions.cfg ?? DEFAULT_REGIONS_CONFIG) : null;
  const eligible = eligibleCandidates(origin, input.candidates, regionLevel, regions, reachRegion?.id ?? null);

  const drawn = drawWidened(input, planOf(order, level, unlockedTiers, cfg, extraJobs), eligible, cfg);
  let shortBecause: BoardShortBecause | null = null;
  if (order !== 'any' && drawn.jobs.length < cfg.board.sparse.minJobs) {
    const any = drawWidened(input, planOf('any', level, unlockedTiers, cfg, extraJobs), eligible, cfg);
    if (any.jobs.length > drawn.jobs.length) shortBecause = 'fleetOrders';
  }

  const byIdent = regions ? new Map(eligible.map((e) => [e.candidate.ident, e.candidate])) : null;
  const tagged = (job: BoardJob): BoardJob => {
    const c = byIdent?.get(job.destination.ident);
    const codes = c ? regionCodesOf(c) : null;
    const region = codes && regions ? regionOf(regions.factionId, codes, regions.cfg ?? DEFAULT_REGIONS_CONFIG) : null;
    return region ? { ...job, destinationRegion: { id: region.id, name: region.name } } : job;
  };

  // Pickup Runs (M3 task 3a) follow the usual board, drawn over the band it ended on.
  const band = { minNm: drawn.plan.baseBand.minNm, maxNm: drawn.widenedToNm ?? drawn.plan.baseBand.maxNm };
  const pickups = drawPickups(input, drawn.plan, band, eligible, drawn.jobs, cfg);
  const usual = [...drawn.jobs, ...pickups].map(tagged);
  const reachJobs = reachRegion ? usual.filter((j) => j.destinationRegion?.id === reachRegion.id).length : 0;

  // The target counts the pickup slots once they are open, so "Only X of Y jobs" reads the whole board.
  const targetSize = drawn.plan.targetSize + pickupSlotsAt(level, drawn.plan, cfg);
  let shortfallReason: BoardShortfallReason | null = null;
  if (drawn.jobs.length === 0) shortfallReason = 'noDestinations';
  else if (usual.length < targetSize) shortfallReason = 'fewDestinations';

  // Contested jobs (M5 item 3c) last: they only re-price jobs and maybe add one, so nothing above moves.
  const contested = contestedBoardJobs(input, drawn.plan, band, eligible, usual, targetSize, cfg);
  // Hits (M5 item 4) after that: never contested, on their own streams, so nothing above moves.
  const jobs = [...contested, ...drawHitOffers(input, drawn.plan, band, eligible, contested, cfg)].map(tagged);

  return {
    origin: toBoardAirport(origin),
    level,
    unlockedTiers: [...unlockedTiers],
    refreshCounter: input.seed.refreshCounter,
    band: drawn.plan.baseBand,
    targetSize,
    jobs,
    shortfallReason,
    fleetOrder: order,
    widenedToNm: drawn.widenedToNm,
    shortBecause,
    ...(boost ? { cardBoost: boardBoostView(boost, reachRegion, reachJobs) } : {}),
  };
}

/** Draws the plan's board, widening the band while fewer than sparse.minJobs jobs fit (see generateBoard). */
function drawWidened(
  input: GenerateBoardInput,
  plan: BoardPlan,
  eligible: readonly PoolEntry[],
  cfg: BoardConfig,
): { plan: BoardPlan; jobs: BoardJob[]; widenedToNm: number | null } {
  let step = 0;
  let band = plan.baseBand;
  let jobs = drawJobs(input, plan, band, eligible, cfg);
  while (jobs.length < cfg.board.sparse.minJobs && step < cfg.board.sparse.maxSteps) {
    const next = widenedBand(plan.baseBand, step + 1, cfg);
    if (next.maxNm <= band.maxNm) break; // at the distance cap: nothing farther to search
    step += 1;
    band = next;
    jobs = drawJobs(input, plan, band, eligible, cfg);
  }
  return { plan, jobs, widenedToNm: step > 0 ? band.maxNm : null };
}

/** One draw of the plan's slots over `band` (see the determinism notes at the top). */
function drawJobs(input: GenerateBoardInput, plan: BoardPlan, band: DistanceBand, eligible: readonly PoolEntry[], cfg: BoardConfig): BoardJob[] {
  const { origin, level } = input;
  const b = cfg.board;
  const excluded = input.excludedIdents ?? new Set<string>();
  const baseSeed = boardSeedOf(input.seed, origin.ident);
  const inBand = eligible.filter((e) => e.distanceNm >= band.minNm && e.distanceNm <= band.maxNm);

  const pools = new Map<BoardClass, PoolEntry[]>();
  const poolFor = (cls: BoardClass): PoolEntry[] => {
    let pool = pools.get(cls);
    if (!pool) {
      pool = inBand.filter((e) => suitsClass(e.candidate, cls, level, cfg));
      pools.set(cls, pool);
    }
    return pool;
  };

  const uses = new Map<string, number>();
  const available = (e: PoolEntry): boolean =>
    !excluded.has(e.candidate.ident) && (uses.get(e.candidate.ident) ?? 0) < b.maxJobsPerDestination;

  const idPrefix = idPrefixOf(input, plan);
  const jobs: BoardJob[] = [];
  for (let slot = 0; slot < plan.targetSize; slot++) {
    const rng = createRng(hashSeed(baseSeed, 'slot', slot));
    const starter = slot === 0 && plan.order === 'any';
    const tier: BoardTier = starter ? b.starterTier : (plan.tiers[rng.nextInt(0, plan.tiers.length)] ?? b.starterTier);
    const cls: BoardClass = plan.order !== 'any' ? plan.order : starter ? b.starterClass : b.tiers[tier].minClass;

    const commodities = commoditiesOfTier(tier);
    const commodity = commodities[rng.nextInt(0, commodities.length)];
    if (!commodity) throw new Error(`no commodities for tier ${tier}`);
    const capacityKg = cfg.classes[cls].placeholderCargoKg;
    const targetKg = capacityKg * uniform(rng, b.loadFractionMin, b.loadFractionMax);
    const units = Math.max(1, Math.floor(targetKg / commodity.unitKg));
    const cargoKg = units * commodity.unitKg;
    const payVariance = uniform(rng, cfg.pay.varianceMin, cfg.pay.varianceMax);

    const pick = starter ? pickStarter(rng, poolFor(cls), band, available, cfg) : pickFrom(rng, poolFor(cls), available);
    if (!pick) continue;
    uses.set(pick.candidate.ident, (uses.get(pick.candidate.ident) ?? 0) + 1);
    jobs.push(standardJob(input, baseSeed, `${idPrefix}-${slot}`, { slot, starter, tier, cls, commodityId: commodity.id, cargoKg, payVariance }, pick, cfg));
  }
  return jobs;
}

/** What a standard job's slot drew before its destination (drawJobs' order: tier, commodity, load, variance). */
interface SlotDraw {
  slot: number;
  starter: boolean;
  tier: BoardTier;
  cls: BoardClass;
  commodityId: string;
  cargoKg: number;
  payVariance: number;
}

/**
 * A standard job to `pick`: its terrain, its modifier and radar rolls (each on
 * its own stream for the slot) and its price. `idStem` + the destination's
 * ident is the job's id.
 */
function standardJob(input: GenerateBoardInput, baseSeed: number, idStem: string, d: SlotDraw, pick: PoolEntry, cfg: BoardConfig): BoardJob {
  const { origin, level } = input;
  const { slot, starter, tier, cls, cargoKg, payVariance } = d;
  const destination = toBoardAirport(pick.candidate);
  // Terrain (M3 item 3c): measured before the modifier roll, which it gates; it draws no random numbers.
  const terrain = measureJobTerrain(input.terrain, [origin, destination], cls, input.terrainCfg);
  const modifier = rollJobModifier(
    hashSeed(baseSeed, 'modifier', slot),
    {
      level,
      jobKind: 'standard',
      requiredClass: cls,
      distanceNm: pick.distanceNm,
      // Night modifiers need a lit destination unless the sandbox allows unlit ones (M8 item 2).
      destinationLit: nightDestinationOk(lightingOf(pick.candidate) === 'lit', input.sandbox),
      highTerrain: terrain ? terrain.highTerrain : (input.highTerrain?.(origin, destination) ?? false),
    },
    MODIFIERS,
    cfg,
  ) ??
    // A bare job may be an off-field drop (its own stream; at most one modifier per job).
    (input.ground
      ? rollOffFieldDrop(hashSeed(baseSeed, 'offField', slot), { level, jobKind: 'standard', requiredClass: cls }, destination, input.ground, cfg)
      : null);
  const radar = input.radarSites
    ? placeRadar(
        hashSeed(baseSeed, 'radar', slot),
        { level, jobKind: 'standard', starter, requiredClass: cls, origin, destination },
        input.radarSites,
        cfg,
      )
    : null;
  return {
    id: `${idStem}-${destination.ident}`,
    slot,
    starter,
    tier,
    commodityId: d.commodityId,
    cargoKg,
    requiredClass: cls,
    origin: toBoardAirport(origin),
    destination,
    distanceNm: pick.distanceNm,
    payVariance,
    validation: 'notValidated',
    ...priceJob({ distanceNm: pick.distanceNm, tier, cargoKg, payVariance, level }, cfg),
    ...(modifier ? { modifier } : {}),
    destinationLighting: lightingOf(pick.candidate),
    ...(radar ? { radar } : {}),
    ...(terrain ? { terrain: withRingTerrain(terrain, radar, input) } : {}),
  };
}

/** A watched job's terrain also says whether the ring sits over high ground (when the lookup knows the ground there). */
function withRingTerrain(terrain: JobTerrain, radar: JobRadar | null, input: GenerateBoardInput): JobTerrain {
  if (!radar || !input.terrain) return terrain;
  const ring = ringOverHighGround(input.terrain, radar.centre, radar.radiusNm, input.terrainCfg);
  return ring === null ? terrain : { ...terrain, ringHighGround: ring };
}

/** Ids under orders carry the class, so an id never names a job drawn under other orders. */
function idPrefixOf(input: GenerateBoardInput, plan: BoardPlan): string {
  const { origin } = input;
  return plan.order === 'any' ? `${origin.ident}-${input.seed.refreshCounter}` : `${origin.ident}-${input.seed.refreshCounter}-c${plan.order}`;
}

/** Pickup slots a board at this level adds after its usual ones (0 before the unlock). */
function pickupSlotsAt(level: number, plan: BoardPlan, cfg: BoardConfig): number {
  return pickupJobsUnlocked(level) && plan.tiers.length > 0 ? Math.max(0, cfg.pickup.jobsPerBoard) : 0;
}

/**
 * The board's pickup jobs (see the module notes). `usual`: the board's other
 * jobs; their destinations count toward maxJobsPerDestination here, and
 * nothing here changes them. A slot that finds no pickup or no destination
 * is left out.
 */
function drawPickups(
  input: GenerateBoardInput,
  plan: BoardPlan,
  band: DistanceBand,
  eligible: readonly PoolEntry[],
  usual: readonly BoardJob[],
  cfg: BoardConfig,
): BoardJob[] {
  const { origin, level } = input;
  const p = cfg.pickup;
  const slots = pickupSlotsAt(level, plan, cfg);
  if (slots === 0) return [];
  const b = cfg.board;
  const excluded = input.excludedIdents ?? new Set<string>();
  const baseSeed = boardSeedOf(input.seed, origin.ident);
  const uses = new Map<string, number>();
  for (const j of usual) uses.set(j.destination.ident, (uses.get(j.destination.ident) ?? 0) + 1);
  const available = (e: PoolEntry): boolean => !excluded.has(e.candidate.ident) && (uses.get(e.candidate.ident) ?? 0) < b.maxJobsPerDestination;
  const idPrefix = idPrefixOf(input, plan);
  const jobs: BoardJob[] = [];
  for (let i = 0; i < slots; i++) {
    const slot = plan.targetSize + i;
    const rng = createRng(hashSeed(baseSeed, 'pickup', i));
    const tier: BoardTier = plan.tiers[rng.nextInt(0, plan.tiers.length)] ?? b.starterTier;
    const cls: BoardClass = plan.order !== 'any' ? plan.order : b.tiers[tier].minClass;
    const commodities = commoditiesOfTier(tier);
    const commodity = commodities[rng.nextInt(0, commodities.length)];
    if (!commodity) throw new Error(`no commodities for tier ${tier}`);
    const targetKg = cfg.classes[cls].placeholderCargoKg * uniform(rng, b.loadFractionMin, b.loadFractionMax);
    const cargoKg = Math.max(1, Math.floor(targetKg / commodity.unitKg)) * commodity.unitKg;
    const payVariance = uniform(rng, cfg.pay.varianceMin, cfg.pay.varianceMax);

    const forClass = eligible.filter((e) => suitsClass(e.candidate, cls, level, cfg));
    const pickupPool = forClass.filter((e) => e.distanceNm >= band.minNm && e.distanceNm <= band.maxNm && e.distanceNm >= p.minLegNm);
    const pickupAt = pickFrom(rng, pickupPool, available);
    if (!pickupAt) continue;
    const destPool = forClass
      .filter((e) => e.candidate.ident !== pickupAt.candidate.ident)
      .map((e) => ({ candidate: e.candidate, distanceNm: haversineNm(pickupAt.candidate, e.candidate) }))
      .filter((e) => e.distanceNm >= p.minLegNm && e.distanceNm <= band.maxNm);
    const dest = pickFrom(rng, destPool, available);
    if (!dest) continue;
    uses.set(pickupAt.candidate.ident, (uses.get(pickupAt.candidate.ident) ?? 0) + 1);
    uses.set(dest.candidate.ident, (uses.get(dest.candidate.ident) ?? 0) + 1);

    const pickup = toBoardAirport(pickupAt.candidate);
    const destination = toBoardAirport(dest.candidate);
    const distanceNm = pickupAt.distanceNm + dest.distanceNm;
    // Terrain (M3 item 3c) over both legs.
    const terrain = measureJobTerrain(input.terrain, [origin, pickup, destination], cls, input.terrainCfg);
    // Job kind `pickup`: never a modifier (content MODIFIER_JOB_KINDS); the roll is kept so the rule lives in one place.
    const modifier = rollJobModifier(
      hashSeed(baseSeed, 'modifier', slot),
      {
        level,
        jobKind: 'pickup',
        requiredClass: cls,
        distanceNm,
        destinationLit: nightDestinationOk(lightingOf(dest.candidate) === 'lit', input.sandbox),
        highTerrain: terrain ? terrain.highTerrain : (input.highTerrain?.(origin, destination) ?? false),
      },
      MODIFIERS,
      cfg,
    );
    jobs.push({
      id: `${idPrefix}-p${i}-${pickup.ident}-${destination.ident}`,
      slot,
      starter: false,
      tier,
      commodityId: commodity.id,
      cargoKg,
      requiredClass: cls,
      origin: toBoardAirport(origin),
      destination,
      distanceNm,
      payVariance,
      validation: 'notValidated',
      ...pricePickupJob({ distanceNm, tier, cargoKg, payVariance, level }, cfg),
      ...(modifier ? { modifier } : {}),
      destinationLighting: lightingOf(dest.candidate),
      pickup,
      pickupLighting: lightingOf(pickupAt.candidate),
      ...(terrain ? { terrain } : {}),
    });
  }
  return jobs;
}

/**
 * The board's jobs with the contested ones marked (M5 item 3c;
 * board/contested.ts): below the unlock or without a war, `jobs` as they are.
 * Otherwise every job into or out of a war airport is re-priced with its
 * multiplier, drawn on hashSeed(boardSeed, 'contested', slot). While none is,
 * up to balance.contestedJobs.guaranteedJobs standard jobs to a war airport
 * that fits the band and the class are added after the others (slots from
 * `firstSlot`), each drawn on hashSeed(boardSeed, 'contestedJob', i) and
 * rolling its modifier and radar on its slot's streams like any job.
 */
function contestedBoardJobs(
  input: GenerateBoardInput,
  plan: BoardPlan,
  band: DistanceBand,
  eligible: readonly PoolEntry[],
  jobs: readonly BoardJob[],
  firstSlot: number,
  cfg: BoardConfig,
): BoardJob[] {
  const warCodes = contestedJobsUnlocked(input.level) ? warCodesOf(input.turfWars) : [];
  if (warCodes.length === 0) return [...jobs];
  const baseSeed = boardSeedOf(input.seed, input.origin.ident);
  const contest = (job: BoardJob): BoardJob => {
    const codes = contestedCodesOf(job, warCodes);
    return codes.length === 0 ? job : markContested(job, codes, contestedMultiplierOf(hashSeed(baseSeed, 'contested', job.slot), cfg));
  };
  const marked = jobs.map(contest);
  if (marked.some((j) => j.contested)) return marked;
  return [...marked, ...drawGuaranteedContested(input, plan, band, eligible, jobs, warCodes, firstSlot, cfg).map(contest)];
}

/** The guaranteed contested jobs (see contestedBoardJobs); [] when no war airport fits. */
function drawGuaranteedContested(
  input: GenerateBoardInput,
  plan: BoardPlan,
  band: DistanceBand,
  eligible: readonly PoolEntry[],
  others: readonly BoardJob[],
  warCodes: readonly string[],
  firstSlot: number,
  cfg: BoardConfig,
): BoardJob[] {
  const count = Math.max(0, Math.floor(cfg.contestedJobs.guaranteedJobs));
  if (count === 0 || plan.tiers.length === 0) return [];
  const { level } = input;
  const b = cfg.board;
  const excluded = input.excludedIdents ?? new Set<string>();
  const baseSeed = boardSeedOf(input.seed, input.origin.ident);
  const uses = new Map<string, number>();
  for (const j of others) {
    uses.set(j.destination.ident, (uses.get(j.destination.ident) ?? 0) + 1);
    if (j.pickup) uses.set(j.pickup.ident, (uses.get(j.pickup.ident) ?? 0) + 1);
  }
  const idPrefix = idPrefixOf(input, plan);
  const out: BoardJob[] = [];
  for (const code of warCodes) {
    if (out.length >= count) break;
    const i = out.length;
    // A war that doesn't fit leaves the stream to the next war: the draw is the same whichever war it lands on.
    const rng = createRng(hashSeed(baseSeed, 'contestedJob', i));
    const tier: BoardTier = plan.tiers[rng.nextInt(0, plan.tiers.length)] ?? b.starterTier;
    const cls: BoardClass = plan.order !== 'any' ? plan.order : b.tiers[tier].minClass;
    const commodities = commoditiesOfTier(tier);
    const commodity = commodities[rng.nextInt(0, commodities.length)];
    if (!commodity) throw new Error(`no commodities for tier ${tier}`);
    const targetKg = cfg.classes[cls].placeholderCargoKg * uniform(rng, b.loadFractionMin, b.loadFractionMax);
    const cargoKg = Math.max(1, Math.floor(targetKg / commodity.unitKg)) * commodity.unitKg;
    const payVariance = uniform(rng, cfg.pay.varianceMin, cfg.pay.varianceMax);
    const pick = eligible.find(
      (e) =>
        e.candidate.code.trim().toUpperCase() === code &&
        e.distanceNm >= band.minNm &&
        e.distanceNm <= band.maxNm &&
        !excluded.has(e.candidate.ident) &&
        (uses.get(e.candidate.ident) ?? 0) < b.maxJobsPerDestination &&
        suitsClass(e.candidate, cls, level, cfg),
    );
    if (!pick) continue;
    uses.set(pick.candidate.ident, (uses.get(pick.candidate.ident) ?? 0) + 1);
    const slot = firstSlot + i;
    out.push(standardJob(input, baseSeed, `${idPrefix}-w${i}`, { slot, starter: false, tier, cls, commodityId: commodity.id, cargoKg, payVariance }, pick, cfg));
  }
  return out;
}

/** The board's hit offers (see the module notes and board/hits.ts); [] below the unlock or without targets. */
function drawHitOffers(
  input: GenerateBoardInput,
  plan: BoardPlan,
  band: DistanceBand,
  eligible: readonly PoolEntry[],
  others: readonly BoardJob[],
  cfg: BoardConfig,
): BoardJob[] {
  const count = Math.max(0, Math.floor(cfg.hits.offersPerBoard));
  const targets = hitsUnlocked(input.level) ? [...(input.hitTargets ?? [])].sort((a, b) => a.rivalId.localeCompare(b.rivalId)) : [];
  if (count === 0 || targets.length === 0) return [];
  const { origin, level } = input;
  const excluded = input.excludedIdents ?? new Set<string>();
  const baseSeed = boardSeedOf(input.seed, origin.ident);
  const uses = new Map<string, number>();
  for (const j of others) {
    uses.set(j.destination.ident, (uses.get(j.destination.ident) ?? 0) + 1);
    if (j.pickup) uses.set(j.pickup.ident, (uses.get(j.pickup.ident) ?? 0) + 1);
  }
  const available = (e: PoolEntry): boolean => !excluded.has(e.candidate.ident) && (uses.get(e.candidate.ident) ?? 0) < cfg.board.maxJobsPerDestination;
  const cls = hitClassOf(plan.order, cfg);
  const maxNm = band.maxNm * cfg.hits.bandMaxFactor;
  // Each target's pool: the in-reach fields it holds, in `eligible` order. Built in one pass over the
  // candidates (an L49 board has ~14k of them and a late career a dozen or more targets; the L49 perf case).
  const heldBy = new Map<string, number[]>();
  targets.forEach((t, k) => {
    for (const c of t.heldCodes) {
      const code = c.trim().toUpperCase();
      const holders = heldBy.get(code);
      if (!holders) heldBy.set(code, [k]);
      else if (!holders.includes(k)) holders.push(k);
    }
  });
  const pools: PoolEntry[][] = targets.map(() => []);
  for (const e of eligible) {
    const holders = heldBy.get(e.candidate.code.trim().toUpperCase());
    if (!holders || e.distanceNm < band.minNm || e.distanceNm > maxNm || !suitsClass(e.candidate, cls, level, cfg)) continue;
    for (const k of holders) pools[k]!.push(e);
  }
  const poolByTarget = new Map(targets.map((t, k) => [t, pools[k]!] as const));
  const poolOf = (t: BoardHitTarget): readonly PoolEntry[] => poolByTarget.get(t) ?? [];
  const idPrefix = idPrefixOf(input, plan);
  const firstSlot = others.reduce((m, j) => Math.max(m, j.slot + 1), 0);
  const out: BoardJob[] = [];
  let open = targets;
  for (let i = 0; i < count; i++) {
    const rng = createRng(hashSeed(baseSeed, 'hit', i));
    const fitting = open.filter((t) => poolOf(t).some(available));
    if (fitting.length === 0) break;
    const target = fitting[rng.nextInt(0, fitting.length)];
    if (!target) break;
    const pick = pickFrom(rng, poolOf(target), available);
    if (!pick) break;
    uses.set(pick.candidate.ident, (uses.get(pick.candidate.ident) ?? 0) + 1);
    open = open.filter((t) => t.rivalId !== target.rivalId);
    const destination = toBoardAirport(pick.candidate);
    out.push(
      hitJobOf(
        {
          id: `${idPrefix}-h${i}-${destination.ident}`,
          slot: firstSlot + i,
          target,
          cls,
          origin: toBoardAirport(origin),
          destination,
          distanceNm: pick.distanceNm,
          level,
          lighting: lightingOf(pick.candidate),
          // Terrain (M3 item 3c) draws no random numbers; a hit rolls no modifier, so it is shown only.
          terrain: measureJobTerrain(input.terrain, [origin, destination], cls, input.terrainCfg),
        },
        cfg,
      ),
    );
  }
  return out;
}

/** Starter: the shortest part of the band; if that is empty, the nearest in-band destination ([D] balance). */
function pickStarter(
  rng: Rng,
  pool: readonly PoolEntry[],
  band: DistanceBand,
  available: (e: PoolEntry) => boolean,
  cfg: BoardConfig,
): PoolEntry | null {
  const shortMax = band.minNm + cfg.board.starterBandFraction * (band.maxNm - band.minNm);
  const short = pool.filter((e) => e.distanceNm <= shortMax);
  const pick = pickFrom(rng, short, available);
  if (pick || !cfg.board.starterFallbackNearestInBand) return pick;
  let nearest: PoolEntry | null = null;
  for (const e of pool) {
    if (available(e) && (!nearest || e.distanceNm < nearest.distanceNm)) nearest = e;
  }
  return nearest;
}

function toBoardAirport(a: BoardAirport): BoardAirport {
  return { ident: a.ident, code: a.code, name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg };
}

/** A job's route length: origin → destination, or for a pickup job origin → pickup → destination (nm). */
export function jobRouteNm(job: Pick<BoardJob, 'origin' | 'destination' | 'pickup'>): number {
  return job.pickup ? haversineNm(job.origin, job.pickup) + haversineNm(job.pickup, job.destination) : haversineNm(job.origin, job.destination);
}

/** A pickup job's two legs (nm), or null for any other job. */
export function pickupLegsNm(job: Pick<BoardJob, 'origin' | 'destination' | 'pickup'>): { firstNm: number; secondNm: number } | null {
  if (!job.pickup) return null;
  return { firstNm: haversineNm(job.origin, job.pickup), secondNm: haversineNm(job.pickup, job.destination) };
}

/**
 * Moves a job's destination to new coordinates (MSFS's position for a
 * validated airport) and re-prices it for the board's level with the same
 * variance roll (a pickup job on its legs summed, with the pickup multiplier).
 */
export function relocateDestination(
  job: BoardJob,
  position: { latDeg: number; lonDeg: number },
  level: number,
  cfg: BoardConfig = DEFAULT_BOARD_CONFIG,
): BoardJob {
  const destination = { ...job.destination, latDeg: position.latDeg, lonDeg: position.lonDeg };
  const distanceNm = jobRouteNm({ origin: job.origin, destination, ...(job.pickup ? { pickup: job.pickup } : {}) });
  // A hit (M5 item 4) keeps its rank's payout; its XP follows the new distance.
  if (job.hit) return { ...job, destination, distanceNm, ...priceHitJob({ distanceNm, rank: job.hit.rank, level }, cfg) };
  const tier = job.tier as BoardTier; // jobs from generateBoard only carry board tiers
  const args = { distanceNm, tier, cargoKg: job.cargoKg, payVariance: job.payVariance, level };
  const price = job.pickup ? pricePickupJob(args, cfg) : priceJob(args, cfg);
  return {
    ...job,
    destination,
    distanceNm,
    // A contested job keeps its multiplier (M5 item 3c): the codes are the same airports.
    ...(job.contested ? contestedPrice(price, job.contested.multiplier) : price),
  };
}
