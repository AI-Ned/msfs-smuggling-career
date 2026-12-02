/**
 * The scripted first flight (deep dive §1 step 4, §18.3; BUILD_PLAN §6 M2
 * item 1). The engine hosts it as an active run whose job id is
 * TUTORIAL_JOB_ID, so the banner, debrief and save rules of a normal run
 * apply; this file carries what is tutorial-specific. Heights in ft AGL,
 * durations in sim seconds, money in whole USD.
 */
import type { BoardAirport } from './board.js';
import type { CrashCause, RunState } from './run.js';

/** The job id of the tutorial run (board job ids look like `KTMB-0-1-KMTH`, so they never collide). */
export const TUTORIAL_JOB_ID = 'tutorial';

/**
 * - `pending`: not flown yet (or the last attempt failed); the mission board is locked;
 * - `active`: an attempt is the active run; the board is locked;
 * - `completed`: flown; the board is open and the starter aircraft grant is pending;
 * - `skipped`: a save from before the tutorial existed (it gets the grant too).
 */
export type TutorialStatus = 'pending' | 'active' | 'completed' | 'skipped';

/** The tutorial flight for the career's faction, resolved against airports.db. */
export interface TutorialRoute {
  origin: BoardAirport;
  /** The faction's home. */
  destination: BoardAirport;
  distanceNm: number;
  ceilingFtAgl: number;
  /** Continuous time above the ceiling that fails the attempt (strictly longer fails). */
  ceilingGraceSec: number;
  rewardUsd: number;
  baseXp: number;
  cargoKg: number;
}

/** Why an attempt ended without arriving. Neither costs anything; the player retries. */
export type TutorialFailure =
  | { cause: 'crash'; crashCause: CrashCause; atMs: number }
  | { cause: 'spotted'; atMs: number; aboveSec: number };

/** The live ceiling check while an attempt is the active run. */
export interface TutorialCeilingLive {
  /** Latest height above ground; null when unknown. */
  aglFt: number | null;
  /** The check only runs while the run is airborne. */
  airborne: boolean;
  /** Strictly above the ceiling right now (show the warning). */
  above: boolean;
  /** Continuous sim seconds above the ceiling so far (0 when below). */
  aboveSec: number;
}

/** The tutorial as the renderer sees it (part of RunState; null without a career). */
export interface TutorialView {
  status: TutorialStatus;
  attempts: number;
  /** Null when the faction's tutorial airports are not in airports.db. */
  route: TutorialRoute | null;
  /** Set while an attempt is the active run. */
  ceiling: TutorialCeilingLive | null;
  /** The last failed attempt, until the next start. */
  lastFailure: TutorialFailure | null;
}

/**
 * Why `tutorial:start` refused:
 * - `notAtOrigin`: the aircraft is not within the origin radius (distance null = position unknown);
 * - `notOnGround`: the aircraft is not on the ground;
 * - `runActive`: another run is active;
 * - `notAvailable`: no career, no route, or the tutorial is not pending.
 */
export type TutorialStartFailure = 'notAtOrigin' | 'notOnGround' | 'runActive' | 'notAvailable';

export type TutorialStartResult =
  | { ok: true; state: RunState }
  | { ok: false; reason: TutorialStartFailure; distanceNm: number | null; state: RunState };
