import { runwayFlagsOf, sellAtMarket, type DailyMarket, type DispatchRunway, type TradePerks } from '@smuggler/engine';
import type {
  ActiveRun,
  CareerIdentity,
  CargoLine,
  CargoLineView,
  CargoView,
  EfbCareerCard,
  EfbCargoCard,
  EfbCargoLine,
  EfbMissionDetails,
  EfbOffFieldDrop,
  EfbRoute,
  EfbTradeRun,
  LoanState,
  MissionRequirement,
  ModifierStatusView,
  RunState,
} from '@smuggler/shared';

/**
 * What the desktop app sends the EFB tablet's cards (M8; protocol v3 with
 * optional blocks, see packages/shared efb.ts). Pure: built from the run
 * state, the career identity and the loan view the services already expose.
 * Nothing here reads or writes MSFS.
 */

/** The active job's coordinates and run step for the route status card and the moving map; null without an active run. */
export function efbRouteOf(active: ActiveRun | null): EfbRoute | null {
  if (!active) return null;
  const { job } = active;
  return {
    origin: { latDeg: job.origin.latDeg, lonDeg: job.origin.lonDeg },
    destination: { latDeg: job.destination.latDeg, lonDeg: job.destination.lonDeg },
    pickup: job.pickup ? { latDeg: job.pickup.latDeg, lonDeg: job.pickup.lonDeg } : null,
    status: active.status,
    departed: active.firstTakeoffAtMs !== null,
  };
}

/**
 * The tablet's Mission Details: the run's details plus the live banner states
 * (M3: modifier, radar pill) and the route block (M8). Each optional block is
 * absent when it has nothing to say, so a plain job's message only gains `route`.
 */
export function efbMissionOf(state: RunState): EfbMissionDetails | null {
  if (!state.mission) return null;
  const route = efbRouteOf(state.active);
  const drop = efbOffFieldDropOf(state.mission.requirements, state.modifierStatus);
  return {
    ...state.mission,
    ...(drop ? { requirements: drop.requirements } : {}),
    ...(state.modifierStatus && !drop ? { modifierStatus: state.modifierStatus } : {}),
    ...(state.radarStatus ? { radarStatus: state.radarStatus } : {}),
    ...(route ? { route } : {}),
    ...(drop ? { offFieldDrop: drop.block } : {}),
  };
}

/**
 * An off-field drop's EFB shape (shared efb.ts v3 note): the job's `modifier`
 * and `offFieldDrop` lines leave the requirements and its live status leaves
 * `modifierStatus`, and all three travel in the optional `offFieldDrop`
 * block, so an older tablet (which rejects the new enum values) still
 * decodes the mission. The `arrival` line keeps the ring's radius. Null on
 * any other job.
 */
export function efbOffFieldDropOf(
  requirements: readonly MissionRequirement[],
  modifierStatus: ModifierStatusView | null,
): { requirements: MissionRequirement[]; block: EfbOffFieldDrop } | null {
  const modifier = requirements.find((r) => r.kind === 'modifier' && r.modifierId === 'offField');
  const rule = requirements.find((r) => r.kind === 'offFieldDrop');
  if (!modifier || modifier.kind !== 'modifier' || !rule || rule.kind !== 'offFieldDrop') return null;
  return {
    requirements: requirements.filter((r) => r !== modifier && r !== rule),
    block: {
      radiusNm: rule.radiusNm,
      xpBonus: modifier.xpBonus,
      ...(modifierStatus && modifierStatus.modifierId === 'offField' ? { status: modifierStatus } : {}),
    },
  };
}

/** The career card; null before onboarding created a career. */
export function efbCareerOf(identity: CareerIdentity | null, state: RunState, loan: LoanState): EfbCareerCard | null {
  if (!identity) return null;
  const c = state.career;
  return {
    callsign: identity.callsign,
    level: c.level,
    title: c.title,
    cashUsd: c.cashUsd,
    crashDebtUsd: c.crashDebtUsd,
    loanUsd: loan.loan?.remainingUsd ?? 0,
    totalXp: c.totalXp,
    xpIntoLevel: c.xpIntoLevel,
    xpToNext: c.xpToNext,
  };
}

// ---------------------------------------------------------------------------
// The cargo card (M8; deep dive §13 "Cargo hold", §6 Cargo logistics)

/** What the active trade run's buyer would take today (the dispatch list's numbers for one buyer). */
export interface EfbTradeRunInput {
  buyer: { code: string; name: string };
  /** The goods in the hold flying the run. */
  lines: readonly CargoLine[];
  /** The buyer's market today; null when it has none (airports.db can't resolve the field). */
  market: DailyMarket | null;
  /** The buyer's runways (airports.db). */
  runways: readonly DispatchRunway[];
  /** The runway the aircraft needs (engine aircraftMinRunwayFt). */
  minRunwayFt: number;
  /** Your hold perks at the buyer, haggler included (the same seam the landing sale uses). */
  perks: TradePerks | null;
  /** Hot markets are visible at your level (Market Intel). */
  hotVisible: boolean;
}

/**
 * The trade run block: the buyer, the expected sale at today's prices (the
 * same engine sellAtMarket the landing sale runs, so it matches the desktop's
 * dispatch list) and the runway flags there. `sale` is null when the buyer
 * trades none of the goods today (after a market-day rollover, say).
 */
export function efbTradeRunOf(input: EfbTradeRunInput): EfbTradeRun {
  const sale = input.market ? sellAtMarket(input.lines, input.market, input.perks) : null;
  return {
    buyer: { code: input.buyer.code, name: input.buyer.name },
    sale: sale && sale.sold.length > 0 ? { revenueUsd: sale.revenueUsd, costUsd: sale.costUsd, profitUsd: sale.profitUsd, partial: sale.partial } : null,
    flags: runwayFlagsOf(input.runways, input.minRunwayFt).flags,
    hot: input.hotVisible && input.market ? input.market.hot : null,
  };
}

/** Who is flying, for the cargo card. */
export interface EfbCargoRun {
  /** A run (or the tutorial) is active. */
  runActive: boolean;
  /** The owned aircraft flying it; null without a run or on a rental. */
  activeOwnedId: string | null;
  /** The active trade run's block; null without one. */
  trade: EfbTradeRun | null;
}

function efbLines(lines: readonly CargoLineView[]): EfbCargoLine[] {
  return lines.map((l) => ({ commodityId: l.commodityId, units: l.units, kg: l.kg, costUsd: l.costUsd }));
}

/**
 * The tablet's cargo card, from the Cargo tab's view. Leak-safe by
 * construction: only the current aircraft's hold and the stash at the current
 * field go out, never another hold or stash (and nothing about special ops).
 * - The current aircraft: during a run, the owned aircraft flying it (none on
 *   a rental or the tutorial); otherwise the owned aircraft the Cargo tab
 *   marks CURRENT (the type loaded in MSFS, parked at your location), loaded
 *   ones first.
 * - The current field: your location, the stash the Cargo tab marks HERE [D]
 *   (during a run that is still the departure field until the run ends).
 * Null when there is nothing to show: no goods in that hold, no stash here
 * and no trade run (the server then sends no cargo message on connect).
 */
export function efbCargoOf(view: CargoView, run: EfbCargoRun): EfbCargoCard | null {
  const current = run.runActive
    ? run.activeOwnedId === null
      ? undefined
      : view.holds.find((h) => h.ownedAircraftId === run.activeOwnedId)
    : view.holds.find((h) => h.current);
  const here = view.stashes.find((s) => s.here && s.lines.length > 0);
  const hasGoods = current !== undefined && current.lines.length > 0;
  if (!hasGoods && !here && !run.trade) return null;
  return {
    hold: current ? { name: current.name, capacityKg: current.capacityKg, loadKg: current.loadKg, lines: efbLines(current.lines) } : null,
    stash: here ? { code: here.code, name: here.name, lines: efbLines(here.lines) } : null,
    trade: run.trade,
  };
}
