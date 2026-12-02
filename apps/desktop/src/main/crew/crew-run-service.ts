/**
 * Crew dispatch runs in the main process (M6 item 3; deep dive §8
 * "Dispatch", "Timing", "Payout", "Interception", "Loyalty"; §6 IN FLIGHT;
 * §15 "a 1-minute real-time tick processes crew runs; offline catch-up capped
 * at 24 h"). The rules are the pure engine's (crew/dispatch.ts); this service
 * holds the career's runs in flight (player.db `crew_run`, `crew_run_clock`,
 * migration crew_runs) and:
 * - `start()` catches up on the time the app was closed (capped), then ticks
 *   every balance.crewRuns.tickMs; `stop()` on quit;
 * - quote / dispatch / recall (crewRuns:* IPC): the request names ids and
 *   codes only; the aircraft, the member, the fields and the buyer are
 *   resolved here (the buyer must be on the aircraft's crew dispatch list
 *   today, CargoService.crewDispatchFor);
 * - every change that moves cash, cargo or the roster goes through
 *   RunService.commitCrewRuns (one transaction with the ledger rows); a tick
 *   that only moves the clock is saved here (CrewRunStore.saveTick). A failed
 *   write keeps the runs as they were, so the next tick settles them again
 *   with the same seeds;
 * - after a landing or a recall: the CrewService's roster (loyalty, skill,
 *   station; a betrayer leaves), one pager report per run, and the pushes
 *   (crewRuns:updated; the host refreshes the Cargo and Crew tabs).
 * Map overlay data (each run's path and estimated position) rides on the
 * views; the Map does not draw it yet. Nothing here touches the sim.
 */
import { balance, commodityById, CREW_RUN_TEXT, MISSIONS_TEXT } from '@smuggler/content';
import {
  advanceCrewRuns,
  cargoKgOf,
  catalogEntry,
  conditionLabel,
  crewBusyMemberIds,
  crewDispatchOpensAtLevel,
  crewFlownIds,
  crewRunPayoutDue,
  crewRunPosition,
  crewRunProgress,
  emptyCrewRunWorld,
  holdOf,
  influenceSideOf,
  isCrewDispatchOpen,
  LEDGER_CATEGORIES,
  parseCrewRun,
  planCrewRun,
  recallCrewRun,
  type Catalogue,
  type CrewDispatchAircraft,
  type CrewRunEnv,
  type CrewRunSettlement,
  type CrewRunWorld,
  type DailyMarket,
  type DecayContext,
  type TradePerksAt,
} from '@smuggler/engine';
import type {
  BoardAirport,
  CareerIdentity,
  CargoLine,
  CargoLineView,
  CargoState,
  CrewDispatchFailure,
  CrewDispatchMemberView,
  CrewDispatchRequest,
  CrewDispatchResult,
  CrewMember,
  CrewRecallResult,
  CrewRun,
  CrewRunOutcome,
  CrewRunQuoteResult,
  CrewRunResult,
  CrewRunsState,
  CrewRunView,
  DispatchEntryView,
  InfluenceEntry,
  OwnedAircraft,
} from '@smuggler/shared';
import type { CrewRunStore } from '../db/crew-run-store';
import type { CrewRunsChange } from '../run/run-service';

/** The RunService parts crew runs read and command. */
export interface CrewRunRunHost {
  getCareer(): { cashUsd: number; crashDebtUsd: number; level: number };
  getCargo(): CargoState;
  activeOwnedAircraftId(): string | null;
  commitCrewRuns(change: CrewRunsChange): boolean;
}

/** The CrewService parts crew runs read and update. */
export interface CrewRunCrewHost {
  getRoster(): readonly CrewMember[];
  /** A run's end changed these members (saved already); `leftIds` betrayed you and left. */
  applyRunChanges(members: readonly CrewMember[], leftIds: readonly string[]): void;
}

/** The TerritoryService parts crew runs read (a delivery moves influence like a run). */
export interface CrewRunTerritoryHost {
  entriesNow(): InfluenceEntry[];
  decayContextNow(): DecayContext;
}

/** A field resolved from airports.db. */
export interface CrewRunPlace {
  airport: BoardAirport;
  continent: string | null;
}

export interface CrewRunServiceOptions {
  store: CrewRunStore;
  run: CrewRunRunHost;
  crew: CrewRunCrewHost;
  territory: CrewRunTerritoryHost;
  getIdentity: () => CareerIdentity | null;
  /** The owned fleet and the catalogue (AircraftService.acceptContext). */
  getFleet: () => { owned: readonly OwnedAircraft[]; catalogue: Catalogue };
  /** airports.db: a field by its code; null when unknown or airports.db is unavailable. */
  place: (code: string) => CrewRunPlace | null;
  /** A field's market on the day of `nowMs` at `level` (MarketService.marketAt). */
  marketAt: (code: string, nowMs: number, level: number) => DailyMarket | null;
  /** Hold perks and the haggler at a field (the same seam as every other sale). */
  perksAt: TradePerksAt;
  /** The crew dispatch list of these lines from `fromCode` today in this catalogue aircraft (CargoService.crewDispatchFor). */
  buyersFor: (fromCode: string, catalogId: string, lines: readonly CargoLine[]) => DispatchEntryView[];
  /** A landed or recalled run's report (PagerService.crewRunNote); absent: none. */
  page?: (text: string) => void;
  /** Your lab fields (LabService.labCodes; M7): the picker notes a Foreman stationed at one. Absent: none. */
  labCodes?: () => readonly string[];
  onUpdate: (state: CrewRunsState) => void;
  /** Runs, cash or cargo changed (the host refreshes the Cargo and Crew tabs). */
  onChanged?: () => void;
  now?: () => number;
  /** Timer functions (tests pass fakes). */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  log?: (message: string) => void;
}

const OUTCOMES: ReadonlySet<string> = new Set<CrewRunOutcome>(['delivered', 'intercepted', 'seized', 'recalled']);

/** A stored result as the latest runs list shows it, or null when malformed. */
function parseResult(v: unknown): CrewRunResult | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Partial<CrewRunResult>;
  if (typeof r.runId !== 'string' || typeof r.outcome !== 'string' || !OUTCOMES.has(r.outcome)) return null;
  if (typeof r.endedAtMs !== 'number' || typeof r.memberName !== 'string' || typeof r.destCode !== 'string') return null;
  if (!Array.isArray(r.sold) || !Array.isArray(r.lost) || !Array.isArray(r.kept)) return null;
  return v as CrewRunResult;
}

/** "$4,800" (whole USD; pager text is stored as rendered). */
function usd(amount: number): string {
  return `${MISSIONS_TEXT.units.usd}${Math.round(amount).toLocaleString('en-US')}`;
}

const goodsOf = (lines: readonly CargoLine[]): string => lines.map((l) => commodityById(l.commodityId)?.name ?? l.commodityId).join(', ');

/** The pager report of a settled run (content CREW_RUN_TEXT.pager). */
export function crewRunReport(result: CrewRunResult): string {
  const p = CREW_RUN_TEXT.pager;
  const name = result.memberName;
  const parts: string[] = [];
  switch (result.outcome) {
    case 'delivered':
      if (result.sold.length > 0) {
        parts.push(p.delivered(name, result.destCode, usd(result.playerUsd + result.bonusUsd)));
        if (result.kept.length > 0) parts.push(p.deliveredKept(goodsOf(result.kept)));
      } else parts.push(p.nothingSold(name, result.destCode));
      break;
    case 'intercepted':
      parts.push(p.intercepted(name, result.destCode));
      break;
    case 'seized':
      parts.push(p.seized(name, result.destCode));
      break;
    case 'recalled':
      parts.push(p.recalled(name));
      break;
  }
  if (result.bonusEvent === 'cash') parts.push(p.bonus.cash(usd(result.bonusUsd)));
  else if (result.bonusEvent === 'loyalty') parts.push(p.bonus.loyalty(name));
  else if (result.bonusEvent === 'skill') parts.push(p.bonus.skill(name));
  if (result.betrayal === 'informant') parts.push(p.betrayal.informant(name));
  else if (result.betrayal === 'defect') parts.push(p.betrayal.defect(name));
  else if (result.betrayal === 'sabotage') parts.push(p.betrayal.sabotage(name, result.destCode));
  return parts.join(' ');
}

export class CrewRunService {
  private readonly opts: CrewRunServiceOptions;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private world: CrewRunWorld | null = null;
  private recent: CrewRunResult[] = [];
  private timer: unknown = null;
  private pushedJson: string | null = null;

  constructor(opts: CrewRunServiceOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
  }

  /** Catch up now, then tick every balance.crewRuns.tickMs. */
  start(): void {
    this.tick();
    if (this.timer !== null) return;
    const every = this.opts.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
    this.timer = every(() => this.tick(), balance.crewRuns.tickMs);
  }

  stop(): void {
    if (this.timer === null) return;
    const clear = this.opts.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>));
    clear(this.timer);
    this.timer = null;
  }

  /** The current career's runs, loaded once per career id; null without a career. */
  private current(identity: CareerIdentity | null): CrewRunWorld | null {
    if (!identity) return null;
    if (this.world?.careerId !== identity.careerId) {
      const world = emptyCrewRunWorld(identity.careerId);
      this.recent = [];
      try {
        const stored = this.opts.store.load(identity.careerId, balance.crewRuns.recentCap);
        for (const raw of stored.inFlight) {
          const run = parseCrewRun(raw);
          if (run) world.runs.push(run);
          else this.log(`[crew] a stored crew run is malformed and was left out: ${JSON.stringify(raw)}`);
        }
        this.recent = stored.recent.map(parseResult).filter((r): r is CrewRunResult => r !== null);
        world.lastTickMs = stored.lastTickMs;
        if (world.runs.length > 0) this.log(`[crew] ${world.runs.length} crew run(s) in flight`);
      } catch (err) {
        this.log(`[crew] could not load the crew runs: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.world = world;
    }
    return this.world;
  }

  /** Owned aircraft a crew member is flying now (RunService, TravelService, AircraftService and the Cargo tab read it). */
  flownIds(): string[] {
    return crewFlownIds(this.current(this.opts.getIdentity())?.runs ?? []);
  }

  /** The runs in flight now (a copy). */
  runs(): CrewRun[] {
    return [...(this.current(this.opts.getIdentity())?.runs ?? [])];
  }

  /** Crew members on a run now (no letting them go). */
  busyMemberIds(): string[] {
    return crewBusyMemberIds(this.current(this.opts.getIdentity())?.runs ?? []);
  }

  private level(): number {
    return this.opts.run.getCareer().level;
  }

  private env(identity: CareerIdentity): CrewRunEnv {
    const level = this.level();
    return {
      marketAt: (code, atMs) => this.opts.marketAt(code, atMs, level),
      perksAt: this.opts.perksAt,
      sideId: influenceSideOf(level, identity.factionId),
      decay: this.opts.territory.decayContextNow(),
      continentOf: (code) => this.opts.place(code)?.continent ?? null,
    };
  }

  /** Settles the runs due now (every one missed on the first call after a launch, capped); saves and pushes. */
  tick(): void {
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    if (!identity || !world) return;
    const nowMs = this.now();
    const career = this.opts.run.getCareer();
    const state = { career, cargo: this.opts.run.getCargo(), roster: this.opts.crew.getRoster(), influence: this.opts.territory.entriesNow() };
    const adv = advanceCrewRuns(world, state, nowMs, this.env(identity));
    if (adv.skippedMs > 0) this.log(`[crew] the app was away more than ${balance.crewRuns.catchUpCapHours} h: runs in flight paused ${Math.round(adv.skippedMs / 60_000)} min`);
    const lastTickMs = adv.world.lastTickMs ?? nowMs;
    if (adv.settlements.length === 0) {
      if (adv.world.lastTickMs === world.lastTickMs && adv.changedInFlight.length === 0) return;
      try {
        this.opts.store.saveTick(world.careerId, adv.changedInFlight, lastTickMs, nowMs);
      } catch (err) {
        this.log(`[crew] could not save the crew run tick: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      this.world = adv.world;
      if (world.runs.length > 0) this.changed();
      return;
    }
    const change = this.changeOf(world.careerId, adv.settlements, adv.state.career, adv.state.cargo, adv.changedInFlight, lastTickMs);
    if (!this.opts.run.commitCrewRuns(change)) {
      this.log('[crew] could not save the crew run arrivals; they settle again on the next tick');
      return;
    }
    this.world = adv.world;
    this.settled(adv.settlements);
  }

  /** The commit of settled runs: cash, ledger rows, cargo, the aircraft, influence, members and run rows. */
  private changeOf(
    careerId: string,
    settlements: readonly CrewRunSettlement[],
    money: { cashUsd: number; crashDebtUsd: number },
    cargo: CargoState,
    updated: readonly CrewRun[],
    lastTickMs: number | undefined,
  ): CrewRunsChange {
    const ledger: CrewRunsChange['ledger'] = [];
    const influence = new Map<string, InfluenceEntry>();
    for (const s of settlements) {
      const r = s.result;
      ledger.push({ ts: r.endedAtMs, category: LEDGER_CATEGORIES.crashDebtRepayment, amountUsd: r.debtRepaidUsd, ref: r.runId });
      ledger.push({ ts: r.endedAtMs, category: LEDGER_CATEGORIES.crewRunSale, amountUsd: r.toCashUsd, ref: r.runId });
      ledger.push({ ts: r.endedAtMs, category: LEDGER_CATEGORIES.crewRunPilotShare, amountUsd: -r.pilotUsd, ref: r.runId });
      for (const e of s.influence) {
        const key = `${e.code}|${e.factionId}`;
        influence.delete(key);
        influence.set(key, e);
      }
    }
    return {
      money: { cashUsd: money.cashUsd, crashDebtUsd: money.crashDebtUsd },
      cargo,
      ledger,
      aircraftMoves: settlements.flatMap((s) => (s.aircraftMove ? [s.aircraftMove] : [])),
      aircraftWear: settlements.flatMap((s) => (s.wear ? [{ ownedAircraftId: s.run.ownedAircraftId, wear: s.wear }] : [])),
      influence: [...influence.values()],
      crewRuns: {
        careerId,
        updated: [...updated],
        ended: settlements.map((s) => ({ run: s.run, result: s.result })),
        members: settlements.flatMap((s) => (s.member ? [s.member] : [])),
        left: settlements.filter((s) => s.memberLeft).map((s) => ({ memberId: s.run.memberId, atMs: s.result.endedAtMs })),
        ...(lastTickMs !== undefined ? { lastTickMs } : {}),
      },
    };
  }

  /** After a saved landing or recall: the roster, the latest list, the pager reports and the pushes. */
  private settled(settlements: readonly CrewRunSettlement[]): void {
    const members = settlements.flatMap((s) => (s.member ? [s.member] : []));
    const left = settlements.filter((s) => s.memberLeft).map((s) => s.run.memberId);
    try {
      this.opts.crew.applyRunChanges(members, left);
    } catch (err) {
      this.log(`[crew] could not update the roster after a crew run: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.recent = [...settlements.map((s) => s.result).reverse(), ...this.recent].slice(0, balance.crewRuns.recentCap);
    for (const s of settlements) {
      const r = s.result;
      this.log(
        `[crew] ${r.runId} ${r.outcome} at ${r.destCode}: revenue $${r.revenueUsd}, pilot $${r.pilotUsd}, yours $${r.playerUsd}` +
          `${r.bonusEvent ? `, bonus ${r.bonusEvent}` : ''}, loyalty ${r.loyaltyBefore} -> ${r.loyaltyAfter}${r.betrayal ? `, betrayal: ${r.betrayal}` : ''}`,
      );
      try {
        this.opts.page?.(crewRunReport(r));
      } catch (err) {
        this.log(`[crew] could not page the crew run report: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.changed();
  }

  /** Resolves a request against the career now and plans it (engine planCrewRun). */
  private plan(request: CrewDispatchRequest) {
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    const nowMs = this.now();
    const fleet = this.opts.getFleet();
    const owned = fleet.owned.find((o) => o.id === request.source.ownedAircraftId) ?? null;
    const entry = owned ? catalogEntry(owned.catalogId, fleet.catalogue) : undefined;
    const aircraft: CrewDispatchAircraft | null = owned
      ? {
          id: owned.id,
          locationCode: owned.locationCode,
          aircraftClass: entry?.class ?? null,
          cruiseKt: entry?.cruiseKt ?? 0,
          capacityKg: entry?.cargoKg ?? 0,
          grounded: conditionLabel(owned.condition) === 'grounded',
        }
      : null;
    const member = this.opts.crew.getRoster().find((m) => m.id === request.memberId) ?? null;
    const destKey = request.destCode.trim().toUpperCase();
    const outcome = planCrewRun({
      access: { hasCareer: identity !== null && world !== null, level: this.level(), activeOwnedId: this.opts.run.activeOwnedAircraftId(), runs: world?.runs ?? [] },
      nowMs,
      cargo: this.opts.run.getCargo(),
      source: request.source,
      aircraft,
      member,
      start: member ? (this.opts.place(member.stationCode)?.airport ?? null) : null,
      pickup: owned ? (this.opts.place(owned.locationCode)?.airport ?? null) : null,
      dest: this.opts.place(destKey)?.airport ?? null,
      buyerFor: (lines) => (owned ? (this.opts.buyersFor(owned.locationCode, owned.catalogId, lines).find((e) => e.code.toUpperCase() === destKey) ?? null) : null),
    });
    return { outcome, identity, world };
  }

  /** The estimate before you commit (§8 [C]). */
  quote(request: CrewDispatchRequest): CrewRunQuoteResult {
    try {
      const { outcome } = this.plan(request);
      return outcome.ok ? { ok: true, quote: outcome.quote } : { ok: false, reason: outcome.reason };
    } catch (err) {
      this.log(`[crew] could not quote a crew run: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'error' };
    }
  }

  /** Send the crew member (see the class notes): one commit with the run row and any stash load. */
  dispatch(request: CrewDispatchRequest): CrewDispatchResult {
    const refuse = (reason: CrewDispatchFailure): CrewDispatchResult => ({ ok: false, reason, state: this.push() });
    let planned: ReturnType<CrewRunService['plan']>;
    try {
      planned = this.plan(request);
    } catch (err) {
      this.log(`[crew] could not plan a crew run: ${err instanceof Error ? err.message : String(err)}`);
      return refuse('error');
    }
    const { outcome, identity, world } = planned;
    if (!outcome.ok) return refuse(outcome.reason);
    if (!identity || !world) return refuse('noCareer');
    const career = this.opts.run.getCareer();
    const ok = this.opts.run.commitCrewRuns({
      money: { cashUsd: career.cashUsd, crashDebtUsd: career.crashDebtUsd },
      cargo: outcome.cargo,
      ledger: [],
      aircraftMoves: [],
      aircraftWear: [],
      influence: [],
      crewRuns: { careerId: world.careerId, started: [outcome.run] },
    });
    if (!ok) return refuse('error');
    this.world = { ...world, runs: [...world.runs, outcome.run] };
    const q = outcome.quote;
    this.log(
      `[crew] ${outcome.run.id}: ${request.memberId} flies ${outcome.run.ownedAircraftId} ${outcome.run.pickupCode} -> ${outcome.run.destCode} ` +
        `(${q.ferryNm.toFixed(0)} + ${q.routeNm.toFixed(0)} nm, ${Math.round(q.flightMs / 60_000)} min, risk ${(q.interceptChance * 100).toFixed(1)}%)`,
    );
    this.changed();
    return { ok: true, state: this.getState() };
  }

  /** Recall Pilot (§8 [C]): the run ends now for no payout (see the engine's rules). */
  recall(runId: string): CrewRecallResult {
    // Land whatever is due first: a run past its ETA has landed and can't be recalled (it is ended, so notFound).
    this.tick();
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    if (!identity || !world) return { ok: false, reason: 'notFound', state: this.push() };
    const nowMs = this.now();
    const r = recallCrewRun(world, this.opts.crew.getRoster(), runId, nowMs);
    if (!r) return { ok: false, reason: 'notFound', state: this.push() };
    const before = new Map(world.runs.map((x) => [x.id, x.interceptChance]));
    const updated = r.world.runs.filter((x) => before.get(x.id) !== x.interceptChance);
    const career = this.opts.run.getCareer();
    const change = this.changeOf(world.careerId, [r.settlement], career, this.opts.run.getCargo(), updated, undefined);
    if (!this.opts.run.commitCrewRuns(change)) return { ok: false, reason: 'error', state: this.push() };
    this.world = r.world;
    this.settled([r.settlement]);
    return { ok: true, state: this.getState() };
  }

  private lineViews(lines: readonly CargoLine[]): CargoLineView[] {
    return lines.map((l) => ({ commodityId: l.commodityId, tier: commodityById(l.commodityId)?.tier ?? 0, units: l.units, kg: cargoKgOf([l]), costUsd: l.costUsd }));
  }

  /** The runs in flight as the IN FLIGHT section and the Map overlay read them, the earliest arrival first. */
  inFlightViews(): CrewRunView[] {
    const world = this.current(this.opts.getIdentity());
    if (!world) return [];
    const nowMs = this.now();
    const level = this.level();
    const cargo = this.opts.run.getCargo();
    const roster = this.opts.crew.getRoster();
    const fleet = this.opts.getFleet();
    const pos = (code: string) => {
      const a = this.opts.place(code)?.airport;
      return a ? { latDeg: a.latDeg, lonDeg: a.lonDeg } : null;
    };
    return [...world.runs]
      .sort((a, b) => a.arriveAtMs - b.arriveAtMs || a.id.localeCompare(b.id))
      .map((run) => {
        const lines = holdOf(cargo, run.ownedAircraftId);
        const owned = fleet.owned.find((o) => o.id === run.ownedAircraftId);
        const start = pos(run.startCode);
        const pickup = pos(run.pickupCode);
        const dest = pos(run.destCode);
        const { progress, phase } = crewRunProgress(run, nowMs);
        return {
          id: run.id,
          memberId: run.memberId,
          memberName: roster.find((m) => m.id === run.memberId)?.name ?? run.memberId,
          ownedAircraftId: run.ownedAircraftId,
          aircraftName: owned ? (catalogEntry(owned.catalogId, fleet.catalogue)?.name ?? owned.catalogId) : run.ownedAircraftId,
          startCode: run.startCode,
          pickupCode: run.pickupCode,
          destCode: run.destCode,
          phase,
          progress,
          departAtMs: run.departAtMs,
          arriveAtMs: run.arriveAtMs,
          lines: this.lineViews(lines),
          payoutDueUsd: crewRunPayoutDue(lines, this.opts.marketAt(run.destCode, nowMs, level), this.opts.perksAt, run.destCode),
          interceptChance: run.interceptChance,
          path: { start, pickup, dest, position: crewRunPosition(run, nowMs, start, pickup, dest) },
        };
      });
  }

  /** The roster as the dispatch picker shows it. */
  members(): CrewDispatchMemberView[] {
    const busy = new Set(this.busyMemberIds());
    const labCodes = new Set(this.opts.labCodes?.() ?? []);
    return this.opts.crew.getRoster().map((m) => ({
      id: m.id,
      name: m.name,
      nickname: m.nickname,
      rank: m.rank,
      role: m.role,
      skill: m.skill,
      loyalty: m.loyalty,
      stationCode: m.stationCode,
      maxClass: balance.crew.maxClass[m.rank],
      busy: busy.has(m.id),
      ...(m.role === 'foreman' && labCodes.has(m.stationCode) ? { foremanLabCode: m.stationCode } : {}),
    }));
  }

  /** Crew dispatch is open at this level (the crew and trading). */
  isOpen(): boolean {
    return this.opts.getIdentity() !== null && isCrewDispatchOpen(this.level());
  }

  getState(): CrewRunsState {
    this.current(this.opts.getIdentity());
    return {
      unlocked: this.isOpen(),
      unlockLevel: crewDispatchOpensAtLevel(),
      inFlight: this.inFlightViews(),
      recent: [...this.recent],
      members: this.members(),
    };
  }

  /** The level, the roster or the career may have changed: push when the view did. */
  refresh(): void {
    this.push();
  }

  private changed(): void {
    this.push();
    try {
      this.opts.onChanged?.();
    } catch (err) {
      this.log(`[crew] a crew run refresh failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private push(): CrewRunsState {
    const state = this.getState();
    const json = JSON.stringify(state);
    if (json !== this.pushedJson) {
      this.pushedJson = json;
      this.opts.onUpdate(state);
    }
    return state;
  }
}
