/**
 * Remote crew trading in the main process (M6 item 4; deep dive §8 "Remote
 * trading (L20)"). The rules are the pure engine's (crew/remoteTrade.ts); this
 * service resolves the member, the aircraft, the station's market and perks,
 * builds the Economy tab's crew trading section, and hands a trade's money,
 * ledger rows and cargo to RunService.commitCrewTrade (one transaction). No
 * table of its own: the goods are holds and purchases (migration
 * trade_cargo), the money is ledger rows. Nothing here touches the sim.
 */
import { balance, commodityById } from '@smuggler/content';
import {
  cargoKgOf,
  catalogEntry,
  conditionLabel,
  crewCarryCapUnits,
  crewTrade,
  crewTradeAircraftBlockOf,
  crewTradeBuyMaxUnits,
  crewTradeMemberBlockOf,
  crewTradeOpensAtLevel,
  crewTradeSellMaxUnits,
  crewTradeSellUnitUsd,
  holdOf,
  isCrewTradeOpen,
  perkBuyUsd,
  remainingCapUnits,
  type Catalogue,
  type CrewTradeAccess,
  type CrewTradeAircraft,
  type DailyMarket,
  type TradePerksAt,
} from '@smuggler/engine';
import type {
  CargoLine,
  CargoLineView,
  CargoState,
  CrewMember,
  CrewRun,
  CrewTradeAircraftView,
  CrewTradeExecuteRequest,
  CrewTradeBuyView,
  CrewTradeMemberView,
  CrewTradeQuoteResult,
  CrewTradeRequest,
  CrewTradeResult,
  CrewTradeState,
  OwnedAircraft,
} from '@smuggler/shared';
import type { CrewTradeChange } from '../run/run-service';

/** The RunService parts remote trading reads and commits through. */
export interface CrewTradeRunHost {
  getCareer(): { cashUsd: number; crashDebtUsd: number; level: number };
  getCargo(): CargoState;
  cargoAccess(): { hasCareer: boolean; level: number; activeOwnedId: string | null };
  commitCrewTrade(change: CrewTradeChange): boolean;
}

export interface CrewTradeServiceOptions {
  run: CrewTradeRunHost;
  /** The CrewService roster. */
  crew: { getRoster(): readonly CrewMember[] };
  /** Crew runs in flight (members and aircraft busy); none without the host. */
  crewRuns?: { runs(): readonly Pick<CrewRun, 'ownedAircraftId' | 'memberId'>[] };
  /** The owned fleet and the catalogue (AircraftService.acceptContext). */
  getFleet: () => { owned: readonly OwnedAircraft[]; catalogue: Catalogue };
  /** Today's market at a field (MarketService.marketAt). */
  marketAt: (code: string, nowMs: number, level: number) => DailyMarket | null;
  /** Hold perks and the haggler's sell bonus at a field (the Cargo tab's seam). */
  perksAt: TradePerksAt;
  /** A field's name from airports.db; null when unknown. */
  nameOf?: (code: string) => string | null;
  onUpdate: (state: CrewTradeState) => void;
  now?: () => number;
  log?: (message: string) => void;
}

export class CrewTradeService {
  private readonly opts: CrewTradeServiceOptions;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private pushedJson: string | null = null;
  /** Per member: the ms of their last committed trade and how many they made in that ms (the ids' '.<n>'). */
  private readonly lastTrades = new Map<string, { nowMs: number; count: number }>();

  constructor(opts: CrewTradeServiceOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
  }

  private access(): CrewTradeAccess {
    const a = this.opts.run.cargoAccess();
    let runs: readonly Pick<CrewRun, 'ownedAircraftId' | 'memberId'>[] = [];
    try {
      runs = this.opts.crewRuns?.runs() ?? [];
    } catch (err) {
      this.log(`[crew] could not read the crew runs: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { hasCareer: a.hasCareer, level: a.level, activeOwnedId: a.activeOwnedId, runs };
  }

  private aircraftOf(o: OwnedAircraft, catalogue: Catalogue): CrewTradeAircraft {
    const entry = catalogEntry(o.catalogId, catalogue);
    return { id: o.id, locationCode: o.locationCode, aircraftClass: entry?.class ?? null, capacityKg: entry?.cargoKg ?? 0, grounded: conditionLabel(o.condition) === 'grounded' };
  }

  private lineViews(lines: readonly CargoLine[]): CargoLineView[] {
    return lines.map((l) => ({ commodityId: l.commodityId, tier: commodityById(l.commodityId)?.tier ?? 0, units: l.units, kg: cargoKgOf([l]), costUsd: l.costUsd }));
  }

  /** The Economy tab's crew trading section (see the shared CrewTradeState). */
  getState(): CrewTradeState {
    const nowMs = this.now();
    const access = this.access();
    const career = this.opts.run.getCareer();
    const unlocked = access.hasCareer && isCrewTradeOpen(access.level);
    const base = { unlocked, unlockLevel: crewTradeOpensAtLevel(), commission: balance.crewTrade.commission, cashUsd: career.cashUsd };
    if (!unlocked) return { ...base, members: [] };
    const cargo = this.opts.run.getCargo();
    const fleet = this.opts.getFleet();
    const members = this.opts.crew.getRoster().map((m) => this.memberView(m, access, career.cashUsd, cargo, fleet, nowMs));
    return { ...base, members };
  }

  private memberView(
    m: CrewMember,
    access: CrewTradeAccess,
    cashUsd: number,
    cargo: CargoState,
    fleet: { owned: readonly OwnedAircraft[]; catalogue: Catalogue },
    nowMs: number,
  ): CrewTradeMemberView {
    const carryCapUnits = crewCarryCapUnits(m.rank);
    const view: CrewTradeMemberView = {
      memberId: m.id,
      name: m.name,
      rank: m.rank,
      role: m.role,
      stationCode: m.stationCode,
      stationName: this.opts.nameOf?.(m.stationCode) ?? null,
      carryCapUnits,
      block: null,
      aircraft: [],
      buy: [],
    };
    const memberBlock = crewTradeMemberBlockOf(access, m);
    if (memberBlock) return { ...view, block: memberBlock };
    // Usable aircraft at their station; with none, the first one's reason (or no aircraft there at all).
    const here = fleet.owned.filter((o) => o.locationCode === m.stationCode).map((o) => ({ o, a: this.aircraftOf(o, fleet.catalogue) }));
    const blocks = here.map(({ o, a }) => ({ o, a, block: crewTradeAircraftBlockOf(access, m, a) }));
    const usable = blocks.filter((b) => b.block === null);
    if (usable.length === 0) return { ...view, block: blocks[0]?.block ?? 'notOwned' };
    const market = this.opts.marketAt(m.stationCode, nowMs, access.level);
    if (!market || market.code !== m.stationCode) return { ...view, block: 'noMarket' };
    const perks = this.opts.perksAt(m.stationCode);
    const aircraft: CrewTradeAircraftView[] = usable.map(({ o, a }) => {
      const lines = holdOf(cargo, o.id);
      const sell = lines.flatMap((l) => {
        const good = market.goods.find((g) => g.commodity.id === l.commodityId);
        return good ? [{ commodityId: l.commodityId, unitPriceUsd: crewTradeSellUnitUsd(good, perks), maxUnits: crewTradeSellMaxUnits(lines, l.commodityId, carryCapUnits) }] : [];
      });
      return { ownedAircraftId: o.id, name: catalogEntry(o.catalogId, fleet.catalogue)?.name ?? o.catalogId, capacityKg: a.capacityKg, loadKg: cargoKgOf(lines), lines: this.lineViews(lines), sell };
    });
    // A lab product listed by the sell guarantee is sell-only (engine market.ts labFallback), as on the Cargo tab.
    const buy: CrewTradeBuyView[] = market.goods.filter((g) => !g.labFallback).map((g) => {
      const unitPriceUsd = perkBuyUsd(g.buyUsd, perks);
      const capLeft = remainingCapUnits(cargo, market.code, market.dateUtc, g.commodity.tier);
      const maxUnits: Record<string, number> = {};
      for (const { o, a } of usable) {
        maxUnits[o.id] = crewTradeBuyMaxUnits({
          holdLines: holdOf(cargo, o.id),
          capacityKg: a.capacityKg,
          commodityId: g.commodity.id,
          remainingCapUnits: capLeft,
          cashUsd,
          unitPriceUsd,
          carryCapUnits,
        });
      }
      return { commodityId: g.commodity.id, tier: g.commodity.tier, unitKg: g.commodity.unitKg, unitPriceUsd, remainingCapUnits: capLeft, maxUnits };
    });
    return { ...view, aircraft, buy };
  }

  /** The trade's seq: the member's trades already committed in this ms. */
  private seqOf(memberId: string, nowMs: number): number {
    const last = this.lastTrades.get(memberId);
    return last && last.nowMs === Math.floor(nowMs) ? last.count : 0;
  }

  private outcomeOf(request: CrewTradeRequest) {
    const nowMs = this.now();
    const access = this.access();
    const member = this.opts.crew.getRoster().find((m) => m.id === request.memberId) ?? null;
    const fleet = this.opts.getFleet();
    const owned = fleet.owned.find((o) => o.id === request.ownedAircraftId) ?? null;
    const station = member?.stationCode ?? null;
    return crewTrade({
      access,
      career: this.opts.run.getCareer(),
      cargo: this.opts.run.getCargo(),
      member,
      aircraft: owned ? this.aircraftOf(owned, fleet.catalogue) : null,
      market: station !== null && access.hasCareer ? this.opts.marketAt(station, nowMs, access.level) : null,
      perks: station !== null ? this.opts.perksAt(station) : null,
      side: request.side,
      commodityId: request.commodityId,
      units: request.units,
      nowMs,
      seq: this.seqOf(request.memberId, nowMs),
    });
  }

  /** The numbers of a remote trade before you confirm it (nothing changes). */
  quote(request: CrewTradeRequest): CrewTradeQuoteResult {
    const out = this.outcomeOf(request);
    return out.ok ? { ok: true, quote: out.quote } : { ok: false, reason: out.reason };
  }

  /**
   * Does a remote trade: checked again from the current state, then committed
   * in one transaction. Refused with `quoteChanged` (and the fresh quote) when
   * its net now differs from the quote the player confirmed: a new market day,
   * perks or the hold moved the numbers between the quote and CONFIRM.
   */
  execute(request: CrewTradeExecuteRequest): CrewTradeResult {
    const out = this.outcomeOf(request);
    if (!out.ok) return { ok: false, reason: out.reason, state: this.push() };
    if (Math.round(out.quote.netUsd * 100) !== Math.round(request.quotedNetUsd * 100)) {
      return { ok: false, reason: 'quoteChanged', quote: out.quote, state: this.push() };
    }
    const committed = this.opts.run.commitCrewTrade({
      money: { cashUsd: out.career.cashUsd, crashDebtUsd: out.career.crashDebtUsd },
      cargo: out.cargo,
      purchase: out.purchase,
      ledger: out.ledger,
    });
    if (!committed) return { ok: false, reason: 'error', state: this.push() };
    const nowMs = Math.floor(out.ledger[0]?.ts ?? this.now());
    const seq = this.seqOf(request.memberId, nowMs);
    this.lastTrades.set(request.memberId, { nowMs, count: seq + 1 });
    const q = out.quote;
    this.log(
      `[crew] ${request.memberId} ${q.side === 'buy' ? 'bought' : 'sold'} ${q.units} ${q.commodityId} at ${q.code} ${q.side === 'buy' ? 'into' : 'from'} ${request.ownedAircraftId}: ` +
        `goods $${q.goodsUsd}, commission $${q.commissionUsd}, ${q.side === 'buy' ? `paid $${q.netUsd}` : `net $${q.netUsd}${q.debtRepaidUsd > 0 ? ` (debt $${q.debtRepaidUsd})` : ''}`}`,
    );
    return { ok: true, quote: q, state: this.push() };
  }

  /** Pushes the section when what it shows changed (cash, cargo, roster, runs, the day). */
  refresh(): void {
    this.push();
  }

  private push(): CrewTradeState {
    const state = this.getState();
    const json = JSON.stringify(state);
    if (json !== this.pushedJson) {
      this.pushedJson = json;
      try {
        this.opts.onUpdate(state);
      } catch (err) {
        this.log(`[crew] could not push crew trading: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return state;
  }
}
