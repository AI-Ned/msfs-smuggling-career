/**
 * Hits (M5 item 4; deep dive §3 "Hits (L20+)", §7 "Hits" table, §15 Hits
 * app [C]). Pure: content, the rival view and the hit records in; targets,
 * influence changes and the Hits view out. Numbers from balance.hits.
 *
 * The ladder: each AI organisation's roster is climbed bottom to top,
 * soldier → lieutenant → captain → boss, one hit per rank. The next target
 * is the lowest rank not hit yet ([C] "targets go up the rival's chain from
 * the bottom"). Who of a rank's people the contract names is a seeded pick
 * per career, rival and rank (hashSeed(careerId, 'hitTarget', rivalId,
 * rank)), so it never changes for that career. [D] After the boss, no more
 * contracts on that rival. [D] Only the AI organisations get contracts (the
 * brief's "AI rival organisations"); the other playable factions and the
 * former patron do not.
 *
 * The effect (balance.hits.effects [D]) is influence off the rival at the
 * fields its reach covers, from the influence as it is after the run's own
 * changes (territory runInfluenceChanges). It is written with the run's
 * commit. [D] With a turf war on, the loss counts toward your lead like any
 * other change to the rival's influence there: a hit can win a war, which
 * the next 1-minute rival tick then resolves and pays as usual.
 */
import { balance, HIT_RANKS, HITS_UNLOCK_ID, rivalOrgById, rosterOfRank, unlockById, type Balance, type HitRank, type HitReach } from '@smuggler/content';
import { createRng, hashSeed, type HitRank as WireHitRank, type HitsView, type InfluenceEntry, type JobHit, type JobHitEffect, type RivalHitRecord, type RivalView } from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import type { DecayContext } from '../territory/influence.js';
import { controllerAt, InfluenceBook, raise, valueAt } from './book.js';

/** The balance blocks the hits read. Tests may pass modified copies. */
export type HitConfig = Pick<Balance, 'hits' | 'rivals' | 'territory'>;

export const DEFAULT_HIT_CONFIG: HitConfig = { hits: balance.hits, rivals: balance.rivals, territory: balance.territory };

type SameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/**
 * Compile-time check: the ranks and reaches have one source, content
 * (HIT_RANKS, HIT_REACHES, balance HitRank/HitReach). The shared wire types
 * (board.ts HitRank, JobHitEffect['reach']) restate them because shared and
 * content don't depend on each other; the engine sees both, so typecheck
 * fails here if they ever drift apart.
 */
export const HIT_WIRE_TYPES_MATCH: SameUnion<HitRank, WireHitRank> & SameUnion<HitReach, JobHitEffect['reach']> = true;

/** The level contracts open at (the unlock ladder's HITS_UNLOCK_ID, L20 [C]). */
export function hitsUnlockLevel(): number {
  const entry = unlockById(HITS_UNLOCK_ID);
  if (!entry) throw new Error(`unlock ladder has no ${HITS_UNLOCK_ID}`);
  return entry.level;
}

/** True from the HITS_UNLOCK_ID level. */
export function hitsUnlocked(level: number): boolean {
  return isUnlocked('feature', HITS_UNLOCK_ID, level);
}

/** The ranks of `rivalId` already hit, from the records. */
function ranksDone(records: readonly RivalHitRecord[], rivalId: string): Set<HitRank> {
  return new Set(records.filter((r) => r.rivalId === rivalId).map((r) => r.rank));
}

/** The lowest rank of `rivalId` not hit yet; null after the boss ([D] no more contracts). */
export function nextHitRank(records: readonly RivalHitRecord[], rivalId: string): HitRank | null {
  const done = ranksDone(records, rivalId);
  return HIT_RANKS.find((r) => !done.has(r)) ?? null;
}

/** The person at `rank` this career's contracts on `rivalId` name; null for an unknown rival or an empty rank. */
export function hitTargetName(careerId: string, rivalId: string, rank: HitRank): string | null {
  const org = rivalOrgById(rivalId);
  if (!org) return null;
  const people = rosterOfRank(org.roster, rank);
  if (people.length === 0) return null;
  if (people.length === 1) return people[0] ?? null;
  return people[createRng(hashSeed(careerId, 'hitTarget', rivalId, rank)).nextInt(0, people.length)] ?? null;
}

/** What hitting `rank` does (a copy of balance.hits.effects[rank], kept on the job from the board on). */
export function hitEffectOf(rank: HitRank, cfg: Pick<Balance, 'hits'> = DEFAULT_HIT_CONFIG): JobHitEffect {
  const rule = cfg.hits.effects[rank];
  return { reach: rule.reach, loss: rule.loss, ...(rule.airports !== undefined ? { airports: rule.airports } : {}) };
}

/** One rival's open contract as the board reads it: the next target and the fields it may be flown to. */
export interface BoardHitTarget extends JobHit {
  /** The fields the rival controls now (codes). */
  heldCodes: readonly string[];
}

/**
 * The open contracts (see the module notes): one per AI organisation the
 * career faces that has a next rank and holds a field, by rival id. None
 * below the unlock. `rivals`: the Rivals tab's view (who is faced, what each
 * holds now).
 */
export function hitTargetsOf(
  input: { careerId: string; level: number; rivals: readonly RivalView[]; records: readonly RivalHitRecord[] },
  cfg: Pick<Balance, 'hits'> = DEFAULT_HIT_CONFIG,
): BoardHitTarget[] {
  if (!hitsUnlocked(input.level)) return [];
  const out: BoardHitTarget[] = [];
  for (const r of input.rivals) {
    if (r.kind !== 'org' || r.heldCodes.length === 0) continue;
    const rank = nextHitRank(input.records, r.id);
    if (!rank) continue;
    const targetName = hitTargetName(input.careerId, r.id, rank);
    if (!targetName) continue;
    out.push({ rivalId: r.id, rivalName: r.name, rank, targetName, effect: hitEffectOf(rank, cfg), heldCodes: [...r.heldCodes] });
  }
  return out.sort((a, b) => a.rivalId.localeCompare(b.rivalId));
}

const norm = (code: string): string => code.trim().toUpperCase();

/** The fields a hit's effect covers (see balance HitReach), destination first, without repeats. */
export function hitEffectCodes(
  book: InfluenceBook,
  hit: Pick<JobHit, 'rivalId' | 'effect'>,
  destinationCode: string,
  t: number,
  decay: DecayContext,
  cfg: HitConfig = DEFAULT_HIT_CONFIG,
): string[] {
  const dest = norm(destinationCode);
  const own = book.codesOf(hit.rivalId);
  const held = own.filter((code) => controllerAt(book, code, t, decay, cfg) === hit.rivalId);
  const strongestFirst = (codes: readonly string[]): string[] =>
    [...codes].sort((a, b) => valueAt(book, b, hit.rivalId, t, decay, cfg) - valueAt(book, a, hit.rivalId, t, decay, cfg) || a.localeCompare(b));
  let rest: string[];
  switch (hit.effect.reach) {
    case 'target':
      rest = [];
      break;
    case 'strongest':
      rest = strongestFirst(held.filter((c) => c !== dest)).slice(0, Math.max(0, Math.floor(hit.effect.airports ?? 1) - 1));
      break;
    case 'held':
      rest = strongestFirst(held);
      break;
    case 'everywhere':
      rest = strongestFirst(own);
      break;
  }
  return [dest, ...rest.filter((c) => c !== dest)];
}

/**
 * The influence a delivered hit moves: −effect.loss off the rival at each
 * field its reach covers where it has influence (clamped at 0; its grace is
 * kept). `entries`: the influence after the run's own changes.
 */
export function hitInfluenceChanges(
  entries: readonly InfluenceEntry[],
  hit: Pick<JobHit, 'rivalId' | 'effect'>,
  destinationCode: string,
  t: number,
  decay: DecayContext,
  cfg: HitConfig = DEFAULT_HIT_CONFIG,
): InfluenceEntry[] {
  const book = new InfluenceBook(entries);
  for (const code of hitEffectCodes(book, hit, destinationCode, t, decay, cfg)) {
    if (!book.get(code, hit.rivalId)) continue;
    raise(book, code, hit.rivalId, t, decay, cfg, { gain: -Math.max(0, hit.effect.loss), graceUntilMs: t });
  }
  return [...book.changed.values()];
}

/** The record a delivered hit writes. */
export function hitRecordOf(hit: JobHit, jobId: string, atMs: number): RivalHitRecord {
  return { rivalId: hit.rivalId, rank: hit.rank, targetName: hit.targetName, jobId, atMs };
}

/** True when `hit`'s rank is already done for its rival (a stale contract: no effect, no record). */
export function hitAlreadyDone(records: readonly RivalHitRecord[], hit: Pick<JobHit, 'rivalId' | 'rank'>): boolean {
  return ranksDone(records, hit.rivalId).has(hit.rank);
}

/** The Rivals tab's Hits section: every AI organisation the career faces, by name. */
export function hitsViewOf(
  input: { careerId: string; level: number; rivals: readonly RivalView[]; records: readonly RivalHitRecord[] },
  cfg: Pick<Balance, 'hits'> = DEFAULT_HIT_CONFIG,
): HitsView {
  const unlockLevel = hitsUnlockLevel();
  const rivals = input.rivals
    .filter((r) => r.kind === 'org')
    .map((r) => {
      const done = ranksDone(input.records, r.id);
      const next = nextHitRank(input.records, r.id);
      const named = new Map(input.records.filter((x) => x.rivalId === r.id).map((x) => [x.rank, x.targetName] as const));
      return {
        rivalId: r.id,
        rivalName: r.name,
        colour: r.colour,
        rungs: HIT_RANKS.map((rank) => ({
          rank,
          targetName: named.get(rank) ?? hitTargetName(input.careerId, r.id, rank) ?? '',
          state: done.has(rank) ? ('done' as const) : rank === next ? ('next' as const) : ('later' as const),
        })),
        nextRank: next,
        nextEffect: next ? hitEffectOf(next, cfg) : null,
        heldCodes: [...r.heldCodes],
        attitude: r.attitude,
      };
    })
    .sort((a, b) => a.rivalName.localeCompare(b.rivalName));
  return { unlockLevel, unlocked: hitsUnlocked(input.level), rivals };
}
