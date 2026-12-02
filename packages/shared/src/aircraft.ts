/**
 * The aircraft system as the engine, main process and renderer share it (deep
 * dive §2 "Recognition", "Rent vs own"; §15 `Aircraft`). The catalogue itself
 * is content (@smuggler/content AIRCRAFT_CATALOGUE); these types refer to its
 * entries by id. Money in whole USD.
 */

/**
 * What the player's MSFS aircraft is (deep dive §2 [C]: three states):
 * - `recognised`: matched to a catalogue entry, by the player's assignment
 *   (`mapping`) or by the catalogue's title patterns (`pattern`);
 * - `unrecognised`: the sim reports a title nothing matches (ASSIGN it);
 * - `notConnected`: no title from the sim (not connected, or no sample yet).
 */
export type AircraftRecognition =
  | { state: 'recognised'; catalogId: string; via: 'mapping' | 'pattern'; title: string; livery: string | null }
  | { state: 'unrecognised'; title: string; livery: string | null }
  | { state: 'notConnected' };

/**
 * The player's assignment of one MSFS title + livery to a catalogue entry
 * (remembered per aircraft and livery). `livery` is '' when the sim reports none.
 */
export interface AircraftMapping {
  title: string;
  livery: string;
  catalogId: string;
  createdAtMs: number;
}

/** The three parts that wear (deep dive §2 "Wear" [C]). A stable union: the failures item maps each part to sim failures. */
export type AircraftPart = 'engine' | 'gear' | 'airframe';

/** Every part, in display order. */
export const AIRCRAFT_PARTS: readonly AircraftPart[] = ['engine', 'gear', 'airframe'];

/** Condition of each part, 0–100 (100 = new, 0 = broken). */
export type AircraftCondition = Record<AircraftPart, number>;

/** Condition points lost per part (≥ 0). */
export type AircraftWear = Record<AircraftPart, number>;

/** Deep dive §2 [C]: AIRWORTHY, NEEDS WORK (any part low), GROUNDED (any part at 0). */
export type AircraftConditionLabel = 'airworthy' | 'needsWork' | 'grounded';

/** What a repair covers: one part, or Repair All. */
export type RepairScope = AircraftPart | 'all';

/** An aircraft the career owns (deep dive §15 `Aircraft`). */
export interface OwnedAircraft {
  id: string;
  catalogId: string;
  /** Airport code where it is parked. */
  locationCode: string;
  acquiredAtMs: number;
  /** How it was acquired, e.g. `starterGrant`. */
  source: string;
  /** Wear of each part (M2 task 2b; aircraft owned before it start at 100). */
  condition: AircraftCondition;
}

/** Which aircraft flies an accepted run, recorded on the ActiveRun. */
export interface RunAircraft {
  catalogId: string;
  /**
   * The owned aircraft flown (no rent), or null for a rental. Also null for the
   * tutorial's faction-provided aircraft (rentUsd 0; never charged, never worn).
   */
  ownedAircraftId: string | null;
  /** Rent charged at accept (0 when owned). */
  rentUsd: number;
  /**
   * The owned aircraft's condition when the run was accepted (for the
   * failures item's risk warning and per-run roll); null for a rental.
   */
  condition: AircraftCondition | null;
}

/** Wear an owned aircraft took when a run ended (debrief "Aircraft wear", crash report). */
export interface OwnedWearReport {
  ownedAircraftId: string;
  /** Points lost per part (flights flown + any crash hit). */
  wear: AircraftWear;
  /** The crash hit is included (a crash that failed the job). */
  crash: boolean;
}

/** The rental damage fee of a crash (deep dive §2/§4: 25% of price), charged cash first, the rest as crash debt. */
export interface RentalDamageReport {
  catalogId: string;
  feeUsd: number;
  fromCashUsd: number;
  debtAddedUsd: number;
}

/** Repair cost of each scope, whole USD (0 when the part is at 100). */
export type RepairQuote = Record<RepairScope, number>;

/** What selling an owned aircraft now would do (computed in main; the SELL confirmation shows it). */
export interface SaleQuote {
  /** Resale value: 60% of price x wear factor. */
  proceedsUsd: number;
  /** The part that pays off crash debt first. */
  debtRepaidUsd: number;
  /** The rest, to cash. */
  toCashUsd: number;
}

/** An owned aircraft as the UI shows it: condition label, repair quote and resale value. */
export interface OwnedAircraftView extends OwnedAircraft {
  /** Display name (catalogue or custom entry; the raw id when neither has it). */
  name: string;
  label: AircraftConditionLabel;
  repairQuote: RepairQuote;
  /** What selling it now pays (before crash debt is paid off from it); 0 when the price is unknown. */
  resaleUsd: number;
  /** The sale now, or null when it would be refused (see saleBlocked). */
  sale: SaleQuote | null;
  /** Why SELL is refused now, or null. */
  saleBlocked: HangarFailure | null;
  /** It is flying the active run (no repair or sale until the run ends). */
  onActiveRun: boolean;
}

/** Aircraft class 1-6 (deep dive §2 "Classes"). */
export type AircraftClassNumber = 1 | 2 | 3 | 4 | 5 | 6;

/**
 * A player-made catalogue entry (deep dive §2 "Custom aircraft"; M2 task 2c;
 * no image until M8). Its id starts with `custom-`. It joins title
 * recognition (its MSFS title as a pattern) and ASSIGN like any catalogue
 * entry, and is bought at its class's average price.
 */
export interface CustomAircraft {
  id: string;
  name: string;
  /** The MSFS TITLE it is recognised by, as entered ('' = recognised only through ASSIGN). */
  msfsTitle: string;
  class: AircraftClassNumber;
  cargoKg: number;
  cruiseKt: number;
  rangeNm: number;
  /** Shortest usable runway when below the class minimum, ft; null = the class minimum. */
  minRunwayFt: number | null;
  createdAtMs: number;
}

/** What the custom aircraft form sends (main validates it again and computes the price). */
export type CustomAircraftInput = Omit<CustomAircraft, 'id' | 'createdAtMs'>;

/** A form field that failed validation. */
export type CustomAircraftField = 'name' | 'msfsTitle' | 'class' | 'cargoKg' | 'cruiseKt' | 'rangeNm' | 'minRunwayFt';

/**
 * Why creating or deleting a custom aircraft was refused:
 * - `invalid`: fields out of range (listed in `fields`);
 * - `classLocked`: the class isn't unlocked at the career level;
 * - `titleTaken`: another custom aircraft already has this MSFS title;
 * - `notFound`: no custom aircraft with that id;
 * - `owned`: copies are still owned (deep dive §2 [C]: deletable once none are);
 * - `inUse`: the active run flies it;
 * - `error`: player.db refused the write.
 */
export type CustomAircraftFailure = 'invalid' | 'classLocked' | 'titleTaken' | 'notFound' | 'owned' | 'inUse' | 'error';

/** The rental the accept check offers (deep dive §2 [C]: a confirmation modal that suggests an owned alternative). */
export interface RentOffer {
  catalogId: string;
  rentUsd: number;
  /** An owned aircraft that could fly this job instead, preferring one parked at the origin; null when none. */
  ownedAlternative: OwnedAircraft | null;
}

/** What `aircraft:get` / `aircraft:assign` / `aircraft:unassign` return and `aircraft:updated` pushes. */
export interface AircraftState {
  recognition: AircraftRecognition;
  /** The mapping that applies to the current title + livery, or null. */
  mapping: AircraftMapping | null;
  /** Catalogue ids the player may ASSIGN at their level (unlocked classes only). */
  assignableIds: string[];
  owned: OwnedAircraftView[];
  /** Assign/remove are allowed now (on the ground and no active run). */
  canRemap: boolean;
  /** The player's custom aircraft (they join the catalogue; names for the UI). */
  customAircraft: CustomAircraft[];
}

/**
 * Why an assign or remove was refused:
 * - `notConnected`: no title from the sim to assign;
 * - `airborne` / `runActive`: assignments can't change in flight or during a run (deep dive §2 [C]);
 * - `classLocked`: the chosen aircraft's class isn't unlocked at the career level;
 * - `unknownAircraft`: no catalogue entry with that id;
 * - `notMapped`: remove with no assignment for this title + livery;
 * - `error`: player.db refused the write.
 */
export type AircraftAssignFailure = 'notConnected' | 'airborne' | 'runActive' | 'classLocked' | 'unknownAircraft' | 'notMapped' | 'error';

export type AircraftAssignResult = { ok: true; state: AircraftState } | { ok: false; reason: AircraftAssignFailure; state: AircraftState };

/**
 * Why a repair or sale was refused:
 * - `notOwned`: no owned aircraft with that id;
 * - `runActive`: it is flying the active run (deep dive §2 [C]: no sale while flying);
 * - `nothingToRepair`: the part (or every part) is already at 100;
 * - `cannotAfford`: cash doesn't cover the repair;
 * - `unknownPrice`: no catalogue or custom entry gives its price, so no resale value (sale only);
 * - `inRepair`: it is in the repair shop (sale only; deep dive §2 [C]);
 * - `error`: player.db refused the write.
 */
/**
 * `cargoAboard` (M4 item 3; deep dive §2 [C] "You can't sell ... with cargo aboard"): the hold carries trade goods.
 * `crewFlown` (M6 item 3): a crew member is flying it on a dispatch run (no repair or sale until it lands).
 */
export type HangarFailure = 'notOwned' | 'runActive' | 'nothingToRepair' | 'cannotAfford' | 'unknownPrice' | 'inRepair' | 'cargoAboard' | 'crewFlown' | 'error';

/** What `aircraft:repair` / `aircraft:sell` return. */
export type HangarResult = { ok: true; state: AircraftState } | { ok: false; reason: HangarFailure; state: AircraftState };

/** One aircraft in the Showroom (catalogue or custom); amounts computed in main. */
export interface ShowroomEntry {
  catalogId: string;
  name: string;
  class: AircraftClassNumber;
  cargoKg: number;
  cruiseKt: number;
  rangeNm: number;
  rentUsd: number;
  priceUsd: number;
  minRunwayFt: number | null;
  /** A player-made entry (deletable when none are owned). */
  custom: boolean;
  /** The MSFS title of a custom entry ('' for none); null for the catalogue. */
  msfsTitle: string | null;
  /** Copies the career owns. */
  ownedCount: number;
  /**
   * The rental fee accept charges after the crew's rent discount (M6; engine
   * discountedRentUsd). Absent when the crew gives no discount.
   */
  crewRentUsd?: number;
}

/** The custom aircraft form's limits for one class. */
export interface CustomLimits {
  minCargoKg: number;
  maxCargoKg: number;
  minCruiseKt: number;
  maxCruiseKt: number;
  minRangeNm: number;
  maxRangeNm: number;
  minRunwayFt: number;
  maxRunwayFt: number;
}

/** One class in the Showroom: locked classes are browsable, not buyable. */
export interface ShowroomClass {
  class: AircraftClassNumber;
  /** The level the class unlocks at (unlock ladder). */
  unlockLevel: number;
  unlocked: boolean;
  /** What a custom aircraft of this class costs (the class average). */
  customPriceUsd: number;
  customLimits: CustomLimits;
  entries: ShowroomEntry[];
}

/** What `showroom:get` returns and `showroom:updated` pushes. */
export interface ShowroomState {
  classes: ShowroomClass[];
  /** Where a bought aircraft is parked (the player's current location); null when unknown. */
  locationCode: string | null;
  cashUsd: number;
  level: number;
  /** A run is active: no buying. */
  runActive: boolean;
  /** The crew's rental fee discount (M6, a share). Absent when there is none. */
  crewRentDiscount?: number;
}

/**
 * Why a purchase was refused:
 * - `unknownAircraft`: no catalogue or custom entry with that id;
 * - `classLocked`: its class isn't unlocked at the career level;
 * - `cannotAfford`: cash doesn't cover the price;
 * - `runActive`: buy after the active run ends;
 * - `noLocation`: the current location is unknown;
 * - `error`: player.db refused the write.
 */
export type BuyFailure = 'unknownAircraft' | 'classLocked' | 'cannotAfford' | 'runActive' | 'noLocation' | 'error';

/** What `showroom:buy` returns. */
export type BuyResult =
  | { ok: true; ownedId: string; showroom: ShowroomState; aircraft: AircraftState }
  | { ok: false; reason: BuyFailure; showroom: ShowroomState; aircraft: AircraftState };

/** What `customAircraft:create` / `customAircraft:delete` return. */
export type CustomAircraftResult =
  | { ok: true; id: string; showroom: ShowroomState; aircraft: AircraftState }
  | { ok: false; reason: CustomAircraftFailure; fields: CustomAircraftField[]; showroom: ShowroomState; aircraft: AircraftState };

/** What `customAircraft:detect` returns: the sim's current TITLE and livery (read in main from telemetry), both null when not connected. */
export interface DetectedTitle {
  title: string | null;
  livery: string | null;
}
