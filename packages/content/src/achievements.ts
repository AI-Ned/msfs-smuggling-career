/**
 * The achievement catalogue (deep dive §1: the Career tab has Achievements
 * [S]; BUILD_PLAN §6 M2). The spec lists only the reference product's names,
 * none of which are used here: every name and description is ORIGINAL
 * placeholder copy (BUILD_PLAN §0). Thresholds come from balance.achievements
 * ([D]); the engine (achievements/journey.ts) decides when one unlocks.
 *
 * A rule is either
 * - `counter`: a career counter (counted by main from player.db) reaches `atLeast`, or
 * - `milestone`: the Journey holds an entry of that kind.
 *
 * Descriptions may use `{target}`: the threshold, formatted by its counter's unit.
 */
import { balance } from './balance.js';
import type { JourneyKind } from './journey.js';

/** The career counters an achievement can watch (engine JourneyCounters). */
export const ACHIEVEMENT_COUNTERS = [
  'level',
  'jobsCompleted',
  'longestJobNm',
  'distanceNm',
  'softLandings',
  'destinations',
  'aircraftOwned',
  'earnedUsd',
] as const;

export type AchievementCounter = (typeof ACHIEVEMENT_COUNTERS)[number];

/** How a counter's threshold reads in `{target}`. */
export type AchievementUnit = 'count' | 'nm' | 'usd' | 'level';

export const ACHIEVEMENT_COUNTER_UNITS = {
  level: 'level',
  jobsCompleted: 'count',
  longestJobNm: 'nm',
  distanceNm: 'nm',
  softLandings: 'count',
  destinations: 'count',
  aircraftOwned: 'count',
  earnedUsd: 'usd',
} as const satisfies Record<AchievementCounter, AchievementUnit>;

export type AchievementRule =
  | { kind: 'counter'; counter: AchievementCounter; atLeast: number }
  | { kind: 'milestone'; journeyKind: JourneyKind };

export interface Achievement {
  /** Stable id (stored in player.db); never reuse or rename one that shipped. */
  id: string;
  name: string;
  description: string;
  rule: AchievementRule;
}

const a = balance.achievements;

export const ACHIEVEMENTS = [
  { id: 'ach.first-job', name: 'Off the Books', description: 'Complete your first paid job.', rule: { kind: 'counter', counter: 'jobsCompleted', atLeast: a.jobsFirst } },
  { id: 'ach.jobs-regular', name: 'Regular Route', description: 'Complete {target} paid jobs.', rule: { kind: 'counter', counter: 'jobsCompleted', atLeast: a.jobsRegular } },
  { id: 'ach.jobs-many', name: 'Busy Season', description: 'Complete {target} paid jobs.', rule: { kind: 'counter', counter: 'jobsCompleted', atLeast: a.jobsMany } },
  { id: 'ach.long-job', name: 'Far Horizon', description: 'Complete a single job of {target} or more.', rule: { kind: 'counter', counter: 'longestJobNm', atLeast: a.longJobNm } },
  { id: 'ach.distance', name: 'Odometer Spin', description: 'Fly {target} on completed jobs.', rule: { kind: 'counter', counter: 'distanceNm', atLeast: a.totalDistanceNm } },
  {
    id: 'ach.soft-first',
    name: 'Kissed the Tarmac',
    description: 'Finish a job with the softest landing grade.',
    rule: { kind: 'counter', counter: 'softLandings', atLeast: a.softLandingsFirst },
  },
  {
    id: 'ach.soft-many',
    name: 'Silk Wheels',
    description: 'Finish {target} jobs with the softest landing grade.',
    rule: { kind: 'counter', counter: 'softLandings', atLeast: a.softLandingsMany },
  },
  { id: 'ach.destinations', name: 'Postcards', description: 'Deliver to {target} different airports.', rule: { kind: 'counter', counter: 'destinations', atLeast: a.destinations } },
  { id: 'ach.own-aircraft', name: 'Keys in Hand', description: 'Get an aircraft of your own.', rule: { kind: 'milestone', journeyKind: 'firstAircraft' } },
  { id: 'ach.fleet', name: 'Hangar Rent', description: 'Have {target} aircraft of your own at the same time.', rule: { kind: 'counter', counter: 'aircraftOwned', atLeast: a.fleetSize } },
  { id: 'ach.earned', name: 'First Big Score', description: 'Earn {target} in job payouts.', rule: { kind: 'counter', counter: 'earnedUsd', atLeast: a.earnedUsd } },
  { id: 'ach.loan-repaid', name: 'Square with the House', description: 'Pay off a loan.', rule: { kind: 'milestone', journeyKind: 'loanRepaid' } },
  { id: 'ach.first-crash', name: 'Walked Away', description: 'Crash on a job and live to fly again.', rule: { kind: 'milestone', journeyKind: 'firstCrash' } },
  { id: 'ach.debt-cleared', name: 'Back in the Black', description: 'Clear your crash debt.', rule: { kind: 'milestone', journeyKind: 'debtCleared' } },
  { id: 'ach.level-rise', name: 'Moving Up', description: 'Reach LVL {target}.', rule: { kind: 'counter', counter: 'level', atLeast: a.levelRise } },
  { id: 'ach.level-top', name: 'Top Shelf', description: 'Reach LVL {target}.', rule: { kind: 'counter', counter: 'level', atLeast: a.levelTop } },
] as const satisfies readonly Achievement[];

export type AchievementId = (typeof ACHIEVEMENTS)[number]['id'];

export function achievementById(id: string): Achievement | undefined {
  return (ACHIEVEMENTS as readonly Achievement[]).find((x) => x.id === id);
}
