/**
 * Labs and safehouses (M7 item 1; deep dive §9 "Labs & production" [C/S],
 * §7 lab rows [C]). Pure: the host keeps the LabsState in memory, runs the
 * catch-up on its 1-minute tick and writes each change to player.db in the
 * same transaction as the money and the stash it moved. Every number comes
 * from balance.labs; the lines and products from content LAB_LINES; the
 * levels from the unlock ladder.
 *
 * Rules ([C] from the spec unless marked):
 * - The Lab tab opens at `tab.lab`; each line at `lab.lineN`. Build only at
 *   your current airport, which you must control, with cash ([D] cash only:
 *   never into debt; [D] not during a run, when "where you stand" is the
 *   run's). One of each line per airport; lines share airports; no cap.
 * - Line 4 needs a safehouse at the airport; it can't be relocated or
 *   demolished: selling the safehouse removes it ([D] with the usual 50%
 *   refund, finished batches into the stash first).
 * - Tiers 1–3: build T1, upgrade twice ([D] anywhere, any time; the batch in
 *   progress carries on at the new tier). Each upgrade raises yield and upkeep.
 * - Production: a batch every batchHours of real time into the stash at the
 *   lab's airport; no inputs. Periods are aligned to the lab's periodStartMs.
 * - Upkeep per batch = round(base units × the product's base price ×
 *   upkeepShareOfValue) ([D] value at base price, before yield modifiers),
 *   charged when the batch lands, cash first, the shortfall as crash debt.
 *   [D] A batch's goods carry that upkeep as their cost basis (what they cost
 *   you), so upkeep leaves net worth unchanged and a sale's profit is net of it.
 * - Yield per batch = base × (1 + territory lab bonus + Σ foremen) + the
 *   hold's extra units (Fortified +1). [D] The two shares add; the fraction of
 *   a unit carries to the next batch (carryUnits), so nothing is lost to
 *   rounding. [D] A catch-up uses the modifiers in force when it runs.
 * - Pause: makes nothing, keeps the territory lock, costs round(upkeep ×
 *   pausedUpkeepShare) every period, and throws the batch in progress away
 *   (the period restarts). Resume starts a fresh batch. [D] A paused lab's
 *   period that hasn't run in full costs nothing.
 * - Offline catch-up: at most catchUpCapHours. [D] A period that ended at or
 *   before now − the cap is lost: no output and no upkeep. Within the cap,
 *   ticking stepwise gives exactly what one catch-up gives.
 * - Relocate: a flat fee to any discovered airport (not the same airport, not
 *   where that line already runs). The stash stays behind. [D] The batch in
 *   progress is thrown away (a fresh period starts there); a paused lab stays
 *   paused. The old airport's lock is released unless another lab is there
 *   (labCodes is recomputed from the labs).
 * - Demolish: refunds round(invested × demolishRefundShare), crash debt
 *   first. The host runs the catch-up first, so finished batches are in the
 *   stash. Can't be undone.
 * - Turf wars (M5 3b) [D]: no lab is built or moved to, and no safehouse
 *   bought at, an airport under a turf war ('contested'): the pin would read
 *   your side at 100 and win the war outright. Wars read your side without
 *   the pin anyway (rivals/wars.ts), so a stale one can't be won by a lab.
 * - Territory lock (§7): the lab airports (labCodes, paused ones too) are
 *   pinned at 100 for you and can't be pushed by rivals (territory/
 *   influence.ts, rivals/tick.ts read them; turf wars never target them,
 *   rivals/wars.ts). [D] So once built a lab never loses control.
 * - Release [D] (provisional; the user decides the final rule): a lab leaves
 *   nothing lasting behind. Under the pin the player's stored entry keeps the
 *   value it would have without the lab: runs flown there add their normal
 *   gains to it, rival hits and landing grace apply, and it decays at the
 *   normal rate (territory/influence.ts unpinnedInfluenceAt). When the last
 *   lab at a field goes (torn down, moved away, removed with its safehouse),
 *   labReleaseInfluence materialises that entry at the moment of release and
 *   the host writes it in the same commit as the removal (RunCommit.influence),
 *   so the field reads what it would have read without the lab.
 * - Lab goods are always sellable (§9 [C]): market/lab-buyers.ts adds a
 *   sell-only buyer when no discovered field would take a lab's product.
 * - The lab reward card (§11 saved card; content REWARD_CARDS): labCardBatches
 *   completes every running lab's batch in progress now (see there).
 * - Safehouses (§9, §11 Safehouses app): from `feature.stashHouses`; bought
 *   where you stand, in a country your faction has an offer for, at the
 *   offer's level and price ([D] one per country; not during a run; cash
 *   only). They resell at safehouseResaleShare ([D] from anywhere, crash debt
 *   first, like an aircraft sale).
 * - Value for net worth [D]: a lab at its refund now, a safehouse at its
 *   resale (what you would get, like aircraft at resale).
 */
import {
  balance,
  commodityById,
  LAB_LINES,
  LAB_TAB_UNLOCK_ID,
  labLineDef,
  SAFEHOUSE_UNLOCK_ID,
  safehouseOffersOf,
  unlockById,
  type Balance,
  type Commodity,
  type LabLineDef,
} from '@smuggler/content';
import {
  LAB_LINE_NUMBERS,
  LAB_STATUSES,
  LAB_TIERS,
  PLAYER_INFLUENCE_ID,
  type CargoLine,
  type CargoState,
  type InfluenceEntry,
  type Lab,
  type LabBlock,
  type LabCardBatchView,
  type LabFailure,
  type LabLine,
  type LabLineView,
  type LabsState,
  type LabsView,
  type LabTier,
  type LabView,
  type LabYieldView,
  type MapLabsAtField,
  type Safehouse,
  type SafehouseBlock,
  type SafehouseFailure,
  type SafehouseOfferView,
  type SafehouseView,
} from '@smuggler/shared';
import { uniqueId } from '../aircraft/showroom.js';
import { addLines, stashOf, withStash } from '../cargo/cargo.js';
import { LEDGER_CATEGORIES as L } from '../career/save.js';
import { applyCrashPenalty, type CareerMoney } from '../run/crash.js';
import { DEFAULT_TERRITORY_CONFIG, unpinnedInfluenceAt, type DecayContext, type TerritoryConfig } from '../territory/influence.js';

/** The balance block the lab rules read. Tests may pass a modified copy. */
export type LabsConfig = Pick<Balance, 'labs'>;

export const DEFAULT_LABS_CONFIG: LabsConfig = { labs: balance.labs };

/** Id prefixes (the Finances app tells lab and safehouse ledger refs apart by them). */
export const LAB_ID_PREFIX = 'lab-';
export const SAFEHOUSE_ID_PREFIX = 'safehouse-';

export const EMPTY_LABS: LabsState = { labs: [], safehouses: [] };

/** Unit conversion (not a gameplay number). */
const HOUR_MS = 3_600_000;
/** Float slack when a carried fraction adds up to a whole unit. */
const UNIT_EPSILON = 1e-9;
const MAX_TIER: LabTier = 3;

const toCents = (usd: number): number => Math.round(usd * 100);
const fromCents = (cents: number): number => cents / 100;

function ladderLevel(id: string): number {
  const entry = unlockById(id);
  if (!entry) throw new Error(`unlock ladder has no ${id}`);
  return entry.level;
}

/** The level the Lab tab opens at (`tab.lab`, §1 [C] L16). */
export function labTabLevel(): number {
  return ladderLevel(LAB_TAB_UNLOCK_ID);
}

/** The level safehouses open at (`feature.stashHouses`, §1 [C] L25). */
export function safehouseLevel(): number {
  return ladderLevel(SAFEHOUSE_UNLOCK_ID);
}

function lineDef(line: LabLine): LabLineDef {
  const def = labLineDef(line);
  if (!def) throw new Error(`no lab line ${line}`);
  return def;
}

/** The level a line opens at (`lab.lineN`, §1 [C] 16 / 25 / 34 / 36). */
export function labLineLevel(line: LabLine): number {
  return ladderLevel(lineDef(line).unlockId);
}

/** The good a line's batches are. */
export function labProductOf(line: LabLine): Commodity {
  const id = lineDef(line).productId;
  const c = commodityById(id);
  if (!c) throw new Error(`lab line ${line}: unknown product ${id}`);
  return c;
}

/** A batch period, ms. */
export function labBatchMs(cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  return cfg.labs.batchHours * HOUR_MS;
}

export function labBaseUnits(line: LabLine, tier: LabTier, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  return cfg.labs.lines[line].unitsPerBatch[tier];
}

/** Upkeep per batch, whole USD (see the module rules). */
export function labUpkeepUsd(line: LabLine, tier: LabTier, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  return Math.round(labBaseUnits(line, tier, cfg) * labProductOf(line).basePriceUsd * cfg.labs.upkeepShareOfValue);
}

/** A paused lab's upkeep per period, whole USD. */
export function labPausedUpkeepUsd(line: LabLine, tier: LabTier, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  return Math.round(labUpkeepUsd(line, tier, cfg) * cfg.labs.pausedUpkeepShare);
}

export function labBuildCostUsd(line: LabLine, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  return cfg.labs.lines[line].buildUsd;
}

/** The cost of the next tier; null at the top. */
export function labUpgradeCostUsd(line: LabLine, tier: LabTier, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number | null {
  if (tier >= MAX_TIER) return null;
  return cfg.labs.lines[line].upgradeUsd[(tier + 1) as 2 | 3];
}

/** The flat relocation fee; null when the line can't be moved or demolished (line 4). */
export function labRelocateFeeUsd(line: LabLine, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number | null {
  if (lineDef(line).needsSafehouse) return null;
  return cfg.labs.lines[line].relocateFeeUsd;
}

/** What tearing the lab down pays (see the module rules), whole USD. */
export function labRefundUsd(lab: Pick<Lab, 'investedUsd'>, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  return Math.round(lab.investedUsd * cfg.labs.demolishRefundShare);
}

/** What selling the safehouse pays, whole USD. */
export function safehouseResaleUsd(s: Pick<Safehouse, 'priceUsd'>, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  return Math.round(s.priceUsd * cfg.labs.safehouseResaleShare);
}

/** Every lab for net worth: at its refund now ([D], see the module rules). */
export function labsValueUsd(state: Pick<LabsState, 'labs'>, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  let cents = 0;
  for (const lab of state.labs) cents += toCents(labRefundUsd(lab, cfg));
  return fromCents(cents);
}

/** Every safehouse for net worth: at its resale ([D]). */
export function safehousesValueUsd(state: Pick<LabsState, 'safehouses'>, cfg: LabsConfig = DEFAULT_LABS_CONFIG): number {
  let cents = 0;
  for (const s of state.safehouses) cents += toCents(safehouseResaleUsd(s, cfg));
  return fromCents(cents);
}

/** The lab airports (paused labs too), sorted: the territory lock (influence pinning, no rival pushes). */
export function labCodesOf(state: Pick<LabsState, 'labs'>): string[] {
  return [...new Set(state.labs.map((l) => l.code))].sort();
}

/**
 * The release rule [D] (see the module notes): the airports `after` no longer
 * pins (the last lab there went) and the player's stored entry at each,
 * materialised at `nowMs` from its value without the lab, for the host to
 * write in the same commit as the removal. A field with no entry of yours
 * returns nothing (it reads 0 once released). `ctx`: the decay context
 * (its own labCodes are ignored).
 */
export function labReleaseInfluence(
  entries: readonly InfluenceEntry[],
  before: Pick<LabsState, 'labs'>,
  after: Pick<LabsState, 'labs'>,
  nowMs: number,
  ctx: DecayContext,
  cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG,
): InfluenceEntry[] {
  const kept = new Set(labCodesOf(after));
  const released = labCodesOf(before).filter((code) => !kept.has(code));
  const out: InfluenceEntry[] = [];
  for (const code of released) {
    const e = entries.find((x) => x.code === code && x.factionId === PLAYER_INFLUENCE_ID);
    if (!e) continue;
    out.push({ ...e, value: unpinnedInfluenceAt(e, nowMs, { ...ctx, labCodes: [code] }, cfg), asOfMs: nowMs });
  }
  return out;
}

/** True when a safehouse of yours stands at the airport. */
export function hasSafehouseAt(state: Pick<LabsState, 'safehouses'>, code: string): boolean {
  return state.safehouses.some((s) => s.code === code);
}

/** The Map airport panel's lab block for a field. */
export function labsAtField(state: LabsState, code: string): MapLabsAtField {
  return {
    labs: state.labs
      .filter((l) => l.code === code)
      .sort((a, b) => a.line - b.line)
      .map((l) => ({ id: l.id, line: l.line, name: lineDef(l.line).name, tier: l.tier, status: l.status })),
    safehouse: hasSafehouseAt(state, code),
  };
}

// ---------------------------------------------------------------- yield

/** What changes a batch's yield (deep dive §9 "Yield modifiers"). */
export interface LabYieldMods {
  /** The territory bonus's labBonus (territory/bonus.ts). */
  territoryBonus: number;
  /** Σ foremen stationed at the airport (crew/bonuses.ts crewLabProductionBonus). */
  foremanBonus: number;
  /** Your hold's extra units per batch there (Fortified +1; territory perks labBatchExtraUnits). */
  extraUnits: number;
}

export const NO_YIELD_MODS: LabYieldMods = { territoryBonus: 0, foremanBonus: 0, extraUnits: 0 };

/** The lab's yield per batch now (see the module rules). */
export function labYieldOf(lab: Pick<Lab, 'line' | 'tier'>, mods: LabYieldMods, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabYieldView {
  const baseUnits = labBaseUnits(lab.line, lab.tier, cfg);
  const territoryBonus = Math.max(0, mods.territoryBonus);
  const foremanBonus = Math.max(0, mods.foremanBonus);
  const extraUnits = Math.max(0, mods.extraUnits);
  return { baseUnits, territoryBonus, foremanBonus, extraUnits, unitsPerBatch: baseUnits * (1 + territoryBonus + foremanBonus) + extraUnits };
}

// ---------------------------------------------------------------- catch-up

/** One batch that landed in a stash. */
export interface LabBatch {
  labId: string;
  code: string;
  commodityId: string;
  units: number;
  /** Its cost basis: the batch's upkeep, whole USD. */
  costUsd: number;
  /** When the period ended. */
  atMs: number;
}

/** One upkeep charge (a batch's, or a paused period's). */
export interface LabCharge {
  labId: string;
  paused: boolean;
  usd: number;
  atMs: number;
}

export interface LabCatchUp {
  labs: Lab[];
  batches: LabBatch[];
  charges: LabCharge[];
  /** Periods run (batches + paused periods). */
  periods: number;
  /** Periods lost to the cap. */
  skippedPeriods: number;
}

/** A batch's whole units and the fraction carried to the next one (see the module rules). */
function wholeUnits(carry: number, perBatch: number): { units: number; carry: number } {
  const total = carry + perBatch;
  const units = Math.floor(total + UNIT_EPSILON);
  return { units, carry: Math.max(0, Math.round((total - units) * 1e9) / 1e9) };
}

/**
 * Runs every period that ended by `nowMs` (see the module rules): batches and
 * upkeep for running labs, idle upkeep for paused ones; periods that ended at
 * or before now − the cap are skipped. Labs are returned with their period
 * start moved past the last whole period and the carried fraction updated.
 */
export function labCatchUp(labs: readonly Lab[], nowMs: number, modsOf: (lab: Lab) => LabYieldMods, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabCatchUp {
  const period = labBatchMs(cfg);
  const lostBefore = nowMs - cfg.labs.catchUpCapHours * HOUR_MS;
  const out: Lab[] = [];
  const batches: LabBatch[] = [];
  const charges: LabCharge[] = [];
  let periods = 0;
  let skippedPeriods = 0;
  for (const lab of labs) {
    const n = Math.floor((nowMs - lab.periodStartMs) / period);
    if (!(n > 0)) {
      out.push(lab);
      continue;
    }
    const paused = lab.status === 'paused';
    const upkeep = paused ? labPausedUpkeepUsd(lab.line, lab.tier, cfg) : labUpkeepUsd(lab.line, lab.tier, cfg);
    const perBatch = paused ? 0 : labYieldOf(lab, modsOf(lab), cfg).unitsPerBatch;
    const productId = labProductOf(lab.line).id;
    let carry = lab.carryUnits;
    for (let k = 1; k <= n; k++) {
      const atMs = lab.periodStartMs + k * period;
      if (atMs <= lostBefore) {
        skippedPeriods += 1;
        continue;
      }
      periods += 1;
      if (upkeep > 0) charges.push({ labId: lab.id, paused, usd: upkeep, atMs });
      if (paused) continue;
      const landed = wholeUnits(carry, perBatch);
      carry = landed.carry;
      if (landed.units > 0) batches.push({ labId: lab.id, code: lab.code, commodityId: productId, units: landed.units, costUsd: upkeep, atMs });
    }
    out.push({ ...lab, periodStartMs: lab.periodStartMs + n * period, carryUnits: carry });
  }
  return { labs: out, batches, charges, periods, skippedPeriods };
}

/** How many labs are running (not paused): the lab reward card needs one. */
export function runningLabCount(state: Pick<LabsState, 'labs'>): number {
  return state.labs.filter((l) => l.status === 'running').length;
}

/**
 * The lab reward card (§11 saved card [C] "completes every running lab batch
 * now"; M7): every RUNNING lab's batch in progress lands now as a full batch,
 * exactly like a batch at the end of its period: the yield per batch with the
 * modifiers now plus the carried fraction (whole units; the rest carries on),
 * the batch's upkeep charged and set as the goods' cost basis; a fresh period
 * starts now. Paused labs are untouched. The host runs the catch-up first, so
 * only the batch in progress is completed. Returns a LabCatchUp, so
 * applyLabCatchUp moves the money and the goods.
 */
export function labCardBatches(labs: readonly Lab[], nowMs: number, modsOf: (lab: Lab) => LabYieldMods, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabCatchUp {
  const out: Lab[] = [];
  const batches: LabBatch[] = [];
  const charges: LabCharge[] = [];
  let periods = 0;
  for (const lab of labs) {
    if (lab.status !== 'running') {
      out.push(lab);
      continue;
    }
    periods += 1;
    const upkeep = labUpkeepUsd(lab.line, lab.tier, cfg);
    const landed = wholeUnits(lab.carryUnits, labYieldOf(lab, modsOf(lab), cfg).unitsPerBatch);
    if (upkeep > 0) charges.push({ labId: lab.id, paused: false, usd: upkeep, atMs: nowMs });
    if (landed.units > 0) batches.push({ labId: lab.id, code: lab.code, commodityId: labProductOf(lab.line).id, units: landed.units, costUsd: upkeep, atMs: nowMs });
    out.push({ ...lab, periodStartMs: nowMs, carryUnits: landed.carry });
  }
  return { labs: out, batches, charges, periods, skippedPeriods: 0 };
}

/**
 * What the lab reward card would do now (the Tablet's USE preview): the
 * catch-up due first, then labCardBatches; one row per running lab, by field
 * then line, with its units and upkeep.
 */
export function labCardPreview(labs: readonly Lab[], nowMs: number, modsOf: (lab: Lab) => LabYieldMods, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabCardBatchView[] {
  const card = labCardBatches(labCatchUp(labs, nowMs, modsOf, cfg).labs, nowMs, modsOf, cfg);
  return card.labs
    .filter((l) => l.status === 'running')
    .sort((a, b) => a.code.localeCompare(b.code) || a.line - b.line)
    .map((lab) => {
      const product = labProductOf(lab.line);
      return {
        labId: lab.id,
        code: lab.code,
        labName: lineDef(lab.line).name,
        productId: product.id,
        productName: product.name,
        units: card.batches.find((b) => b.labId === lab.id)?.units ?? 0,
        upkeepUsd: card.charges.find((c) => c.labId === lab.id)?.usd ?? 0,
      };
    });
}

/** One ledger row a lab change writes (the host turns USD into cents). */
export interface LabLedgerRow {
  category: string;
  amountUsd: number;
  ref: string;
  atMs: number;
}

/**
 * A catch-up's money and goods: each lab's upkeep from cash, the shortfall as
 * crash debt (labUpkeep and crashDebt rows, ref the lab id), and the batches
 * into the stashes (cost basis: their upkeep). Labs in order.
 */
export function applyLabCatchUp<M extends CareerMoney>(career: M, cargo: CargoState, result: LabCatchUp, nowMs: number): { career: M; cargo: CargoState; ledger: LabLedgerRow[] } {
  let money = career;
  const ledger: LabLedgerRow[] = [];
  const perLab = new Map<string, number>();
  for (const c of result.charges) perLab.set(c.labId, (perLab.get(c.labId) ?? 0) + c.usd);
  for (const [labId, usd] of perLab) {
    const charged = applyCrashPenalty(money, usd);
    money = charged.career;
    if (charged.fromCashUsd > 0) ledger.push({ category: L.labUpkeep, amountUsd: -charged.fromCashUsd, ref: labId, atMs: nowMs });
    if (charged.debtAddedUsd > 0) ledger.push({ category: L.crashDebt, amountUsd: -charged.debtAddedUsd, ref: labId, atMs: nowMs });
  }
  let next = cargo;
  for (const b of result.batches) {
    next = withStash(next, b.code, addLines(stashOf(next, b.code), [{ commodityId: b.commodityId, units: b.units, costUsd: b.costUsd }]));
  }
  return { career: money, cargo: next, ledger };
}

// ---------------------------------------------------------------- commands

/** What decides whether a lab can be built where you stand. */
export interface LabAccess {
  hasCareer: boolean;
  level: number;
  runActive: boolean;
  /** Your current location's code; null when unknown. */
  locationCode: string | null;
  /** You (the player's own outfit) control your current location. */
  controlsLocation: boolean;
  /** A turf war is on at your current location (M5 3b); absent: none. */
  contested?: boolean;
}

/** Why building `line` where you stand is refused, or null (see the module rules; this order). */
export function labBuildBlockOf(state: LabsState, access: LabAccess, line: LabLine, cashUsd: number, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabBlock | null {
  if (!access.hasCareer) return 'noCareer';
  if (access.level < labTabLevel()) return 'tabLocked';
  if (access.level < labLineLevel(line)) return 'lineLocked';
  if (access.runActive) return 'runActive';
  const code = access.locationCode;
  if (code === null) return 'noLocation';
  if (access.contested === true) return 'contested';
  if (!access.controlsLocation) return 'notControlled';
  if (state.labs.some((l) => l.code === code && l.line === line)) return 'alreadyBuilt';
  if (lineDef(line).needsSafehouse && !hasSafehouseAt(state, code)) return 'needsSafehouse';
  if (cashUsd < labBuildCostUsd(line, cfg)) return 'cannotAfford';
  return null;
}

/** A command's result: the new career money, labs and ledger rows. */
export type LabCommandOutcome<M, F> = { ok: true; career: M; state: LabsState; ledger: LabLedgerRow[]; lab: Lab | null } | { ok: false; reason: F };

const spend = <M extends CareerMoney>(career: M, usd: number): M => ({ ...career, cashUsd: fromCents(toCents(career.cashUsd) - toCents(usd)) });

/** Proceeds pay crash debt first, the rest goes to cash (an aircraft sale's rule). */
function proceeds<M extends CareerMoney>(career: M, usd: number): { career: M; debtRepaidUsd: number; toCashUsd: number } {
  const debtRepaidUsd = Math.min(usd, Math.max(0, career.crashDebtUsd));
  const toCashUsd = usd - debtRepaidUsd;
  return {
    career: { ...career, cashUsd: fromCents(toCents(career.cashUsd) + toCents(toCashUsd)), crashDebtUsd: fromCents(toCents(career.crashDebtUsd) - toCents(debtRepaidUsd)) },
    debtRepaidUsd,
    toCashUsd,
  };
}

const withLab = (state: LabsState, lab: Lab): LabsState => ({ ...state, labs: [...state.labs.filter((l) => l.id !== lab.id), lab] });

/** Build a line where you stand (see the module rules): tier 1, running, a fresh batch; one labBuild row. */
export function buildLab<M extends CareerMoney>(
  input: { state: LabsState; career: M; access: LabAccess; line: LabLine; nowMs: number },
  cfg: LabsConfig = DEFAULT_LABS_CONFIG,
): LabCommandOutcome<M, LabFailure> {
  const block = labBuildBlockOf(input.state, input.access, input.line, input.career.cashUsd, cfg);
  if (block) return { ok: false, reason: block };
  const code = input.access.locationCode as string;
  const cost = labBuildCostUsd(input.line, cfg);
  const lab: Lab = {
    id: uniqueId(LAB_ID_PREFIX, input.nowMs, new Set(input.state.labs.map((l) => l.id))),
    line: input.line,
    tier: 1,
    code,
    status: 'running',
    periodStartMs: input.nowMs,
    carryUnits: 0,
    investedUsd: cost,
    builtAtMs: input.nowMs,
  };
  return {
    ok: true,
    career: spend(input.career, cost),
    state: withLab(input.state, lab),
    ledger: [{ category: L.labBuild, amountUsd: -cost, ref: lab.id, atMs: input.nowMs }],
    lab,
  };
}

/** Upgrade to the next tier from cash ([D] anywhere, any time; the batch in progress carries on). */
export function upgradeLab<M extends CareerMoney>(input: { state: LabsState; career: M; labId: string; nowMs: number }, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabCommandOutcome<M, LabFailure> {
  const lab = input.state.labs.find((l) => l.id === input.labId);
  if (!lab) return { ok: false, reason: 'notFound' };
  const cost = labUpgradeCostUsd(lab.line, lab.tier, cfg);
  if (cost === null) return { ok: false, reason: 'maxTier' };
  if (input.career.cashUsd < cost) return { ok: false, reason: 'cannotAfford' };
  const next: Lab = { ...lab, tier: (lab.tier + 1) as LabTier, investedUsd: lab.investedUsd + cost };
  return {
    ok: true,
    career: spend(input.career, cost),
    state: withLab(input.state, next),
    ledger: [{ category: L.labUpgrade, amountUsd: -cost, ref: lab.id, atMs: input.nowMs }],
    lab: next,
  };
}

/** Pause: the batch in progress is thrown away and an idle period starts. No money moves now. */
export function pauseLab(state: LabsState, labId: string, nowMs: number): { ok: true; state: LabsState; lab: Lab } | { ok: false; reason: LabFailure } {
  const lab = state.labs.find((l) => l.id === labId);
  if (!lab) return { ok: false, reason: 'notFound' };
  if (lab.status === 'paused') return { ok: false, reason: 'alreadyPaused' };
  const next: Lab = { ...lab, status: 'paused', periodStartMs: nowMs };
  return { ok: true, state: withLab(state, next), lab: next };
}

/** Resume: a fresh batch starts now. */
export function resumeLab(state: LabsState, labId: string, nowMs: number): { ok: true; state: LabsState; lab: Lab } | { ok: false; reason: LabFailure } {
  const lab = state.labs.find((l) => l.id === labId);
  if (!lab) return { ok: false, reason: 'notFound' };
  if (lab.status !== 'paused') return { ok: false, reason: 'notPaused' };
  const next: Lab = { ...lab, status: 'running', periodStartMs: nowMs };
  return { ok: true, state: withLab(state, next), lab: next };
}

/** Relocate to a discovered airport for the flat fee (see the module rules); one labRelocate row. */
export function relocateLab<M extends CareerMoney>(
  input: {
    state: LabsState;
    career: M;
    labId: string;
    destCode: string;
    discoveredCodes: readonly string[];
    nowMs: number;
    /** A turf war is on at this airport (M5 3b); absent: none anywhere. */
    contested?: (code: string) => boolean;
  },
  cfg: LabsConfig = DEFAULT_LABS_CONFIG,
): LabCommandOutcome<M, LabFailure> {
  const lab = input.state.labs.find((l) => l.id === input.labId);
  if (!lab) return { ok: false, reason: 'notFound' };
  const fee = labRelocateFeeUsd(lab.line, cfg);
  if (fee === null) return { ok: false, reason: 'cannotMove' };
  const dest = input.destCode.trim().toUpperCase();
  if (dest === lab.code.toUpperCase()) return { ok: false, reason: 'sameAirport' };
  const known = input.discoveredCodes.find((c) => c.toUpperCase() === dest);
  if (known === undefined) return { ok: false, reason: 'notDiscovered' };
  if (input.contested?.(known) === true) return { ok: false, reason: 'contested' };
  if (input.state.labs.some((l) => l.id !== lab.id && l.code === known && l.line === lab.line)) return { ok: false, reason: 'alreadyBuilt' };
  if (input.career.cashUsd < fee) return { ok: false, reason: 'cannotAfford' };
  const next: Lab = { ...lab, code: known, periodStartMs: input.nowMs };
  return {
    ok: true,
    career: spend(input.career, fee),
    state: withLab(input.state, next),
    ledger: [{ category: L.labRelocate, amountUsd: -fee, ref: lab.id, atMs: input.nowMs }],
    lab: next,
  };
}

/** The lab removed with its refund, crash debt first (crashDebtRepayment and labRefund rows, ref the lab id). */
function removeWithRefund<M extends CareerMoney>(state: LabsState, career: M, lab: Lab, nowMs: number, cfg: LabsConfig): { state: LabsState; career: M; ledger: LabLedgerRow[] } {
  const paid = proceeds(career, labRefundUsd(lab, cfg));
  const ledger: LabLedgerRow[] = [];
  if (paid.debtRepaidUsd > 0) ledger.push({ category: L.crashDebtRepayment, amountUsd: paid.debtRepaidUsd, ref: lab.id, atMs: nowMs });
  if (paid.toCashUsd > 0) ledger.push({ category: L.labRefund, amountUsd: paid.toCashUsd, ref: lab.id, atMs: nowMs });
  return { state: { ...state, labs: state.labs.filter((l) => l.id !== lab.id) }, career: paid.career, ledger };
}

/** Tear a lab down (see the module rules). The host runs the catch-up first. Line 4 refuses with `cannotMove`. */
export function demolishLab<M extends CareerMoney>(input: { state: LabsState; career: M; labId: string; nowMs: number }, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabCommandOutcome<M, LabFailure> {
  const lab = input.state.labs.find((l) => l.id === input.labId);
  if (!lab) return { ok: false, reason: 'notFound' };
  if (labRelocateFeeUsd(lab.line, cfg) === null) return { ok: false, reason: 'cannotMove' };
  const removed = removeWithRefund(input.state, input.career, lab, input.nowMs, cfg);
  return { ok: true, career: removed.career, state: removed.state, ledger: removed.ledger, lab: null };
}

/** What decides whether a safehouse can be bought where you stand. */
export interface SafehouseAccess {
  hasCareer: boolean;
  level: number;
  runActive: boolean;
  locationCode: string | null;
  /** The location's country (airports.db iso_country); null when unknown. */
  locationCountry: string | null;
  factionId: string | null;
  /** A turf war is on at your current location (M5 3b); absent: none. */
  contested?: boolean;
}

/** Why buying a safehouse where you stand is refused, or null (this order). */
export function safehouseBuyBlockOf(state: LabsState, access: SafehouseAccess, cashUsd: number): SafehouseBlock | null {
  if (!access.hasCareer) return 'noCareer';
  if (access.level < safehouseLevel()) return 'locked';
  if (access.runActive) return 'runActive';
  if (access.locationCode === null) return 'noLocation';
  if (access.contested === true) return 'contested';
  const offer = access.locationCountry === null || access.factionId === null ? undefined : safehouseOffersOf(access.factionId).find((o) => o.country === access.locationCountry);
  if (!offer) return 'noOffer';
  if (access.level < offer.level) return 'offerLocked';
  if (state.safehouses.some((s) => s.country === offer.country)) return 'alreadyOwned';
  if (cashUsd < offer.priceUsd) return 'cannotAfford';
  return null;
}

export type SafehouseCommandOutcome<M> = { ok: true; career: M; state: LabsState; ledger: LabLedgerRow[]; safehouse: Safehouse } | { ok: false; reason: SafehouseFailure };

/** Buy the safehouse where you stand (see the module rules); one safehousePurchase row. */
export function buySafehouse<M extends CareerMoney>(input: { state: LabsState; career: M; access: SafehouseAccess; nowMs: number }): SafehouseCommandOutcome<M> {
  const block = safehouseBuyBlockOf(input.state, input.access, input.career.cashUsd);
  if (block) return { ok: false, reason: block };
  const offer = safehouseOffersOf(input.access.factionId as string).find((o) => o.country === input.access.locationCountry);
  if (!offer) return { ok: false, reason: 'noOffer' };
  const safehouse: Safehouse = {
    id: uniqueId(SAFEHOUSE_ID_PREFIX, input.nowMs, new Set(input.state.safehouses.map((s) => s.id))),
    code: input.access.locationCode as string,
    country: offer.country,
    priceUsd: offer.priceUsd,
    boughtAtMs: input.nowMs,
  };
  return {
    ok: true,
    career: spend(input.career, offer.priceUsd),
    state: { ...input.state, safehouses: [...input.state.safehouses, safehouse] },
    ledger: [{ category: L.safehousePurchase, amountUsd: -offer.priceUsd, ref: safehouse.id, atMs: input.nowMs }],
    safehouse,
  };
}

/**
 * Sell a safehouse (see the module rules): its resale, crash debt first; a
 * line-4 lab there goes with it, with its refund (the host runs the catch-up
 * first, so its finished batches are in the stash).
 */
export function sellSafehouse<M extends CareerMoney>(
  input: { state: LabsState; career: M; safehouseId: string; nowMs: number },
  cfg: LabsConfig = DEFAULT_LABS_CONFIG,
): SafehouseCommandOutcome<M> & { removedLabIds?: string[] } {
  const safehouse = input.state.safehouses.find((s) => s.id === input.safehouseId);
  if (!safehouse) return { ok: false, reason: 'notFound' };
  let state: LabsState = { ...input.state, safehouses: input.state.safehouses.filter((s) => s.id !== safehouse.id) };
  let career = input.career;
  const ledger: LabLedgerRow[] = [];
  const paid = proceeds(career, safehouseResaleUsd(safehouse, cfg));
  career = paid.career;
  if (paid.debtRepaidUsd > 0) ledger.push({ category: L.crashDebtRepayment, amountUsd: paid.debtRepaidUsd, ref: safehouse.id, atMs: input.nowMs });
  if (paid.toCashUsd > 0) ledger.push({ category: L.safehouseSale, amountUsd: paid.toCashUsd, ref: safehouse.id, atMs: input.nowMs });
  const removedLabIds: string[] = [];
  for (const lab of input.state.labs) {
    if (lab.code !== safehouse.code || !lineDef(lab.line).needsSafehouse) continue;
    const removed = removeWithRefund(state, career, lab, input.nowMs, cfg);
    state = removed.state;
    career = removed.career;
    ledger.push(...removed.ledger);
    removedLabIds.push(lab.id);
  }
  return { ok: true, career, state, ledger, safehouse, removedLabIds };
}

/**
 * The lab-stash seam for dispatch runs (M6 item 3, "Dispatch from a Lab"):
 * the lab's product waiting in the stash at its airport; null for an unknown
 * lab. The goods are ordinary stash lines, so any dispatch that takes from a
 * stash can take them.
 */
export function labDispatchSource(state: LabsState, cargo: CargoState, labId: string): { code: string; line: CargoLine | null } | null {
  const lab = state.labs.find((l) => l.id === labId);
  if (!lab) return null;
  const productId = labProductOf(lab.line).id;
  return { code: lab.code, line: stashOf(cargo, lab.code).find((l) => l.commodityId === productId) ?? null };
}

// ---------------------------------------------------------------- store

/** The rows player.db holds, as read (unvalidated). */
export interface SavedLabs {
  labs: readonly {
    id: unknown;
    line: unknown;
    tier: unknown;
    code: unknown;
    status: unknown;
    periodStartMs: unknown;
    carryUnits: unknown;
    investedUsd: unknown;
    builtAtMs: unknown;
  }[];
  safehouses: readonly { id: unknown; code: unknown; country: unknown; priceUsd: unknown; boughtAtMs: unknown }[];
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The stored labs, validated: a malformed row is dropped with an issue (never thrown), like every other loader. */
export function parseLabsState(saved: SavedLabs): { state: LabsState; issues: string[] } {
  const issues: string[] = [];
  const labs: Lab[] = [];
  for (const r of saved.labs) {
    const line = LAB_LINE_NUMBERS.find((n) => n === r.line);
    const tier = LAB_TIERS.find((t) => t === r.tier);
    const status = LAB_STATUSES.find((s) => s === r.status);
    if (!nonEmpty(r.id) || !nonEmpty(r.code) || line === undefined || tier === undefined || status === undefined) {
      issues.push(`malformed lab row ${String(r.id)} dropped`);
      continue;
    }
    if (!finite(r.periodStartMs) || !finite(r.carryUnits) || !finite(r.investedUsd) || !finite(r.builtAtMs) || r.investedUsd < 0) {
      issues.push(`lab ${r.id}: malformed numbers, dropped`);
      continue;
    }
    if (labs.some((l) => l.id === r.id || (l.code === r.code && l.line === line))) {
      issues.push(`lab ${r.id}: duplicate, dropped`);
      continue;
    }
    const carry = r.carryUnits >= 0 && r.carryUnits < 1 ? r.carryUnits : 0;
    labs.push({ id: r.id, line, tier, code: r.code, status, periodStartMs: r.periodStartMs, carryUnits: carry, investedUsd: r.investedUsd, builtAtMs: r.builtAtMs });
  }
  const safehouses: Safehouse[] = [];
  for (const r of saved.safehouses) {
    if (!nonEmpty(r.id) || !nonEmpty(r.code) || !nonEmpty(r.country) || !finite(r.priceUsd) || r.priceUsd < 0 || !finite(r.boughtAtMs)) {
      issues.push(`malformed safehouse row ${String(r.id)} dropped`);
      continue;
    }
    safehouses.push({ id: r.id, code: r.code, country: r.country, priceUsd: r.priceUsd, boughtAtMs: r.boughtAtMs });
  }
  return { state: { labs, safehouses }, issues };
}

/** What one change writes (explicit: upserts and removals). */
export interface LabChanges {
  labs: Lab[];
  removedLabIds: string[];
  safehouses: Safehouse[];
  removedSafehouseIds: string[];
}

/** The rows that differ between two states. */
export function labChangesBetween(before: LabsState, after: LabsState): LabChanges {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const labs = after.labs.filter((l) => !same(before.labs.find((b) => b.id === l.id), l)).map((l) => ({ ...l }));
  const removedLabIds = before.labs.filter((b) => !after.labs.some((l) => l.id === b.id)).map((b) => b.id);
  const safehouses = after.safehouses.filter((s) => !same(before.safehouses.find((b) => b.id === s.id), s)).map((s) => ({ ...s }));
  const removedSafehouseIds = before.safehouses.filter((b) => !after.safehouses.some((s) => s.id === b.id)).map((b) => b.id);
  return { labs, removedLabIds, safehouses, removedSafehouseIds };
}

/** True when a change writes nothing. */
export function labChangesEmpty(c: LabChanges): boolean {
  return c.labs.length === 0 && c.removedLabIds.length === 0 && c.safehouses.length === 0 && c.removedSafehouseIds.length === 0;
}

// ---------------------------------------------------------------- view

export interface LabsViewInput {
  state: LabsState;
  cargo: CargoState;
  nowMs: number;
  level: number;
  hasCareer: boolean;
  runActive: boolean;
  location: { code: string; name: string; country: string | null } | null;
  controlsLocation: boolean;
  /** A turf war is on at your location (M5 3b); absent: none. */
  locationContested?: boolean;
  cashUsd: number;
  factionId: string | null;
  /** The yield modifiers at a lab now. */
  modsOf: (lab: Lab) => LabYieldMods;
  /** An airport's name; null when unknown. */
  nameOf: (code: string) => string | null;
  /** The discovered airports (relocation targets). */
  discovered: readonly { code: string; name: string }[];
}

/** The Lab tab's and the Safehouses app's view. */
export function labsViewOf(input: LabsViewInput, cfg: LabsConfig = DEFAULT_LABS_CONFIG): LabsView {
  const period = labBatchMs(cfg);
  const access: LabAccess = {
    hasCareer: input.hasCareer,
    level: input.level,
    runActive: input.runActive,
    locationCode: input.location?.code ?? null,
    controlsLocation: input.controlsLocation,
    contested: input.locationContested === true,
  };
  const lines: LabLineView[] = LAB_LINES.map((def) => {
    const product = labProductOf(def.line);
    const unlockLevel = labLineLevel(def.line);
    return {
      line: def.line,
      name: def.name,
      tab: def.tab,
      blurb: def.blurb,
      productId: product.id,
      productName: product.name,
      unlockLevel,
      unlocked: input.level >= unlockLevel,
      needsSafehouse: def.needsSafehouse,
      buildCostUsd: labBuildCostUsd(def.line, cfg),
      buildBlock: labBuildBlockOf(input.state, access, def.line, input.cashUsd, cfg),
    };
  });
  const labs: LabView[] = [...input.state.labs]
    .sort((a, b) => a.code.localeCompare(b.code) || a.line - b.line)
    .map((lab) => {
      const product = labProductOf(lab.line);
      const elapsed = Math.max(0, input.nowMs - lab.periodStartMs);
      return {
        id: lab.id,
        line: lab.line,
        name: lineDef(lab.line).name,
        productId: product.id,
        productName: product.name,
        tier: lab.tier,
        maxTier: MAX_TIER,
        code: lab.code,
        airportName: input.nameOf(lab.code),
        status: lab.status,
        progress: Math.min(1, elapsed / period),
        periodEndsAtMs: lab.periodStartMs + period,
        yield: labYieldOf(lab, input.modsOf(lab), cfg),
        upkeepUsd: labUpkeepUsd(lab.line, lab.tier, cfg),
        pausedUpkeepUsd: labPausedUpkeepUsd(lab.line, lab.tier, cfg),
        upgradeCostUsd: labUpgradeCostUsd(lab.line, lab.tier, cfg),
        refundUsd: labRefundUsd(lab, cfg),
        relocateFeeUsd: labRelocateFeeUsd(lab.line, cfg),
        investedUsd: lab.investedUsd,
        stashUnits: stashOf(input.cargo, lab.code).find((l) => l.commodityId === product.id)?.units ?? 0,
      };
    });
  const offers = input.factionId === null ? [] : safehouseOffersOf(input.factionId);
  const offerViews: SafehouseOfferView[] = offers.map((o) => ({
    country: o.country,
    countryName: o.countryName,
    level: o.level,
    priceUsd: o.priceUsd,
    unlocked: input.level >= o.level,
    owned: input.state.safehouses.some((s) => s.country === o.country),
  }));
  const owned: SafehouseView[] = input.state.safehouses.map((s) => {
    const smelter = input.state.labs.find((l) => l.code === s.code && lineDef(l.line).needsSafehouse) ?? null;
    return {
      id: s.id,
      code: s.code,
      airportName: input.nameOf(s.code),
      country: s.country,
      countryName: offers.find((o) => o.country === s.country)?.countryName ?? s.country,
      priceUsd: s.priceUsd,
      resaleUsd: safehouseResaleUsd(s, cfg),
      smelterId: smelter?.id ?? null,
      smelterRefundUsd: smelter ? labRefundUsd(smelter, cfg) : 0,
    };
  });
  const country = input.location?.country ?? null;
  const shAccess: SafehouseAccess = {
    hasCareer: input.hasCareer,
    level: input.level,
    runActive: input.runActive,
    locationCode: input.location?.code ?? null,
    locationCountry: country,
    factionId: input.factionId,
    contested: input.locationContested === true,
  };
  const here = offerViews.find((o) => o.country === country) ?? null;
  const tabLevel = labTabLevel();
  const relocateTargets = [...input.discovered].sort((a, b) => a.code.localeCompare(b.code)).map((d) => ({ code: d.code, name: d.name }));
  return {
    nowMs: input.nowMs,
    level: input.level,
    hasCareer: input.hasCareer,
    tabOpen: input.hasCareer && input.level >= tabLevel,
    tabLevel,
    locationCode: input.location?.code ?? null,
    locationName: input.location?.name ?? null,
    cashUsd: input.cashUsd,
    batchHours: cfg.labs.batchHours,
    lines,
    labs,
    relocateTargets,
    safehouses: {
      open: input.hasCareer && input.level >= safehouseLevel(),
      unlockLevel: safehouseLevel(),
      owned,
      offers: offerViews,
      here: { country, offer: here, block: safehouseBuyBlockOf(input.state, shAccess, input.cashUsd) },
    },
  };
}
