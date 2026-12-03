/**
 * Active run and debrief data (deep dive §3 "Accepting", "Flying it", §18.6
 * debrief rows). The engine produces these; the desktop main process hosts
 * them and sends them to the renderer over IPC. Money in whole USD, distances
 * in nm, durations in seconds; bonuses are fractions of base XP (0.25 = +25%).
 */
import type { OwnedWearReport, RentalDamageReport, RentOffer, RunAircraft } from './aircraft.js';
import type { BoardJob, JobContested, JobHit } from './board.js';
import type { CrashTradeLoss, DebriefTrade } from './cargo.js';
import type { CareerMode } from './career.js';
import type { CrashCrewReduction, DebriefCrew } from './crew.js';
import type { DebriefDivertRow, DivertCallView, DivertFailure, DivertState } from './divert.js';
import type { RunFailure } from './failures.js';
import type { DebriefTemplate, TemplateCallView, TemplateChecklistView, TemplateRunState, TemplateStepStatus } from './template.js';
import type { LatLon } from './geo.js';
import type { MissionDetails } from './mission.js';
import type { ModifierFailReason, ModifierId, ModifierStatusView, ModifierWatch } from './modifiers.js';
import type { DebriefHeatCallRow, DebriefRadarRow, RadarResult, RadarStatusView, RadarWatch } from './radar.js';
import type { TutorialView } from './tutorial.js';
import type { DebriefTerritoryRow } from './territory.js';

/** Banner step: Accepted → Airborne → Landed → Complete. */
export type RunStatus = 'accepted' | 'airborne' | 'landed' | 'complete';

export interface ActiveRun {
  job: BoardJob;
  acceptedAtMs: number;
  /** Accepted while the aircraft was not at the job's origin ("accept anyway"). */
  forced: boolean;
  status: RunStatus;
  /**
   * A crash was logged during the run more than the penalty radius from the
   * destination (deep dive §4 Normal mode: the job stays on, no penalty). A
   * crash within the radius ends the run instead (see CrashReport).
   */
  crashed: boolean;
  /** Stops short of the destination so far (fuel stops; the job stays active). */
  stopsEnRoute: number;
  /** Liftoff of the run's first confirmed takeoff (the logbook's takeoff time); null until then. */
  firstTakeoffAtMs: number | null;
  /**
   * The aircraft flying the run (M2): owned (moves to the destination on
   * completion) or rented. Absent on the tutorial flight and on runs saved
   * before the aircraft system.
   */
  aircraft?: RunAircraft;
  /**
   * In-sim failures that triggered during the run (M2 condition-based
   * failures; at most one per run). Absent until one does.
   */
  failures?: RunFailure[];
  /**
   * The running check of the job's modifier (M3; engine noteModifierSample).
   * Present exactly when the job has a modifier; absent on runs saved before M3.
   */
  modifierWatch?: ModifierWatch;
  /**
   * The run's mid-flight divert call (M3 task 2a; engine run/divert.ts).
   * Absent when the roll missed, the job kind or level isn't eligible, or on
   * runs saved before it. On `accepted` the job's destination and distance
   * are already the diverted ones (the original is on the offer).
   */
  divert?: DivertState;
  /**
   * The scripted operation's runner (M3 task 2b; engine run/template.ts): a
   * job started from a mission template. Absent on every other run. Its steps
   * run alongside the arrival and crash rules; completion needs every step
   * before the final land.
   */
  template?: TemplateRunState;
  /**
   * A Pickup Run's load (M3 task 3a): present exactly when the job has a
   * pickup. `pending` until a clean stop at the pickup loads it; `lost` after
   * a crash there (the job stays on but can't pay).
   */
  pickup?: PickupRunState;
  /**
   * The career mode when the job was accepted (M3 task 4a; deep dive §1 step
   * 2 [C]): a switch in Settings applies from the next accepted job, so this
   * run keeps it. Absent on runs saved before it: they read as `normal`
   * (engine runModeOf).
   */
  modeAtAccept?: CareerMode;
  /**
   * Radar heat (M3 task 4c; deep dive §10 [C]): present exactly when the run
   * carries a ring (`job.radar`, Challenging runs only). [D] A malformed saved
   * block reads as `invalid`, so a damaged save never takes the cut.
   */
  radarWatch?: RadarWatch;
  /**
   * The heat call (M3 task 4d; deep dive §10 [C]; engine radar/heatCall.ts):
   * the divert call's state machine and shape, offered at most once per job.
   * Planned at accept on a watched Challenging run whose roll hit; absent on
   * every other run. On `accepted` the job's destination and distance are
   * already the alternate's (the original is on the offer). [D] A malformed
   * saved block reads as already offered (`noCandidate`).
   */
  heatCall?: DivertState;
  /**
   * The sandbox's Fly Any Class was on when the job was accepted (M8 item 2):
   * the class line of this run's Mission Details stays a recommendation even
   * if the option is switched off mid-run. Absent: it was off (and on runs
   * saved before it).
   */
  anyClassAtAccept?: true;
  /**
   * An off-field drop's final landing (2026-12-02; engine modifiers/offField.ts): where the latest touchdown
   * since the last takeoff or go-around happened, judged with the stop point. Absent on every other job, before
   * a touchdown, and on runs saved before it ([D] a malformed saved value reads as absent: the stop alone).
   */
  offFieldTouchdown?: LatLon;
}

/** Where a Pickup Run's load is (ActiveRun.pickup). */
export type PickupStatus = 'pending' | 'loaded' | 'lost';

export const PICKUP_STATUSES: readonly PickupStatus[] = ['pending', 'loaded', 'lost'];

/**
 * The two checklist steps of a Pickup Run (banner, Mission Details, EFB) by
 * the load's status: load at the pickup, then deliver.
 */
export function pickupStepStatuses(status: PickupStatus): { load: TemplateStepStatus; deliver: TemplateStepStatus } {
  switch (status) {
    case 'pending':
      return { load: 'current', deliver: 'pending' };
    case 'loaded':
      return { load: 'done', deliver: 'current' };
    case 'lost':
      return { load: 'failed', deliver: 'pending' };
  }
}

export interface PickupRunState {
  status: PickupStatus;
  /** When it was loaded or lost (event time); null while pending. */
  atMs: number | null;
}

/**
 * The debrief's Pickup Run block (M3 task 3a). Loaded: the payout and XP
 * already include `multiplier` (priced on the board). Not loaded (`missing`
 * set): nothing was delivered, so no rows, no payout and no XP.
 */
export interface DebriefPickup {
  pickupCode: string;
  loaded: boolean;
  /** Why nothing was delivered; null when loaded. */
  missing: 'notLoaded' | 'lostInCrash' | null;
  multiplier: number;
}

/** Touchdown |VS| bands (deep dive §3 "Landing grading"); `notGraded` when no touchdown was captured. */
export type LandingGrade = 'butter' | 'smooth' | 'firm' | 'hard' | 'notGraded';
/** Sim-time airborne against the benchmark; `notTimed` when the flight wasn't fully tracked. */
export type TimeGrade = 'efficient' | 'normal' | 'slow' | 'notTimed';
/**
 * Fuel used on the graded (last) leg against its expected burn (approved
 * 2026-12-01): `efficient` at or under it, `normal` up to the wasteful edge,
 * `wasteful` above it; `notGraded` when a reading is missing, nothing was
 * burned, the ratio is implausible or there is no baseline.
 */
export type FuelGrade = 'efficient' | 'normal' | 'wasteful' | 'notGraded';
/**
 * Grades of the replaced M1 "fuel left / takeoff fuel" band. Logbook rows
 * written before 2026-12-01 still carry them; they are read and shown, never produced.
 */
export type LegacyFuelGrade = 'good' | 'outside';

/**
 * Debrief rows, in the §18.6 [C] order: base → landing → fuel → time, then
 * the job's modifier (M3) when it has one.
 * `forgivenBonus` (M2 5b, the Blind Eye reward card): the negative bonus the
 * card waived; `bonus` is then 0 (neutral). Absent when nothing was forgiven.
 * The modifier row is never negative, so Blind Eye never touches it.
 */
export type DebriefRow =
  | { kind: 'base'; xp: number }
  | { kind: 'landing'; grade: LandingGrade; vsFpm: number | null; bonus: number; xp: number; forgivenBonus?: number }
  | {
      kind: 'fuel';
      grade: FuelGrade;
      /** Fuel at takeoff − fuel at landing of the graded leg, kg; null when not measurable. */
      burnKg: number | null;
      /** The leg's expected burn (engine run/fuel.ts expectedBurnKg), kg; null without a baseline. */
      expectedKg: number | null;
      /** burnKg / expectedKg; null when either is null. */
      ratio: number | null;
      bonus: number;
      xp: number;
      forgivenBonus?: number;
    }
  | { kind: 'time'; grade: TimeGrade; airborneSec: number | null; benchmarkSec: number | null; bonus: number; xp: number; forgivenBonus?: number }
  | {
      kind: 'modifier';
      modifierId: ModifierId;
      passed: boolean;
      /** Why it missed; null when it passed. */
      reason: ModifierFailReason | null;
      /** The bonus the job offered (fraction of base XP). */
      xpBonus: number;
      /** Share of airborne time in rough weather for the rough rules (0–1); null otherwise. */
      roughShare: number | null;
      /** An off-field drop that missed as `onAirport`: the airport it stopped on. Optional. */
      landedOn?: string;
      /** The bonus applied: xpBonus when passed, else 0. */
      bonus: number;
      xp: number;
    };

/**
 * The debrief's class pace row (M8 item 4b; deep dive §18.6 [C] "aircraft-class
 * XP rate", from L22): the flown aircraft's class and its rate; `xp` is what
 * the rate added (negative only for a locked class flown in the sandbox).
 */
export interface DebriefClassRateRow {
  aircraftClass: 1 | 2 | 3 | 4 | 5 | 6;
  rate: number;
  xp: number;
}

/** A graded row a reward card forgave (DebriefCardRow forgiveGrades). */
export interface ForgivenGrade {
  kind: 'landing' | 'fuel' | 'time';
  grade: LandingGrade | FuelGrade | TimeGrade;
}

/**
 * What one reward card did on a completed run (M2 5b; deep dive §11 [C] "the
 * debrief lists what each card did"). `heldId` is the held card; `cardId`
 * names it (content). Cash and XP are the deltas the card added.
 */
export type DebriefCardRow =
  | { effect: 'payoutMultiplier'; heldId: string; cardId: string; multiplier: number; cashUsd: number }
  | { effect: 'cashBonus'; heldId: string; cardId: string; share: number; cashUsd: number }
  | { effect: 'forgiveGrades'; heldId: string; cardId: string; forgiven: ForgivenGrade[]; xp: number }
  | { effect: 'xpMultiplier'; heldId: string; cardId: string; multiplier: number; xp: number };

/** Levels gained by a run (deep dive §18.4: the handler names you on level-up, with the new unlocks). */
export interface DebriefLevelUp {
  fromLevel: number;
  toLevel: number;
  /** Title of `toLevel`. */
  title: string;
  /** Unlock-ladder ids opened by every level gained, in ladder order (labels in @smuggler/content). */
  unlockIds: string[];
}

export interface Debrief {
  jobId: string;
  originCode: string;
  destinationCode: string;
  completedAtMs: number;
  /** The job's base XP (as shown on the board). */
  baseXp: number;
  /** base, landing, fuel, time (then the modifier, M3). With the card rows' XP, the XP deltas add up to totalXp. */
  rows: DebriefRow[];
  /** round(baseXp × (1 + landing + fuel + time + modifier)), then × the class pace rate (M8 item 4b, from L22), then × (1 + the territory XP bonus, M5), then × a reward card's XP multiplier. */
  totalXp: number;
  /** The job's payout after a divert (M3), the territory bonus (M5) and reward cards (grade bonuses never change cash). */
  cashUsd: number;
  /**
   * What reward cards did (M2 5b), in pay-chain order: cash cards, then the
   * grade forgiveness, then the XP multiplier. Absent when no card acted.
   */
  cardRows?: DebriefCardRow[];
  /** Part of the payout that paid off crash debt first (deep dive §4 payout waterfall). */
  debtRepaidUsd: number;
  /** Part of the payout that went to the open loan after crash debt (deep dive §4/§11: 25% of the remainder, capped at what is owed); 0 without a loan. */
  loanRepaidUsd: number;
  /** Part of the payout that reached cash: cashUsd − debtRepaidUsd − loanRepaidUsd. */
  toCashUsd: number;
  /** Set when the run's XP raised the career level (one block for every level gained). */
  levelUp: DebriefLevelUp | null;
  /** Wear the owned aircraft took on this run (every flight of it); null for a rental, the tutorial or a run without an aircraft. */
  aircraftWear: OwnedWearReport | null;
  /** The debrief's "Mechanical failure" row: failures that triggered during the run. Absent when none did. */
  mechanicalFailures?: RunFailure[];
  /**
   * The class pace (M8 item 4b; deep dive §3/§18.6 [C], from L22): the graded
   * XP × the flown class's rate, after the grades and before the territory
   * bonus; already in totalXp. Absent below the unlock, at ×1, and on every
   * debrief saved before it.
   */
  classRate?: DebriefClassRateRow;
  /**
   * The divert row (M3; cash side): the run took a divert call, so the payout
   * was × the multiplier before reward cards (deep dive §3 pay chain). XP is
   * unchanged. Absent when the run wasn't diverted.
   */
  divert?: DebriefDivertRow;
  /**
   * A scripted operation (M3 task 2b): its name and outcome. When it failed
   * (`completed` false: a failed step, or steps missing at the destination)
   * the debrief has no rows, no payout and no XP, and names the reason.
   * Absent on every other run.
   */
  template?: DebriefTemplate;
  /** A Pickup Run (M3 task 3a); absent on every other run. */
  pickup?: DebriefPickup;
  /**
   * A watched run (M3 task 4c; Challenging only): Spotted (×spottedMultiplier
   * on cash and XP, already in cashUsd and totalXp) or Clean run, or not
   * tracked. Absent on every other run.
   */
  radar?: DebriefRadarRow;
  /**
   * The territory bonus (M5; deep dive §7 table, §3 pay chain: after the
   * divert, before the crew bonus and the reward cards), already in cashUsd
   * and totalXp. Absent when no bonus applied (no airport controlled).
   */
  territory?: DebriefTerritoryRow;
  /**
   * The crew (M6): role bonuses (before the reward cards) and the wage cut
   * (last), both already in cashUsd. Absent when the career has no crew.
   */
  crew?: DebriefCrew;
  /** The run took the heat call (M3 task 4d): same pay and XP. Absent otherwise. */
  heatCall?: DebriefHeatCallRow;
  /**
   * A trade run (M4 item 3): what the buyer took on landing. cashUsd is then
   * the sale's revenue (no reward cards, no loan share [D]). Absent otherwise.
   */
  trade?: DebriefTrade;
  /**
   * A contested job (M5 item 3c; §3 pay chain "contested ×1.25–1.5", after
   * the pickup and before the divert): the multiplier the job's payout and
   * base XP already included at accept, so it is in cashUsd and totalXp.
   * Absent on every other run.
   */
  contested?: JobContested;
  /**
   * A hit (M5 item 4): the contract delivered. Its effect on the rival is
   * written with this run's commit. Absent on every other run.
   */
  hit?: JobHit;
  /**
   * A hit whose target was already gone when it landed (M5 item 4: that rank
   * was taken out by another contract first). The payout stands; nothing is
   * applied to the rival. Set by the app, not the engine; absent otherwise.
   */
  hitNoEffect?: true;
}

/** What the tracker said caused a crash (deep dive §4: the app's own detection). */
export type CrashCause = 'hardLanding' | 'midAir';

/**
 * A crash during an active run (deep dive §4 [C]). Normal mode: within the
 * penalty radius of the destination the job fails and the cargo penalty is
 * charged (cash first, the rest becomes crash debt); farther away the job
 * stays on and nothing is charged. Challenging mode (M3 task 4a): a crash
 * anywhere fails the job with full penalties.
 */
export interface CrashReport {
  jobId: string;
  originCode: string;
  destinationCode: string;
  cause: CrashCause;
  crashedAtMs: number;
  /** Great-circle distance from the crash position to the job's destination. */
  distanceToDestinationNm: number;
  /**
   * The job's Normal-mode penalty radius when it isn't the usual one (an off-field drop's ring, 2026-12-02;
   * engine crashPenaltyRadiusNmOf). Absent: balance.crash.normalPenaltyRadiusNm.
   */
  penaltyRadiusNm?: number;
  /** True: the job failed (Challenging: anywhere; Normal: within the penalty radius). False: the job is still on. */
  jobFailed: boolean;
  /** The run's mode at accept (M3 task 4a). Absent on reports from before it: Normal. */
  mode?: CareerMode;
  /**
   * A Pickup Run crashed with its load not aboard (pending or lost; M3 task
   * 4a, deep dive §4 [C]): no cargo penalty (penaltyUsd 0), while a rental's
   * damage fee or an owned aircraft's crash wear still applies. Absent otherwise.
   */
  emptyLoad?: boolean;
  /**
   * A hit crashed (M5 item 4, [D]): it carries no cargo, so no cargo penalty
   * (penaltyUsd 0), while a rental's damage fee or an owned aircraft's crash
   * wear still applies; the target stays next on the ladder. Absent otherwise.
   */
  hitContract?: boolean;
  tier: number;
  /** The job's payout the penalty is based on. */
  payoutUsd: number;
  /** The tier's crash multiplier (deep dive §3 tier table). */
  crashMultiplier: number;
  /** payout × crash multiplier (× (1 + territoryPayBonus), M5), rounded to whole USD; 0 when the job is still on. */
  penaltyUsd: number;
  /**
   * The territory pay bonus that scaled the cargo penalty up (M5; deep dive §4
   * "× (1 + territory payout bonus)", §7 "the pay bonus also scales crash
   * penalties up"). Absent when none applied.
   */
  territoryPayBonus?: number;
  /** Part of the penalty taken from cash. */
  fromCashUsd: number;
  /** Part of the penalty added to crash debt (cash couldn't cover it). */
  debtAddedUsd: number;
  /** A failed job in a rental: the damage fee (deep dive §4: 25% of price); null otherwise. */
  rentalDamage: RentalDamageReport | null;
  /** A failed job in an owned aircraft: the crash hit plus the run's flights; null otherwise. */
  aircraftWear: OwnedWearReport | null;
  /**
   * Reward cards that zeroed a charge (M2 5b): Guardian Angel the cargo
   * penalty (penaltyUsd is then 0), Fixer's Favour the rental damage fee
   * (rentalDamage.feeUsd is then 0). `waivedUsd`: what it would have cost.
   * Absent when no card acted.
   */
  cardWaivers?: CrashCardWaiver[];
  /** A trade run that failed (M4 item 3): the trade cargo lost and its clean-up bill. Absent otherwise. */
  tradeLoss?: CrashTradeLoss;
  /** The crew's cut of the cargo penalty (M6; penaltyUsd is after it). Absent when it cut nothing. */
  crewReduction?: CrashCrewReduction;
}

/** A charge a reward card zeroed on a crash (CrashReport.cardWaivers). */
export interface CrashCardWaiver {
  effect: 'noCrashCargoPenalty' | 'noRentalDamageFee';
  heldId: string;
  cardId: string;
  waivedUsd: number;
}

/** Career totals and level progress for the UI (saved in player.db; cash and debt rebuilt from the ledger). */
export interface CareerProgress {
  cashUsd: number;
  /** Crash debt still owed; future payouts pay it off first (deep dive §4). */
  crashDebtUsd: number;
  totalXp: number;
  level: number;
  title: string;
  arcLabel: string;
  /** XP earned since reaching `level`. */
  xpIntoLevel: number;
  /** XP needed for the next level; null at the max level. */
  xpToNext: number | null;
}

/** What `run:get` / `run:abandon` return and `run:updated` pushes. */
export interface RunState {
  active: ActiveRun | null;
  /** The active run's step, or `complete` while the last debrief is the latest news; null otherwise. */
  status: RunStatus | null;
  /** Live great-circle distance from the aircraft to the active job's destination; null when unknown. */
  liveDistanceNm: number | null;
  /** The most recent completed run's debrief. */
  lastDebrief: Debrief | null;
  /** The most recent crash during a run (failed job or job still on), or null. */
  lastCrash: CrashReport | null;
  /** Cash, XP and level of the career. */
  career: CareerProgress;
  /** The scripted first flight; null without a career (before onboarding, or player.db unavailable). */
  tutorial: TutorialView | null;
  /** Mission Details of the active run (M2, approved 2026-12-01); null without an active run. */
  mission: MissionDetails | null;
  /** The active run's modifier, live (M3; the banner chip); null without an active run carrying one. */
  modifierStatus: ModifierStatusView | null;
  /**
   * A modifier whose explainer the player has not seen yet, set when a job
   * carrying it is accepted (M3: once per modifier per profile). The app shows
   * the explainer, then the Mission Details; marking it seen clears it. Null otherwise.
   */
  modifierExplainer: ModifierId | null;
  /**
   * The INCOMING CALL (M3 divert calls, and the heat call of task 4d with
   * `kind: 'heatCall'`) while it rings or its offer is open; null otherwise.
   * At most one of them is open at a time.
   */
  divertCall: DivertCallView | null;
  /** A scripted operation's INCOMING CALL (M3 task 2b) while it rings or waits for an answer; null otherwise. */
  templateCall: TemplateCallView | null;
  /** The scripted operation's step checklist, live (M3 task 2b; the banner); null without one. */
  templateChecklist: TemplateChecklistView | null;
  /** The watched run's radar pill, live (M3 task 4c; the banner); null without a ring. */
  radarStatus: RadarStatusView | null;
}

/**
 * Why `run:accept` refused (deep dive §3 "Accepting": checks in order):
 * - `runActive`: one active run at a time;
 * - `wrongLocation`: the aircraft isn't at the job's origin (overridable with force);
 * - `jobNotFound`: the job is no longer on the board;
 * - `tutorialPending`: the board is locked until the first flight is done (M2);
 * - `aircraftNotConnected`: no aircraft title from the sim;
 * - `aircraftUnrecognised`: the sim's aircraft isn't recognised (ASSIGN it), or its catalogue id is unknown;
 * - `classLocked`: the aircraft's class isn't unlocked at the career level;
 * - `classTooLow`: the aircraft's class is below the job's required class;
 * - `overweight`: the job's cargo is heavier than the aircraft carries;
 * - `rentNotConfirmed`: a rental is needed; accept again with `confirmRent` (the offer comes with the refusal);
 * - `cannotAffordRent`: a rental is needed and cash doesn't cover the fee;
 * - `aircraftGrounded`: the owned aircraft at the origin is GROUNDED (a part at 0; repair it first);
 * - `holdHasTradeCargo`: the owned aircraft's hold carries trade cargo (check 6; M4: sell or unload it first);
 * - `mpLoadActive`: a multiplayer crews load is active (M9 3b [D]: one run at a time across modes).
 */
export type RunAcceptFailure =
  | 'runActive'
  | 'wrongLocation'
  | 'jobNotFound'
  | 'tutorialPending'
  | 'aircraftNotConnected'
  | 'aircraftUnrecognised'
  | 'classLocked'
  | 'classTooLow'
  | 'overweight'
  | 'rentNotConfirmed'
  | 'cannotAffordRent'
  | 'aircraftGrounded'
  | 'holdHasTradeCargo'
  | 'mpLoadActive';

export type RunAcceptResult =
  | { ok: true; state: RunState }
  | {
      ok: false;
      reason: RunAcceptFailure;
      /** For `wrongLocation`: distance from the aircraft to the origin, or null when the position is unknown. */
      distanceNm: number | null;
      /** For `rentNotConfirmed` and `cannotAffordRent`: the rental on offer. */
      rent: RentOffer | null;
      state: RunState;
    };

export interface RunAcceptOptions {
  /** Accept even though the aircraft isn't at the origin ("accept anyway"). */
  force?: boolean;
  /** The player confirmed the rental fee (deep dive §2 "Rent vs own"). */
  confirmRent?: boolean;
}

/**
 * How a run ended, for the logbook. `opFailed` (M3 task 2b): a scripted
 * operation that stopped at its destination failed or with steps missing
 * (no payout, no XP). `pickupMissing` (M3 task 3a): a Pickup Run stopped at
 * its destination without the load (no payout, no XP).
 */
export type LogbookOutcome = 'completed' | 'crashFailed' | 'abandoned' | 'opFailed' | 'pickupMissing';

/** A modifier's outcome in the logbook: judged on a completed run; `notFlown` when the run crashed or was abandoned. */
export type LogbookModifierResult = 'passed' | 'failed' | 'notFlown';

/**
 * One finished run (BUILD_PLAN §3 "logbook"): one append-only row per
 * completed, crash-failed or abandoned run. Times are Unix epoch ms (UTC);
 * money in whole USD (stored as cents); distance in nm.
 */
export interface LogbookEntry {
  jobId: string;
  outcome: LogbookOutcome;
  originCode: string;
  destinationCode: string;
  tier: number;
  distanceNm: number;
  acceptedAtMs: number;
  /** The run's first confirmed takeoff; null if it never took off. */
  takeoffAtMs: number | null;
  /** The last flight's landing (first on-ground edge); null when there was none. */
  landingAtMs: number | null;
  /** The last flight's stop; null when there was none. */
  stopAtMs: number | null;
  /** When the run ended: completion, crash or abandon. */
  endedAtMs: number;
  /** Completed runs only; null otherwise. */
  landingGrade: LandingGrade | null;
  timeGrade: TimeGrade | null;
  /** Older rows may carry a LegacyFuelGrade. */
  fuelGrade: FuelGrade | LegacyFuelGrade | null;
  /** Touchdown VS of the graded landing (fpm, positive = descending); null when not graded. */
  vsFpm: number | null;
  /** XP earned (0 unless completed). */
  xp: number;
  /** Payout earned (0 unless completed), before the debt waterfall. */
  payoutUsd: number;
  /** Part of the payout that paid off crash debt. */
  debtRepaidUsd: number;
  /** Crash-failed runs only; null otherwise. */
  crashCause: CrashCause | null;
  /** Crash penalty charged (0 unless crash-failed). */
  crashPenaltyUsd: number;
  /**
   * The job's modifier (M3; migration 13). Absent or null without one; rows
   * written before M3 read as null. Kept as a string: an id a later version
   * dropped still shows.
   */
  modifierId?: string | null;
  /** Its outcome; null without a modifier. */
  modifierResult?: LogbookModifierResult | null;
  /** Why it failed; null unless failed. */
  modifierReason?: ModifierFailReason | null;
  /**
   * The run took a divert call (M3; migration 15): `destinationCode` is then
   * the new destination and `distanceNm` the route through the divert point.
   * Absent or false otherwise; rows written before read as false.
   */
  diverted?: boolean;
  /** The job's destination before the divert; null unless diverted. */
  originalDestinationCode?: string | null;
  /**
   * A scripted operation (M3 task 2b; migration 16): its template id and the
   * name the run is logged under. Absent or null on every other run.
   */
  templateId?: string | null;
  templateName?: string | null;
  /** A Pickup Run (M3 task 3a; migration 18): the pickup's code. Absent or null on every other run. */
  pickupCode?: string | null;
  /** The run's mode at accept (M3 task 4a; migration 19). Absent or null on rows written before: Normal. */
  mode?: CareerMode | null;
  /** A watched run (M3 task 4c; migration 20): the radar site's code. Absent or null on every other run. */
  radarSite?: string | null;
  /** Its result; null on every other run. */
  radarResult?: RadarResult | null;
  /**
   * The run took the heat call (M3 task 4d; migration 21): the destination
   * under the ring before it (`destinationCode` is then the alternate field).
   * Absent or null on every other run.
   */
  heatCallFrom?: string | null;
  /**
   * Cargo carried, kg (M4 item 3; migration 26): the job's cargo, or a trade
   * run's hold at accept. Absent or null on rows written before.
   */
  cargoKg?: number | null;
  /**
   * A hit (M5 item 4; migration 31): the contract as accepted (rival, rank
   * and target, as named then). Absent or null on every other run and on rows
   * written before.
   */
  hit?: LogbookHit | null;
  /**
   * The hit landed after its target was already gone (Debrief.hitNoEffect):
   * paid, nothing applied to the rival. Absent or false otherwise.
   */
  hitNoEffect?: boolean;
}

/** A hit as the logbook keeps it (M5 item 4): enough to name the contract. */
export type LogbookHit = Pick<JobHit, 'rivalName' | 'rank' | 'targetName'>;

/** A logbook entry as read back from player.db. */
export interface LogbookRow extends LogbookEntry {
  /** player.db row id (insertion order). */
  id: number;
}

/** What `divert:answer` / `divert:accept` / `divert:decline` return (M3 divert calls). */
export type DivertResult = { ok: true; state: RunState } | { ok: false; reason: DivertFailure; state: RunState };
