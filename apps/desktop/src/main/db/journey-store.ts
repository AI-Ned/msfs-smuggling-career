/**
 * The Journey and achievements in player.db (`journey_entry`, `achievement`,
 * migration 12), plus the read-only counts and history the evaluator needs
 * (logbook, tutorial, owned aircraft, loans). What is added or unlocked is
 * decided by the engine (achievements/journey.ts) through JourneyService.
 *
 * Writes are INSERT OR IGNORE on the unique (career, key) / (career,
 * achievement) keys, in one transaction: an entry or an unlock is stored at
 * most once, whatever replays.
 */
import type { JourneyCounters, JourneyFacts, JourneyHistory } from '@smuggler/engine';
import { TUTORIAL_JOB_ID } from '@smuggler/shared';
import type Database from 'better-sqlite3';

export interface StoredJourneyEntry {
  id: number;
  key: string;
  kind: string;
  atMs: number;
  level: number | null;
  facts: JourneyFacts;
  approximate: boolean;
}

export type NewJourneyEntry = Omit<StoredJourneyEntry, 'id'>;

export interface StoredAchievement {
  achievementId: string;
  unlockedAtMs: number;
  approximate: boolean;
}

export interface JourneyStore {
  /** The career's entries in insertion order. */
  entries(careerId: string): StoredJourneyEntry[];
  achievements(careerId: string): StoredAchievement[];
  /** Stores what is new (known keys are ignored), in one transaction. Returns how many rows were added. */
  record(careerId: string, entries: readonly NewJourneyEntry[], achievements: readonly StoredAchievement[]): number;
}

/** The history counts and firsts, as player.db has them (names are resolved by the service). */
export interface JourneySource {
  /** Every counter except the level (the RunService owns it). */
  counters(): Omit<JourneyCounters, 'level'>;
  history(): Omit<JourneyHistory, 'careerCreated' | 'level' | 'firstAircraft'> & { firstAircraft: { atMs: number; catalogId: string } | null };
}

interface EntryRow {
  id: number;
  key: string;
  kind: string;
  at_ms: number;
  level: number | null;
  facts_json: string;
  approximate: number;
}

/** Stored facts: a JSON object of strings; anything else reads as no facts. */
function parseFacts(json: string): JourneyFacts {
  try {
    const v: unknown = JSON.parse(json);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

export function dbJourneyStore(db: Database.Database): JourneyStore {
  const insertEntry = db.prepare(
    'INSERT OR IGNORE INTO journey_entry (career_id, key, kind, at_ms, level, facts_json, approximate) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insertAchievement = db.prepare('INSERT OR IGNORE INTO achievement (career_id, achievement_id, unlocked_at, approximate) VALUES (?, ?, ?, ?)');
  const record = db.transaction((careerId: string, entries: readonly NewJourneyEntry[], achievements: readonly StoredAchievement[]): number => {
    let added = 0;
    for (const e of entries) added += insertEntry.run(careerId, e.key, e.kind, e.atMs, e.level, JSON.stringify(e.facts), e.approximate ? 1 : 0).changes;
    for (const a of achievements) added += insertAchievement.run(careerId, a.achievementId, a.unlockedAtMs, a.approximate ? 1 : 0).changes;
    return added;
  });
  return {
    entries: (careerId) =>
      (
        db
          .prepare('SELECT id, key, kind, at_ms, level, facts_json, approximate FROM journey_entry WHERE career_id = ? ORDER BY id')
          .all(careerId) as EntryRow[]
      ).map((r) => ({ id: r.id, key: r.key, kind: r.kind, atMs: r.at_ms, level: r.level, facts: parseFacts(r.facts_json), approximate: r.approximate !== 0 })),
    achievements: (careerId) =>
      (
        db.prepare('SELECT achievement_id, unlocked_at, approximate FROM achievement WHERE career_id = ? ORDER BY unlocked_at, achievement_id').all(careerId) as {
          achievement_id: string;
          unlocked_at: number;
          approximate: number;
        }[]
      ).map((r) => ({ achievementId: r.achievement_id, unlockedAtMs: r.unlocked_at, approximate: r.approximate !== 0 })),
    record: (careerId, entries, achievements) => record(careerId, entries, achievements),
  };
}

/** In memory (player.db unavailable, and tests). */
export function memoryJourneyStore(): JourneyStore {
  const entries = new Map<string, StoredJourneyEntry[]>();
  const unlocks = new Map<string, StoredAchievement[]>();
  let lastId = 0;
  return {
    entries: (careerId) => (entries.get(careerId) ?? []).map((e) => ({ ...e })),
    achievements: (careerId) => (unlocks.get(careerId) ?? []).map((a) => ({ ...a })),
    record: (careerId, newEntries, newAchievements) => {
      const list = entries.get(careerId) ?? [];
      const got = unlocks.get(careerId) ?? [];
      let added = 0;
      for (const e of newEntries) {
        if (list.some((x) => x.key === e.key)) continue;
        lastId += 1;
        list.push({ ...e, id: lastId });
        added += 1;
      }
      for (const a of newAchievements) {
        if (got.some((x) => x.achievementId === a.achievementId)) continue;
        got.push({ ...a });
        added += 1;
      }
      entries.set(careerId, list);
      unlocks.set(careerId, got);
      return added;
    },
  };
}

/** Logbook rows that count as paid jobs: completed, not the tutorial flight. */
const PAID = `outcome = 'completed' AND job_id <> ?`;

/** The counts and firsts from player.db (read-only queries). */
export function dbJourneySource(db: Database.Database): JourneySource {
  return {
    counters: () => {
      const jobs = db
        .prepare(
          `SELECT COUNT(*) AS n, COALESCE(MAX(distance_nm), 0) AS longest, COALESCE(SUM(distance_nm), 0) AS total,
                  COALESCE(SUM(CASE WHEN landing_grade = 'butter' THEN 1 ELSE 0 END), 0) AS soft,
                  COUNT(DISTINCT destination_code) AS dests, COALESCE(SUM(payout_cents), 0) AS cents
           FROM logbook WHERE ${PAID}`,
        )
        .get(TUTORIAL_JOB_ID) as { n: number; longest: number; total: number; soft: number; dests: number; cents: number };
      const owned = db.prepare('SELECT COUNT(*) AS n FROM owned_aircraft').get() as { n: number };
      return {
        jobsCompleted: jobs.n,
        longestJobNm: jobs.longest,
        distanceNm: jobs.total,
        softLandings: jobs.soft,
        destinations: jobs.dests,
        aircraftOwned: owned.n,
        earnedUsd: jobs.cents / 100,
      };
    },
    history: () => {
      const tutorial = db.prepare("SELECT completed_at FROM tutorial WHERE id = 1 AND status = 'completed'").get() as { completed_at: number | null } | undefined;
      const firstJob = db.prepare(`SELECT ended_at, destination_code FROM logbook WHERE ${PAID} ORDER BY id LIMIT 1`).get(TUTORIAL_JOB_ID) as
        | { ended_at: number; destination_code: string }
        | undefined;
      const firstCrash = db.prepare("SELECT ended_at, destination_code FROM logbook WHERE outcome = 'crashFailed' ORDER BY id LIMIT 1").get() as
        | { ended_at: number; destination_code: string }
        | undefined;
      // Only aircraft still owned: a sold one's row is gone ([D] not backfilled).
      const aircraft = db.prepare('SELECT acquired_at, catalog_id FROM owned_aircraft ORDER BY acquired_at, id LIMIT 1').get() as
        | { acquired_at: number; catalog_id: string }
        | undefined;
      const loans = db.prepare('SELECT id, principal_cents, opened_at, closed_at FROM loan ORDER BY opened_at, id').all() as {
        id: string;
        principal_cents: number;
        opened_at: number;
        closed_at: number | null;
      }[];
      return {
        tutorialDoneAtMs: tutorial?.completed_at ?? null,
        firstJob: firstJob ? { atMs: firstJob.ended_at, destCode: firstJob.destination_code } : null,
        firstCrash: firstCrash ? { atMs: firstCrash.ended_at, destCode: firstCrash.destination_code } : null,
        firstAircraft: aircraft ? { atMs: aircraft.acquired_at, catalogId: aircraft.catalog_id } : null,
        loans: loans.map((l) => ({ loanId: l.id, amountUsd: l.principal_cents / 100, openedAtMs: l.opened_at, closedAtMs: l.closed_at })),
      };
    },
  };
}

/** No save: nothing counted, no history. */
export function emptyJourneySource(): JourneySource {
  return {
    counters: () => ({ jobsCompleted: 0, longestJobNm: 0, distanceNm: 0, softLandings: 0, destinations: 0, aircraftOwned: 0, earnedUsd: 0 }),
    history: () => ({ tutorialDoneAtMs: null, firstJob: null, firstCrash: null, firstAircraft: null, loans: [] }),
  };
}
