/**
 * Career save/load against player.db (BUILD_PLAN §3 "Persistence", §6 M1
 * item 7; migration 2). Serialisation lives here; the rules for rebuilding a
 * valid career from what was read (ledger replay, level re-derivation, the
 * restart policy for an active run) are pure engine functions
 * (@smuggler/engine career/save.ts).
 */
import {
  DEFAULT_RUN_CONFIG,
  isCrashCause,
  replayLedger,
  restoreRunState,
  savedRunOf,
  savedTotalsOf,
  type LedgerCategoryTotal,
  type LedgerReplay,
  type RestoredCareer,
  type RunConfig,
  type RunEngineState,
  type SavedTutorial,
} from '@smuggler/engine';
import type { LogbookVisit } from '@smuggler/engine';
import { isHitRank } from '@smuggler/content';
import {
  isCareerMode,
  MODIFIER_FAIL_REASONS,
  RADAR_RESULTS,
  type AircraftCondition,
  type AircraftWear,
  type OwnedAircraft,
  type FuelGrade,
  type InfluenceChange,
  type LandingGrade,
  type LegacyFuelGrade,
  type LogbookEntry,
  type LogbookModifierResult,
  type LogbookOutcome,
  type LogbookRow,
  type ModifierFailReason,
  type TimeGrade,
} from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { deleteOwned, insertOwned, moveOwned, setOwnedCondition, wearOwned } from './aircraft-store';
import { writeCardChanges, type CardChanges } from './cards-store';
import { writeCargoChanges, type CargoCommit } from './cargo-store';
import { writeCrewHire, type CrewHireCommit } from './crew-store';
import { writeLabChanges, type LabCommit } from './lab-store';
import { writeCrewRunChanges, type CrewRunCommit } from './crew-run-store';
import { appendLedger, type LedgerEntry } from './ledger';
import { loadOpenLoan, syncLoan } from './loan-store';
import { markSpecialOpCompleted } from './special-op-store';
import { writeInfluence } from './influence-store';
import { writeRivalSave, type RivalSave } from './rival-store';
import { addPendingGrant, writeTutorial, type PendingGrantKind } from './tutorial-store';

/** The facts of a completed run a shared-route result depends on (RunCommit.routeRun). */
export interface RouteRunFacts {
  /** Accepted away from the origin ("accept anyway"). */
  forced: boolean;
  /** Fuel stops on the way. */
  stopsEnRoute: number;
  /** Flights the run took (a fuel stop makes two). */
  legs: number;
}

/** Everything one run-state change writes, in one transaction. */
export interface RunCommit {
  state: RunEngineState;
  /** Cash movements caused by the change (may be empty). */
  ledger: LedgerEntry[];
  /** Set when the change ended a run. */
  logbook: LogbookEntry | null;
  /** The tutorial row, when the change moved it (start, failure, completion). */
  tutorial?: SavedTutorial | null;
  /** Grants the change earned (the tutorial's starter aircraft). */
  grants?: PendingGrantKind[];
  /** Owned aircraft the change moved (the one that flew a completed run goes to its destination). */
  aircraftMoves?: { ownedAircraftId: string; locationCode: string }[];
  /** Wear owned aircraft took (a run ended), applied to the stored condition inside the transaction. */
  aircraftWear?: { ownedAircraftId: string; wear: AircraftWear }[];
  /** Conditions to store as given (a repair). */
  aircraftConditions?: { ownedAircraftId: string; condition: AircraftCondition }[];
  /** Owned aircraft sold (their rows are removed). */
  aircraftSales?: string[];
  /** Aircraft bought in the Showroom (new rows, with their aircraftPurchase ledger row). */
  aircraftPurchases?: OwnedAircraft[];
  /** The new board origin (a charter or the home-turf rescue moved you), written in the same transaction. */
  boardOrigin?: SavedBoardOrigin | null;
  /**
   * The loan the career held at the previous commit and no longer holds (paid
   * off, or wiped by a card): only this row is closed. Null/absent: none closed.
   */
  closedLoanId?: string | null;
  /** Aircraft given free (the Pink Slip reward card): new rows, no ledger row. */
  aircraftGrants?: OwnedAircraft[];
  /** Reward card changes (offer opened or closed, cards picked or used). */
  cards?: CardChanges | null;
  /** A scripted operation's run completed (M3 task 2c): its special_op row is marked done in this transaction. */
  specialOpCompleted?: { careerId: string; templateId: string; atMs: number } | null;
  /**
   * How a completed run was flown (M9 2c-ii): whether a shared-route result may
   * be posted (online/route-result.ts). Not saved anywhere; absent on every
   * change that didn't complete a run.
   */
  routeRun?: RouteRunFacts | null;
  /** Trade cargo the change moved (M4 item 3: a buy, a load or unload, a sale, a crash, the rescue's stash move). */
  cargo?: CargoCommit | null;
  /** The influence a completed run moved (M5 territory): upserted in this transaction. */
  influence?: InfluenceChange | null;
  /** A crew hire (M6): the member row and the rank's next draw counter, with its crewRecruit ledger row. */
  crewHire?: CrewHireCommit | null;
  /** Labs and safehouses (M7 item 1): rows built, ticked, moved, paused, bought or removed, with their ledger rows. */
  labs?: LabCommit | null;
  /** Crew dispatch runs (M6 item 3): a dispatch, arrivals or a recall, with the cash and cargo they moved. */
  crewRuns?: CrewRunCommit | null;
  /** A rival tick whose won turf wars pay (M5 item 3b): the rival save, with the reward's ledger rows and XP. */
  rivals?: RivalSave | null;
}

const toCents = (usd: number): number => Math.round(usd * 100);

/** Cash and crash debt replayed from the whole ledger (the starting cash is its careerStart row). */
export function replayLedgerFromDb(db: Database.Database): LedgerReplay {
  const totals = db
    .prepare('SELECT category, SUM(amount_cents) AS amountCents FROM ledger GROUP BY category ORDER BY category')
    .all() as LedgerCategoryTotal[];
  return replayLedger(totals);
}

/**
 * Loads the career: stored totals and active run, cash and debt from the
 * ledger, validated by the engine. A run_json that isn't valid JSON is passed
 * on as malformed, so the engine drops it with an issue.
 */
export function loadCareer(db: Database.Database, cfg: RunConfig = DEFAULT_RUN_CONFIG): RestoredCareer {
  const totalsRow = db.prepare('SELECT total_xp, level, cash_cents, crash_debt_cents FROM career WHERE id = 1').get() as
    | { total_xp: number; level: number; cash_cents: number; crash_debt_cents: number }
    | undefined;
  const runRow = db.prepare('SELECT run_json FROM active_run WHERE id = 1').get() as { run_json: string | null } | undefined;
  let run: unknown = null;
  if (runRow?.run_json) {
    try {
      run = JSON.parse(runRow.run_json) as unknown;
    } catch {
      run = { malformed: true };
    }
  }
  return restoreRunState(
    {
      totals: totalsRow
        ? { totalXp: totalsRow.total_xp, level: totalsRow.level, cashCents: totalsRow.cash_cents, crashDebtCents: totalsRow.crash_debt_cents }
        : null,
      run,
      loan: loadOpenLoan(db),
    },
    replayLedgerFromDb(db),
    cfg,
  );
}

/**
 * Writes one run-state change atomically: its ledger rows, its logbook row,
 * the career totals and open loan, the active run, and the tutorial row, grants, owned
 * aircraft moves, wear, repairs, sales, purchases and free grants, the board
 * origin and the reward card changes when given.
 */
export function commitRun(db: Database.Database, commit: RunCommit, nowMs: number): void {
  const totals = savedTotalsOf(commit.state.career);
  const run = savedRunOf(commit.state);
  db.transaction(() => {
    for (const entry of commit.ledger) appendLedger(db, entry);
    if (commit.logbook) appendLogbook(db, commit.logbook);
    if (commit.tutorial) writeTutorial(db, commit.tutorial, nowMs);
    for (const kind of commit.grants ?? []) addPendingGrant(db, kind, nowMs);
    for (const move of commit.aircraftMoves ?? []) moveOwned(db, move.ownedAircraftId, move.locationCode);
    for (const w of commit.aircraftWear ?? []) wearOwned(db, w.ownedAircraftId, w.wear);
    for (const c of commit.aircraftConditions ?? []) setOwnedCondition(db, c.ownedAircraftId, c.condition);
    for (const id of commit.aircraftSales ?? []) deleteOwned(db, id);
    for (const a of commit.aircraftPurchases ?? []) insertOwned(db, a);
    for (const a of commit.aircraftGrants ?? []) insertOwned(db, a);
    if (commit.boardOrigin) saveBoardOrigin(db, commit.boardOrigin, nowMs);
    // The open loan (M2 Loan app) moves with the cash in this same transaction; only the loan the career closed is closed.
    syncLoan(db, commit.state.career.loan ?? null, commit.closedLoanId ?? null, nowMs);
    // Reward cards (M2): the offer and the held cards move with the cash too.
    if (commit.cards) writeCardChanges(db, commit.cards, nowMs);
    // Patron special operations (M3): a completed op is never offered again; same transaction as its payout.
    const op = commit.specialOpCompleted;
    if (op) markSpecialOpCompleted(db, op.careerId, op.templateId, op.atMs);
    // Trade cargo (M4 item 3): holds, stashes and the day's purchases move with the cash that paid for them.
    if (commit.cargo) writeCargoChanges(db, commit.cargo, nowMs);
    // Territory (M5): the influence a completed run moved, with its payout.
    if (commit.influence) writeInfluence(db, commit.influence);
    // Crew (M6): a hire moves with its recruit cost in this same transaction.
    if (commit.crewHire) writeCrewHire(db, commit.crewHire, nowMs);
    // Labs and safehouses (M7 item 1): the lab rows move with their money and the batches they put in the stash.
    if (commit.labs) writeLabChanges(db, commit.labs, nowMs);
    // Crew dispatch runs (M6 item 3): the run rows, the members and the clock move with the sale's cash and the hold.
    if (commit.crewRuns) writeCrewRunChanges(db, commit.crewRuns, nowMs);
    // Turf wars (M5 3b): a won war's reward moves with the rival tick that won it.
    if (commit.rivals) writeRivalSave(db, commit.rivals, nowMs);
    db.prepare(
      `INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET total_xp = excluded.total_xp, level = excluded.level, cash_cents = excluded.cash_cents,
         crash_debt_cents = excluded.crash_debt_cents, updated_at = excluded.updated_at`,
    ).run(totals.totalXp, totals.level, totals.cashCents, totals.crashDebtCents, nowMs);
    db.prepare(
      `INSERT INTO active_run (id, run_json, updated_at) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET run_json = excluded.run_json, updated_at = excluded.updated_at`,
    ).run(run ? JSON.stringify(run) : null, nowMs);
  })();
}

/** Appends one logbook row. Never updates or deletes rows. */
export function appendLogbook(db: Database.Database, e: LogbookEntry): void {
  db.prepare(
    `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, takeoff_at, landing_at,
       stop_at, ended_at, landing_grade, time_grade, fuel_grade, vs_fpm, xp, payout_cents, debt_repaid_cents, crash_cause, crash_penalty_cents,
       modifier_id, modifier_result, modifier_reason, diverted, original_destination_code, template_id, template_name, pickup_code, mode,
       radar_site, radar_result, heat_call_from, cargo_kg, hit_rival_name, hit_rank, hit_target_name, hit_no_effect)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    e.jobId,
    e.outcome,
    e.originCode,
    e.destinationCode,
    e.tier,
    e.distanceNm,
    e.acceptedAtMs,
    e.takeoffAtMs,
    e.landingAtMs,
    e.stopAtMs,
    e.endedAtMs,
    e.landingGrade,
    e.timeGrade,
    e.fuelGrade,
    e.vsFpm,
    e.xp,
    toCents(e.payoutUsd),
    toCents(e.debtRepaidUsd),
    e.crashCause,
    toCents(e.crashPenaltyUsd),
    e.modifierId ?? null,
    e.modifierResult ?? null,
    e.modifierReason ?? null,
    // Migration 15 (M3 divert calls).
    e.diverted === true ? 1 : 0,
    e.diverted === true ? (e.originalDestinationCode ?? null) : null,
    // Migration 16 (M3 scripted operations).
    e.templateId ?? null,
    e.templateId ? (e.templateName ?? null) : null,
    // Migration 18 (M3 Pickup Runs).
    e.pickupCode ?? null,
    // Migration 19 (M3 career mode).
    e.mode ?? null,
    // Migration 20 (M3 radar heat): both or neither.
    e.radarSite ? e.radarSite : null,
    e.radarSite ? (e.radarResult ?? null) : null,
    // Migration 21 (M3 heat call).
    e.heatCallFrom ?? null,
    // Migration 26 (M4 trade cargo): cargo carried, kg.
    e.cargoKg ?? null,
    // Migration 31 (M5 hits): the contract, and whether it landed after its target was gone (all NULL otherwise).
    e.hit?.rivalName ?? null,
    e.hit?.rank ?? null,
    e.hit?.targetName ?? null,
    e.hit ? (e.hitNoEffect === true ? 1 : 0) : null,
  );
}

interface LogbookDbRow {
  id: number;
  job_id: string;
  outcome: string;
  origin_code: string;
  destination_code: string;
  tier: number;
  distance_nm: number;
  accepted_at: number;
  takeoff_at: number | null;
  landing_at: number | null;
  stop_at: number | null;
  ended_at: number;
  landing_grade: string | null;
  time_grade: string | null;
  fuel_grade: string | null;
  vs_fpm: number | null;
  xp: number;
  payout_cents: number;
  debt_repaid_cents: number;
  crash_cause: string | null;
  crash_penalty_cents: number;
  /** Migration 13 (M3); NULL without a modifier and on older rows. */
  modifier_id: string | null;
  modifier_result: string | null;
  modifier_reason: string | null;
  /** Migration 15 (M3 divert calls); NULL on older rows. */
  diverted: number | null;
  original_destination_code: string | null;
  /** Migration 16 (M3 scripted operations); NULL on other and older rows. */
  template_id: string | null;
  template_name: string | null;
  /** Migration 18 (M3 Pickup Runs); NULL on other and older rows. */
  pickup_code: string | null;
  /** Migration 19 (M3 career mode); NULL on older rows and runs accepted without a recorded mode. */
  mode: string | null;
  /** Migration 20 (M3 radar heat); NULL on older rows and unwatched runs. */
  radar_site: string | null;
  radar_result: string | null;
  heat_call_from: string | null;
  /** Migration 26 (M4); NULL on older rows. */
  cargo_kg: number | null;
  /** Migration 31 (M5 hits); NULL on other and older rows. */
  hit_rival_name?: string | null;
  hit_rank?: string | null;
  hit_target_name?: string | null;
  hit_no_effect?: number | null;
}

const MODIFIER_RESULTS: readonly string[] = ['passed', 'failed', 'notFlown'] satisfies LogbookModifierResult[];

/**
 * The logbook, newest first. "Newest" is insertion order: rows are appended
 * as runs end, so the row id is the order they ended in, whatever clock the
 * event times came from.
 */
export function listLogbook(db: Database.Database, limit: number): LogbookRow[] {
  const rows = db.prepare('SELECT * FROM logbook ORDER BY id DESC LIMIT ?').all(limit) as LogbookDbRow[];
  return rows.map((r) => ({
    id: r.id,
    jobId: r.job_id,
    // Rows are only ever written by appendLogbook from typed entries.
    outcome: r.outcome as LogbookOutcome,
    originCode: r.origin_code,
    destinationCode: r.destination_code,
    tier: r.tier,
    distanceNm: r.distance_nm,
    acceptedAtMs: r.accepted_at,
    takeoffAtMs: r.takeoff_at,
    landingAtMs: r.landing_at,
    stopAtMs: r.stop_at,
    endedAtMs: r.ended_at,
    landingGrade: r.landing_grade as LandingGrade | null,
    timeGrade: r.time_grade as TimeGrade | null,
    // Rows written before 2026-12-01 keep the replaced grades ('good' / 'outside'); the logbook shows them as stored.
    fuelGrade: r.fuel_grade as FuelGrade | LegacyFuelGrade | null,
    vsFpm: r.vs_fpm,
    xp: r.xp,
    payoutUsd: r.payout_cents / 100,
    debtRepaidUsd: r.debt_repaid_cents / 100,
    crashCause: isCrashCause(r.crash_cause) ? r.crash_cause : null,
    crashPenaltyUsd: r.crash_penalty_cents / 100,
    // The modifier (M3): only on rows of a job that had one.
    ...(r.modifier_id !== null
      ? {
          modifierId: r.modifier_id,
          modifierResult: MODIFIER_RESULTS.includes(r.modifier_result ?? '') ? (r.modifier_result as LogbookModifierResult) : null,
          modifierReason: (MODIFIER_FAIL_REASONS as readonly string[]).includes(r.modifier_reason ?? '') ? (r.modifier_reason as ModifierFailReason) : null,
        }
      : {}),
    // A divert call (M3): only on rows of a run that took one (older rows read NULL: not diverted).
    ...(r.diverted === 1 ? { diverted: true, originalDestinationCode: r.original_destination_code } : {}),
    // A scripted operation (M3): logged under its name.
    ...(r.template_id !== null ? { templateId: r.template_id, templateName: r.template_name } : {}),
    // A Pickup Run (M3): its pickup field.
    ...(r.pickup_code !== null && r.pickup_code !== undefined ? { pickupCode: r.pickup_code } : {}),
    // The career mode at accept (M3 task 4a): only when recorded and known (absent reads as Normal).
    ...(isCareerMode(r.mode) ? { mode: r.mode } : {}),
    // A watched run (M3 task 4c): the site, and the result when this version knows it.
    ...(r.radar_site !== null && r.radar_site !== undefined
      ? { radarSite: r.radar_site, radarResult: RADAR_RESULTS.find((x) => x === r.radar_result) ?? null }
      : {}),
    // The heat call (M3 task 4d): only on rows of a run that took it.
    ...(r.heat_call_from !== null && r.heat_call_from !== undefined ? { heatCallFrom: r.heat_call_from } : {}),
    // Cargo carried (M4 item 3): absent on rows written before migration 26.
    ...(r.cargo_kg !== null && r.cargo_kg !== undefined ? { cargoKg: r.cargo_kg } : {}),
    // A hit (M5 item 4): only on rows of a hit, with a rank this version knows; hitNoEffect only when set.
    ...(typeof r.hit_rival_name === 'string' && typeof r.hit_target_name === 'string' && typeof r.hit_rank === 'string' && isHitRank(r.hit_rank)
      ? { hit: { rivalName: r.hit_rival_name, rank: r.hit_rank, targetName: r.hit_target_name }, ...(r.hit_no_effect === 1 ? { hitNoEffect: true } : {}) }
      : {}),
  }));
}

/** Every logbook row's discovery fields (engine discoveredAirports), oldest first. */
export function listLogbookVisits(db: Database.Database): LogbookVisit[] {
  const rows = db.prepare('SELECT origin_code, destination_code, outcome, takeoff_at FROM logbook ORDER BY id').all() as {
    origin_code: string;
    destination_code: string;
    outcome: string;
    takeoff_at: number | null;
  }[];
  // Rows are only ever written by appendLogbook from typed entries.
  return rows.map((r) => ({ originCode: r.origin_code, destinationCode: r.destination_code, outcome: r.outcome as LogbookOutcome, takeoffAtMs: r.takeoff_at }));
}

/** Where the next board starts (BoardService), as saved. */
export interface SavedBoardOrigin {
  lastStopIdent: string | null;
  /** The destination of the last completed run while the aircraft is still there. */
  arrivedAt: { ident: string; latDeg: number; lonDeg: number } | null;
  refreshCounter: number;
}

export function loadBoardOrigin(db: Database.Database): SavedBoardOrigin | null {
  const row = db
    .prepare('SELECT last_stop_ident, arrived_ident, arrived_lat, arrived_lon, refresh_counter FROM board_origin WHERE id = 1')
    .get() as
    | { last_stop_ident: string | null; arrived_ident: string | null; arrived_lat: number | null; arrived_lon: number | null; refresh_counter: number }
    | undefined;
  if (!row) return null;
  const arrivedAt =
    row.arrived_ident !== null && row.arrived_lat !== null && row.arrived_lon !== null
      ? { ident: row.arrived_ident, latDeg: row.arrived_lat, lonDeg: row.arrived_lon }
      : null;
  return {
    lastStopIdent: row.last_stop_ident,
    arrivedAt,
    refreshCounter: Number.isInteger(row.refresh_counter) && row.refresh_counter >= 0 ? row.refresh_counter : 0,
  };
}

export function saveBoardOrigin(db: Database.Database, o: SavedBoardOrigin, nowMs: number): void {
  db.prepare(
    `INSERT INTO board_origin (id, last_stop_ident, arrived_ident, arrived_lat, arrived_lon, refresh_counter, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET last_stop_ident = excluded.last_stop_ident, arrived_ident = excluded.arrived_ident,
       arrived_lat = excluded.arrived_lat, arrived_lon = excluded.arrived_lon, refresh_counter = excluded.refresh_counter,
       updated_at = excluded.updated_at`,
  ).run(o.lastStopIdent, o.arrivedAt?.ident ?? null, o.arrivedAt?.latDeg ?? null, o.arrivedAt?.lonDeg ?? null, o.refreshCounter, nowMs);
}
