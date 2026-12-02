/**
 * Save/load rules for the career (BUILD_PLAN §3 "Persistence", §6 M1 item 7;
 * deep dive §15 Career / ActiveFlight / Ledger). Pure: the desktop host reads
 * and writes player.db and does the JSON (de)serialisation; this module turns
 * what it read into a valid RunEngineState and says what didn't add up.
 *
 * Rules:
 * - Cash and crash debt are rebuilt from the append-only ledger (every cash
 *   movement writes a row): cash = Σ careerStart + Σ runPayout + Σ tutorialReward + Σ aircraftRent + Σ crashPenalty
 *   + Σ rentalDamage + Σ aircraftRepair + Σ aircraftSale + Σ aircraftPurchase + Σ travelFare + Σ aircraftFerry
 *   + Σ loanDrawn + Σ loanRepayExtra + Σ rewardCard + Σ crewRecruit + Σ tradePurchase + Σ tradeSale + Σ tradeCleanup
 *   + Σ labBuild + Σ labUpgrade + Σ labUpkeep + Σ labRelocate + Σ labRefund + Σ safehousePurchase + Σ safehouseSale
 *   + Σ crewRunSale + Σ turfWarWon + Σ crewTradeCommission;
 *   crash debt = −(Σ crashDebt + Σ crashDebtRepayment).
 *   loanRepayAuto rows (the part of a payout that went to the loan),
 *   loanWipedByCard rows, crewWages rows and crewRunPilotShare rows are neither cash nor crash debt.
 * - The open loan (M2 Loan app) is stored in its own table and passed in as
 *   `SavedCareer.loan`; a save from before the loan table has none. [D] A
 *   malformed loan row is dropped from the career with an issue (never
 *   thrown); the host never closes a row the career doesn't hold, so the
 *   stored debt stays as it was (desktop loan-store syncLoan). The starting cash is the
 *   careerStart row written at career creation (M2), not an implicit addition:
 *   every shipped M1 build had startingCash 0, so M1 saves replay to the same
 *   cash. The totals stored with the career are only a cross-check; the ledger
 *   wins on a mismatch.
 * - totalXp is stored. The level is re-derived from totalXp with the levels
 *   engine; a stored level above that is kept (a level is never lost).
 * - [D] The last debrief and the last crash report are dropped on restart:
 *   they are one-off notices, and the logbook keeps the record.
 * - [D] An active run is restored as `accepted`. A flight that was in progress
 *   when the app closed (status airborne or landed) can't be graded for time:
 *   it is added to the run's legs as a not-tracked flight, so the run's time
 *   grade becomes "Not timed". Landing and fuel still grade the flight that
 *   completes the run.
 * - Loaded data is validated; anything malformed is dropped with an issue
 *   (never thrown), so a bad row can't stop the app from starting.
 */
import { isHitRank, isHitReach, type Balance } from '@smuggler/content';
import {
  isCareerMode,
  PICKUP_STATUSES,
  RADAR_RING_TYPES,
  RUNWAY_LIGHTINGS,
  type ActiveRun,
  type BoardAirport,
  type BoardJob,
  type CrashCause,
  type JobClass,
  type JobRadar,
  type JobContested,
  type JobHit,
  type JobTier,
  type Loan,
  type PickupRunState,
  type PickupStatus,
  type RunAircraft,
  type RunFailure,
  type RunStatus,
  type RunwayLighting,
} from '@smuggler/shared';
import { parseRunFailure } from '../aircraft/failures.js';
import { NEW_CONDITION, parseCondition } from '../aircraft/wear.js';
import { levelFromTotalXp } from '../levels/levels.js';
import { parseLoan } from '../loan/loan.js';
import { INITIAL_MODIFIER_WATCH, parseJobModifier, parseModifierWatch } from '../modifiers/modifiers.js';
import { parseDivertState } from '../run/divert.js';
import { parseTemplateState } from '../run/template.js';
import { parseRadarWatch, radarOnRestoreInFlight } from '../radar/heat.js';
import { parseJobTerrain } from '../terrain/terrain.js';
import { expireHeatCall, parseHeatCallState } from '../radar/heatCall.js';
import { DEFAULT_RUN_CONFIG, initialRunState, type CareerTotals, type RunConfig, type RunEngineState } from '../run/run.js';
import type { RunFlightRecord } from '../run/types.js';

/**
 * Ledger categories. Crash debt counts as negative cash (deep dive §4 "cash
 * effectively goes negative"), so the ledger sums to cash − debt:
 * - careerStart: the starting cash granted when the career is created (+; one row, none when 0);
 * - runPayout: the part of a payout that reached cash (+);
 * - tutorialReward: the part of the tutorial flight's reward that reached cash (+; M2);
 * - crashDebtRepayment: the part of a payout that paid off crash debt (+);
 * - aircraftRent: a rental fee charged at accept (−; M2, never refunded);
 * - crashPenalty: the part of a crash penalty taken from cash (−);
 * - crashDebt: the part of a crash penalty (or of a rental damage fee) that became crash debt (−);
 * - rentalDamage: the part of a rental's crash damage fee taken from cash (−; M2 task 2b);
 * - aircraftRepair: a repair paid from cash (−; M2 task 2b);
 * - aircraftSale: the part of a sale's proceeds that reached cash (+; M2 task 2b; the part that
 *   paid off crash debt is a crashDebtRepayment row);
 * - aircraftPurchase: an aircraft bought in the Showroom, paid from cash (−; M2 task 2c);
 * - travelFare: a charter to a discovered airport, paid from cash (−; M2 task 2d; never debt);
 * - aircraftFerry: an owned aircraft relocated (ferried), paid from cash (−; M2 task 2d; never debt);
 * - loanDrawn: a loan's principal reaching cash (+; M2 Loan app); ref '<loan id>;interest=<cents>'
 *   records the up-front interest charged with it (loan/loan.ts loanDrawnRef);
 * - loanRepayAuto: the part of a job payout that went to the open loan (+; not cash, not crash debt; ref: the loan id);
 * - loanRepayExtra: an extra payment to the loan from cash (−; ref: the loan id);
 * - rewardCard: the part of a reward card's cash that reached cash (+; M2 reward cards; the part
 *   that paid off crash debt is a crashDebtRepayment row; card cash never goes to the loan);
 *   ref: the held card id '<offer id>#<card id>'. The Burned Ledger card's debt wipe is a
 *   crashDebtRepayment row with the same kind of ref;
 * - loanWipedByCard: what was still owed on a loan the Burned Ledger card wiped (+; not cash, not
 *   crash debt, like loanRepayAuto; ref '<loan id>;card=<held card id>');
 * - crewRecruit: a crew member's recruit cost, paid from cash (−; M6; never debt; ref: the member id);
 * - crewWages: the crew's wage cut of a job's pay (−; M6; not cash, not crash debt: the cut is taken
 *   before the payout waterfall, so the runPayout / crashDebtRepayment / loanRepayAuto rows of the job
 *   already add up to what was left; ref: the job id). Gross job pay = those rows − crewWages.
 * - tradePurchase: trade goods bought at a field, paid from cash (−; M4 item 3; never debt);
 *   ref '<field code>;<good id>;<units>';
 * - tradeSale: the part of a trade run's sale that reached cash (+; M4 item 3; the part that paid
 *   off crash debt is a crashDebtRepayment row; never the loan [D]); ref: the run's job id;
 * - tradeCleanup: the part of a trade-cargo crash's clean-up bill taken from cash (−; M4 item 3;
 *   the rest is a crashDebt row); ref: the run's job id;
 * - labBuild / labUpgrade / labRelocate: a lab's build cost, an upgrade, a relocation fee, paid from
 *   cash (−; M7 item 1; never debt); ref: the lab id ('lab-…');
 * - labUpkeep: the part of a lab's upkeep (running or paused) taken from cash (−; M7 item 1; the
 *   shortfall is a crashDebt row with the same ref); ref: the lab id;
 * - labRefund: the part of a torn-down lab's refund that reached cash (+; M7 item 1; the part that
 *   paid off crash debt is a crashDebtRepayment row with the same ref); ref: the lab id;
 * - safehousePurchase: a safehouse's price, paid from cash (−; M7 item 1; never debt); ref: the
 *   safehouse id ('safehouse-…');
 * - safehouseSale: the part of a safehouse's resale that reached cash (+; M7 item 1; crash debt
 *   first, as a crashDebtRepayment row with the same ref); ref: the safehouse id;
 * - crewRunSale: the part of your share of a crew run's sale (and a success bonus) that reached
 *   cash (+; M6 item 3; the part that paid off crash debt is a crashDebtRepayment row; never the
 *   loan [D]); ref: the crew run id ('crewrun:…');
 * - crewRunPilotShare: the pilot's share of a crew run's sale (−; M6 item 3; not cash, not crash
 *   debt: the pilot keeps it before you are paid, like crewWages); ref: the crew run id.
 *   Gross crew run sales = crewRunSale + its crashDebtRepayment − crewRunPilotShare.
 * - turfWarWon: the part of a won turf war's reward that reached cash (+; M5 item 3b; like card
 *   cash, crash debt is paid first (a crashDebtRepayment row with the same ref) and the loan never
 *   takes a share; ref 'turfwar:<rival id>@<airport>@<start ms>', rivals/wars.ts turfWarLedgerRef).
 * - crewTradeCommission: the crew's commission on a remote trade, paid from cash (−; M6 item 4;
 *   never debt); ref: the trade's id ('crewtrade:…', crew/remoteTrade.ts). A remote buy writes a
 *   tradePurchase row for the goods beside it; a remote sell a tradeSale row (ref the trade's id)
 *   for the part of the gross sale that reached cash, and a crashDebtRepayment row with the same
 *   ref for the part that paid crash debt; the commission row is what the sale cost you.
 * - sandboxGrant: a Settings → Sandbox cash grant (+; M8 item 2; balance.sandbox.grantUsd; straight
 *   to cash, never debt or the loan [D]); ref 'sandbox:grant:<ms>' (sandbox/sandbox.ts sandboxGrantRef).
 * The "set up at home turf" rescue is free and writes no row.
 */
export const LEDGER_CATEGORIES = {
  careerStart: 'careerStart',
  runPayout: 'runPayout',
  tutorialReward: 'tutorialReward',
  aircraftRent: 'aircraftRent',
  crashDebtRepayment: 'crashDebtRepayment',
  crashPenalty: 'crashPenalty',
  crashDebt: 'crashDebt',
  rentalDamage: 'rentalDamage',
  aircraftRepair: 'aircraftRepair',
  aircraftSale: 'aircraftSale',
  aircraftPurchase: 'aircraftPurchase',
  travelFare: 'travelFare',
  aircraftFerry: 'aircraftFerry',
  loanDrawn: 'loanDrawn',
  loanRepayAuto: 'loanRepayAuto',
  loanRepayExtra: 'loanRepayExtra',
  rewardCard: 'rewardCard',
  loanWipedByCard: 'loanWipedByCard',
  tradePurchase: 'tradePurchase',
  tradeSale: 'tradeSale',
  tradeCleanup: 'tradeCleanup',
  crewRecruit: 'crewRecruit',
  crewWages: 'crewWages',
  labBuild: 'labBuild',
  labUpgrade: 'labUpgrade',
  labUpkeep: 'labUpkeep',
  labRelocate: 'labRelocate',
  labRefund: 'labRefund',
  safehousePurchase: 'safehousePurchase',
  safehouseSale: 'safehouseSale',
  crewRunSale: 'crewRunSale',
  crewRunPilotShare: 'crewRunPilotShare',
  turfWarWon: 'turfWarWon',
  crewTradeCommission: 'crewTradeCommission',
  sandboxGrant: 'sandboxGrant',
} as const;

/** Ledger amounts summed per category (whole cents). */
export interface LedgerCategoryTotal {
  category: string;
  amountCents: number;
}

export interface LedgerReplay {
  cashUsd: number;
  crashDebtUsd: number;
  /** Categories this version doesn't know; their rows are left out of cash and debt. */
  unknownCategories: string[];
}

const CASH_CATEGORIES: ReadonlySet<string> = new Set([
  LEDGER_CATEGORIES.careerStart,
  LEDGER_CATEGORIES.runPayout,
  LEDGER_CATEGORIES.tutorialReward,
  LEDGER_CATEGORIES.aircraftRent,
  LEDGER_CATEGORIES.crashPenalty,
  LEDGER_CATEGORIES.rentalDamage,
  LEDGER_CATEGORIES.aircraftRepair,
  LEDGER_CATEGORIES.aircraftSale,
  LEDGER_CATEGORIES.aircraftPurchase,
  LEDGER_CATEGORIES.travelFare,
  LEDGER_CATEGORIES.aircraftFerry,
  LEDGER_CATEGORIES.loanDrawn,
  LEDGER_CATEGORIES.loanRepayExtra,
  LEDGER_CATEGORIES.rewardCard,
  LEDGER_CATEGORIES.tradePurchase,
  LEDGER_CATEGORIES.tradeSale,
  LEDGER_CATEGORIES.tradeCleanup,
  LEDGER_CATEGORIES.crewRecruit,
  LEDGER_CATEGORIES.labBuild,
  LEDGER_CATEGORIES.labUpgrade,
  LEDGER_CATEGORIES.labUpkeep,
  LEDGER_CATEGORIES.labRelocate,
  LEDGER_CATEGORIES.labRefund,
  LEDGER_CATEGORIES.safehousePurchase,
  LEDGER_CATEGORIES.safehouseSale,
  LEDGER_CATEGORIES.crewRunSale,
  LEDGER_CATEGORIES.turfWarWon,
  LEDGER_CATEGORIES.crewTradeCommission,
  LEDGER_CATEGORIES.sandboxGrant,
]);
const DEBT_CATEGORIES: ReadonlySet<string> = new Set([LEDGER_CATEGORIES.crashDebt, LEDGER_CATEGORIES.crashDebtRepayment]);
/** Known categories that move neither cash nor crash debt (payout money that went to the loan; M6: the crew's wage cut, a crew pilot's share). */
const LOAN_ONLY_CATEGORIES: ReadonlySet<string> = new Set([
  LEDGER_CATEGORIES.loanRepayAuto,
  LEDGER_CATEGORIES.loanWipedByCard,
  LEDGER_CATEGORIES.crewWages,
  LEDGER_CATEGORIES.crewRunPilotShare,
]);

/** Cash and crash debt from the ledger's per-category totals (the ledger alone; no implicit starting cash). */
export function replayLedger(totals: readonly LedgerCategoryTotal[]): LedgerReplay {
  let cashCents = 0;
  let debtLedgerCents = 0;
  const unknownCategories: string[] = [];
  for (const t of totals) {
    if (CASH_CATEGORIES.has(t.category)) cashCents += t.amountCents;
    else if (DEBT_CATEGORIES.has(t.category)) debtLedgerCents += t.amountCents;
    else if (!LOAN_ONLY_CATEGORIES.has(t.category)) unknownCategories.push(t.category);
  }
  // 0 - x, not -x: an empty debt is +0, never -0.
  return { cashUsd: cashCents / 100, crashDebtUsd: (0 - debtLedgerCents) / 100, unknownCategories };
}

/** The careerStart grant for a new career, whole cents (0 = no ledger row). */
export function careerStartGrantCents(cfg: Pick<Balance, 'career'> = DEFAULT_RUN_CONFIG): number {
  return Math.round(cfg.career.startingCashUsd * 100);
}

/** The career totals after the careerStart grant reached cash. */
export function withCareerStartGrant(career: CareerTotals, grantCents: number): CareerTotals {
  if (grantCents === 0) return career;
  return { ...career, cashUsd: (Math.round(career.cashUsd * 100) + grantCents) / 100 };
}

/** Career totals as stored (the cash and debt figures are a cross-check against the ledger). */
export interface SavedCareerTotals {
  totalXp: number;
  level: number;
  cashCents: number;
  crashDebtCents: number;
}

/** The persisted part of an active run. JSON-safe. */
export interface SavedRun {
  active: ActiveRun;
  /** Completed flights of the run so far (fuel stops, crashed flights). */
  legs: RunFlightRecord[];
}

/** What the host read from player.db. `run` is the parsed JSON of the saved run (validated here). */
export interface SavedCareer {
  totals: SavedCareerTotals | null;
  run: unknown;
  /** The open loan as read (validated here with parseLoan); absent or null without one (M2 Loan app). */
  loan?: unknown;
}

/** What to store for the career totals. */
export function savedTotalsOf(career: CareerTotals): SavedCareerTotals {
  return {
    totalXp: career.totalXp,
    level: career.level,
    cashCents: Math.round(career.cashUsd * 100),
    crashDebtCents: Math.round(career.crashDebtUsd * 100),
  };
}

/** What to store for the active run (only the fields the engine reads), or null without one. */
export function savedRunOf(state: RunEngineState): SavedRun | null {
  if (!state.active) return null;
  return { active: state.active, legs: state.legs.map(pickFlightRecord) };
}

/** The flight that was in progress when the app closed: not tracked, so the run is "Not timed". */
export const IN_FLIGHT_AT_SHUTDOWN: Readonly<RunFlightRecord> = Object.freeze({
  takeoffAtMs: null,
  takeoffPosition: null,
  landingAtMs: null,
  onBlockAtMs: null,
  simAirborneSec: 0,
  fuelAtTakeoffKg: null,
  fuelAtLandingKg: null,
  touchdown: null,
  crash: null,
  notTracked: true,
});

export interface RestoredCareer {
  state: RunEngineState;
  /**
   * How the active run came back: `none`; `accepted` (it was on the ground);
   * `inFlight` (a flight was in progress: restored as accepted, Not timed);
   * `dropped` (the saved run was malformed).
   */
  run: 'none' | 'accepted' | 'inFlight' | 'dropped';
  /** What didn't add up (for the log). Empty when everything matched. */
  issues: string[];
}

/** Rebuilds the engine state from what was saved and the ledger (see the module rules). */
export function restoreRunState(saved: SavedCareer, ledger: LedgerReplay, cfg: RunConfig = DEFAULT_RUN_CONFIG): RestoredCareer {
  const issues: string[] = [];
  const base = initialRunState(cfg);
  for (const c of ledger.unknownCategories) issues.push(`ledger category "${c}" is unknown; left out of cash and debt`);

  const t = saved.totals;
  let totalXp = 0;
  let storedLevel = 1;
  if (t) {
    if (isWholeNonNegative(t.totalXp)) totalXp = t.totalXp;
    else issues.push(`stored totalXp ${t.totalXp} is invalid; using 0`);
    if (isWholeNonNegative(t.level) && t.level >= 1) storedLevel = Math.min(t.level, cfg.levels.maxLevel);
    else issues.push(`stored level ${t.level} is invalid; using the level from totalXp`);
    if (t.cashCents !== Math.round(ledger.cashUsd * 100)) {
      issues.push(`stored cash ${t.cashCents / 100} USD differs from the ledger's ${ledger.cashUsd} USD; using the ledger`);
    }
    if (t.crashDebtCents !== Math.round(ledger.crashDebtUsd * 100)) {
      issues.push(`stored crash debt ${t.crashDebtCents / 100} USD differs from the ledger's ${ledger.crashDebtUsd} USD; using the ledger`);
    }
  }
  const derived = levelFromTotalXp(totalXp, cfg).level;
  if (t && storedLevel !== derived) {
    issues.push(`stored level ${storedLevel} differs from L${derived} for ${totalXp} XP; keeping L${Math.max(storedLevel, derived)}`);
  }
  if (ledger.crashDebtUsd < 0) issues.push(`the ledger shows negative crash debt (${ledger.crashDebtUsd} USD)`);

  let loan: Loan | null = null;
  if (saved.loan !== undefined && saved.loan !== null) {
    loan = parseLoan(saved.loan);
    if (!loan) issues.push('the saved loan is malformed; not loaded (its row is kept unchanged in player.db)');
  }
  const career: CareerTotals = {
    cashUsd: ledger.cashUsd,
    crashDebtUsd: ledger.crashDebtUsd,
    totalXp,
    level: Math.max(storedLevel, derived),
    // Absent (not null) without a loan, like a career that never borrowed.
    ...(loan ? { loan } : {}),
  };

  if (saved.run === null || saved.run === undefined) return { state: { ...base, career }, run: 'none', issues };
  const run = parseSavedRun(saved.run);
  if (!run) {
    issues.push('the saved active run is malformed; dropped');
    return { state: { ...base, career }, run: 'dropped', issues };
  }
  const inFlight = run.active.status === 'airborne' || run.active.status === 'landed';
  // Radar heat (M3 task 4c): a restart mid-flight makes tracking invalid unless already spotted (§10 [C]).
  const radarWatch = inFlight && run.active.radarWatch ? radarOnRestoreInFlight(run.active.radarWatch) : run.active.radarWatch;
  const restored: ActiveRun = { ...run.active, status: 'accepted', ...(radarWatch ? { radarWatch } : {}) };
  return {
    state: {
      ...base,
      career,
      // The heat call (M3 task 4d): after a restart in flight the watch is invalid or SPOTTED, so an open call lapses.
      active: inFlight ? expireHeatCall(restored) : restored,
      legs: inFlight ? [...run.legs, { ...IN_FLIGHT_AT_SHUTDOWN }] : run.legs,
    },
    run: inFlight ? 'inFlight' : 'accepted',
    issues,
  };
}

// ---- validation of loaded JSON ----

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isStr(v: unknown): v is string {
  return typeof v === 'string';
}
function isWholeNonNegative(v: unknown): v is number {
  return isNum(v) && Number.isInteger(v) && v >= 0;
}
function numOrNull(v: unknown): number | null | undefined {
  if (v === null || v === undefined) return null;
  return isNum(v) ? v : undefined;
}

const TIERS: readonly number[] = [1, 2, 3, 4, 5];
const CLASSES: readonly number[] = [1, 2, 3, 4, 5, 6];
const RUN_STATUSES: readonly string[] = ['accepted', 'airborne', 'landed'] satisfies RunStatus[];
const CRASH_CAUSES: readonly string[] = ['hardLanding', 'midAir'] satisfies CrashCause[];

function parseAirport(v: unknown): BoardAirport | null {
  if (!isRec(v)) return null;
  const { ident, code, name, latDeg, lonDeg } = v;
  if (!isStr(ident) || !isStr(code) || !isStr(name) || !isNum(latDeg) || !isNum(lonDeg)) return null;
  return { ident, code, name, latDeg, lonDeg };
}

/** A BoardJob from loaded JSON, or null when any field is missing or of the wrong type. */
export function parseBoardJob(v: unknown): BoardJob | null {
  if (!isRec(v)) return null;
  const origin = parseAirport(v['origin']);
  const destination = parseAirport(v['destination']);
  const { id, slot, starter, tier, commodityId, cargoKg, requiredClass, distanceNm, payoutUsd, xp, payVariance, validation } = v;
  if (!origin || !destination) return null;
  if (!isStr(id) || !isNum(slot) || typeof starter !== 'boolean' || !isStr(commodityId)) return null;
  if (!isNum(tier) || !TIERS.includes(tier) || !isNum(requiredClass) || !CLASSES.includes(requiredClass)) return null;
  if (!isNum(cargoKg) || !isNum(distanceNm) || !isNum(payoutUsd) || !isNum(xp) || !isNum(payVariance)) return null;
  if (validation !== 'msfs' && validation !== 'notValidated') return null;
  const region = v['destinationRegion'];
  const regionTag = isRec(region) && isStr(region['id']) && isStr(region['name']) ? { id: region['id'], name: region['name'] } : null;
  // Modifier (M3): optional; older saves have none, and [D] a malformed or unknown one is dropped (the job is kept).
  const modifier = v['modifier'] === undefined ? null : parseJobModifier(v['modifier']);
  // Pickup Run (M3 task 3a): optional; [D] a malformed pickup drops the job (it can't be flown without one).
  const pickup = v['pickup'] === undefined ? null : parseAirport(v['pickup']);
  if (v['pickup'] !== undefined && !pickup) return null;
  // Runway lighting (M3 task 3b): optional; older saves have none, and an unknown value is dropped (reads as unknown).
  const destinationLighting = parseLighting(v['destinationLighting']);
  const pickupLighting = pickup ? parseLighting(v['pickupLighting']) : null;
  // Watched job (M3 task 4b): optional; older saves have none, and [D] a malformed block is dropped (the job is kept, unwatched).
  const radar = parseJobRadar(v['radar']);
  // Trade run (M4 item 3): optional; [D] a malformed one drops the job (a payout-0 job must not fly as a board job).
  const tradeRaw = v['trade'];
  const trade = isRec(tradeRaw) && isStr(tradeRaw['ownedAircraftId']) ? { ownedAircraftId: tradeRaw['ownedAircraftId'] } : null;
  if (tradeRaw !== undefined && !trade) return null;
  // Terrain (M3 item 3c): optional; older saves have none, and [D] a malformed block is dropped (the job is kept, no chips).
  const terrain = v['terrain'] === undefined ? null : parseJobTerrain(v['terrain']);
  // Shared route (M9 2c-ii): optional; [D] a malformed one is dropped (the job id still names the route).
  const sharedRaw = v['sharedRoute'];
  const sharedRoute = isRec(sharedRaw) && isStr(sharedRaw['code']) ? { code: sharedRaw['code'] } : null;
  // Contested (M5 item 3c): optional; [D] a malformed block is dropped (the job keeps its price, which already includes it).
  const contested = parseJobContested(v['contested']);
  // Hit (M5 item 4): optional; [D] a malformed one drops the job (its fixed payout must not fly as a cargo job).
  const hit = v['hit'] === undefined ? null : parseJobHit(v['hit']);
  if (v['hit'] !== undefined && !hit) return null;
  return {
    id,
    slot,
    starter,
    tier: tier as JobTier,
    commodityId,
    cargoKg,
    requiredClass: requiredClass as JobClass,
    origin,
    destination,
    distanceNm,
    payoutUsd,
    xp,
    payVariance,
    validation,
    // Region tag (M2 2e-1): optional; older saves have none, and a malformed one is dropped.
    ...(regionTag ? { destinationRegion: regionTag } : {}),
    ...(modifier ? { modifier } : {}),
    ...(pickup ? { pickup } : {}),
    ...(pickupLighting ? { pickupLighting } : {}),
    ...(destinationLighting ? { destinationLighting } : {}),
    ...(radar ? { radar } : {}),
    ...(trade ? { trade } : {}),
    ...(terrain ? { terrain } : {}),
    ...(sharedRoute ? { sharedRoute } : {}),
    ...(contested ? { contested } : {}),
    ...(hit ? { hit } : {}),
  };
}

/** A saved job's hit (M5 item 4): rival, rank, target and effect; null when malformed. */
function parseJobHit(v: unknown): JobHit | null {
  if (!isRec(v)) return null;
  const { rivalId, rivalName, rank, targetName, effect } = v;
  if (!isStr(rivalId) || !isStr(rivalName) || !isStr(targetName) || !isStr(rank) || !isHitRank(rank) || !isRec(effect)) return null;
  const { reach, loss, airports } = effect;
  if (!isStr(reach) || !isHitReach(reach) || !isNum(loss) || loss < 0) return null;
  if (airports !== undefined && (!isNum(airports) || airports < 1)) return null;
  return {
    rivalId,
    rivalName,
    rank: rank as JobHit['rank'],
    targetName,
    effect: { reach: reach as JobHit['effect']['reach'], loss, ...(airports !== undefined ? { airports } : {}) },
  };
}

/** A saved job's contested block (M5 item 3c): codes and a multiplier ≥ 1; null when absent or malformed. */
function parseJobContested(v: unknown): JobContested | null {
  if (!isRec(v)) return null;
  const { codes, multiplier } = v;
  if (!Array.isArray(codes) || codes.length === 0 || !codes.every(isStr) || !isNum(multiplier) || multiplier < 1) return null;
  return { codes: [...codes], multiplier };
}

function parseJobRadar(v: unknown): JobRadar | null {
  if (!isRec(v)) return null;
  const { siteCode, siteName, centre, radiusNm, type } = v;
  if (!isStr(siteCode) || !isStr(siteName) || !isNum(radiusNm) || radiusNm <= 0 || !isRec(centre)) return null;
  const { latDeg, lonDeg } = centre;
  if (!isNum(latDeg) || !isNum(lonDeg)) return null;
  const ringType = RADAR_RING_TYPES.find((t) => t === type);
  if (ringType === undefined) return null;
  return { siteCode, siteName, centre: { latDeg, lonDeg }, radiusNm, type: ringType };
}

function parseLighting(v: unknown): RunwayLighting | null {
  return RUNWAY_LIGHTINGS.find((l) => l === v) ?? null;
}

/**
 * A Pickup Run's load state from loaded JSON. [D] A missing or malformed one
 * reads as `pending`: the pickup must be flown (again) before the job can
 * pay, so a damaged save never pays for a load it can't show.
 */
function parsePickupState(v: unknown): PickupRunState {
  if (isRec(v) && isStr(v['status']) && (PICKUP_STATUSES as readonly string[]).includes(v['status'])) {
    const atMs = numOrNull(v['atMs']);
    return { status: v['status'] as PickupStatus, atMs: atMs ?? null };
  }
  return { status: 'pending', atMs: null };
}

/** The RunFlightRecord fields of a flight (drops the tracker's extra fields). */
function pickFlightRecord(f: RunFlightRecord): RunFlightRecord {
  return {
    takeoffAtMs: f.takeoffAtMs,
    takeoffPosition: f.takeoffPosition ? { latDeg: f.takeoffPosition.latDeg, lonDeg: f.takeoffPosition.lonDeg } : null,
    landingAtMs: f.landingAtMs ?? null,
    onBlockAtMs: f.onBlockAtMs ?? null,
    simAirborneSec: f.simAirborneSec,
    fuelAtTakeoffKg: f.fuelAtTakeoffKg,
    fuelAtLandingKg: f.fuelAtLandingKg,
    touchdown: f.touchdown ? { vsFpm: f.touchdown.vsFpm, peakG: f.touchdown.peakG ?? null } : null,
    crash: f.crash ? { kind: f.crash.kind } : null,
    notTracked: f.notTracked,
  };
}

/** A flight record from loaded JSON, or null when malformed. */
export function parseFlightRecord(v: unknown): RunFlightRecord | null {
  if (!isRec(v)) return null;
  const takeoffAtMs = numOrNull(v['takeoffAtMs']);
  const landingAtMs = numOrNull(v['landingAtMs']);
  const onBlockAtMs = numOrNull(v['onBlockAtMs']);
  const fuelAtTakeoffKg = numOrNull(v['fuelAtTakeoffKg']);
  const fuelAtLandingKg = numOrNull(v['fuelAtLandingKg']);
  const { simAirborneSec, notTracked, touchdown, crash } = v;
  if (takeoffAtMs === undefined || landingAtMs === undefined || onBlockAtMs === undefined) return null;
  if (fuelAtTakeoffKg === undefined || fuelAtLandingKg === undefined) return null;
  // takeoffPosition arrived with the fuel-used grade (2026-12-01): missing (an older save) reads as null.
  let takeoffPosition: RunFlightRecord['takeoffPosition'] = null;
  const tp = v['takeoffPosition'];
  if (tp !== null && tp !== undefined) {
    if (!isRec(tp) || !isNum(tp['latDeg']) || !isNum(tp['lonDeg'])) return null;
    takeoffPosition = { latDeg: tp['latDeg'], lonDeg: tp['lonDeg'] };
  }
  if (!isNum(simAirborneSec) || simAirborneSec < 0 || typeof notTracked !== 'boolean') return null;
  let td: RunFlightRecord['touchdown'] = null;
  if (touchdown !== null && touchdown !== undefined) {
    const vs = isRec(touchdown) ? numOrNull(touchdown['vsFpm']) : undefined;
    // peakG arrived with M2 task 2b: missing (an older save) reads as null.
    const peakG = isRec(touchdown) ? numOrNull(touchdown['peakG']) : undefined;
    if (vs === undefined || peakG === undefined) return null;
    td = { vsFpm: vs, peakG };
  }
  let cr: RunFlightRecord['crash'] = null;
  if (crash !== null && crash !== undefined) {
    if (!isRec(crash) || !isStr(crash['kind'])) return null;
    cr = { kind: crash['kind'] };
  }
  return { takeoffAtMs, takeoffPosition, landingAtMs, onBlockAtMs, simAirborneSec, fuelAtTakeoffKg, fuelAtLandingKg, touchdown: td, crash: cr, notTracked };
}

/**
 * The run's aircraft from loaded JSON, or null when malformed. The condition
 * snapshot arrived with M2 task 2b: [D] an owned run saved before it reads as
 * a new aircraft (100), a rental as null.
 */
function parseRunAircraft(v: unknown): RunAircraft | null {
  if (!isRec(v)) return null;
  const { catalogId, ownedAircraftId, rentUsd } = v;
  if (!isStr(catalogId) || !(ownedAircraftId === null || isStr(ownedAircraftId)) || !isNum(rentUsd) || rentUsd < 0) return null;
  const raw = v['condition'];
  let condition: RunAircraft['condition'] = null;
  if (raw !== undefined && raw !== null) {
    condition = parseCondition(raw);
    if (!condition) return null;
  } else if (raw === undefined && ownedAircraftId !== null) {
    condition = { ...NEW_CONDITION };
  }
  return { catalogId, ownedAircraftId, rentUsd, condition };
}

/**
 * An ActiveRun from loaded JSON, or null when malformed. A missing
 * firstTakeoffAtMs reads as null. The aircraft (M2) is optional: runs saved
 * before it have none, and [D] a malformed one is dropped while the run is
 * kept (only an owned aircraft's move on completion depends on it).
 */
export function parseActiveRun(v: unknown): ActiveRun | null {
  if (!isRec(v)) return null;
  const job = parseBoardJob(v['job']);
  const firstTakeoffAtMs = numOrNull(v['firstTakeoffAtMs']);
  const { acceptedAtMs, forced, status, crashed, stopsEnRoute } = v;
  if (!job || !isNum(acceptedAtMs) || typeof forced !== 'boolean' || typeof crashed !== 'boolean') return null;
  if (!isStr(status) || !RUN_STATUSES.includes(status)) return null;
  if (!isWholeNonNegative(stopsEnRoute) || firstTakeoffAtMs === undefined) return null;
  const run: ActiveRun = { job, acceptedAtMs, forced, status: status as RunStatus, crashed, stopsEnRoute, firstTakeoffAtMs };
  const aircraft = v['aircraft'] === undefined ? null : parseRunAircraft(v['aircraft']);
  // In-sim failures (M2): optional; a malformed entry is dropped, the run kept.
  const failures = Array.isArray(v['failures']) ? (v['failures'] as unknown[]).map(parseRunFailure).filter((f): f is RunFailure => f !== null) : [];
  // Modifier watch (M3): present exactly when the job has a modifier. [D] A missing or malformed
  // one can't be trusted, so the modifier reads as failed (notTracked); the run is kept.
  const modifierWatch = job.modifier ? (parseModifierWatch(v['modifierWatch']) ?? { ...INITIAL_MODIFIER_WATCH, failed: 'notTracked' as const }) : null;
  // Divert call (M3): optional; [D] a malformed one is dropped and the run kept (no call; an accepted divert's
  // destination is already on the job, only its cash multiplier is lost).
  const divert = v['divert'] === undefined ? null : parseDivertState(v['divert']);
  // Scripted operation (M3 task 2b): optional; [D] a malformed one reads as failed (notTracked), the job kept.
  const template = v['template'] === undefined ? null : parseTemplateState(v['template']);
  // Pickup Run (M3 task 3a): present exactly when the job has a pickup (see parsePickupState).
  const pickup = job.pickup ? parsePickupState(v['pickup']) : null;
  // Career mode at accept (M3 task 4a): optional; runs saved before it have none and read as Normal.
  // [D] An unknown value is dropped the same way (Normal: the milder crash rule, never a harsher one than accepted).
  const modeAtAccept = isCareerMode(v['modeAtAccept']) ? v['modeAtAccept'] : null;
  // Radar heat (M3 task 4c): present exactly when the job carries a ring. [D] A missing or malformed
  // block reads as invalid (not tracked), so a damaged save never takes the spotted cut.
  const radarWatch = job.radar ? parseRadarWatch(v['radarWatch']) : null;
  // Heat call (M3 task 4d): optional, and only with a ring. [D] A malformed one reads as already offered.
  const heatCall = job.radar && v['heatCall'] !== undefined ? parseHeatCallState(v['heatCall']) : null;
  // Fly Any Class at accept (M8 sandbox): optional; [D] anything but true reads as off (the stricter class line).
  const anyClassAtAccept = v['anyClassAtAccept'] === true;
  // An off-field drop's touchdown (2026-12-02): optional, only on such a job; [D] a malformed one reads as absent
  // (the landing is then judged at the stop alone).
  const td = v['offFieldTouchdown'];
  const offFieldTouchdown =
    job.modifier?.id === 'offField' && isRec(td) && isNum(td['latDeg']) && isNum(td['lonDeg']) && Math.abs(td['latDeg']) <= 90 && Math.abs(td['lonDeg']) <= 180
      ? { latDeg: td['latDeg'], lonDeg: td['lonDeg'] }
      : null;
  return {
    ...run,
    ...(aircraft ? { aircraft } : {}),
    ...(failures.length > 0 ? { failures } : {}),
    ...(modifierWatch ? { modifierWatch } : {}),
    ...(divert ? { divert } : {}),
    ...(template ? { template } : {}),
    ...(pickup ? { pickup } : {}),
    ...(modeAtAccept ? { modeAtAccept } : {}),
    ...(radarWatch ? { radarWatch } : {}),
    ...(heatCall ? { heatCall } : {}),
    ...(anyClassAtAccept ? { anyClassAtAccept: true as const } : {}),
    ...(offFieldTouchdown ? { offFieldTouchdown } : {}),
  };
}

/** A SavedRun from loaded JSON, or null when malformed (any bad leg drops the run). */
export function parseSavedRun(v: unknown): SavedRun | null {
  if (!isRec(v) || !Array.isArray(v['legs'])) return null;
  const active = parseActiveRun(v['active']);
  if (!active) return null;
  const legs: RunFlightRecord[] = [];
  for (const raw of v['legs'] as unknown[]) {
    const leg = parseFlightRecord(raw);
    if (!leg) return null;
    legs.push(leg);
  }
  return { active, legs };
}

/** True when `cause` is a crash cause this version knows. */
export function isCrashCause(cause: unknown): cause is CrashCause {
  return isStr(cause) && CRASH_CAUSES.includes(cause);
}
