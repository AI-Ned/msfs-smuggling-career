/**
 * Trade cargo storage (deep dive §6 Cargo logistics [C]; M4 item 3). Pure:
 * the host keeps the CargoState in memory and writes its changes to
 * player.db in the same transaction as the cash they moved.
 *
 * Rules ([C] from the spec unless marked):
 * - Two kinds of storage: an owned aircraft's HOLD, capped by the aircraft's
 *   cargo kg, and an airport's STASH, unlimited, one per airport. No central
 *   storage. Rentals have no hold (they can't carry trade goods, §2).
 * - Load moves units from the stash at the aircraft's field into its hold,
 *   capped at the room left (the slider's max is maxLoadUnits); Unload moves
 *   them back. Both only at your current location, and not while the
 *   aircraft is locked to a mission or crew-flown (M6 item 3: a crew member
 *   is flying it on a dispatch run). [D] Not while any run is active either
 *   (you are flying; trade waits until the run ends).
 * - Every line keeps its cost basis (what the units cost you, whole USD for
 *   the line). [D] Moving part of a line moves round(cost × moved / units)
 *   of it; moving the rest moves what is left, so no dollar is lost.
 * - Mission cargo is separate: it is part of the job (BoardJob.cargoKg) and
 *   never stored here.
 * - The daily buy caps count the units bought per field, market day and
 *   tier (all goods of the tier combined, §5); only today's purchases
 *   matter, so older ones are dropped from memory.
 */
import { COMMODITIES, commodityById, type Commodity, type Tier } from '@smuggler/content';
import type { CargoBlock, CargoLine, CargoPurchase, CargoState } from '@smuggler/shared';
import { marketIntelAt } from '../market/market.js';

export const EMPTY_CARGO: CargoState = { holds: [], stashes: [], purchases: [] };

/** Floating-point slack for kg sums (unit weights may be fractional). */
const KG_EPSILON = 1e-6;

const unitKgOf = (commodityId: string, commodities: readonly Commodity[]): number =>
  commodities.find((c) => c.id === commodityId)?.unitKg ?? 0;

/** Total weight of some lines, kg (unknown goods weigh nothing; the loader drops them). */
export function cargoKgOf(lines: readonly CargoLine[], commodities: readonly Commodity[] = COMMODITIES): number {
  let kg = 0;
  for (const l of lines) kg += l.units * unitKgOf(l.commodityId, commodities);
  return kg;
}

/** An owned aircraft's hold (empty when it holds nothing). */
export function holdOf(cargo: CargoState, ownedAircraftId: string): CargoLine[] {
  return cargo.holds.find((h) => h.ownedAircraftId === ownedAircraftId)?.lines ?? [];
}

/** An airport's stash (empty when nothing is stashed there). */
export function stashOf(cargo: CargoState, code: string): CargoLine[] {
  return cargo.stashes.find((s) => s.code === code)?.lines ?? [];
}

/** True when the aircraft's hold carries trade goods (accept check 6; no sale). */
export function hasTradeCargo(cargo: CargoState, ownedAircraftId: string): boolean {
  return holdOf(cargo, ownedAircraftId).some((l) => l.units > 0);
}

/**
 * What all the trade goods you hold are worth for net worth (the Finances
 * app): every stash and every hold. [D] At cost basis (what the goods cost
 * you, the lines' costUsd): it matches the ledger, so buying goods leaves net
 * worth unchanged and selling them moves it by the profit; a market value
 * would depend on where and which day you asked.
 */
export function tradeGoodsValueUsd(cargo: Pick<CargoState, 'holds' | 'stashes'>): number {
  let cents = 0;
  for (const h of cargo.holds) for (const l of h.lines) cents += Math.round(l.costUsd * 100);
  for (const s of cargo.stashes) for (const l of s.lines) cents += Math.round(l.costUsd * 100);
  return cents / 100;
}

/** Owned aircraft whose hold carries trade goods. */
export function cargoAboardIds(cargo: CargoState): string[] {
  return cargo.holds.filter((h) => h.lines.some((l) => l.units > 0)).map((h) => h.ownedAircraftId);
}

/** `lines` with `add` merged in by good (units and cost summed); new goods go last. */
export function addLines(lines: readonly CargoLine[], add: readonly CargoLine[]): CargoLine[] {
  const out = lines.map((l) => ({ ...l }));
  for (const a of add) {
    if (a.units <= 0) continue;
    const line = out.find((l) => l.commodityId === a.commodityId);
    if (line) {
      line.units += a.units;
      line.costUsd += a.costUsd;
    } else out.push({ ...a });
  }
  return out;
}

/** Takes `units` of one good out of `lines`: the lines left and the part taken (see the cost rule); null when fewer are there. */
export function takeUnits(lines: readonly CargoLine[], commodityId: string, units: number): { lines: CargoLine[]; taken: CargoLine } | null {
  const line = lines.find((l) => l.commodityId === commodityId);
  if (!line || line.units < units || units <= 0) return null;
  const all = units === line.units;
  const costUsd = all ? line.costUsd : Math.round((line.costUsd * units) / line.units);
  const left = lines
    .map((l) => (l === line ? { ...l, units: l.units - units, costUsd: l.costUsd - costUsd } : { ...l }))
    .filter((l) => l.units > 0);
  return { lines: left, taken: { commodityId, units, costUsd } };
}

/** The cargo with one hold replaced (removed when empty). */
export function withHold(cargo: CargoState, ownedAircraftId: string, lines: readonly CargoLine[]): CargoState {
  const others = cargo.holds.filter((h) => h.ownedAircraftId !== ownedAircraftId);
  const kept = lines.filter((l) => l.units > 0).map((l) => ({ ...l }));
  const holds = kept.length > 0 ? [...others, { ownedAircraftId, lines: kept }] : others;
  return { ...cargo, holds };
}

/** The cargo with one stash replaced (removed when empty). */
export function withStash(cargo: CargoState, code: string, lines: readonly CargoLine[]): CargoState {
  const others = cargo.stashes.filter((s) => s.code !== code);
  const kept = lines.filter((l) => l.units > 0).map((l) => ({ ...l }));
  const stashes = kept.length > 0 ? [...others, { code, lines: kept }] : others;
  return { ...cargo, stashes };
}

/** How many units of a good fit in the hold now, at most `available` (the Load slider's max; the capacity clamp). */
export function maxLoadUnits(
  holdLines: readonly CargoLine[],
  capacityKg: number,
  commodityId: string,
  available: number,
  commodities: readonly Commodity[] = COMMODITIES,
): number {
  const unitKg = unitKgOf(commodityId, commodities);
  if (unitKg <= 0) return 0;
  const room = capacityKg - cargoKgOf(holdLines, commodities);
  const fit = Math.max(0, Math.floor((room + KG_EPSILON) / unitKg));
  return Math.max(0, Math.min(Math.floor(available), fit));
}

/** True when `units` is a whole number ≥ 1. */
export function validUnits(units: number): boolean {
  return Number.isInteger(units) && units >= 1;
}

/** What decides whether a hold's Load / Unload / Dispatch (and buying into it) are open. */
export interface CargoAccess {
  hasCareer: boolean;
  level: number;
  runActive: boolean;
  /** Your current location's code; null when unknown. */
  locationCode: string | null;
  /** The owned aircraft flying the active run, or null. */
  activeOwnedId: string | null;
  /** Owned aircraft a crew member is flying on a dispatch run (M6 item 3; crew/dispatch.ts crewFlownIds). Absent: none. */
  crewFlownIds?: readonly string[];
}

/** The level trading (buy, load, dispatch) opens at: the Economy tab's. */
export function tradeOpensAtLevel(): number {
  return marketIntelAt(0).buyFromLevel;
}

/** Why buying at your location is greyed out, or null (see CargoBlock). */
export function buyBlockOf(a: CargoAccess): CargoBlock | null {
  if (!a.hasCareer) return 'noCareer';
  if (!marketIntelAt(a.level).buy) return 'tradeLocked';
  if (a.runActive) return 'runActive';
  if (a.locationCode === null) return 'noLocation';
  return null;
}

/** Why an aircraft's Load / Unload / Dispatch (and buying into it) are greyed out, or null (see the module rules). */
export function holdBlockOf(a: CargoAccess, aircraft: { id: string; locationCode: string }): CargoBlock | null {
  if (!a.hasCareer) return 'noCareer';
  if (!marketIntelAt(a.level).buy) return 'tradeLocked';
  if (a.activeOwnedId === aircraft.id) return 'onMission';
  if ((a.crewFlownIds ?? []).includes(aircraft.id)) return 'crewFlown';
  if (a.runActive) return 'runActive';
  if (a.locationCode === null) return 'noLocation';
  if (aircraft.locationCode !== a.locationCode) return 'notHere';
  return null;
}

export interface MoveCargoInput {
  cargo: CargoState;
  access: CargoAccess;
  /** The owned aircraft; null when no owned aircraft has the id. */
  aircraft: { id: string; locationCode: string; capacityKg: number } | null;
  commodityId: string;
  units: number;
}

export type MoveCargoOutcome =
  | { ok: true; cargo: CargoState; moved: CargoLine }
  | { ok: false; reason: CargoBlock | 'notOwned' | 'badUnits' | 'notInStash' | 'notInHold' | 'overCapacity' };

/** Load: stash at the aircraft's field → its hold, never past its capacity (see the module rules). */
export function loadCargo(input: MoveCargoInput, commodities: readonly Commodity[] = COMMODITIES): MoveCargoOutcome {
  const a = input.aircraft;
  if (!a) return { ok: false, reason: input.access.hasCareer ? 'notOwned' : 'noCareer' };
  const block = holdBlockOf(input.access, a);
  if (block) return { ok: false, reason: block };
  if (!validUnits(input.units)) return { ok: false, reason: 'badUnits' };
  const taken = takeUnits(stashOf(input.cargo, a.locationCode), input.commodityId, input.units);
  if (!taken) return { ok: false, reason: 'notInStash' };
  const hold = holdOf(input.cargo, a.id);
  if (maxLoadUnits(hold, a.capacityKg, input.commodityId, input.units, commodities) < input.units) return { ok: false, reason: 'overCapacity' };
  const cargo = withHold(withStash(input.cargo, a.locationCode, taken.lines), a.id, addLines(hold, [taken.taken]));
  return { ok: true, cargo, moved: taken.taken };
}

/** Unload: the aircraft's hold → the stash at its field (see the module rules). */
export function unloadCargo(input: MoveCargoInput): MoveCargoOutcome {
  const a = input.aircraft;
  if (!a) return { ok: false, reason: input.access.hasCareer ? 'notOwned' : 'noCareer' };
  const block = holdBlockOf(input.access, a);
  if (block) return { ok: false, reason: block };
  if (!validUnits(input.units)) return { ok: false, reason: 'badUnits' };
  const taken = takeUnits(holdOf(input.cargo, a.id), input.commodityId, input.units);
  if (!taken) return { ok: false, reason: 'notInHold' };
  const cargo = withStash(withHold(input.cargo, a.id, taken.lines), a.locationCode, addLines(stashOf(input.cargo, a.locationCode), [taken.taken]));
  return { ok: true, cargo, moved: taken.taken };
}

/** The stash at `from` merged into the one at `to` (the "set up at home turf" rescue moves your stash home, §2 [C]). */
export function moveStash(cargo: CargoState, from: string, to: string): CargoState {
  if (from === to) return cargo;
  const lines = stashOf(cargo, from);
  if (lines.length === 0) return cargo;
  return withStash(withStash(cargo, from, []), to, addLines(stashOf(cargo, to), lines));
}

/** Units bought at a field on a market day, per tier (the caps). */
export function boughtUnitsByTier(purchases: readonly CargoPurchase[], code: string, dateUtc: string): Partial<Record<Tier, number>> {
  const out: Partial<Record<Tier, number>> = {};
  for (const p of purchases) {
    if (p.code !== code || p.dateUtc !== dateUtc) continue;
    const tier = p.tier as Tier;
    out[tier] = (out[tier] ?? 0) + p.units;
  }
  return out;
}

/** The purchases with one added (merged per field, day and tier); other days' rows are dropped (only today's caps matter). */
export function addPurchase(purchases: readonly CargoPurchase[], add: CargoPurchase): CargoPurchase[] {
  const today = purchases.filter((p) => p.dateUtc === add.dateUtc);
  const same = today.find((p) => p.code === add.code && p.tier === add.tier);
  if (same) return today.map((p) => (p === same ? { ...p, units: p.units + add.units } : { ...p }));
  return [...today.map((p) => ({ ...p })), { ...add }];
}

/** The rows player.db holds, as read (unvalidated). */
export interface SavedCargo {
  holds: readonly { ownedAircraftId: unknown; commodityId: unknown; units: unknown; costUsd: unknown }[];
  stashes: readonly { code: unknown; commodityId: unknown; units: unknown; costUsd: unknown }[];
  purchases: readonly { dateUtc: unknown; code: unknown; tier: unknown; units: unknown }[];
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const wholeAtLeast = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min;

/**
 * The stored cargo, validated: a row with an unknown good, a bad count or
 * cost, or a bad tier is dropped with an issue (never thrown), like every
 * other loader. Rows of one hold or stash merge by good.
 */
export function parseCargoState(saved: SavedCargo): { cargo: CargoState; issues: string[] } {
  const issues: string[] = [];
  let cargo: CargoState = EMPTY_CARGO;
  const line = (r: { commodityId: unknown; units: unknown; costUsd: unknown }, where: string): CargoLine | null => {
    if (!nonEmpty(r.commodityId) || !commodityById(r.commodityId)) {
      issues.push(`${where}: unknown good ${String(r.commodityId)} dropped`);
      return null;
    }
    if (!wholeAtLeast(r.units, 1) || !wholeAtLeast(r.costUsd, 0)) {
      issues.push(`${where}: malformed ${r.commodityId} row dropped`);
      return null;
    }
    return { commodityId: r.commodityId, units: r.units, costUsd: r.costUsd };
  };
  for (const r of saved.holds) {
    if (!nonEmpty(r.ownedAircraftId)) {
      issues.push('hold row without an aircraft dropped');
      continue;
    }
    const l = line(r, `hold ${r.ownedAircraftId}`);
    if (l) cargo = withHold(cargo, r.ownedAircraftId, addLines(holdOf(cargo, r.ownedAircraftId), [l]));
  }
  for (const r of saved.stashes) {
    if (!nonEmpty(r.code)) {
      issues.push('stash row without an airport dropped');
      continue;
    }
    const l = line(r, `stash ${r.code}`);
    if (l) cargo = withStash(cargo, r.code, addLines(stashOf(cargo, r.code), [l]));
  }
  const purchases: CargoPurchase[] = [];
  for (const p of saved.purchases) {
    if (!nonEmpty(p.dateUtc) || !nonEmpty(p.code) || !wholeAtLeast(p.tier, 1) || p.tier > 5 || !wholeAtLeast(p.units, 1)) {
      issues.push('malformed purchase row dropped');
      continue;
    }
    purchases.push({ dateUtc: p.dateUtc, code: p.code, tier: p.tier, units: p.units });
  }
  return { cargo: { ...cargo, purchases }, issues };
}

/** One change to the stored cargo, as the host writes it (explicit: nothing is diffed). */
export interface CargoChanges {
  /** Holds to store as given (an empty list clears the hold). */
  holds?: { ownedAircraftId: string; lines: CargoLine[] }[];
  /** Stashes to store as given (an empty list clears the stash). */
  stashes?: { code: string; lines: CargoLine[] }[];
  /** Units bought (added to the field's day and tier). */
  purchases?: CargoPurchase[];
}

/** The holds and stashes that differ between two states, as CargoChanges (purchases are passed separately). */
export function cargoChangesBetween(before: CargoState, after: CargoState): CargoChanges {
  const holds: NonNullable<CargoChanges['holds']> = [];
  const ids = new Set([...before.holds.map((h) => h.ownedAircraftId), ...after.holds.map((h) => h.ownedAircraftId)]);
  for (const id of ids) {
    const a = holdOf(before, id);
    const b = holdOf(after, id);
    if (JSON.stringify(a) !== JSON.stringify(b)) holds.push({ ownedAircraftId: id, lines: b.map((l) => ({ ...l })) });
  }
  const stashes: NonNullable<CargoChanges['stashes']> = [];
  const codes = new Set([...before.stashes.map((s) => s.code), ...after.stashes.map((s) => s.code)]);
  for (const code of codes) {
    const a = stashOf(before, code);
    const b = stashOf(after, code);
    if (JSON.stringify(a) !== JSON.stringify(b)) stashes.push({ code, lines: b.map((l) => ({ ...l })) });
  }
  return { ...(holds.length > 0 ? { holds } : {}), ...(stashes.length > 0 ? { stashes } : {}) };
}
