/**
 * The Market view (Economy tab), hosted in the main process (M4 items 1–2;
 * deep dive §5 "Economy & trading", §12 airport panel). The rules are pure
 * engine functions (@smuggler/engine market/); this service gathers what
 * they need:
 * - the market day from the injected clock (`now`, ms since epoch);
 * - the level (RunService) and the current location (BoardService);
 * - the discovered fields (TravelService.context(), which merges the
 *   logbook, the stored landings and the rest of discovery); the hot markets
 *   come from the stored sources only (TravelService.storedDiscoveredCodes);
 * - each field's price zone, from its airports.db codes (engine priceZoneOf).
 *
 * Lab goods are always sellable (M7; deep dive §9): with getLabProducts the
 * markets also list, sell-only, the lab products no other discovered field
 * buys today (engine market/lab-buyers.ts labFallbackBuyers, over the stored
 * discovered fields, like the hot markets), cached per day, level and field
 * set.
 *
 * Read-only: no cash moves here. Buying and fly-it-yourself sales (M4 item
 * 3) live in RunService, which asks marketAt() for a field's market; the
 * caps shown here count today's purchases (getBoughtUnitsByTier). It pushes
 * the state when it changed; the renderer refetches at the next rollover
 * (MarketState.nextRolloverMs).
 */
import type { AirportQueries, AirportRecord } from '@smuggler/airportdb/db';
import type { Tier } from '@smuggler/content';
import {
  dailyMarket,
  hotMarkets,
  labFallbackBuyers,
  marketAirportView,
  marketDateUtc,
  marketIntelAt,
  nextMarketRolloverMs,
  priceZoneOf,
  type DailyMarket,
  type LabBuyerField,
} from '@smuggler/engine';
import { haversineNm, type BoardAirport, type MarketAirportView, type MarketIntelView, type MarketKnownAirport, type MarketState } from '@smuggler/shared';

/** A discovered field as TravelService resolves it. */
export interface MarketPoint {
  code: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

export interface MarketServiceOptions {
  /** The read-only airports.db; null when it failed to open (then no market is shown). */
  queries: AirportQueries | null;
  getLevel: () => number;
  /** The current location (BoardService.locationAirport). */
  getLocation: () => BoardAirport | null;
  /** The discovered fields, resolved (TravelService.context().discovered). */
  getDiscovered: () => readonly MarketPoint[];
  /**
   * The discovered codes from the stored sources only (TravelService.storedDiscoveredCodes):
   * the hot markets are drawn from these, so the transient current location never changes
   * the hot set. Absent: the codes of getDiscovered().
   */
  getStoredDiscoveredCodes?: () => readonly string[];
  /** Units bought at a field on a market day, per tier (RunService's cargo; M4 item 3). Absent: none. */
  getBoughtUnitsByTier?: (code: string, dateUtc: string) => Partial<Record<Tier, number>>;
  /** Every lab's field and product (LabService.sellGuaranteeLabs; M7 sell guarantee). Absent: no labs. */
  getLabProducts?: () => readonly { code: string; productId: string }[];
  /** The clock, ms since epoch. */
  now: () => number;
  /** Called with the new state after every visible change (wire to the market:updated push). */
  onUpdate: (state: MarketState) => void;
}

export class MarketService {
  private readonly opts: MarketServiceOptions;
  /** airports.db is read-only, so a code's answer never changes. */
  private readonly records = new Map<string, AirportRecord | null>();
  private pushedKey: string | null = null;
  /** The sell guarantee's last answer and what it was computed from (it reads every discovered field's market). */
  private fallback: { key: string; buyers: Map<string, string[]> } | null = null;

  constructor(opts: MarketServiceOptions) {
    this.opts = opts;
  }

  private record(code: string): AirportRecord | null {
    const cached = this.records.get(code);
    if (cached !== undefined) return cached;
    const found = this.opts.queries?.getByCode(code)[0] ?? null;
    this.records.set(code, found);
    return found;
  }

  private storedCodes(): readonly string[] {
    return this.opts.getStoredDiscoveredCodes?.() ?? this.opts.getDiscovered().map((p) => p.code);
  }

  /**
   * The lab products a field lists today only through the sell guarantee
   * (engine labFallbackBuyers over the stored discovered fields plus the lab
   * fields); [] when none. Cached per day, level, field set and labs.
   */
  private labFallbackAt(code: string, dateUtc: string, level: number): string[] {
    const labs = this.opts.getLabProducts?.() ?? [];
    if (labs.length === 0) return [];
    const codes = [...new Set([...this.storedCodes(), ...labs.map((l) => l.code)])].sort();
    const key = JSON.stringify([dateUtc, level, codes, labs.map((l) => `${l.code}:${l.productId}`).sort()]);
    if (this.fallback?.key !== key) {
      const discovered: LabBuyerField[] = [];
      for (const c of codes) {
        const record = this.record(c);
        if (record) discovered.push({ code: c, latDeg: record.latDeg, lonDeg: record.lonDeg, zone: priceZoneOf(record) });
      }
      this.fallback = { key, buyers: labFallbackBuyers({ dateUtc, level, labs, discovered }) };
    }
    return this.fallback.buyers.get(code) ?? [];
  }

  private view(code: string, name: string, discovered: boolean, hot: ReadonlySet<string>, dateUtc: string, level: number): MarketAirportView | null {
    const record = this.record(code);
    if (!record) return null;
    const boughtUnitsByTier = this.opts.getBoughtUnitsByTier?.(code, dateUtc) ?? {};
    const labFallbackGoods = discovered ? this.labFallbackAt(code, dateUtc, level) : [];
    return marketAirportView({ code, name, zone: priceZoneOf(record), dateUtc, level, discovered, hot: hot.has(code), boughtUnitsByTier, labFallbackGoods });
  }

  /**
   * A field's seeded market on the day of `nowMs` at `level` (zone from
   * airports.db, hot from the stored discovery), for buying and selling
   * (M4 item 3); null when airports.db doesn't know the code. Not gated by
   * discovery: the callers only ask for your location or a dispatch buyer.
   */
  marketAt(code: string, nowMs: number, level: number): DailyMarket | null {
    const record = this.record(code);
    if (!record) return null;
    const dateUtc = marketDateUtc(nowMs);
    const hot = hotMarkets({ dateUtc, discoveredCodes: this.storedCodes(), level }).includes(code);
    return dailyMarket({ dateUtc, code, zone: priceZoneOf(record), level, hot, labFallbackGoods: this.labFallbackAt(code, dateUtc, level) });
  }

  private context(): { dateUtc: string; nowMs: number; level: number; location: BoardAirport | null; discovered: readonly MarketPoint[]; hot: Set<string> } {
    const nowMs = this.opts.now();
    const dateUtc = marketDateUtc(nowMs);
    const level = this.opts.getLevel();
    const location = this.opts.getLocation();
    const discovered = this.opts.getDiscovered();
    const stored = this.opts.getStoredDiscoveredCodes?.() ?? discovered.map((p) => p.code);
    const hot = new Set(hotMarkets({ dateUtc, discoveredCodes: stored, level }));
    return { dateUtc, nowMs, level, location, discovered, hot };
  }

  getState(): MarketState {
    const { dateUtc, nowMs, level, location, discovered, hot } = this.context();
    const intel = marketIntelAt(level);
    // [D] The current location always counts as discovered (travel/discovery.ts).
    const current = location ? this.view(location.code, location.name, true, hot, dateUtc, level) : null;
    const known: MarketKnownAirport[] = [];
    for (const p of discovered) {
      if (p.code === location?.code) continue;
      const record = this.record(p.code);
      if (!record) continue;
      known.push({
        code: p.code,
        name: p.name,
        zoneId: priceZoneOf(record),
        distanceNm: location ? haversineNm(location, p) : null,
        hot: intel.hot ? hot.has(p.code) : null,
      });
    }
    known.sort((a, b) => (a.distanceNm ?? 0) - (b.distanceNm ?? 0) || a.code.localeCompare(b.code));
    return { dateUtc, nextRolloverMs: nextMarketRolloverMs(nowMs), level, intel, current, known };
  }

  /** One field's market as Market Intel allows; null when airports.db doesn't know the code. */
  airportView(code: string): MarketAirportView | null {
    const { dateUtc, level, location, discovered, hot } = this.context();
    const key = code.trim().toUpperCase();
    const point = discovered.find((p) => p.code.toUpperCase() === key);
    if (point) return this.view(point.code, point.name, true, hot, dateUtc, level);
    if (location && location.code.toUpperCase() === key) return this.view(location.code, location.name, true, hot, dateUtc, level);
    const record = this.record(key);
    return record ? this.view(record.code, record.name, false, hot, dateUtc, level) : null;
  }

  /**
   * One field's market for the Map tab's airport panel (M4 Map 2). The caller
   * says whether the field is discovered (the map knows fields by ident, and
   * codes repeat); the prices come from the same gated view as the Economy tab.
   */
  fieldView(code: string, name: string, discovered: boolean): { view: MarketAirportView | null; intel: MarketIntelView } {
    const { dateUtc, level, hot } = this.context();
    return { view: this.view(code, name, discovered, hot, dateUtc, level), intel: marketIntelAt(level) };
  }

  /** Something the state shows may have changed (location, level, discovered fields, the day): push when it did. */
  refresh(): void {
    const state = this.getState();
    const key = JSON.stringify(state);
    if (key === this.pushedKey) return;
    this.pushedKey = key;
    this.opts.onUpdate(state);
  }
}
