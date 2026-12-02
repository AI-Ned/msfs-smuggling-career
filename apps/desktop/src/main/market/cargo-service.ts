/**
 * The Cargo tab, hosted in the main process (M4 item 3; deep dive §5
 * "Buying", "Selling"; §6 Cargo logistics). The rules are pure engine
 * functions (cargo/cargo.ts, market/trade.ts); the cash-moving commands live
 * in RunService (it owns the cash and the CargoState). This service builds
 * the view and checks a fly-it-yourself dispatch before RunService accepts
 * it:
 * - the holds (every owned aircraft, loaded ones first), the stashes and
 *   today's goods here with their price and cap left;
 * - per hold, the Load sliders' max (the capacity clamp) and the dispatch
 *   list: every discovered field that buys something in it today, with its
 *   longest runway and flags from airports.db (read-only);
 * - the banner when the aircraft loaded in MSFS isn't one holding cargo here.
 * SEND A SMUGGLER (M6 item 3): each hold's crew block and its crew dispatch
 * list (from wherever it is parked), each stash's owned aircraft parked there
 * with what of it would load and its buyers, the runs IN FLIGHT and the
 * roster for the picker come from the `crewRuns` host (CrewRunService); the
 * dispatch itself goes through `crewRuns:dispatch`. `cargo:dispatch` with
 * `smuggler` still refuses (`smugglerLocked`). Nothing here touches the sim.
 *
 * It also builds the EFB tablet's cargo card (M8, efb-cards.ts efbCargoOf):
 * the current aircraft's hold, the stash here and the active trade run's
 * expected sale, pushed through `onEfbUpdate` with every refresh (the EFB
 * server pushes only real changes).
 */
import type { AirportQueries, AirportRecord } from '@smuggler/airportdb/db';
import { commodityById } from '@smuggler/content';
import {
  aircraftMinRunwayFt,
  isTradeJob,
  buyBlockOf,
  conditionLabel,
  crewAircraftBlockOf,
  crewDispatchOpensAtLevel,
  crewFlownIds,
  loadStashForCrew,
  buyMaxUnits,
  catalogEntry,
  dispatchList,
  holdBlockOf,
  holdOf,
  marketDateUtc,
  marketIntelAt,
  maxLoadUnits,
  nextMarketRolloverMs,
  noTradePerks,
  perkBuyUsd,
  remainingCapUnits,
  stashOf,
  cargoKgOf,
  tradeJobOf,
  tradeOpensAtLevel,
  tradeRunRefusal,
  type CargoAccess,
  type Catalogue,
  type DailyMarket,
  type DispatchCandidate,
  type DispatchRunway,
  type TradePerksAt,
} from '@smuggler/engine';
import type {
  ActiveRun,
  AircraftRecognition,
  BoardAirport,
  BuyOfferView,
  CargoLine,
  CargoLineView,
  CargoResult,
  CargoState,
  CargoView,
  CrewDispatchMemberView,
  CrewRun,
  CrewRunView,
  DispatchEntryView,
  EfbCargoCard,
  EfbTradeRun,
  HoldView,
  OwnedAircraft,
  StashView,
  StashCrewAircraftView,
  TradeRunOptions,
  TradeRunResult,
} from '@smuggler/shared';
import { efbCargoOf, efbTradeRunOf } from '../efb/efb-cards';
import type { CargoOutcomeForIpc, TradeAcceptOutcome } from '../run/run-service';
import type { MarketPoint } from './market-service';

/** Crew dispatch runs as the Cargo tab shows them (M6 item 3; CrewRunService). */
export interface CargoCrewRunsHost {
  /** Crew dispatch is open (a career, the crew and trading). */
  isOpen(): boolean;
  /** The runs in flight (aircraft and members busy). */
  runs(): readonly Pick<CrewRun, 'ownedAircraftId' | 'memberId'>[];
  inFlightViews(): CrewRunView[];
  members(): CrewDispatchMemberView[];
}

/** The RunService parts the Cargo tab reads and commands. */
export interface CargoRun {
  getCargo(): CargoState;
  cargoAccess(): CargoAccess;
  getCareer(): { cashUsd: number; level: number };
  buyGoods(ownedId: string, commodityId: string, units: number): CargoOutcomeForIpc;
  loadCargo(ownedId: string, commodityId: string, units: number): CargoOutcomeForIpc;
  unloadCargo(ownedId: string, commodityId: string, units: number): CargoOutcomeForIpc;
  acceptTrade(job: ReturnType<typeof tradeJobOf>, options?: { force?: boolean }): TradeAcceptOutcome;
}

export interface CargoServiceOptions {
  /** The read-only airports.db; null when it failed to open (then no market and no buyers). */
  queries: AirportQueries | null;
  run: CargoRun;
  /** A field's market on a day at a level (MarketService.marketAt). */
  marketAt: (code: string, nowMs: number, level: number) => DailyMarket | null;
  /** The current location (BoardService.locationAirport). */
  getLocation: () => BoardAirport | null;
  /** The discovered fields, resolved (TravelService.context().discovered). */
  getDiscovered: () => readonly MarketPoint[];
  /** The sim's aircraft, the owned fleet and the catalogue (AircraftService.acceptContext). */
  getFleet: () => { recognition: AircraftRecognition; owned: readonly OwnedAircraft[]; catalogue: Catalogue };
  /** Hold perks per field (the M5 seam); none when absent. */
  perksAt?: TradePerksAt;
  /** Crew dispatch runs (M6 item 3); absent: closed, nothing in flight. */
  crewRuns?: CargoCrewRunsHost;
  now: () => number;
  /** Called with the new view after every visible change (wire to the cargo:updated push). */
  onUpdate: (view: CargoView) => void;
  /** The active run (RunService.getActive), for the EFB cargo card's current hold and trade run. */
  getActive?: () => ActiveRun | null;
  /** Called with the EFB cargo card on every refresh and command (M8; wire to EfbServer.updateCargo, which pushes only changes). */
  onEfbUpdate?: (card: EfbCargoCard | null) => void;
  log?: (message: string) => void;
}

const toBoardAirport = (r: AirportRecord): BoardAirport => ({ ident: r.ident, code: r.code, name: r.name, latDeg: r.latDeg, lonDeg: r.lonDeg });

export class CargoService {
  private readonly opts: CargoServiceOptions;
  private readonly perksAt: TradePerksAt;
  private readonly log: (message: string) => void;
  /** airports.db is read-only, so a code's answer never changes. */
  private readonly records = new Map<string, AirportRecord | null>();
  private readonly runways = new Map<string, DispatchRunway[]>();
  private pushedKey: string | null = null;

  constructor(opts: CargoServiceOptions) {
    this.opts = opts;
    this.perksAt = opts.perksAt ?? noTradePerks;
    this.log = opts.log ?? (() => {});
  }

  private record(code: string): AirportRecord | null {
    const cached = this.records.get(code);
    if (cached !== undefined) return cached;
    const found = this.opts.queries?.getByCode(code)[0] ?? null;
    this.records.set(code, found);
    return found;
  }

  private runwaysOf(ident: string): DispatchRunway[] {
    const cached = this.runways.get(ident);
    if (cached) return cached;
    const list = (this.opts.queries?.getRunways(ident) ?? []).map((r) => ({ lengthFt: r.lengthFt, surface: r.surfaceCategory }));
    this.runways.set(ident, list);
    return list;
  }

  private lineViews(lines: readonly CargoLine[]): CargoLineView[] {
    return lines.map((l) => {
      const c = commodityById(l.commodityId);
      return { commodityId: l.commodityId, tier: c?.tier ?? 0, units: l.units, kg: cargoKgOf([l]), costUsd: l.costUsd };
    });
  }

  /** The discovered fields as dispatch candidates on the day of `nowMs` (their markets and runways). */
  private candidates(nowMs: number, level: number): DispatchCandidate[] {
    const hotVisible = marketIntelAt(level).hot;
    const out: DispatchCandidate[] = [];
    for (const p of this.opts.getDiscovered()) {
      const record = this.record(p.code);
      if (!record) continue;
      const market = this.opts.marketAt(p.code, nowMs, level);
      if (!market) continue;
      out.push({ airport: toBoardAirport(record), market, runways: this.runwaysOf(record.ident), hotVisible });
    }
    return out;
  }

  /** One aircraft's dispatch list today (empty when the field or its class is unknown). */
  private dispatchFor(o: Pick<OwnedAircraft, 'locationCode' | 'catalogId'>, lines: readonly CargoLine[], candidates: readonly DispatchCandidate[], catalogue: Catalogue): DispatchEntryView[] {
    const from = this.record(o.locationCode);
    const entry = catalogEntry(o.catalogId, catalogue);
    if (!from || !entry || lines.length === 0) return [];
    return dispatchList(lines, toBoardAirport(from), candidates, aircraftMinRunwayFt(entry), this.perksAt);
  }

  /**
   * The crew dispatch list (M6 item 3): the buyers of these lines today from
   * `fromCode` in this catalogue aircraft (the same rules as the fly-it-yourself
   * list; crew refuse the SHORT ones). CrewRunService checks the buyer with it.
   */
  crewDispatchFor(fromCode: string, catalogId: string, lines: readonly CargoLine[]): DispatchEntryView[] {
    const level = this.opts.run.getCareer().level;
    return this.dispatchFor({ locationCode: fromCode, catalogId }, lines, this.candidates(this.opts.now(), level), this.opts.getFleet().catalogue);
  }

  getView(): CargoView {
    const nowMs = this.opts.now();
    const dateUtc = marketDateUtc(nowMs);
    const access = this.opts.run.cargoAccess();
    const cargo = this.opts.run.getCargo();
    const career = this.opts.run.getCareer();
    const fleet = this.opts.getFleet();
    const location = this.opts.getLocation();
    const level = access.level;
    // The buyers' markets and runways, built once and only when a loaded hold can dispatch.
    let candidates: DispatchCandidate[] | null = null;
    const buyers = (): DispatchCandidate[] => (candidates ??= this.candidates(nowMs, level));
    const recognised = fleet.recognition.state === 'recognised' ? fleet.recognition.catalogId : null;
    // Crew dispatch (M6 item 3): open, the runs in flight and who may fly what.
    const crewOpen = this.opts.crewRuns?.isOpen() ?? false;
    const crewAccess = { hasCareer: access.hasCareer, level, activeOwnedId: access.activeOwnedId, runs: this.opts.crewRuns?.runs() ?? [] };
    // An aircraft a crew member is flying is never the one loaded in MSFS (not CURRENT, not on the EFB card, not in the
    // mismatch banner), even when the sim has the same type loaded at its field.
    const flown = new Set(crewFlownIds(crewAccess.runs));
    const crewAircraftOf = (o: OwnedAircraft) => {
      const entry = catalogEntry(o.catalogId, fleet.catalogue);
      return {
        id: o.id,
        locationCode: o.locationCode,
        aircraftClass: entry?.class ?? null,
        cruiseKt: entry?.cruiseKt ?? 0,
        capacityKg: entry?.cargoKg ?? 0,
        grounded: conditionLabel(o.condition) === 'grounded',
      };
    };

    const holds: HoldView[] = fleet.owned.map((o) => {
      const entry = catalogEntry(o.catalogId, fleet.catalogue);
      const capacityKg = entry?.cargoKg ?? 0;
      const lines = holdOf(cargo, o.id);
      const block = holdBlockOf(access, o);
      const stash = block === null ? stashOf(cargo, o.locationCode) : [];
      const crewBlock = crewAircraftBlockOf(crewAccess, crewAircraftOf(o)) ?? (lines.length === 0 ? 'emptyHold' : null);
      return {
        ownedAircraftId: o.id,
        catalogId: o.catalogId,
        name: entry?.name ?? o.catalogId,
        locationCode: o.locationCode,
        capacityKg,
        loadKg: cargoKgOf(lines),
        lines: this.lineViews(lines),
        current: recognised === o.catalogId && location !== null && o.locationCode === location.code && !flown.has(o.id),
        block,
        load: stash.map((l) => ({ commodityId: l.commodityId, maxUnits: maxLoadUnits(lines, capacityKg, l.commodityId, l.units) })),
        dispatch: block === null && lines.length > 0 ? this.dispatchFor(o, lines, buyers(), fleet.catalogue) : [],
        aircraftClass: entry?.class ?? 0,
        crewBlock,
        crewDispatch: crewOpen && crewBlock === null ? this.dispatchFor(o, lines, buyers(), fleet.catalogue) : [],
      };
    });
    holds.sort((a, b) => Number(b.lines.length > 0) - Number(a.lines.length > 0) || Number(b.current) - Number(a.current) || a.name.localeCompare(b.name) || a.ownedAircraftId.localeCompare(b.ownedAircraftId));

    const stashes: StashView[] = cargo.stashes.map((st) => {
      // Owned aircraft parked at this stash that a crew member could fly it out in (the M7 lab seam).
      const crewAircraft: StashCrewAircraftView[] = crewOpen
        ? fleet.owned
            .filter((o) => o.locationCode === st.code && crewAircraftBlockOf(crewAccess, crewAircraftOf(o)) === null)
            .map((o) => {
              const entry = catalogEntry(o.catalogId, fleet.catalogue);
              const capacityKg = entry?.cargoKg ?? 0;
              const load = loadStashForCrew(cargo, st.code, o.id, capacityKg);
              const aboard = holdOf(load.cargo, o.id);
              return {
                ownedAircraftId: o.id,
                name: entry?.name ?? o.catalogId,
                aircraftClass: entry?.class ?? 0,
                capacityKg,
                loads: load.loaded,
                crewDispatch: load.loaded.length > 0 ? this.dispatchFor(o, aboard, buyers(), fleet.catalogue) : [],
              };
            })
        : [];
      return {
        code: st.code,
        name: this.record(st.code)?.name ?? st.code,
        lines: this.lineViews(st.lines),
        here: location?.code === st.code,
        crewAircraft,
      };
    });
    stashes.sort((a, b) => Number(b.here) - Number(a.here) || a.code.localeCompare(b.code));

    const buyBlock = buyBlockOf(access);
    const market = buyBlock === null && location ? this.opts.marketAt(location.code, nowMs, level) : null;
    const perks = location ? this.perksAt(location.code) : null;
    const openHolds = holds.filter((h) => h.block === null);
    // A lab product listed by the sell guarantee is sell-only (engine market.ts labFallback).
    const buy: BuyOfferView[] = (market?.goods ?? []).filter((g) => !g.labFallback).map((g) => {
      const unitPriceUsd = perkBuyUsd(g.buyUsd, perks);
      const capLeft = remainingCapUnits(cargo, market?.code ?? '', dateUtc, g.commodity.tier);
      const maxUnits: Record<string, number> = {};
      for (const h of openHolds) {
        maxUnits[h.ownedAircraftId] = buyMaxUnits({
          holdLines: holdOf(cargo, h.ownedAircraftId),
          capacityKg: h.capacityKg,
          commodityId: g.commodity.id,
          remainingCapUnits: capLeft,
          cashUsd: career.cashUsd,
          unitPriceUsd,
        });
      }
      return { commodityId: g.commodity.id, tier: g.commodity.tier, unitKg: g.commodity.unitKg, unitPriceUsd, remainingCapUnits: capLeft, maxUnits };
    });

    const loadedHere = holds.filter((h) => location !== null && h.locationCode === location.code && h.lines.length > 0 && !flown.has(h.ownedAircraftId));
    return {
      dateUtc,
      level,
      tradeOpen: marketIntelAt(level).buy,
      tradeFromLevel: tradeOpensAtLevel(),
      locationCode: location?.code ?? null,
      locationName: location?.name ?? null,
      cashUsd: career.cashUsd,
      buyBlock,
      buy,
      holds,
      inFlight: this.opts.crewRuns?.inFlightViews() ?? [],
      crew: { unlocked: crewOpen, unlockLevel: crewDispatchOpensAtLevel(), members: this.opts.crewRuns?.members() ?? [] },
      stashes,
      simAircraftMismatch: loadedHere.length > 0 && !loadedHere.some((h) => h.catalogId === recognised),
      nextRolloverMs: nextMarketRolloverMs(nowMs),
    };
  }

  /**
   * The EFB tablet's cargo card (M8) for `view`: the current aircraft's hold,
   * the stash here and, on a trade run, its buyer and expected sale at today's
   * prices with the runway flags there. Null when there is nothing to show.
   */
  efbCard(view: CargoView, active: ActiveRun | null): EfbCargoCard | null {
    const job = active?.job ?? null;
    const ownedId = job && isTradeJob(job) ? (job.trade?.ownedAircraftId ?? null) : null;
    let trade: EfbTradeRun | null = null;
    if (job && ownedId !== null) {
      const nowMs = this.opts.now();
      const level = this.opts.run.cargoAccess().level;
      const code = job.destination.code;
      const record = this.record(code);
      const fleet = this.opts.getFleet();
      const owned = fleet.owned.find((o) => o.id === ownedId);
      const entry = owned ? catalogEntry(owned.catalogId, fleet.catalogue) : undefined;
      trade = efbTradeRunOf({
        buyer: { code, name: job.destination.name },
        lines: holdOf(this.opts.run.getCargo(), ownedId),
        market: this.opts.marketAt(code, nowMs, level),
        runways: record ? this.runwaysOf(record.ident) : [],
        // An aircraft the catalogue no longer knows: no SHORT flag rather than a guess.
        minRunwayFt: entry ? aircraftMinRunwayFt(entry) : 0,
        perks: this.perksAt(code),
        hotVisible: marketIntelAt(level).hot,
      });
    }
    return efbCargoOf(view, { runActive: active !== null, activeOwnedId: active?.aircraft?.ownedAircraftId ?? null, trade });
  }

  private pushEfb(view: CargoView): void {
    if (!this.opts.onEfbUpdate) return;
    this.opts.onEfbUpdate(this.efbCard(view, this.opts.getActive?.() ?? null));
  }

  /** Something the view shows may have changed: push when it did. The EFB card is offered every time (its server dedups). */
  refresh(): void {
    const view = this.getView();
    this.pushEfb(view);
    const key = JSON.stringify(view);
    if (key === this.pushedKey) return;
    this.pushedKey = key;
    this.opts.onUpdate(view);
  }

  private result(outcome: CargoOutcomeForIpc): CargoResult {
    const view = this.getView();
    this.pushedKey = JSON.stringify(view);
    this.pushEfb(view);
    if (outcome.ok) this.opts.onUpdate(view);
    return outcome.ok ? { ok: true, view } : { ok: false, reason: outcome.reason, view };
  }

  buy(ownedId: string, commodityId: string, units: number): CargoResult {
    return this.result(this.opts.run.buyGoods(ownedId, commodityId, units));
  }

  load(ownedId: string, commodityId: string, units: number): CargoResult {
    return this.result(this.opts.run.loadCargo(ownedId, commodityId, units));
  }

  unload(ownedId: string, commodityId: string, units: number): CargoResult {
    return this.result(this.opts.run.unloadCargo(ownedId, commodityId, units));
  }

  /**
   * Fly it yourself (M4 item 3): the dispatch rules (engine tradeRunRefusal:
   * trade open, owned and parked here, not on a mission, a non-empty hold, a
   * discovered buyer today, FLY IT ANYWAY on a SHORT runway), then the trade
   * run's job (engine tradeJobOf) goes to RunService's accept checks.
   */
  dispatch(ownedId: string, destCode: string, options: TradeRunOptions = {}): TradeRunResult {
    const fail = (reason: Extract<TradeRunResult, { ok: false }>['reason'], distanceNm: number | null = null): TradeRunResult => ({
      ok: false,
      reason,
      distanceNm,
      view: this.getView(),
    });
    if (options.smuggler) return fail('smugglerLocked');
    const nowMs = this.opts.now();
    const access = this.opts.run.cargoAccess();
    const fleet = this.opts.getFleet();
    const owned = fleet.owned.find((o) => o.id === ownedId) ?? null;
    const lines = holdOf(this.opts.run.getCargo(), ownedId);
    const key = destCode.trim().toUpperCase();
    const entry = owned ? (this.dispatchFor(owned, lines, this.candidates(nowMs, access.level), fleet.catalogue).find((e) => e.code.toUpperCase() === key) ?? null) : null;
    const refusal = tradeRunRefusal({ access, aircraft: owned, lines, entry, flyAnyway: options.flyAnyway === true });
    if (refusal) return fail(refusal);
    const origin = owned ? this.record(owned.locationCode) : null;
    const destination = entry ? this.record(entry.code) : null;
    const catalogueEntry = owned ? catalogEntry(owned.catalogId, fleet.catalogue) : undefined;
    if (!owned || !origin || !destination || !catalogueEntry) return fail('error');
    const job = tradeJobOf({
      ownedAircraftId: owned.id,
      aircraftClass: catalogueEntry.class,
      origin: toBoardAirport(origin),
      destination: toBoardAirport(destination),
      lines,
      level: access.level,
      nowMs,
    });
    const accepted = this.opts.run.acceptTrade(job, { force: options.force === true });
    if (!accepted.ok) return fail(accepted.reason, accepted.distanceNm);
    this.log(`[cargo] ${owned.id} flies its hold to ${destination.code}`);
    const view = this.getView();
    this.pushedKey = JSON.stringify(view);
    this.pushEfb(view);
    this.opts.onUpdate(view);
    return { ok: true, view };
  }
}
