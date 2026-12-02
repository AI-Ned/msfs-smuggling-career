/**
 * The aircraft system, part 3: the Showroom, buying, and custom aircraft
 * (deep dive §2 "Classes", "Custom aircraft", "Rent vs own", "Location";
 * BUILD_PLAN §6 M2 item 2, task 2c). Pure: the host passes the player's
 * custom entries, owned aircraft, career money and current location, and
 * writes the result to player.db.
 *
 * Rules:
 * - Buying (§2 [C] "the board and buying work from your current location"):
 *   refused for an unknown id, a locked class (locked classes are browsable,
 *   not buyable; M8 sandbox Unlock All Aircraft opens every class, [D] at
 *   the same price), [D] during an active run, [D] with no known location, and
 *   [D] when cash doesn't cover the price (a purchase never creates debt).
 *   The aircraft is new (100/100/100) and parked at the current location; its
 *   id is `owned-<base-36 ms>` (a suffix when taken).
 * - Custom aircraft (§2 [C]): a name, an optional MSFS title ("Detect from
 *   MSFS" fills it), a class (unlocked only), cargo, cruise and range within
 *   the class limits (balance.classes[N].customMax, floors in
 *   balance.aircraft.custom, all [D]), and an optional min runway that may
 *   only lower the class minimum. [D] Two custom entries can't share an MSFS
 *   title (normal form). The id is `custom-<base-36 ms>`.
 * - A custom entry's price is its class's average price ([C] "bought at the
 *   class-average price"; the [D] figure is balance.classes[N].customPriceUsd).
 *   [D] Its rent is round(price × balance.aircraft.custom.rentFractionOfPrice);
 *   [D] it needs paved runways when its class can't use unpaved ones.
 * - It joins the catalogue after the built-in entries (withCustomAircraft):
 *   the sim's title is recognised as it when the two are equal in normal form
 *   ([D] exact, never a substring; checked before the built-in patterns, so
 *   it beats them), and ASSIGN can pick it.
 * - Deleting (§2 [C] "deletable once no copies are owned"): refused while a
 *   copy is owned and [D] while the active run flies it (a rental).
 */
import { balance, CUSTOM_AIRCRAFT_RULES, unlockById, type Balance, type CatalogAircraft } from '@smuggler/content';
import type { AircraftClassNumber, BuyFailure, CustomAircraft, CustomAircraftField, CustomAircraftInput, CustomLimits, OwnedAircraft, SandboxFlags } from '@smuggler/shared';
import { catalogEntry, CUSTOM_ID_PREFIX, DEFAULT_CATALOGUE, isClassOpen, normaliseTitle, type Catalogue } from './aircraft.js';
import { NEW_CONDITION } from './wear.js';

/** The balance blocks the showroom rules read. Tests may pass a modified copy. */
export type ShowroomConfig = Pick<Balance, 'classes' | 'aircraft'>;

export const DEFAULT_SHOWROOM_CONFIG: ShowroomConfig = { classes: balance.classes, aircraft: balance.aircraft };

export { CUSTOM_ID_PREFIX };

/** Every bought aircraft's id starts with this. */
export const PURCHASE_ID_PREFIX = 'owned-';

/** How a bought aircraft is labelled (OwnedAircraft.source). */
export const PURCHASE_SOURCE = 'purchase';

/** Classes 1–6 in order. */
export const AIRCRAFT_CLASSES: readonly AircraftClassNumber[] = [1, 2, 3, 4, 5, 6];

export function isCustomId(id: string): boolean {
  return id.startsWith(CUSTOM_ID_PREFIX);
}

function isAircraftClass(v: unknown): v is AircraftClassNumber {
  return typeof v === 'number' && (AIRCRAFT_CLASSES as readonly number[]).includes(v);
}

/** The level a class unlocks at (unlock ladder `class.N`). */
export function classUnlockLevel(cls: AircraftClassNumber): number {
  const entry = unlockById(`class.${cls}`);
  if (!entry) throw new RangeError(`the unlock ladder has no class.${cls}`);
  return entry.level;
}

/** A custom aircraft's price: its class's average price, whole USD. */
export function customAircraftPriceUsd(cls: AircraftClassNumber, cfg: ShowroomConfig = DEFAULT_SHOWROOM_CONFIG): number {
  return cfg.classes[cls].customPriceUsd;
}

/** A custom aircraft's rent per mission, whole USD. */
export function customAircraftRentUsd(cls: AircraftClassNumber, cfg: ShowroomConfig = DEFAULT_SHOWROOM_CONFIG): number {
  return Math.round(customAircraftPriceUsd(cls, cfg) * cfg.aircraft.custom.rentFractionOfPrice);
}

/** The form limits of a class (inclusive). */
export function customLimitsOf(cls: AircraftClassNumber, cfg: ShowroomConfig = DEFAULT_SHOWROOM_CONFIG): CustomLimits {
  const c = cfg.classes[cls];
  const f = cfg.aircraft.custom;
  return {
    minCargoKg: f.minCargoKg,
    maxCargoKg: c.customMax.cargoKg,
    minCruiseKt: f.minCruiseKt,
    maxCruiseKt: c.customMax.cruiseKt,
    minRangeNm: f.minRangeNm,
    maxRangeNm: c.customMax.rangeNm,
    minRunwayFt: f.minRunwayFloorFt,
    maxRunwayFt: c.minRunwayFt,
  };
}

/** A custom aircraft as a catalogue entry (see the module rules). */
export function customCatalogEntry(c: CustomAircraft, cfg: ShowroomConfig = DEFAULT_SHOWROOM_CONFIG): CatalogAircraft {
  const title = normaliseTitle(c.msfsTitle);
  return {
    id: c.id,
    name: c.name,
    msfsTitles: title.length > 0 ? [title] : [],
    class: c.class,
    cargoKg: c.cargoKg,
    cruiseKt: c.cruiseKt,
    rangeNm: c.rangeNm,
    rentUsd: customAircraftRentUsd(c.class, cfg),
    priceUsd: customAircraftPriceUsd(c.class, cfg),
    ...(c.minRunwayFt !== null ? { minRunwayFt: c.minRunwayFt } : {}),
    needsPaved: !cfg.classes[c.class].surfaces.includes('unpaved'),
  };
}

/** The built-in catalogue followed by the custom entries. */
export function withCustomAircraft(
  customs: readonly CustomAircraft[],
  base: Catalogue = DEFAULT_CATALOGUE,
  cfg: ShowroomConfig = DEFAULT_SHOWROOM_CONFIG,
): Catalogue {
  return [...base, ...customs.map((c) => customCatalogEntry(c, cfg))];
}

/** `<prefix><base-36 ms>`, with `-2`, `-3`, … when that is taken. */
export function uniqueId(prefix: string, nowMs: number, taken: ReadonlySet<string>): string {
  const base = `${prefix}${Math.max(0, Math.floor(nowMs)).toString(36)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

// ---- custom aircraft ----

/** Control characters (C0, DEL, C1) are never allowed in names or titles. */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

const collapse = (s: string): string => s.trim().replace(/\s+/g, ' ');
const lengthOf = (s: string): number => [...s].length;

/** A finite number rounded to a whole unit, or null. */
function wholeNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
}

const within = (v: number | null, lo: number, hi: number): v is number => v !== null && v >= lo && v <= hi;

export type CustomInputCheck = { ok: true; input: CustomAircraftInput } | { ok: false; fields: CustomAircraftField[] };

/**
 * Checks untrusted form input (it comes over IPC from the renderer): trims the
 * name and title, rounds the numbers to whole units, and checks each against
 * the class limits (inclusive). Returns the clean input or every bad field.
 */
export function validateCustomAircraft(raw: unknown, cfg: ShowroomConfig = DEFAULT_SHOWROOM_CONFIG): CustomInputCheck {
  const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const fields: CustomAircraftField[] = [];
  const name = typeof r['name'] === 'string' ? collapse(r['name']) : '';
  const rules = CUSTOM_AIRCRAFT_RULES;
  if (CONTROL_RE.test(name) || lengthOf(name) < rules.nameMinLength || lengthOf(name) > rules.nameMaxLength) fields.push('name');
  const msfsTitle = typeof r['msfsTitle'] === 'string' ? r['msfsTitle'].trim() : null;
  if (msfsTitle === null || CONTROL_RE.test(msfsTitle) || lengthOf(msfsTitle) > rules.titleMaxLength) fields.push('msfsTitle');
  const cls = r['class'];
  const cargoKg = wholeNumber(r['cargoKg']);
  const cruiseKt = wholeNumber(r['cruiseKt']);
  const rangeNm = wholeNumber(r['rangeNm']);
  const runwayRaw = r['minRunwayFt'];
  const minRunwayFt = runwayRaw === null ? null : wholeNumber(runwayRaw);
  if (!isAircraftClass(cls)) {
    fields.push('class');
    return { ok: false, fields };
  }
  const lim = customLimitsOf(cls, cfg);
  if (!within(cargoKg, lim.minCargoKg, lim.maxCargoKg)) fields.push('cargoKg');
  if (!within(cruiseKt, lim.minCruiseKt, lim.maxCruiseKt)) fields.push('cruiseKt');
  if (!within(rangeNm, lim.minRangeNm, lim.maxRangeNm)) fields.push('rangeNm');
  if (runwayRaw !== null && !within(minRunwayFt, lim.minRunwayFt, lim.maxRunwayFt)) fields.push('minRunwayFt');
  if (fields.length > 0 || msfsTitle === null || cargoKg === null || cruiseKt === null || rangeNm === null) return { ok: false, fields };
  return { ok: true, input: { name, msfsTitle, class: cls, cargoKg, cruiseKt, rangeNm, minRunwayFt } };
}

export type CustomCreateOutcome =
  | { ok: true; custom: CustomAircraft }
  | { ok: false; reason: 'invalid' | 'classLocked' | 'titleTaken'; fields: CustomAircraftField[] };

/** Create a custom aircraft (see the module rules). `takenIds`: every catalogue id already in use. */
export function createCustomAircraft(
  existing: readonly CustomAircraft[],
  raw: unknown,
  ctx: { level: number; nowMs: number; takenIds: ReadonlySet<string>; sandbox?: SandboxFlags },
  cfg: ShowroomConfig = DEFAULT_SHOWROOM_CONFIG,
): CustomCreateOutcome {
  const check = validateCustomAircraft(raw, cfg);
  if (!check.ok) return { ok: false, reason: 'invalid', fields: check.fields };
  const input = check.input;
  if (!isClassOpen(input.class, ctx.level, ctx.sandbox)) return { ok: false, reason: 'classLocked', fields: ['class'] };
  const title = normaliseTitle(input.msfsTitle);
  if (title.length > 0 && existing.some((c) => normaliseTitle(c.msfsTitle) === title)) {
    return { ok: false, reason: 'titleTaken', fields: ['msfsTitle'] };
  }
  const taken = new Set([...ctx.takenIds, ...existing.map((c) => c.id)]);
  return { ok: true, custom: { ...input, id: uniqueId(CUSTOM_ID_PREFIX, ctx.nowMs, taken), createdAtMs: ctx.nowMs } };
}

export type CustomDeleteOutcome = { ok: true; custom: CustomAircraft } | { ok: false; reason: 'notFound' | 'owned' | 'inUse' };

/** Delete a custom aircraft: only when no copy is owned and the active run doesn't fly it. */
export function deleteCustomAircraft(
  existing: readonly CustomAircraft[],
  id: string,
  ctx: { owned: readonly OwnedAircraft[]; activeCatalogId: string | null },
): CustomDeleteOutcome {
  const custom = existing.find((c) => c.id === id);
  if (!custom) return { ok: false, reason: 'notFound' };
  if (ctx.owned.some((o) => o.catalogId === id)) return { ok: false, reason: 'owned' };
  if (ctx.activeCatalogId === id) return { ok: false, reason: 'inUse' };
  return { ok: true, custom };
}

// ---- buying ----

export interface BuyContext<M extends { cashUsd: number }> {
  /** The catalogue with the custom aircraft. */
  catalogue: Catalogue;
  owned: readonly OwnedAircraft[];
  career: M;
  level: number;
  runActive: boolean;
  /** The player's current location (airport code), or null when unknown. */
  locationCode: string | null;
  nowMs: number;
  /** The career's sandbox options (M8 item 2): Unlock All Aircraft lifts the class gate; [D] the price still applies. */
  sandbox?: SandboxFlags;
}

/** The refusals the engine gives (the host adds `error` for a failed write). */
export type BuyRefusal = Exclude<BuyFailure, 'error'>;

export type BuyOutcome<M extends { cashUsd: number }> =
  | { ok: true; aircraft: OwnedAircraft; priceUsd: number; career: M }
  | { ok: false; reason: BuyRefusal };

/** Buy one of a catalogue (or custom) aircraft for cash (see the module rules). */
export function buyAircraft<M extends { cashUsd: number }>(ctx: BuyContext<M>, catalogId: string): BuyOutcome<M> {
  const entry = catalogEntry(catalogId, ctx.catalogue);
  if (!entry) return { ok: false, reason: 'unknownAircraft' };
  if (!isClassOpen(entry.class, ctx.level, ctx.sandbox)) return { ok: false, reason: 'classLocked' };
  if (ctx.runActive) return { ok: false, reason: 'runActive' };
  if (ctx.locationCode === null || ctx.locationCode.length === 0) return { ok: false, reason: 'noLocation' };
  const priceUsd = entry.priceUsd;
  if (ctx.career.cashUsd < priceUsd) return { ok: false, reason: 'cannotAfford' };
  const aircraft: OwnedAircraft = {
    id: uniqueId(PURCHASE_ID_PREFIX, ctx.nowMs, new Set(ctx.owned.map((o) => o.id))),
    catalogId: entry.id,
    locationCode: ctx.locationCode,
    acquiredAtMs: ctx.nowMs,
    source: PURCHASE_SOURCE,
    condition: { ...NEW_CONDITION },
  };
  const cashUsd = (Math.round(ctx.career.cashUsd * 100) - Math.round(priceUsd * 100)) / 100;
  return { ok: true, aircraft, priceUsd, career: { ...ctx.career, cashUsd } };
}

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * A custom aircraft from loaded data, or null when malformed. Only the shape
 * is checked, not today's class limits: a balance change must not make an
 * owned custom aircraft unknown (and so unsellable).
 */
export function parseCustomAircraft(v: unknown): CustomAircraft | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const { id, name, msfsTitle, cargoKg, cruiseKt, rangeNm, minRunwayFt, createdAtMs } = r;
  const cls = r['class'];
  if (typeof id !== 'string' || !isCustomId(id) || typeof name !== 'string' || typeof msfsTitle !== 'string' || !isAircraftClass(cls)) return null;
  if (!positive(cargoKg) || !positive(cruiseKt) || !positive(rangeNm) || (minRunwayFt !== null && !positive(minRunwayFt))) return null;
  if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs)) return null;
  return { id, name, msfsTitle, class: cls, cargoKg, cruiseKt, rangeNm, minRunwayFt, createdAtMs };
}
