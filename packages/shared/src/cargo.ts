/**
 * Trade cargo: aircraft holds, airport stashes, buying, Load/Unload and the
 * dispatch list as the engine, main process and renderer share them (deep
 * dive §5 "Buying", "Selling"; §6 Cargo logistics; M4 item 3). Every number
 * is computed in main by the engine (market/trade.ts, cargo/cargo.ts).
 * Money in whole USD, weights in kg (the UI converts), distances in nm,
 * runway lengths in ft.
 *
 * Trade cargo is separate from mission cargo: a board job's cargo is part
 * of the job (BoardJob.cargoKg) and never shows here.
 */
import type { CrewDispatchFailure, CrewDispatchMemberView, CrewRunView } from './crewRuns.js';
import type { RunAcceptFailure } from './run.js';

/** Some units of one good, with what they cost you (cost basis, whole USD for all the units). */
export interface CargoLine {
  commodityId: string;
  units: number;
  costUsd: number;
}

/** One owned aircraft's hold. */
export interface CargoHold {
  ownedAircraftId: string;
  lines: CargoLine[];
}

/** One airport's stash (unlimited; one per airport). */
export interface CargoStash {
  code: string;
  lines: CargoLine[];
}

/** Units bought at one field on one market day, per tier (the daily caps). */
export interface CargoPurchase {
  dateUtc: string;
  code: string;
  tier: number;
  units: number;
}

/** The career's trade cargo: every hold, every stash, and the purchases that count against today's caps. */
export interface CargoState {
  holds: CargoHold[];
  stashes: CargoStash[];
  purchases: CargoPurchase[];
}

/**
 * Why buying or a hold's Load / Unload / Dispatch is greyed out (deep dive
 * §6 [C]: "only when you're at that airport and the plane isn't locked to a
 * mission, out for sale, crew-flown or in repair"):
 * - `noCareer`: no career yet;
 * - `tradeLocked`: the Economy tab opens at a later level;
 * - `runActive`: you are flying a run (trade waits until it ends);
 * - `noLocation`: your location is unknown;
 * - `notHere`: the aircraft is parked at another airport;
 * - `onMission`: the aircraft is flying the active run;
 * - `crewFlown`: a crew member is flying it on a dispatch run (M6 item 3).
 * Out for sale and in repair don't exist here (sales and repairs are
 * instant).
 */
export type CargoBlock = 'noCareer' | 'tradeLocked' | 'runActive' | 'noLocation' | 'notHere' | 'onMission' | 'crewFlown';

/**
 * Why a buy, load or unload was refused:
 * - a CargoBlock;
 * - `notOwned`: no owned aircraft with that id (rentals can't trade);
 * - `notTraded`: the field doesn't sell that good today;
 * - `badUnits`: units must be a whole number ≥ 1;
 * - `capReached`: over today's buy limit for the tier at this field;
 * - `overCapacity`: more than the hold has room for;
 * - `cannotAfford`: not enough cash;
 * - `notInStash` / `notInHold`: fewer units there than asked;
 * - `error`: the change could not be saved.
 */
export type CargoFailure =
  | CargoBlock
  | 'notOwned'
  | 'notTraded'
  | 'badUnits'
  | 'capReached'
  | 'overCapacity'
  | 'cannotAfford'
  | 'notInStash'
  | 'notInHold'
  | 'error';

/**
 * Runway flags on a dispatch destination (deep dive §6 [C]):
 * - `short`: the longest runway is shorter than the aircraft needs;
 * - `stripUnverified`: no runway length is known;
 * - `unpaved`: no runway there is paved.
 */
export type RunwayFlag = 'short' | 'stripUnverified' | 'unpaved';

/** One line of a hold or stash as the Cargo tab shows it. */
export interface CargoLineView {
  commodityId: string;
  tier: number;
  units: number;
  kg: number;
  costUsd: number;
}

/** What one discovered buyer would pay for the hold today. */
export interface DispatchEntryView {
  code: string;
  name: string;
  distanceNm: number;
  /** What the buyer pays for the goods it takes (whole USD, perks and the hot multiple included). */
  revenueUsd: number;
  /** What those goods cost you. */
  costUsd: number;
  profitUsd: number;
  /** [D] The buyer takes only the goods it trades today; the rest stays in the hold. */
  partial: boolean;
  /** The goods it takes, and the ones it leaves (commodity ids). */
  takes: string[];
  leaves: string[];
  /** Longest runway, ft; null when unknown. */
  longestRunwayFt: number | null;
  flags: RunwayFlag[];
  /** A hot market today; null when hot markets aren't visible at your level. */
  hot: boolean | null;
}

/** A good the stash here holds and how many units fit in this hold now (the Load slider's max). */
export interface LoadOption {
  commodityId: string;
  maxUnits: number;
}

/** One owned aircraft in the Cargo tab (ON AIRCRAFT). */
export interface HoldView {
  ownedAircraftId: string;
  catalogId: string;
  name: string;
  locationCode: string;
  capacityKg: number;
  loadKg: number;
  lines: CargoLineView[];
  /** The aircraft loaded in MSFS is this type and it is parked at your location. */
  current: boolean;
  /** Why Buy / Load / Unload / Dispatch are greyed out; null when they are open. */
  block: CargoBlock | null;
  /** The Load sliders (goods in the stash here); empty when blocked. */
  load: LoadOption[];
  /** Every discovered buyer for this hold today, best profit first; empty when blocked or empty. */
  dispatch: DispatchEntryView[];
  /** Aircraft class (the crew rank's max class decides who may fly it; M6 item 3). */
  aircraftClass: number;
  /** Why a crew member can't be sent with this hold now (M6 item 3; it may be parked anywhere); null when they can. */
  crewBlock: CrewDispatchFailure | null;
  /** The buyers for a crew dispatch of this hold (from where it is parked); empty when crewBlock is set. */
  crewDispatch: DispatchEntryView[];
}

/** One airport's stash in the Cargo tab (AIRPORT STASH). */
export interface StashView {
  code: string;
  name: string;
  lines: CargoLineView[];
  /** The stash at your location. */
  here: boolean;
  /**
   * Owned aircraft parked here that a crew member could fly this stash out in
   * (M6 item 3: not on your run, not crew-flown, not grounded; the M7 lab
   * seam), with what of the stash would fit and its buyers today; empty when
   * crew dispatch is closed.
   */
  crewAircraft: StashCrewAircraftView[];
}

/** An owned aircraft parked at a stash that a crew member could fly it out in (M6 item 3). */
export interface StashCrewAircraftView {
  ownedAircraftId: string;
  name: string;
  aircraftClass: number;
  capacityKg: number;
  /** What a dispatch would load (stash order, as many units as fit). */
  loads: CargoLine[];
  /** The buyers of that load today, from here. */
  crewDispatch: DispatchEntryView[];
}

/** One good you can buy here today. */
export interface BuyOfferView {
  commodityId: string;
  tier: number;
  unitKg: number;
  /** Price per unit (perks included). */
  unitPriceUsd: number;
  /** Units of the tier still allowed here today. */
  remainingCapUnits: number;
  /**
   * The BUY slider's max per hold open to buying (owned aircraft id → units):
   * what fits in that hold, within the cap left and the cash (engine buyMaxUnits).
   */
  maxUnits: Record<string, number>;
}

/** A crew run in flight (M6 item 3; the IN FLIGHT section). */
export type InFlightView = CrewRunView;

/** The Cargo tab. */
export interface CargoView {
  /** The market day (UTC). */
  dateUtc: string;
  level: number;
  /** Trading (buy, load, dispatch) is open at your level. */
  tradeOpen: boolean;
  tradeFromLevel: number;
  locationCode: string | null;
  locationName: string | null;
  cashUsd: number;
  /** Why buying is greyed out; null when open. */
  buyBlock: CargoBlock | null;
  /** Today's goods here (empty when buying is blocked). */
  buy: BuyOfferView[];
  /** Owned aircraft, loaded ones first. */
  holds: HoldView[];
  /** Crew runs in flight (M6 item 3), the earliest arrival first. */
  inFlight: InFlightView[];
  /** Crew dispatch (M6 item 3): open at your level, its unlock level, and the roster for the picker. */
  crew: { unlocked: boolean; unlockLevel: number; members: CrewDispatchMemberView[] };
  /** Non-empty stashes, the one here first. */
  stashes: StashView[];
  /** The aircraft loaded in MSFS isn't one holding cargo at your location (the banner). */
  simAircraftMismatch: boolean;
  /** When the next market day starts (00:00 UTC), ms since epoch: prices, caps and buyers roll then. */
  nextRolloverMs: number;
}

/** What `cargo:buy` / `cargo:load` / `cargo:unload` return. */
export type CargoResult = { ok: true; view: CargoView } | { ok: false; reason: CargoFailure; view: CargoView };

/**
 * Why `cargo:dispatch` (fly it yourself) was refused, besides the accept
 * checks (RunAcceptFailure):
 * - a CargoBlock, `notOwned`;
 * - `emptyHold`: nothing in the hold;
 * - `noBuyer`: the field isn't a discovered buyer of anything in the hold today;
 * - `shortRunway`: the runway is short (or unverified): confirm with FLY IT ANYWAY;
 * - `simAircraftMismatch`: the aircraft loaded in MSFS isn't this one (fly the aircraft holding the cargo);
 * - `smugglerLocked`: `smuggler` on this channel is always refused; a crew
 *   dispatch goes through `crewRuns:dispatch` (M6 item 3).
 */
export type TradeRunFailure = CargoBlock | 'notOwned' | 'emptyHold' | 'noBuyer' | 'shortRunway' | 'simAircraftMismatch' | 'smugglerLocked' | 'error';

/** Options of `cargo:dispatch`. */
export interface TradeRunOptions {
  /** FLY IT ANYWAY: the player confirmed the short-runway warning. */
  flyAnyway?: boolean;
  /** Accept away from the aircraft's field ("accept anyway", as for board jobs). */
  force?: boolean;
  /** Always refused with `smugglerLocked`: a crew dispatch has its own channel (`crewRuns:dispatch`, M6 item 3). */
  smuggler?: boolean;
}

/** What `cargo:dispatch` returns. */
export type TradeRunResult =
  | { ok: true; view: CargoView }
  | {
      ok: false;
      reason: TradeRunFailure | RunAcceptFailure;
      /** For `wrongLocation`: distance from the aircraft to its field, or null when unknown. */
      distanceNm: number | null;
      view: CargoView;
    };

/** A trade run as it rides on its job (BoardJob.trade): the owned aircraft carrying the goods. */
export interface JobTrade {
  ownedAircraftId: string;
}

/** One good sold at the end of a trade run. */
export interface TradeSaleLine {
  commodityId: string;
  units: number;
  unitPriceUsd: number;
  revenueUsd: number;
  costUsd: number;
}

/**
 * The debrief's trade row (a fly-it-yourself sale): what the buyer took on
 * landing, at that day's price. The revenue is the run's cash
 * (Debrief.cashUsd); crash debt is paid first, never the loan [D].
 */
export interface DebriefTrade {
  sold: TradeSaleLine[];
  /** Goods the buyer doesn't trade today: still in the hold. */
  kept: CargoLine[];
  revenueUsd: number;
  costUsd: number;
  profitUsd: number;
  /** The buyer's market day. */
  dateUtc: string;
}

/** Trade cargo lost on a crash that failed a trade run, and its clean-up bill (deep dive §4 [C]). */
export interface CrashTradeLoss {
  lost: CargoLine[];
  cleanupUsd: number;
  fromCashUsd: number;
  debtAddedUsd: number;
}
