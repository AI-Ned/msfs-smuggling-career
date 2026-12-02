/**
 * Crew (deep dive §8 "Crew (your organisation)"; BUILD_PLAN §6 M6 items 1–2):
 * recruit candidates into rank slots, fire members, and the role bonuses and
 * wages they bring to the jobs you fly. The rules are pure engine functions
 * (@smuggler/engine crew/); main hosts them and the renderer shows them.
 * Money in whole USD, shares as fractions (0.05 = 5%), times Unix epoch ms (UTC).
 * Dispatch runs, remote trading and loyalty events are later M6 items.
 */

/** Crew ranks, lowest first (content CREW_RANKS names them). */
export type CrewRank = 1 | 2 | 3;

export const CREW_RANK_VALUES: readonly CrewRank[] = [1, 2, 3];

/** Role ids (content crew.ts CrewRoleId; the engine test checks the two lists match). */
export type CrewRole = 'broker' | 'sentry' | 'muscle' | 'foreman' | 'haggler' | 'overseer' | 'launderer';

export const CREW_ROLE_VALUES: readonly CrewRole[] = ['broker', 'sentry', 'muscle', 'foreman', 'haggler', 'overseer', 'launderer'];

/** A candidate for an open slot, drawn with the seeded RNG (deep dive §8 "Hiring"). */
export interface CrewCandidate {
  /** '<rank>.<draw counter>.<index>': stable for the draw, so main can check a hire names a candidate on offer. */
  id: string;
  rank: CrewRank;
  role: CrewRole;
  name: string;
  nickname: string;
  bio: string;
  /** 0–100. */
  skill: number;
  /** Whole percent, 0–100. */
  loyalty: number;
  /** The recruit cost at the career level when drawn, whole USD. */
  costUsd: number;
}

/** A member of the crew. */
export interface CrewMember {
  /** 'crew-<base-36 hired ms>-<candidate id>'. */
  id: string;
  rank: CrewRank;
  role: CrewRole;
  name: string;
  nickname: string;
  bio: string;
  skill: number;
  loyalty: number;
  /** The airport the member is stationed at: where they last landed (recruits start at your base). */
  stationCode: string;
  /** airports.db continent code of the station ('EU', 'NA', ...), or null when unknown. */
  stationContinent: string | null;
  /** What the hire cost, whole USD (ledger crewRecruit). */
  recruitCostUsd: number;
  hiredAtMs: number;
}

/** A member's role bonus at their skill (the UI words it with content CREW_TEXT.bonus). */
export interface CrewBonusView {
  role: CrewRole;
  /** The main figure: a share (payout, chance, production, rent discount, boost, payout) or turf points (sentry). */
  value: number;
  /** The second figure where the role has one: haggler sell share, launderer crash reduction share. */
  secondValue: number | null;
  /** Where it applies: a continent code, an airport code, or null (global). */
  where: string | null;
}

export interface CrewMemberView extends CrewMember {
  bonus: CrewBonusView;
  wageShare: number;
  /** The tree's loyalty dot colour (balance.crew.loyaltyDots). */
  loyaltyDot: CrewLoyaltyDot;
}

/** Loyalty dot colours (deep dive §8: green, amber or red). */
export type CrewLoyaltyDot = 'green' | 'amber' | 'red';

export interface CrewCandidateView extends CrewCandidate {
  bonus: CrewBonusView;
  wageShare: number;
  maxClass: number;
  /** Cash covers the recruit cost. */
  affordable: boolean;
}

/** Why a rank can't take a hire now (null when it can). */
export type CrewRankClosed = 'locked' | 'lowerRankNotFull' | 'full';

/** One row of the crew tree. */
export interface CrewRankView {
  rank: CrewRank;
  /** The ladder level the rank opens at. */
  unlockLevel: number;
  unlocked: boolean;
  /** Slots at the career level (0 while locked). */
  slots: number;
  members: CrewMemberView[];
  /** The level the rank's next slot arrives at; null when none comes later. */
  nextSlotLevel: number | null;
  /** Null when a hire is possible now. */
  closed: CrewRankClosed | null;
  /** The current draw (empty while the rank is closed). */
  candidates: CrewCandidateView[];
  wageShare: number;
  maxClass: number;
}

/** The crew's wages on every job you fly (deep dive §8: % by rank, total capped). */
export interface CrewWageView {
  /** The share taken: min(uncapped, cap). */
  share: number;
  uncappedShare: number;
  capShare: number;
  capped: boolean;
}

/** The global effects of the whole crew now (the continent and airport bonuses depend on the flight). */
export interface CrewEffectsSummary {
  /** Payout bonus on every job (global roles). */
  payoutEverywhereShare: number;
  /** Cut of a crash's cargo penalty (capped). */
  crashReductionShare: number;
  /** Rental fee discount. */
  rentDiscountShare: number;
}

/** What `crew:get` returns and `crew:updated` pushes. */
export interface CrewState {
  /** The Crew tab is open at this level (unlock ladder `tab.crew`). */
  unlocked: boolean;
  unlockLevel: number;
  level: number;
  cashUsd: number;
  /** Where recruits start (the faction's home); null without a career. */
  baseCode: string | null;
  ranks: CrewRankView[];
  wage: CrewWageView;
  effects: CrewEffectsSummary;
}

/**
 * Why a crew command refused:
 * - `locked`: the Crew tab isn't open at this level;
 * - `rankLocked`: the rank isn't open at this level;
 * - `lowerRankNotFull`: a rank's slots open only once every slot of the rank below is filled;
 * - `rankFull`: every slot of the rank is filled;
 * - `candidateNotFound`: the id isn't in the current draw;
 * - `cannotAfford`: cash doesn't cover the recruit cost (crash debt can't fund one);
 * - `notFound`: no such member on the roster;
 * - `noCareer`: no career yet;
 * - `error`: the write failed.
 */
export type CrewFailure =
  | 'locked'
  | 'rankLocked'
  | 'lowerRankNotFull'
  | 'rankFull'
  | 'candidateNotFound'
  | 'cannotAfford'
  | 'notFound'
  | 'noCareer'
  /** The member is flying a crew run (M6 item 3): recall it or wait for it to land first. */
  | 'memberOnRun'
  | 'error';

export type CrewResult = { ok: true; state: CrewState } | { ok: false; reason: CrewFailure; state: CrewState };

/** One member's payout bonus on a completed job (Debrief.crew). */
export interface DebriefCrewBonusRow {
  memberId: string;
  name: string;
  role: CrewRole;
  /** The member's share of the job's cash (after any boost). */
  share: number;
  /** What it added, whole USD; the rows add up to DebriefCrew.bonusUsd. */
  cashUsd: number;
}

/**
 * The crew on a completed job (deep dive §3 pay chain: crew bonuses before the
 * reward cards; the wage cut last, after Challenging's spotted cut). Absent
 * when the career has no crew.
 */
export interface DebriefCrew {
  bonusRows: DebriefCrewBonusRow[];
  bonusUsd: number;
  /** Members on the roster paid a wage. */
  members: number;
  wageShare: number;
  wageUncappedShare: number;
  /** The wage cut, whole USD (≥ 0); a crewWages ledger row records it. */
  wageUsd: number;
}

/** The crew's cut of a crash's cargo penalty (CrashReport.crewReduction). */
export interface CrashCrewReduction {
  share: number;
  /** What the cut saved, whole USD. */
  savedUsd: number;
}
