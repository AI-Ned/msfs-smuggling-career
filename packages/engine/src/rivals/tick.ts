/**
 * The rival AI tick (M5 item 3a; deep dive §7 "Rivals" and "Attitude" [C],
 * §15 "a 1-minute real-time tick processes ... rival AI", "on launch, catch up
 * on elapsed time"). Pure: the career's rival world, the influence entries,
 * the candidate airports and the time in; the new world and the changed
 * entries out. Turf wars (3b) run inside the same tick (rivals/wars.ts);
 * contested-job bonuses (3c) come later.
 *
 * Every tick m (Unix ms / balance.rivals.tickMs, processed at m × tickMs):
 * 1. Rivals the career now faces (rivals/facing.ts) join the world at attitude
 *    0. An organisation's or rival faction's home airports are raised to
 *    `homeInfluence` ([D] not the patron's: it keeps the ground built for it).
 * 2. Every attitude cools by `coolPerDay` spread over the day.
 * 3. Turf wars: expired hardening is dropped, and the active wars resolve when
 *    won or due (rivals/wars.ts).
 * 4. Each rival, in id order, rolls on its own stream
 *    (hashSeed(careerId, 'rivals', m, rivalId)) against pushesPerDay ×
 *    aggression × the attitude's expansion factor, spread over the day. On a
 *    hit it pushes one airport, picked on the same stream from its homes and
 *    its candidates (nearest first): +pushGain and a fresh grace period there.
 *    [D] Never an airport the player's side controls, a lab airport, or one
 *    where it is already at the maximum; holding strength × heldPerStrength
 *    airports, it only reinforces those.
 *    Then, on the same stream, it may attack one of your airports (a turf
 *    war; rivals/wars.ts).
 *
 * Catch-up (rivalCatchUp) runs every missed tick in order, at most the last
 * catchUpCapHours of them (older ones are skipped), so ticking minute by
 * minute equals one catch-up over the same minutes. Wars whose deadline fell
 * in the skipped span still resolve, at their deadline, before the ticks run.
 * Influence decays lazily (territory/influence.ts), so the tick never writes
 * decay.
 *
 * Attitude also moves with the player's completed runs (rivalAttitudeAfterRun):
 * up by riseInTurf for a run that starts or ends where the rival holds at
 * least the control threshold, down by coolAway for one that touches none of
 * its turf.
 */
import { balance } from '@smuggler/content';
import {
  createRng,
  hashSeed,
  RIVAL_ATTITUDE_LEVELS,
  type CrewLoyaltyChange,
  type InfluenceEntry,
  type ResolvedTurfWar,
  type RivalAttitudeLevel,
  type RivalsState,
  type RivalView,
  type RivalWorld,
  type TurfWarEvent,
  type TurfWarReward,
} from '@smuggler/shared';
import { influenceAt, territoryViewOf } from '../territory/influence.js';
import { controllerAt, InfluenceBook, raise, valueAt, type RivalConfig } from './book.js';
import { nextRivalWaveLevel, rivalFirstLevel, rivalsFacing, type FacedRival } from './facing.js';
import { WarRun, type WarContext } from './wars.js';

export type { RivalConfig } from './book.js';

export const DEFAULT_RIVAL_CONFIG: RivalConfig = { rivals: balance.rivals, territory: balance.territory };

/** Unit conversions (not gameplay numbers). */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * What the tick needs to know about the career. `sideId`: whose influence the
 * player's runs build (influenceSideOf): rivals never push where it controls,
 * and attack only where it does. `decay`: the territory's decay rules (base,
 * labs, every owner's home turf). The crew and the positions are the wars'.
 */
export interface RivalTickContext extends WarContext {
  factionId: string;
}

/** Candidate airports per rival id (airports.db near its homes, nearest first). */
export type RivalCandidates = Readonly<Record<string, readonly string[]>>;

export interface RivalTickResult {
  world: RivalWorld;
  /** The entries the ticks changed, latest version of each (materialised at its tick). */
  changes: InfluenceEntry[];
  /** Ticks run. */
  ticks: number;
  /** Missed ticks skipped by the catch-up cap. */
  skippedTicks: number;
  /** Turf war events, in the order they happened. */
  events: TurfWarEvent[];
  /** Wars that ended (to store). */
  resolved: ResolvedTurfWar[];
  /** What the won wars pay (the host pays them with the save, in one transaction). */
  rewards: TurfWarReward[];
  /** Crew loyalty the lost wars changed (latest values). */
  crewLoyalty: CrewLoyaltyChange[];
}

/** The attitude level of a score. */
export function attitudeLevelOf(score: number, cfg: RivalConfig = DEFAULT_RIVAL_CONFIG): RivalAttitudeLevel {
  const a = cfg.rivals.attitude;
  if (score >= a.atWarAt) return 'atWar';
  if (score >= a.hostileAt) return 'hostile';
  if (score >= a.waryAt) return 'wary';
  return 'neutral';
}

/** A new world for a career (no tick yet). */
export function emptyRivalWorld(careerId: string): RivalWorld {
  return { careerId, lastTickMinute: null, rivals: [], wars: [], hardened: [] };
}

/** The tick index of a time. */
export function rivalTickIndexOf(nowMs: number, cfg: RivalConfig = DEFAULT_RIVAL_CONFIG): number {
  return Math.floor(nowMs / cfg.rivals.tickMs);
}

/** The airport a rival pushes, or null when none qualifies. */
function pickTarget(rival: FacedRival, rng: ReturnType<typeof createRng>, book: InfluenceBook, candidates: RivalCandidates, t: number, ctx: RivalTickContext, cfg: RivalConfig): string | null {
  const labs = new Set(ctx.decay.labCodes ?? []);
  const pool = [...new Set([...rival.homeCodes, ...(candidates[rival.id] ?? [])])];
  const control = new Map<string, string | null>();
  const controlOf = (code: string): string | null => {
    if (!control.has(code)) control.set(code, controllerAt(book, code, t, ctx.decay, cfg));
    return control.get(code) ?? null;
  };
  let eligible = pool.filter((code) => !labs.has(code) && controlOf(code) !== ctx.sideId && valueAt(book, code, rival.id, t, ctx.decay, cfg) < cfg.territory.maxInfluence);
  const held = book.codesOf(rival.id).filter((code) => controlOf(code) === rival.id).length;
  if (held >= rival.strength * cfg.rivals.heldPerStrength) eligible = eligible.filter((code) => controlOf(code) === rival.id);
  if (eligible.length === 0) return null;
  return eligible[rng.nextInt(0, eligible.length)] ?? null;
}

/** One tick (minute `m`) on a world, a book and the wars, in place. */
function step(world: RivalWorld, book: InfluenceBook, wars: WarRun, candidates: RivalCandidates, m: number, ctx: RivalTickContext, cfg: RivalConfig): RivalWorld {
  const r = cfg.rivals;
  const t = m * r.tickMs;
  const faced = rivalsFacing(ctx.factionId, ctx.level);
  const records = new Map(world.rivals.map((x) => [x.rivalId, x] as const));
  for (const rival of faced) {
    if (records.has(rival.id)) continue;
    records.set(rival.id, { rivalId: rival.id, attitude: 0, activeSinceMs: t, lastAttackMs: null });
    if (rival.kind === 'patron') continue;
    for (const code of rival.homeCodes) {
      if (valueAt(book, code, rival.id, t, ctx.decay, cfg) < r.homeInfluence) raise(book, code, rival.id, t, ctx.decay, cfg, { value: r.homeInfluence, graceUntilMs: t });
    }
  }
  const cool = (r.attitude.coolPerDay * r.tickMs) / DAY_MS;
  const facedIds = new Set(faced.map((x) => x.id));
  for (const [id, rec] of records) {
    if (facedIds.has(id) && rec.attitude > 0) records.set(id, { ...rec, attitude: Math.max(0, rec.attitude - cool) });
  }
  wars.expire(t);
  wars.resolve(book, t, ctx, cfg);
  const graceUntilMs = t + cfg.territory.graceHours * HOUR_MS;
  for (const rival of faced) {
    const rec = records.get(rival.id);
    if (!rec) continue;
    const rng = createRng(hashSeed(world.careerId, 'rivals', m, rival.id));
    const level = attitudeLevelOf(rec.attitude, cfg);
    const chance = (r.pushesPerDay * rival.aggression * r.attitude.expansionFactor[level] * r.tickMs) / DAY_MS;
    if (rng.next() < chance) {
      const target = pickTarget(rival, rng, book, candidates, t, ctx, cfg);
      if (target !== null) raise(book, target, rival.id, t, ctx.decay, cfg, { gain: r.pushGain, graceUntilMs });
    }
    const after = wars.attack(rival, rec, level, rng, book, t, ctx, cfg);
    if (after !== rec) records.set(rival.id, after);
  }
  return {
    careerId: world.careerId,
    lastTickMinute: m,
    rivals: [...records.values()].sort((a, b) => a.rivalId.localeCompare(b.rivalId)),
    wars: [...wars.wars],
    hardened: [...wars.hardened],
  };
}

function resultOf(world: RivalWorld, book: InfluenceBook, wars: WarRun, ticks: number, skippedTicks: number): RivalTickResult {
  return {
    world,
    changes: [...book.changed.values()],
    ticks,
    skippedTicks,
    events: [...wars.events],
    resolved: [...wars.resolved],
    rewards: [...wars.rewards],
    crewLoyalty: wars.crewLoyalty(),
  };
}

const NOTHING = (world: RivalWorld): RivalTickResult => ({ world, changes: [], ticks: 0, skippedTicks: 0, events: [], resolved: [], rewards: [], crewLoyalty: [] });

/** The tick of `nowMs`'s minute (none when that minute is already done). */
export function rivalTick(
  world: RivalWorld,
  entries: readonly InfluenceEntry[],
  candidates: RivalCandidates,
  nowMs: number,
  ctx: RivalTickContext,
  cfg: RivalConfig = DEFAULT_RIVAL_CONFIG,
): RivalTickResult {
  const m = rivalTickIndexOf(nowMs, cfg);
  if (world.lastTickMinute !== null && m <= world.lastTickMinute) return NOTHING(world);
  const book = new InfluenceBook(entries);
  const wars = new WarRun(world, ctx.crew);
  const next = step(world, book, wars, candidates, m, ctx, cfg);
  return resultOf(next, book, wars, 1, 0);
}

/**
 * Every tick from the last one processed up to `nowMs`'s minute, in order, at
 * most the last catchUpCapHours of them. A world without a tick yet runs only
 * the current one. Wars due in the skipped span resolve first, at their
 * deadlines (rivals/wars.ts resolveSkipped).
 */
export function rivalCatchUp(
  world: RivalWorld,
  entries: readonly InfluenceEntry[],
  candidates: RivalCandidates,
  nowMs: number,
  ctx: RivalTickContext,
  cfg: RivalConfig = DEFAULT_RIVAL_CONFIG,
): RivalTickResult {
  const now = rivalTickIndexOf(nowMs, cfg);
  const missedFrom = world.lastTickMinute === null ? now : world.lastTickMinute + 1;
  if (missedFrom > now) return NOTHING(world);
  const cap = Math.max(1, Math.floor((cfg.rivals.catchUpCapHours * HOUR_MS) / cfg.rivals.tickMs));
  const from = Math.max(missedFrom, now - cap + 1);
  const book = new InfluenceBook(entries);
  const wars = new WarRun(world, ctx.crew);
  if (from > missedFrom) wars.resolveSkipped(book, from * cfg.rivals.tickMs, ctx, cfg);
  let w: RivalWorld = { ...world, wars: [...wars.wars], hardened: [...wars.hardened] };
  for (let m = from; m <= now; m++) w = step(w, book, wars, candidates, m, ctx, cfg);
  return resultOf(w, book, wars, now - from + 1, from - missedFrom);
}

/**
 * A completed run (deep dive §7 "Attitude ... rises when you fly missions
 * inside their turf and cools when you work away from it"): each rival the
 * career faces and already knows gets +riseInTurf when the run started or
 * ended where it held at least the control threshold (in `entries`, before
 * the run moved influence), else −coolAway. Clamped to 0–max.
 */
export function rivalAttitudeAfterRun(
  world: RivalWorld,
  entries: readonly InfluenceEntry[],
  run: { originCode: string; destinationCode: string; nowMs: number },
  ctx: Pick<RivalTickContext, 'factionId' | 'level' | 'decay'>,
  cfg: RivalConfig = DEFAULT_RIVAL_CONFIG,
): RivalWorld {
  const a = cfg.rivals.attitude;
  const faced = new Set(rivalsFacing(ctx.factionId, ctx.level).map((x) => x.id));
  const turfAt = (code: string, rivalId: string): boolean => {
    const e = entries.find((x) => x.code === code && x.factionId === rivalId);
    return e !== undefined && influenceAt(e, run.nowMs, ctx.decay, cfg) >= cfg.territory.controlAtLeast;
  };
  return {
    ...world,
    rivals: world.rivals.map((rec) => {
      if (!faced.has(rec.rivalId)) return rec;
      const inTurf = turfAt(run.originCode, rec.rivalId) || turfAt(run.destinationCode, rec.rivalId);
      const attitude = Math.min(a.max, Math.max(0, rec.attitude + (inTurf ? a.riseInTurf : -a.coolAway)));
      return { ...rec, attitude };
    }),
  };
}

/** The Rivals tab's view: the rivals the career faces, most hostile first, then by name. */
export function rivalsStateOf(
  world: RivalWorld | null,
  entries: readonly InfluenceEntry[],
  nowMs: number,
  ctx: Pick<RivalTickContext, 'factionId' | 'level' | 'sideId' | 'decay'> | null,
  cfg: RivalConfig = DEFAULT_RIVAL_CONFIG,
): RivalsState {
  const firstLevel = rivalFirstLevel();
  if (!ctx) return { hasCareer: false, firstLevel, rivals: [], nextWaveLevel: null };
  const records = new Map((world?.rivals ?? []).map((x) => [x.rivalId, x] as const));
  const warOf = new Map((world?.wars ?? []).map((w) => [w.rivalId, w.code] as const));
  const airports = territoryViewOf(entries, nowMs, ctx.decay, ctx.sideId, () => null, cfg).airports;
  const rivals: RivalView[] = rivalsFacing(ctx.factionId, ctx.level).map((rival) => {
    const score = records.get(rival.id)?.attitude ?? 0;
    return {
      id: rival.id,
      kind: rival.kind,
      name: rival.name,
      colour: rival.colour,
      homeCodes: [...rival.homeCodes],
      attitude: attitudeLevelOf(score, cfg),
      attitudeScore: Math.floor(score),
      heldCodes: airports.filter((x) => x.controllerId === rival.id).map((x) => x.code),
      warCode: warOf.get(rival.id) ?? null,
    };
  });
  const rank = (level: RivalAttitudeLevel): number => RIVAL_ATTITUDE_LEVELS.indexOf(level);
  rivals.sort((x, y) => rank(y.attitude) - rank(x.attitude) || y.attitudeScore - x.attitudeScore || x.name.localeCompare(y.name));
  return { hasCareer: true, firstLevel, rivals, nextWaveLevel: nextRivalWaveLevel(ctx.level) };
}
