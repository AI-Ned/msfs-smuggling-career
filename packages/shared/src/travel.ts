/**
 * Travel (charter), Relocate (ferry) and the "set up at home turf" rescue as
 * the engine, main process and renderer share them (deep dive §2 "Location,
 * travel, ferry"; M2 task 2d). Every amount is computed in main; money in
 * whole USD, distances in nm.
 *
 * None of these touch the sim: the player repositions their aircraft in
 * MSFS themselves.
 */

/**
 * Why a charter, ferry or rescue was refused:
 * - `runActive`: a run is active (charter and rescue);
 * - `unknownLocation`: where you are (charter) or where the aircraft is parked (ferry) isn't in airports.db;
 * - `unknownDestination`: the destination isn't a discovered airport, or airports.db can't resolve it;
 * - `sameLocation`: you (or the aircraft) are already there;
 * - `outsideRegions`: the destination is outside your unlocked regions and TRAVEL/FERRY ANYWAY wasn't confirmed;
 * - `cannotAfford`: cash doesn't cover the fare (fares never create debt);
 * - `debtBlocked`: you owe crash debt AND cash doesn't cover the fare (deep dive §3 [C]: "pay down debt to travel");
 * - `notOwned`: no owned aircraft with that id (ferry);
 * - `onActiveRun`: the aircraft flies the active run (ferry);
 * - `grounded`: a part is at 0 (ferry; deep dive §2 [C] "grounded aircraft can't … be ferried");
 * - `unknownAircraft`: the aircraft's catalogue entry is gone, so its class is unknown (ferry);
 * - `notEligible`: the rescue isn't offered now (rescue);
 * - `error`: player.db refused the write.
 */
export type TravelFailure =
  | 'runActive'
  | 'unknownLocation'
  | 'unknownDestination'
  | 'sameLocation'
  | 'outsideRegions'
  | 'cannotAfford'
  | 'debtBlocked'
  | 'notOwned'
  | 'onActiveRun'
  | 'grounded'
  | 'unknownAircraft'
  | 'notEligible'
  /** The aircraft's hold carries trade goods (M4 item 3): unload them first; a ferry would move them for free. */
  | 'cargoAboard'
  /** A crew member is flying it on a dispatch run (M6 item 3). */
  | 'crewFlown'
  | 'error';

/** One discovered airport as a travel or ferry destination, with the cost from here. */
export interface TravelDestinationView {
  code: string;
  name: string;
  distanceNm: number;
  /** The charter fare or the ferry fee. */
  costUsd: number;
  /** Cash left after paying it (may be negative when it can't be paid). */
  cashAfterUsd: number;
  /** The career's region holding it (the REGION column); null without region data or when no rung holds it. */
  regionName: string | null;
  /** Outside the unlocked regions: the confirmation is TRAVEL ANYWAY / FERRY ANYWAY. */
  outsideRegions: boolean;
  /** Why it would be refused now (outsideRegions excluded: that only needs the ANYWAY confirmation), or null. */
  refusal: TravelFailure | null;
}

/** The RELOCATE control of one owned aircraft. */
export interface FerryOptionsView {
  ownedId: string;
  /** Why this aircraft can't be ferried at all now (grounded, on the active run, …), or null. */
  blocked: TravelFailure | null;
  /** Every discovered airport except where it is parked. */
  destinations: TravelDestinationView[];
}

/**
 * Why the rescue is offered: `outOfTerritory` = you are outside your unlocked
 * regions (deep dive §2 [C]); `emptyBoard` = an empty board away from home
 * inside them ([D]).
 */
export type RescueCause = 'outOfTerritory' | 'emptyBoard';

/** The "set up at home turf" rescue (deep dive §2 [C]). */
export interface HomeTurfRescueView {
  /** The button shows (the board is empty and you're away from home). */
  eligible: boolean;
  /** Why it is offered; null when it isn't. */
  cause: RescueCause | null;
  homeCode: string | null;
  homeName: string | null;
  /** The owned aircraft that goes with you, or null (none recognised here, or grounded). */
  aircraftId: string | null;
  aircraftName: string | null;
}

/** What `travel:get` returns and `travel:updated` pushes. */
export interface TravelState {
  /** Where you are now (the board origin); null when unknown. */
  locationCode: string | null;
  locationName: string | null;
  cashUsd: number;
  crashDebtUsd: number;
  runActive: boolean;
  /** Charter destinations: every discovered airport except where you are, nearest first. */
  destinations: TravelDestinationView[];
  /** One per owned aircraft, in the Hangar's order. */
  ferries: FerryOptionsView[];
  rescue: HomeTurfRescueView;
}

/** Options of a charter or ferry. */
export interface TravelOptions {
  /** TRAVEL ANYWAY / FERRY ANYWAY: the player confirmed a destination outside the unlocked regions. */
  confirmOutsideRegions?: boolean;
}

/** What `travel:charter`, `travel:ferry` and `travel:rescue` return. */
export type TravelResult = { ok: true; state: TravelState } | { ok: false; reason: TravelFailure; state: TravelState };
