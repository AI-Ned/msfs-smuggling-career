/**
 * Crew recruiting: ranks, roster slots, candidates, hire and fire (deep dive
 * §8 "Crew (your organisation)" [C]; BUILD_PLAN §6 M6 item 1). Pure: every
 * number comes from balance.crew and the unlock ladder; every roll from the
 * seeded RNG; the host reads and writes player.db.
 *
 * Rules:
 * - The Crew tab opens at the ladder's `tab.crew` (L12 [C]); ranks 2 and 3 at
 *   `feature.crewRank2` / `feature.crewRank3` (L15 / L20 [C]).
 * - Slots per rank follow balance.crew.rosterByLevel [C]: the last row at or
 *   below the career level. A locked rank has none.
 * - A rank's slots open only once every slot in the rank below is filled [C].
 *   [D] Members already hired stay when a lower slot empties (a fire); only new
 *   hires wait until the rank below is full again.
 * - Candidates [D count; C fields]: an open rank shows balance.crew.
 *   candidatesPerDraw candidates drawn with
 *   rng = createRng(hashSeed(careerId, 'crew.candidates', rank, counter)).
 *   Each has a role of the rank, a skill and loyalty in the balance ranges, an
 *   original name, nickname and bio, and a recruit cost at the career level.
 *   [D] FIND NEW CANDIDATES is free and moves the rank's counter on; a hire
 *   moves it on too, so the next slot gets a fresh draw. The host keeps the
 *   counters; a draw is the same after a restart.
 * - Recruit cost [D] = perLevelUsd[rank] × level × (1 − spread/2 + spread ×
 *   skill/100), rounded to roundUsd (at least roundUsd): higher skill costs more [C].
 * - A hire is paid from cash only [D] (crash debt can't fund it; cash never
 *   goes negative). The recruit starts at your base [C] (the faction's home).
 * - [D] Firing is free and refunds nothing; it can be done any time.
 * - [D] Hiring and firing are allowed during a run; the run's bonuses and wages
 *   use the roster when the job completes (or crashes).
 * - Money is cents exact.
 */
import { balance, CREW_BIOS, CREW_NAME_PARTS, crewRankDef, crewRolesOfRank, unlockById, type Balance } from '@smuggler/content';
import {
  CREW_RANK_VALUES,
  CREW_ROLE_VALUES,
  createRng,
  hashSeed,
  type CrewCandidate,
  type CrewCandidateView,
  type CrewLoyaltyDot,
  type CrewMember,
  type CrewMemberView,
  type CrewRank,
  type CrewRankClosed,
  type CrewRankView,
  type CrewRole,
  type CrewState,
  type Rng,
} from '@smuggler/shared';
import { renderTemplate } from '../text/template.js';
import { crewBonusOf, crewEffectsSummary, crewWage } from './bonuses.js';

/** The balance block the crew rules read. Tests may pass a modified copy. */
export type CrewConfig = Pick<Balance, 'crew'>;

export const DEFAULT_CREW_CONFIG: CrewConfig = { crew: balance.crew };

/** The unlock-ladder id of the Crew tab. */
export const CREW_UNLOCK_ID = 'tab.crew';

const toCents = (usd: number): number => Math.round(usd * 100);

function ladderLevel(id: string): number {
  const entry = unlockById(id);
  if (!entry) throw new RangeError(`the unlock ladder has no ${id}`);
  return entry.level;
}

/** The level the Crew tab opens at (unlock ladder `tab.crew`). */
export function crewUnlockLevel(): number {
  return ladderLevel(CREW_UNLOCK_ID);
}

export function isCrewUnlocked(level: number): boolean {
  return level >= crewUnlockLevel();
}

/** The level a rank opens at (its ladder entry). */
export function rankUnlockLevel(rank: CrewRank): number {
  return ladderLevel(crewRankDef(rank).unlockId);
}

/** The rank's slots at the level: the last roster row at or below it; 0 while the rank is locked. */
export function rankSlotsAt(rank: CrewRank, level: number, cfg: CrewConfig = DEFAULT_CREW_CONFIG): number {
  if (level < rankUnlockLevel(rank)) return 0;
  let slots = 0;
  for (const row of cfg.crew.rosterByLevel) {
    if (row.level > level) break;
    slots = row.slots[rank - 1] ?? 0;
  }
  return slots;
}

/** The level at which the rank next gains a slot; null when it never does after `level`. */
export function nextSlotLevel(rank: CrewRank, level: number, cfg: CrewConfig = DEFAULT_CREW_CONFIG): number | null {
  const now = rankSlotsAt(rank, level, cfg);
  const levels = [...cfg.crew.rosterByLevel.map((r) => r.level), rankUnlockLevel(rank)].filter((l) => l > level).sort((a, b) => a - b);
  for (const l of levels) if (rankSlotsAt(rank, l, cfg) > now) return l;
  return null;
}

/** Members of the rank on the roster. */
export function membersOfRank<T extends Pick<CrewMember, 'rank'>>(roster: readonly T[], rank: CrewRank): T[] {
  return roster.filter((m) => m.rank === rank);
}

/** Why the rank can't take a hire at the level (see the module rules), or null when it can. */
export function rankClosed(rank: CrewRank, roster: readonly Pick<CrewMember, 'rank'>[], level: number, cfg: CrewConfig = DEFAULT_CREW_CONFIG): CrewRankClosed | null {
  if (!isCrewUnlocked(level) || level < rankUnlockLevel(rank)) return 'locked';
  for (const lower of CREW_RANK_VALUES) {
    if (lower >= rank) break;
    if (membersOfRank(roster, lower).length < rankSlotsAt(lower, level, cfg)) return 'lowerRankNotFull';
  }
  if (membersOfRank(roster, rank).length >= rankSlotsAt(rank, level, cfg)) return 'full';
  return null;
}

/** The recruit cost (see the module rules), whole USD. */
export function recruitCostUsd(rank: CrewRank, skill: number, level: number, cfg: CrewConfig = DEFAULT_CREW_CONFIG): number {
  const c = cfg.crew.recruitCost;
  const s = Math.min(100, Math.max(0, skill)) / 100;
  const factor = 1 - c.skillSpread / 2 + c.skillSpread * s;
  const raw = c.perLevelUsd[rank] * Math.max(1, level) * factor;
  return Math.max(c.roundUsd, Math.round(raw / c.roundUsd) * c.roundUsd);
}

/** The seed of a rank's candidate draw. */
export function candidateDrawSeed(careerId: string, rank: CrewRank, counter: number): number {
  return hashSeed(careerId, 'crew.candidates', rank, counter);
}

function pick<T>(rng: Rng, list: readonly T[]): T {
  const item = list[rng.nextInt(0, list.length)];
  if (item === undefined) throw new RangeError('cannot pick from an empty list');
  return item;
}

/** A whole number in [min, max] inclusive. */
function intIn(rng: Rng, range: { min: number; max: number }): number {
  return range.max > range.min ? rng.nextInt(range.min, range.max + 1) : range.min;
}

/** The candidates of one draw (see the module rules). Same inputs, same candidates. */
export function drawCandidates(careerId: string, rank: CrewRank, counter: number, level: number, cfg: CrewConfig = DEFAULT_CREW_CONFIG): CrewCandidate[] {
  const rng = createRng(candidateDrawSeed(careerId, rank, counter));
  const roles = crewRolesOfRank(rank);
  const out: CrewCandidate[] = [];
  for (let i = 0; i < cfg.crew.candidatesPerDraw; i++) {
    const role = pick(rng, roles).id as CrewRole;
    const skill = intIn(rng, cfg.crew.skillRange[rank]);
    const loyalty = intIn(rng, cfg.crew.loyaltyRange);
    const given = pick(rng, CREW_NAME_PARTS.given);
    const family = pick(rng, CREW_NAME_PARTS.family);
    const nickname = pick(rng, CREW_NAME_PARTS.nickname);
    const bio = renderTemplate(pick(rng, CREW_BIOS[role]), { given });
    out.push({ id: `${rank}.${counter}.${i}`, rank, role, name: `${given} ${family}`, nickname, bio, skill, loyalty, costUsd: recruitCostUsd(rank, skill, level, cfg) });
  }
  return out;
}

/** What a hire needs besides the career and the candidate. */
export interface CrewHireContext {
  level: number;
  /** Where the recruit starts: your base (the faction's home). */
  stationCode: string;
  stationContinent: string | null;
  nowMs: number;
}

export type HireOutcome<M extends { cashUsd: number }> =
  | { ok: true; member: CrewMember; costUsd: number; career: M }
  | { ok: false; reason: 'locked' | 'rankLocked' | 'lowerRankNotFull' | 'rankFull' | 'cannotAfford' };

/** The id of a member hired from this candidate at this time. */
export function crewMemberId(candidate: Pick<CrewCandidate, 'id'>, hiredAtMs: number): string {
  return `crew-${Math.max(0, Math.floor(hiredAtMs)).toString(36)}-${candidate.id}`;
}

/** Hire a candidate (see the module rules). The host checks the candidate is in the current draw. */
export function hireCrew<M extends { cashUsd: number }>(
  career: M,
  roster: readonly CrewMember[],
  candidate: CrewCandidate,
  ctx: CrewHireContext,
  cfg: CrewConfig = DEFAULT_CREW_CONFIG,
): HireOutcome<M> {
  if (!isCrewUnlocked(ctx.level)) return { ok: false, reason: 'locked' };
  const closed = rankClosed(candidate.rank, roster, ctx.level, cfg);
  if (closed === 'locked') return { ok: false, reason: 'rankLocked' };
  if (closed === 'lowerRankNotFull') return { ok: false, reason: 'lowerRankNotFull' };
  if (closed === 'full') return { ok: false, reason: 'rankFull' };
  const costCents = toCents(candidate.costUsd);
  if (costCents > Math.max(0, toCents(career.cashUsd))) return { ok: false, reason: 'cannotAfford' };
  const member: CrewMember = {
    id: crewMemberId(candidate, ctx.nowMs),
    rank: candidate.rank,
    role: candidate.role,
    name: candidate.name,
    nickname: candidate.nickname,
    bio: candidate.bio,
    skill: candidate.skill,
    loyalty: candidate.loyalty,
    stationCode: ctx.stationCode,
    stationContinent: ctx.stationContinent,
    recruitCostUsd: candidate.costUsd,
    hiredAtMs: ctx.nowMs,
  };
  return { ok: true, member, costUsd: candidate.costUsd, career: { ...career, cashUsd: (toCents(career.cashUsd) - costCents) / 100 } };
}

export type FireOutcome = { ok: true; member: CrewMember; roster: CrewMember[] } | { ok: false; reason: 'notFound' };

/** Let a member go (see the module rules): free, no refund. */
export function fireCrew(roster: readonly CrewMember[], memberId: string): FireOutcome {
  const member = roster.find((m) => m.id === memberId);
  if (!member) return { ok: false, reason: 'notFound' };
  return { ok: true, member, roster: roster.filter((m) => m.id !== memberId) };
}

/** The tree's loyalty dot (deep dive §8): red below redBelow, amber below amberBelow, else green. */
export function loyaltyDotOf(loyalty: number, cfg: CrewConfig = DEFAULT_CREW_CONFIG): CrewLoyaltyDot {
  const d = cfg.crew.loyaltyDots;
  return loyalty < d.redBelow ? 'red' : loyalty < d.amberBelow ? 'amber' : 'green';
}

/** What the Crew tab's view is built from. */
export interface CrewViewInput {
  level: number;
  cashUsd: number;
  baseCode: string | null;
  /** airports.db continent of the base; null when unknown. */
  baseContinent: string | null;
  roster: readonly CrewMember[];
  /** Null without a career: no candidates. */
  careerId: string | null;
  /** Each rank's draw counter (missing = 0). */
  counters: Readonly<Partial<Record<CrewRank, number>>>;
}

/** The Crew tab's view: the tree, the draws of the open ranks, the wages and the global effects. */
export function crewStateOf(input: CrewViewInput, cfg: CrewConfig = DEFAULT_CREW_CONFIG): CrewState {
  const { level, roster } = input;
  const unlockLevel = crewUnlockLevel();
  const cashCents = Math.max(0, toCents(input.cashUsd));
  const ranks = CREW_RANK_VALUES.map((rank): CrewRankView => {
    const closed = rankClosed(rank, roster, level, cfg);
    const wageShare = cfg.crew.wageShare[rank];
    const maxClass = cfg.crew.maxClass[rank];
    const members = membersOfRank(roster, rank).map(
      (m): CrewMemberView => ({ ...m, bonus: crewBonusOf(m, roster, cfg), wageShare, loyaltyDot: loyaltyDotOf(m.loyalty, cfg) }),
    );
    const candidates =
      closed === null && input.careerId !== null
        ? drawCandidates(input.careerId, rank, input.counters[rank] ?? 0, level, cfg).map(
            (c): CrewCandidateView => ({
              ...c,
              bonus: crewBonusOf({ ...c, stationCode: input.baseCode ?? '', stationContinent: input.baseContinent }, roster, cfg),
              wageShare,
              maxClass,
              affordable: toCents(c.costUsd) <= cashCents,
            }),
          )
        : [];
    return {
      rank,
      unlockLevel: rankUnlockLevel(rank),
      unlocked: level >= rankUnlockLevel(rank) && isCrewUnlocked(level),
      slots: isCrewUnlocked(level) ? rankSlotsAt(rank, level, cfg) : 0,
      members,
      nextSlotLevel: nextSlotLevel(rank, level, cfg),
      closed,
      candidates,
      wageShare,
      maxClass,
    };
  });
  return {
    unlocked: isCrewUnlocked(level),
    unlockLevel,
    level,
    cashUsd: input.cashUsd,
    baseCode: input.baseCode,
    ranks,
    wage: crewWage(roster, cfg),
    effects: crewEffectsSummary(roster, cfg),
  };
}

// ---- validation of loaded data ----

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isStr(v: unknown): v is string {
  return typeof v === 'string';
}

/** A crew member from loaded data, or null when malformed. */
export function parseCrewMember(v: unknown): CrewMember | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const { id, rank, role, name, nickname, bio, skill, loyalty, stationCode, stationContinent, recruitCostUsd: cost, hiredAtMs } = r;
  if (!isStr(id) || id.length === 0 || !isStr(name) || !isStr(nickname) || !isStr(bio)) return null;
  if (!isNum(rank) || !(CREW_RANK_VALUES as readonly number[]).includes(rank)) return null;
  if (!isStr(role) || !(CREW_ROLE_VALUES as readonly string[]).includes(role)) return null;
  if (!isNum(skill) || skill < 0 || skill > 100 || !isNum(loyalty) || loyalty < 0 || loyalty > 100) return null;
  if (!isStr(stationCode) || stationCode.length === 0) return null;
  if (stationContinent !== null && !isStr(stationContinent)) return null;
  if (!isNum(cost) || cost < 0 || !isNum(hiredAtMs)) return null;
  return {
    id,
    rank: rank as CrewRank,
    role: role as CrewRole,
    name,
    nickname,
    bio,
    skill,
    loyalty,
    stationCode,
    stationContinent,
    recruitCostUsd: cost,
    hiredAtMs,
  };
}
