/**
 * Rivals (M5 item 3a; deep dive §7 "Rivals" and "Attitude" [C], §15 the
 * 1-minute tick): AI factions that expand around their home airports, also
 * while the app is closed (catch-up, capped), and whose attitude to you rises
 * when you fly into their turf and cools when you work elsewhere. The engine's
 * rivals/ modules run them; the desktop app stores RivalWorld in player.db
 * (`rival_state`, `rival_clock`) and their influence in `influence`, and sends
 * RivalsState over `rivals:get` / `rivals:updated` (the Rivals tab).
 *
 * Turf wars (M5 item 3b; deep dive §7 "Turf wars" [C]): a rival attacks one of
 * your airports and it is contested until you win it back (a lead of 30) or
 * the 7-day deadline passes. Active wars, hardened fields and each rival's
 * last attack are part of the world (player.db `turf_war` and
 * `rival_state.last_attack_ms`, migration 27).
 */

import type { HitRank, JobHitEffect } from './board.js';

/** Deep dive §7 [C]: Neutral → Wary → Hostile → At War. */
export const RIVAL_ATTITUDE_LEVELS = ['neutral', 'wary', 'hostile', 'atWar'] as const;
export type RivalAttitudeLevel = (typeof RIVAL_ATTITUDE_LEVELS)[number];

/**
 * What a rival is: one of the AI organisations (content rivals.ts), another
 * playable faction, or the career's own patron after the break-away (deep
 * dive §1 "the patron becomes a rival at L12", §7 "the other playable
 * factions also appear as rivals").
 */
export type RivalKind = 'org' | 'faction' | 'patron';

/** One rival as a career knows it (stored per career). */
export interface RivalRecord {
  rivalId: string;
  /** Attitude score, 0–max (balance.rivals.attitude); the level comes from the thresholds. */
  attitude: number;
  /** When the career first faced it (its homes were seeded then), Unix epoch ms. */
  activeSinceMs: number;
  /** Its last attack on you (started or repelled; the 48 h cooldown runs from it), Unix epoch ms; null before the first. */
  lastAttackMs: number | null;
}

/** A career's rival world: the rivals it faces and the tick clock. */
export interface RivalWorld {
  careerId: string;
  /** The last 1-minute tick processed, as floor(ms / tick length); null before the first one. */
  lastTickMinute: number | null;
  /** Every rival the career has faced, by id. */
  rivals: RivalRecord[];
  /** The turf wars in progress, oldest first (M5 item 3b). */
  wars: TurfWar[];
  /** Airports a won war hardened (no attack there until `untilMs`). The tick drops expired ones. */
  hardened: HardenedAirport[];
}

/** One rival on the Rivals tab. */
export interface RivalView {
  id: string;
  kind: RivalKind;
  name: string;
  /** CSS hex colour. */
  colour: string;
  /** Home airport codes (their home turf: their influence never decays there). */
  homeCodes: string[];
  attitude: RivalAttitudeLevel;
  /** The attitude score, whole points rounded down. */
  attitudeScore: number;
  /** Airports the rival controls now, highest influence first. */
  heldCodes: string[];
  /** The airport of its turf war with you (M5 item 3b), or null. */
  warCode: string | null;
}

export interface RivalsState {
  /** False without a career. */
  hasCareer: boolean;
  /** The career level from which rivals act (the Rivals tab). */
  firstLevel: number;
  /** The rivals the career faces now, most hostile first, then by name. */
  rivals: RivalView[];
  /** The next level that brings more rivals, or null when none is left. */
  nextWaveLevel: number | null;
  /** The Hits section (M5 item 4); the RivalService always sends it, absent only in older fixtures. */
  hits?: HitsView;
}

/**
 * A turf war (deep dive §7 [C]; the spec's data model `TurfWar { icao,
 * rivalId, startedAt, deadline }`): a rival attacked your airport `code`; it
 * is contested until you win (an influence lead over that rival there of
 * balance.rivals.attacks.winLead) or the deadline passes (lost). Unix epoch ms.
 */
export interface TurfWar {
  code: string;
  rivalId: string;
  startedAtMs: number;
  /** startedAtMs + the war's length (7 days [C]). */
  deadlineMs: number;
}

/** An airport a won war hardened: no rival attacks it before `untilMs` (72 h [C]). */
export interface HardenedAirport {
  code: string;
  untilMs: number;
}

/** How a war ended. */
export type TurfWarOutcome = 'won' | 'lost';

/** A war that ended, as it is stored (player.db `turf_war`). */
export interface ResolvedTurfWar extends TurfWar {
  outcome: TurfWarOutcome;
  resolvedAtMs: number;
  /** A win hardens the airport until then; null for a loss. */
  hardenedUntilMs: number | null;
}

/** A crew member's loyalty after a lost war (members stationed at the airport lose some). */
export interface CrewLoyaltyChange {
  memberId: string;
  loyalty: number;
}

/** What a won war pays (deep dive §7 "$500 × your level + XP" [C]). */
export interface TurfWarReward {
  war: TurfWar;
  atMs: number;
  /** Whole USD: balance winCashPerLevelUsd × the career level. */
  cashUsd: number;
  xp: number;
}

/** What happened in the rival ticks (the pager pages started, won and lost). */
export type TurfWarEvent =
  | { kind: 'started'; war: TurfWar }
  /** The crew's muscle (the Enforcer role) beat the attack off before it started; the rival's cooldown still runs. */
  | { kind: 'repelled'; code: string; rivalId: string; atMs: number }
  | { kind: 'won'; war: TurfWar; atMs: number; reward: TurfWarReward }
  /** `crewHit`: the ids of the members stationed there who lost loyalty. */
  | { kind: 'lost'; war: TurfWar; atMs: number; crewHit: string[] };

/** One turf war as the Territory view's Contested section and the Map (its dashed ring) read it. */
export interface TurfWarView {
  code: string;
  /** From airports.db; null when the code isn't there (no ring without a position). */
  name: string | null;
  latDeg: number | null;
  lonDeg: number | null;
  rivalId: string;
  rivalName: string;
  /** CSS hex colour of the rival. */
  rivalColour: string;
  startedAtMs: number;
  deadlineMs: number;
  /** Your side's influence lead over the rival there now (negative while it leads), whole points rounded down. */
  lead: number;
  /** The lead that wins it (balance.rivals.attacks.winLead). */
  winLead: number;
  /** Points of lead still needed (≥ 0, rounded up). */
  leadNeeded: number;
}

/**
 * One delivered hit (M5 item 4; player.db `rival_hit`): the rank it took out
 * of a rival's roster. A rank is hit once per career and rival; the next
 * target is the lowest rank not hit yet. Unix epoch ms.
 */
export interface RivalHitRecord {
  rivalId: string;
  rank: HitRank;
  targetName: string;
  jobId: string;
  atMs: number;
}

/** One rung of a rival's chain of command in the Hits section. */
export interface HitRungView {
  rank: HitRank;
  /** The person at this rank this career's contracts name (seeded per career). */
  targetName: string;
  /** done: taken out; next: the open contract; later: above it. */
  state: 'done' | 'next' | 'later';
}

/** One AI organisation in the Hits section: its ladder and the intel. */
export interface RivalHitLadderView {
  rivalId: string;
  rivalName: string;
  colour: string;
  rungs: HitRungView[];
  /** The next rank, or null when the boss is done (no more contracts on it, [D]). */
  nextRank: HitRank | null;
  /** What hitting the next rank does; null after the boss. */
  nextEffect: JobHitEffect | null;
  /** The rival's fields now (where its contracts go), highest influence first. */
  heldCodes: string[];
  attitude: RivalAttitudeLevel;
}

/** The Rivals tab's Hits section (M5 item 4). */
export interface HitsView {
  /** The level contracts open at (the unlock ladder's feature.rivalStrikes). */
  unlockLevel: number;
  unlocked: boolean;
  /** The AI organisations the career faces (contracts are on them only), by name. */
  rivals: RivalHitLadderView[];
}
