/**
 * The aircraft system, part 1 (deep dive §2 "Classes", "Recognition", "Rent
 * vs own"; §3 "Accepting" checks 2–5; §18.3 starter aircraft; BUILD_PLAN §6
 * M2 item 2, task 2a). Pure: the catalogue comes from @smuggler/content, the
 * class unlock levels from the unlock ladder, and the host passes in what the
 * sim reports and what player.db holds.
 *
 * Recognition (§2 [C]: Recognised / Unrecognised / Not connected):
 * - No title from the sim → notConnected.
 * - The player's mapping for this exact title + livery wins (both compared in
 *   normal form; a missing livery is '').
 * - Otherwise a custom aircraft (id `custom-…`) whose MSFS title equals the
 *   title, both in normal form (lower case, accents dropped, punctuation to
 *   spaces, letters and digits split). [D] Exact only (M2 task 2d): a short
 *   custom title like "C" must not claim every title containing that word.
 * - Otherwise the built-in catalogue patterns: the title in normal form must
 *   contain a pattern as a whole-word run. The longest matching pattern wins;
 *   a tie goes to the earlier catalogue entry.
 * - Anything else is unrecognised.
 *
 * Remapping (§2 [C]): refused while airborne or during an active run, and
 * when the chosen aircraft's class is locked. [D] An unknown SIM ON GROUND
 * doesn't count as airborne (assigning needs a live title anyway).
 *
 * Accept checks, after the location check (§3 [C] order): recognised →
 * class unlocked → class high enough ([D] aircraft class ≥ job.requiredClass)
 * → weight (job cargoKg ≤ aircraft cargoKg) → rent → grounded (check 7):
 * - [D] an owned aircraft of the recognised type parked at the job's origin
 *   (same airport code) flies with no rent; with several, the first one that
 *   isn't GROUNDED (wear.ts). [D] When every such aircraft is GROUNDED the
 *   accept is refused with `aircraftGrounded` (repair it first) rather than
 *   quietly falling back to a rental: the player sits in their own aircraft,
 *   and a silent rental would charge a fee they didn't expect. The run
 *   records a snapshot of the owned aircraft's condition;
 * - otherwise it is a rental: [D] refused when cash is below the fee
 *   (`cannotAffordRent`, checked first so the prompt never offers a rental
 *   the player can't pay), else refused until confirmed (`rentNotConfirmed`);
 *   both carry the offer with an owned alternative when one fits. The fee is
 *   charged at accept and never refunded (§2 [C]). Rentals are only in
 *   unlocked classes because every aircraft must be in an unlocked class.
 * The tutorial flight skips these checks (it passes no fleet context).
 *
 * Sandbox (M8 item 2; sandbox/sandbox.ts): Unlock All Aircraft opens every
 * class for assigning, renting and flying (isClassOpen); Fly Any Class skips the
 * "class high enough" check only: weight, grounded and rent stay.
 */
import { AIRCRAFT_CATALOGUE, balance, type Balance, type CatalogAircraft } from '@smuggler/content';
import { NEW_CONDITION, DEFAULT_WEAR_CONFIG, isGrounded, type WearConfig } from './wear.js';
import type {
  ActiveRun,
  AircraftAssignFailure,
  AircraftMapping,
  AircraftRecognition,
  BoardJob,
  OwnedAircraft,
  RentOffer,
  RunAcceptFailure,
  RunAircraft,
  SandboxFlags,
} from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import { discountedRentUsd } from '../crew/bonuses.js';
import { classRequirementIsHard } from '../sandbox/sandbox.js';

export type Catalogue = readonly CatalogAircraft[];

export const DEFAULT_CATALOGUE: Catalogue = AIRCRAFT_CATALOGUE;

/** The pending-grant kind the starter aircraft is handed over for. */
export const STARTER_GRANT_KIND = 'starterAircraft';

/** Every custom aircraft id starts with this (re-exported by showroom.ts). */
export const CUSTOM_ID_PREFIX = 'custom-';

/** Every starter aircraft's owned id starts with this ('starter-<grantId>'). */
export const STARTER_ID_PREFIX = 'starter-';

/** How an owned aircraft acquired through the starter grant is labelled. */
export const STARTER_SOURCE = 'starterGrant';

/** Lower case, accents dropped, anything but letters and digits to one space, letters and digits split ("DA40NG" → "da 40 ng"). */
export function normaliseTitle(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/([a-z])(?=[0-9])|([0-9])(?=[a-z])/g, '$1$2 ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The catalogue entry with this id, or undefined. */
export function catalogEntry(id: string, catalogue: Catalogue = DEFAULT_CATALOGUE): CatalogAircraft | undefined {
  return catalogue.find((a) => a.id === id);
}

function sameAircraft(m: { title: string; livery: string }, title: string, livery: string | null): boolean {
  return normaliseTitle(m.title) === normaliseTitle(title) && normaliseTitle(m.livery) === normaliseTitle(livery ?? '');
}

/** The mapping for this title + livery (normal form), or null. */
export function mappingFor(mappings: readonly AircraftMapping[], title: string, livery: string | null): AircraftMapping | null {
  return mappings.find((m) => sameAircraft(m, title, livery)) ?? null;
}

/**
 * The catalogue entry the title matches, or null: a custom entry whose title
 * equals it (normal form) first, else the built-in entry whose pattern it
 * contains as whole words (longest pattern wins).
 */
export function matchPattern(title: string, catalogue: Catalogue = DEFAULT_CATALOGUE): CatalogAircraft | null {
  const norm = normaliseTitle(title);
  if (norm.length === 0) return null;
  const custom = catalogue.find((e) => e.id.startsWith(CUSTOM_ID_PREFIX) && e.msfsTitles.some((p) => normaliseTitle(p) === norm));
  if (custom) return custom;
  const padded = ` ${norm} `;
  let best: { entry: CatalogAircraft; length: number } | null = null;
  for (const entry of catalogue) {
    if (entry.id.startsWith(CUSTOM_ID_PREFIX)) continue;
    for (const pattern of entry.msfsTitles) {
      const p = normaliseTitle(pattern);
      if (p.length === 0 || !padded.includes(` ${p} `)) continue;
      if (!best || p.length > best.length) best = { entry, length: p.length };
    }
  }
  return best?.entry ?? null;
}

/** Recognises the sim's aircraft (see the module notes). A mapping to an id the catalogue lacks is ignored. */
export function matchTitle(
  title: string | null,
  livery: string | null,
  catalogue: Catalogue = DEFAULT_CATALOGUE,
  mappings: readonly AircraftMapping[] = [],
): AircraftRecognition {
  if (title === null || title.trim().length === 0) return { state: 'notConnected' };
  const mapped = mappingFor(mappings, title, livery);
  if (mapped && catalogEntry(mapped.catalogId, catalogue)) {
    return { state: 'recognised', catalogId: mapped.catalogId, via: 'mapping', title, livery };
  }
  const entry = matchPattern(title, catalogue);
  if (entry) return { state: 'recognised', catalogId: entry.id, via: 'pattern', title, livery };
  return { state: 'unrecognised', title, livery };
}

/** True when the class is unlocked at `level` (unlock ladder `class.N`, deep dive §1). */
export function isClassUnlocked(cls: number, level: number): boolean {
  return isUnlocked('aircraftClass', `class.${cls}`, level);
}

/** True when the class may be flown, bought and assigned: unlocked at `level`, or every class under Unlock All Aircraft (M8 sandbox). */
export function isClassOpen(cls: number, level: number, sandbox?: SandboxFlags): boolean {
  return (sandbox?.unlockAllAircraft ?? false) || isClassUnlocked(cls, level);
}

/** Catalogue entries the player may assign or rent at `level` (open classes), in catalogue order. */
export function assignableCatalogue(level: number, catalogue: Catalogue = DEFAULT_CATALOGUE, sandbox?: SandboxFlags): CatalogAircraft[] {
  return catalogue.filter((a) => isClassOpen(a.class, level, sandbox));
}

export interface RemapContext {
  /** SIM ON GROUND of the latest sample; null when unknown. */
  onGround: boolean | null;
  runActive: boolean;
  level: number;
  /** The career's sandbox options (M8; Unlock All Aircraft). */
  sandbox?: SandboxFlags;
}

export type RemapOutcome = { ok: true; mappings: AircraftMapping[] } | { ok: false; reason: AircraftAssignFailure };

function remapBlocked(recognition: AircraftRecognition, ctx: RemapContext): AircraftAssignFailure | null {
  if (recognition.state === 'notConnected') return 'notConnected';
  if (ctx.onGround === false) return 'airborne';
  if (ctx.runActive) return 'runActive';
  return null;
}

/** ASSIGN (or reassign) the sim's current title + livery to a catalogue entry; replaces any mapping for it. */
export function assignMapping(
  mappings: readonly AircraftMapping[],
  recognition: AircraftRecognition,
  catalogId: string,
  ctx: RemapContext,
  nowMs: number,
  catalogue: Catalogue = DEFAULT_CATALOGUE,
): RemapOutcome {
  const blocked = remapBlocked(recognition, ctx);
  if (blocked) return { ok: false, reason: blocked };
  if (recognition.state === 'notConnected') return { ok: false, reason: 'notConnected' };
  const entry = catalogEntry(catalogId, catalogue);
  if (!entry) return { ok: false, reason: 'unknownAircraft' };
  if (!isClassOpen(entry.class, ctx.level, ctx.sandbox)) return { ok: false, reason: 'classLocked' };
  const { title, livery } = recognition;
  const mapping: AircraftMapping = { title, livery: livery ?? '', catalogId, createdAtMs: nowMs };
  return { ok: true, mappings: [...mappings.filter((m) => !sameAircraft(m, title, livery)), mapping] };
}

/** Remove the mapping of the sim's current title + livery. */
export function removeMapping(mappings: readonly AircraftMapping[], recognition: AircraftRecognition, ctx: RemapContext): RemapOutcome {
  const blocked = remapBlocked(recognition, ctx);
  if (blocked) return { ok: false, reason: blocked };
  if (recognition.state === 'notConnected') return { ok: false, reason: 'notConnected' };
  const { title, livery } = recognition;
  if (!mappingFor(mappings, title, livery)) return { ok: false, reason: 'notMapped' };
  return { ok: true, mappings: mappings.filter((m) => !sameAircraft(m, title, livery)) };
}

/** What the accept check needs from the host besides the job and the career. */
export interface FleetAcceptContext {
  recognition: AircraftRecognition;
  owned: readonly OwnedAircraft[];
  /** The player confirmed the rental (the second accept after the prompt). */
  confirmRent: boolean;
  /** Tests may pass their own catalogue. */
  catalogue?: Catalogue;
  /**
   * The crew's rental fee discount (M6; crew/bonuses.ts crewRentDiscount), a
   * share in [0, 1]. The fee offered, checked and charged is the discounted
   * one (whole USD). Absent or 0: the catalogue fee.
   */
  rentDiscount?: number;
  /** The career's sandbox options (M8 item 2): Fly Any Class and Unlock All Aircraft. Absent: all off. */
  sandbox?: SandboxFlags;
}

/** The accept refusals the aircraft check can give (a subset of RunAcceptFailure). */
export type AircraftCheckFailure = Extract<
  RunAcceptFailure,
  | 'aircraftNotConnected'
  | 'aircraftUnrecognised'
  | 'classLocked'
  | 'classTooLow'
  | 'overweight'
  | 'rentNotConfirmed'
  | 'cannotAffordRent'
  | 'aircraftGrounded'
>;

export type AircraftCheck = { ok: true; aircraft: RunAircraft } | { ok: false; reason: AircraftCheckFailure; rent: RentOffer | null };

/** True when the entry may fly the job at `level`: class open, class high enough (unless Fly Any Class), cargo fits. */
export function fitsJob(entry: CatalogAircraft, job: BoardJob, level: number, sandbox?: SandboxFlags): boolean {
  const classOk = (sandbox?.anyClass ?? false) || entry.class >= job.requiredClass;
  return isClassOpen(entry.class, level, sandbox) && classOk && job.cargoKg <= entry.cargoKg;
}

/**
 * An owned aircraft that could fly the job instead of a rental: one parked at
 * the origin first, then any other, in the order given; never one of
 * `exceptCatalogId`, and never a GROUNDED one.
 */
export function ownedAlternativeFor(
  job: BoardJob,
  owned: readonly OwnedAircraft[],
  level: number,
  exceptCatalogId: string,
  catalogue: Catalogue = DEFAULT_CATALOGUE,
  cfg: WearConfig = DEFAULT_WEAR_CONFIG,
  sandbox?: SandboxFlags,
): OwnedAircraft | null {
  const fitting = owned.filter((o) => {
    if (o.catalogId === exceptCatalogId || isGrounded(o.condition, cfg)) return false;
    const entry = catalogEntry(o.catalogId, catalogue);
    return entry !== undefined && fitsJob(entry, job, level, sandbox);
  });
  return fitting.find((o) => o.locationCode === job.origin.code) ?? fitting[0] ?? null;
}

/** Accept checks 2–5 and 7 for the aircraft (see the module notes). */
export function checkAircraftForJob(
  job: BoardJob,
  fleet: FleetAcceptContext,
  career: { level: number; cashUsd: number },
  cfg: WearConfig = DEFAULT_WEAR_CONFIG,
): AircraftCheck {
  const catalogue = fleet.catalogue ?? DEFAULT_CATALOGUE;
  const r = fleet.recognition;
  if (r.state === 'notConnected') return { ok: false, reason: 'aircraftNotConnected', rent: null };
  const entry = r.state === 'recognised' ? catalogEntry(r.catalogId, catalogue) : undefined;
  if (!entry) return { ok: false, reason: 'aircraftUnrecognised', rent: null };
  if (!isClassOpen(entry.class, career.level, fleet.sandbox)) return { ok: false, reason: 'classLocked', rent: null };
  // Check 3 (§3 [C]: hard unless the sandbox's any-class mode is on); check 4, weight, is always hard.
  if (entry.class < job.requiredClass && classRequirementIsHard(fleet.sandbox)) return { ok: false, reason: 'classTooLow', rent: null };
  if (job.cargoKg > entry.cargoKg) return { ok: false, reason: 'overweight', rent: null };
  const ownedHere = fleet.owned.filter((o) => o.catalogId === entry.id && o.locationCode === job.origin.code);
  const flyable = ownedHere.find((o) => !isGrounded(o.condition, cfg));
  if (flyable) {
    return { ok: true, aircraft: { catalogId: entry.id, ownedAircraftId: flyable.id, rentUsd: 0, condition: { ...flyable.condition } } };
  }
  // Check 7 (§3 [C]): the aircraft must not be grounded.
  if (ownedHere.length > 0) return { ok: false, reason: 'aircraftGrounded', rent: null };
  const rentUsd = discountedRentUsd(entry.rentUsd, fleet.rentDiscount ?? 0);
  const rent: RentOffer = {
    catalogId: entry.id,
    rentUsd,
    ownedAlternative: ownedAlternativeFor(job, fleet.owned, career.level, entry.id, catalogue, cfg, fleet.sandbox),
  };
  if (career.cashUsd < rentUsd) return { ok: false, reason: 'cannotAffordRent', rent };
  if (!fleet.confirmRent) return { ok: false, reason: 'rentNotConfirmed', rent };
  return { ok: true, aircraft: { catalogId: entry.id, ownedAircraftId: null, rentUsd, condition: null } };
}

/** The owned aircraft that flew a completed run moves to its destination (§18.3 [C] "you move to the destination"); null for a rental or no aircraft. */
export function ownedMoveOnCompletion(active: ActiveRun): { ownedAircraftId: string; locationCode: string } | null {
  const id = active.aircraft?.ownedAircraftId ?? null;
  return id === null ? null : { ownedAircraftId: id, locationCode: active.job.destination.code };
}

/** A pending grant as player.db holds it. */
export interface GrantRow {
  id: number;
  kind: string;
  fulfilledAtMs: number | null;
}

/** One starter aircraft to hand over: the owned aircraft row and the grant it fulfils. */
export interface StarterHandover {
  grantId: number;
  aircraft: OwnedAircraft;
}

/**
 * [D] Where the starter aircraft is parked: the faction home, else (a save
 * with no identity) the board origin, else the board's fallback airport.
 */
export function starterLocationCode(homeCode: string | null, boardOriginCode: string | null, cfg: Pick<Balance, 'board'> = balance): string {
  return homeCode ?? boardOriginCode ?? cfg.board.devDefaultOriginCode;
}

/**
 * One owned aircraft (balance.aircraft.starterCatalogId) per unfulfilled
 * starterAircraft grant. Ids derive from the grant (`starter-<grantId>`), so
 * handing over the same grant twice can't create a second aircraft.
 */
export function starterHandovers(
  grants: readonly GrantRow[],
  locationCode: string,
  nowMs: number,
  cfg: Pick<Balance, 'aircraft'> = balance,
): StarterHandover[] {
  return grants
    .filter((g) => g.kind === STARTER_GRANT_KIND && g.fulfilledAtMs === null)
    .map((g) => ({
      grantId: g.id,
      aircraft: {
        id: `${STARTER_ID_PREFIX}${g.id}`,
        catalogId: cfg.aircraft.starterCatalogId,
        locationCode,
        acquiredAtMs: nowMs,
        source: STARTER_SOURCE,
        condition: { ...NEW_CONDITION },
      },
    }));
}
