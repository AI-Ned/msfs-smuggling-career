/**
 * Remote crew trading (deep dive §8 "Remote trading (L20)", the rank table's
 * "Remote carry cap", §5 "Crew buys share the cap"; BUILD_PLAN §6 M6 item 4):
 * an idle crew member buys or sells at their station's market for you, into
 * or out of the hold of an owned aircraft parked there, for a commission. The
 * rules are pure engine functions (@smuggler/engine crew/remoteTrade.ts);
 * main hosts them and the renderer shows them (the Economy tab). Money in
 * whole USD, weights in kg, times Unix epoch ms (UTC).
 */
import type { CargoLineView } from './cargo.js';
import type { CrewRank, CrewRole } from './crew.js';

export type CrewTradeSide = 'buy' | 'sell';

/**
 * Why a remote trade is refused:
 * - `noCareer`: no career yet.
 * - `crewTradeLocked`: below the crew trading level (§8 [C] L20).
 * - `memberNotFound` / `memberOnRun`: no such member, or they are flying a crew run.
 * - `notOwned`: no owned aircraft with that id.
 * - `unknownAircraft`: its catalogue entry is unknown (no class).
 * - `notAtStation`: the aircraft isn't parked at the member's station.
 * - `classTooHigh`: above the member's rank's max class (they can't use it).
 * - `onMission`: it is flying your active run.
 * - `crewFlown`: another crew member is flying it.
 * - `grounded`: it needs repairs first.
 * - `noMarket`: no market at the station today.
 * - `notTraded`: the station doesn't trade that good today.
 * - `badUnits`: units must be a whole number ≥ 1.
 * - `overCarryCap`: more units than the member's rank carries in one errand.
 * - `capReached`: past the station's daily buy cap for the good's tier (shared with your own buys).
 * - `overCapacity`: more than fits in the hold.
 * - `cannotAfford`: cash can't cover the goods and the commission.
 * - `notAboard`: the hold doesn't have that many units of the good.
 * - `quoteChanged`: the trade's numbers now differ from the quote you
 *   confirmed (a new market day, perks or the hold changed); the result
 *   carries the fresh quote to confirm instead.
 * - `error`: the save failed (nothing changed).
 */
export type CrewTradeFailure =
  | 'noCareer'
  | 'crewTradeLocked'
  | 'memberNotFound'
  | 'memberOnRun'
  | 'notOwned'
  | 'unknownAircraft'
  | 'notAtStation'
  | 'classTooHigh'
  | 'onMission'
  | 'crewFlown'
  | 'grounded'
  | 'noMarket'
  | 'notTraded'
  | 'badUnits'
  | 'overCarryCap'
  | 'capReached'
  | 'overCapacity'
  | 'cannotAfford'
  | 'notAboard'
  | 'quoteChanged'
  | 'error';

/** One remote trade the renderer asks for (ids and codes only; main resolves and checks everything). */
export interface CrewTradeRequest {
  memberId: string;
  ownedAircraftId: string;
  side: CrewTradeSide;
  commodityId: string;
  units: number;
}

/** A confirmed remote trade: the request and the quote's net the player saw (refused with `quoteChanged` when it differs now). */
export interface CrewTradeExecuteRequest extends CrewTradeRequest {
  quotedNetUsd: number;
}

/** The numbers of a remote trade before you confirm it. */
export interface CrewTradeQuote {
  side: CrewTradeSide;
  /** The member's station (where the trade happens). */
  code: string;
  commodityId: string;
  units: number;
  /** Per unit at the station today (hold perks, hot and the haggler included on sells). */
  unitPriceUsd: number;
  /** units × unit price. */
  goodsUsd: number;
  /** The crew's commission (§8 [C] 10%). */
  commissionUsd: number;
  /** Buy: what leaves cash (goods + commission). Sell: what you get (goods − commission), crash debt first. */
  netUsd: number;
  /** Sell: the part of the net that pays crash debt; buy: 0. */
  debtRepaidUsd: number;
}

export type CrewTradeQuoteResult = { ok: true; quote: CrewTradeQuote } | { ok: false; reason: CrewTradeFailure };

export type CrewTradeResult =
  | { ok: true; quote: CrewTradeQuote; state: CrewTradeState }
  | { ok: false; reason: CrewTradeFailure; state: CrewTradeState; quote?: CrewTradeQuote };

/** A good the station sells today, as one member's buy list shows it. */
export interface CrewTradeBuyView {
  commodityId: string;
  tier: number;
  unitKg: number;
  unitPriceUsd: number;
  /** Units of the tier still allowed at the station today (shared with your own buys). */
  remainingCapUnits: number;
  /** The most units one buy can take into each usable aircraft (carry cap, cap left, capacity, cash with the commission). */
  maxUnits: Record<string, number>;
}

/** A good in a usable aircraft's hold that the station buys today. */
export interface CrewTradeSellView {
  commodityId: string;
  unitPriceUsd: number;
  /** The most units one sell can move (carry cap, units aboard). */
  maxUnits: number;
}

/** An owned aircraft at the member's station that they can use. */
export interface CrewTradeAircraftView {
  ownedAircraftId: string;
  name: string;
  capacityKg: number;
  loadKg: number;
  lines: CargoLineView[];
  sell: CrewTradeSellView[];
}

/** One crew member in the Economy tab's crew trading section. */
export interface CrewTradeMemberView {
  memberId: string;
  name: string;
  rank: CrewRank;
  role: CrewRole;
  stationCode: string;
  stationName: string | null;
  /** §8 [C] the rank's remote carry cap (units per remote buy or sell). */
  carryCapUnits: number;
  /** Why this member can't trade now (on a run, no usable aircraft at their station, no market there); null when they can. */
  block: CrewTradeFailure | null;
  /** Usable aircraft at their station (empty when blocked). */
  aircraft: CrewTradeAircraftView[];
  /** What the station sells today (empty when blocked). */
  buy: CrewTradeBuyView[];
}

/** The Economy tab's crew trading section (all computed in main). */
export interface CrewTradeState {
  unlocked: boolean;
  unlockLevel: number;
  /** §8 [C] 0.1 = 10%, both ways. */
  commission: number;
  cashUsd: number;
  members: CrewTradeMemberView[];
}
