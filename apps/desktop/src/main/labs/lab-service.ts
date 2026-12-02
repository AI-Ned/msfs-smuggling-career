/**
 * Labs and safehouses in the main process (M7 item 1; deep dive §9, §15 "a
 * 1-minute real-time tick processes ... labs"; "on launch, catch up on
 * elapsed time (crew and labs capped at 24 h)"). Holds the career's
 * LabsState (player.db `lab`, `safehouse`, migration 29) and runs the pure
 * engine (labs/labs.ts):
 * - `start()` catches up on the periods missed while the app was closed
 *   (capped at balance.labs.catchUpCapHours) and pages a summary, then ticks
 *   every balance.labs.tickMs; `stop()` on quit;
 * - every change (a tick's batches and upkeep, a build, upgrade, pause,
 *   resume, relocation, tear-down, a safehouse bought or sold) goes through
 *   RunService.commitLabChange: the money, the stash and the lab rows in one
 *   transaction. Each command runs the catch-up first, so finished batches
 *   are in the stash before a lab moves or goes;
 * - the yield modifiers come from the territory (the lab bonus by airports
 *   controlled, your hold's extra units) and the crew (Foremen stationed at
 *   the airport); the territory lock reads `labCodes()`;
 * - [D] when a change releases a field (its last lab torn down, moved away or
 *   removed with its safehouse), the player's entry there is written back at
 *   its value without the lab (engine labReleaseInfluence) in the same commit;
 * - if the catch-up a command runs first can't be saved, the command is
 *   refused ('error') and nothing else happens;
 * - `labs:get` / `labs:updated` carry the LabsView; the Finances app reads
 *   `getState()` for net worth; the Map panel reads `atField()`;
 * - the lab reward card (M7; RunService.useRewardCard → finishBatchesWithCard):
 *   the catch-up first, then every running lab's batch in progress lands now
 *   (engine labCardBatches), committed with the card used in one transaction;
 *   `runningLabCount()` and `cardPreview()` feed the Tablet's USE preview;
 * - the market reads `sellGuaranteeLabs()` (every lab's field and product) for
 *   the sell guarantee (engine market/lab-buyers.ts).
 * Nothing here touches the sim.
 */
import { balance, LAB_TEXT } from '@smuggler/content';
import {
  applyLabCatchUp,
  buildLab,
  buySafehouse,
  crewLabProductionBonus,
  demolishLab,
  EMPTY_LABS,
  labCatchUp,
  labChangesBetween,
  labCardBatches,
  labCardPreview,
  labChangesEmpty,
  labCodesOf,
  labProductOf,
  labReleaseInfluence,
  labsAtField,
  labsViewOf,
  parseLabsState,
  pauseLab,
  relocateLab,
  renderTemplate,
  resumeLab,
  runningLabCount,
  sellSafehouse,
  upgradeLab,
  type CrewBonusMember,
  type DecayContext,
  type LabBatch,
  type LabLedgerRow,
  type LabYieldMods,
  type SavedLabs,
} from '@smuggler/engine';
import type {
  BoardAirport,
  CareerIdentity,
  CargoState,
  HoldPerks,
  InfluenceEntry,
  Lab,
  LabCardBatchView,
  LabFailure,
  LabLine,
  LabResult,
  LabsState,
  LabsView,
  MapLabsAtField,
  SafehouseFailure,
  SafehouseResult,
  TerritoryBonus,
} from '@smuggler/shared';
import type { LabMoneyChange } from '../run/run-service';

/** Reads the stored labs (db/lab-store.ts loadLabsState); a memory store returns none. */
export interface LabStore {
  load(careerId: string): SavedLabs;
}

/** The RunService parts the labs read and commit through. */
export interface LabRun {
  getCareer(): { cashUsd: number; crashDebtUsd: number; level: number };
  getCargo(): CargoState;
  isRunActive(): boolean;
  commitLabChange(change: LabMoneyChange): boolean;
}

/** The TerritoryService parts the labs read. */
export interface LabTerritory {
  playerControls(code: string): boolean;
  bonus(nowMs: number): TerritoryBonus | null;
  holdPerksAt(code: string): HoldPerks | null;
  labsChanged(): void;
  /** The turf war at an airport (M5 3b; non-null: contested, no lab or safehouse there); absent: none. */
  turfWarAt?(code: string): unknown;
  /** The stored entries and the decay context (the release rule; absent: nothing is written on release). */
  entriesNow?(): InfluenceEntry[];
  decayContextNow?(): DecayContext;
}

export interface LabServiceOptions {
  store: LabStore;
  run: LabRun;
  territory: LabTerritory;
  getIdentity: () => CareerIdentity | null;
  /** The current location (BoardService.locationAirport). */
  getLocation: () => BoardAirport | null;
  /** An airport's country (airports.db iso_country); null when unknown. */
  countryOf: (code: string) => string | null;
  /** An airport's name (airports.db); null when unknown. */
  nameOf: (code: string) => string | null;
  /** The discovered fields (TravelService.context().discovered). */
  getDiscovered: () => readonly { code: string; name: string }[];
  /** The crew roster (Foremen boost the lab at their station); none when absent. */
  getRoster?: () => readonly CrewBonusMember[];
  /** Pager lines (PagerService.labNotice); none when absent. */
  notice?: (text: string, options: { read: boolean }) => unknown;
  onUpdate: (view: LabsView) => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  log?: (message: string) => void;
}

/** What a commit hands to the RunService (before → after, the money and the stash). */
interface LabStep {
  after: LabsState;
  career: { cashUsd: number; crashDebtUsd: number };
  ledger: readonly LabLedgerRow[];
  cargo: CargoState | null;
}

export class LabService {
  private readonly opts: LabServiceOptions;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private loadedFor: string | null = null;
  private state: LabsState = EMPTY_LABS;
  private timer: unknown = null;
  /** The first tick after a launch pages the catch-up summary. */
  private launched = false;
  private pushedKey: string | null = null;

  constructor(opts: LabServiceOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
  }

  /** Catch up now (the launch summary), then tick every balance.labs.tickMs. */
  start(): void {
    this.tick();
    if (this.timer !== null) return;
    const every = this.opts.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
    this.timer = every(() => this.tick(), balance.labs.tickMs);
  }

  stop(): void {
    if (this.timer === null) return;
    const clear = this.opts.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>));
    clear(this.timer);
    this.timer = null;
  }

  /** The current career's labs, loaded once per career id (none without a career). */
  private current(): LabsState {
    const careerId = this.opts.getIdentity()?.careerId ?? null;
    if (careerId === null) return EMPTY_LABS;
    if (this.loadedFor !== careerId) {
      try {
        const parsed = parseLabsState(this.opts.store.load(careerId));
        for (const issue of parsed.issues) this.log(`[labs] ${issue}`);
        this.state = parsed.state;
      } catch (err) {
        this.log(`[labs] could not load the labs: ${err instanceof Error ? err.message : String(err)}`);
        this.state = EMPTY_LABS;
      }
      this.loadedFor = careerId;
    }
    return this.state;
  }

  /** The labs and safehouses as held now (the Finances app's net worth). */
  getState(): LabsState {
    return this.current();
  }

  /** The lab airports (paused labs too): the territory lock. */
  labCodes(): string[] {
    return labCodesOf(this.current());
  }

  /** The Map airport panel's lab block for a field. */
  atField(code: string): MapLabsAtField {
    return labsAtField(this.current(), code);
  }

  /** Every lab's field and product (paused ones too): the market's sell guarantee (engine market/lab-buyers.ts). */
  sellGuaranteeLabs(): { code: string; productId: string }[] {
    return this.current().labs.map((l) => ({ code: l.code, productId: labProductOf(l.line).id }));
  }

  /** Labs running now (not paused): the lab reward card needs one. */
  runningLabCount(): number {
    return runningLabCount(this.current());
  }

  /** What the lab reward card would complete now (the Tablet's USE preview; engine labCardPreview). */
  cardPreview(): LabCardBatchView[] {
    const nowMs = this.now();
    return labCardPreview(this.current().labs, nowMs, this.modsFor(nowMs));
  }

  /**
   * The lab reward card (M7; RunService.useRewardCard after its checks): the
   * catch-up first, then every running lab's batch in progress lands now
   * (engine labCardBatches: upkeep and cost basis as for a landed batch, a
   * fresh period). One commit with the card used (ref: the lab ids).
   * 'noRunningLabs' (the card is kept) when none runs; 'error' when the
   * catch-up or the commit could not be saved (nothing changes). The clock is
   * read once: the catch-up and the card use the same `now`, so a period that
   * ends between two reads can't be skipped by the card's fresh period.
   */
  finishBatchesWithCard(heldId: string): 'ok' | 'noRunningLabs' | 'error' {
    const nowMs = this.now();
    const ready = this.ready(nowMs);
    if (!ready) return 'error';
    const { state, career } = ready;
    if (runningLabCount(state) === 0) return 'noRunningLabs';
    const result = labCardBatches(state.labs, nowMs, this.modsFor(nowMs));
    const after: LabsState = { ...state, labs: result.labs };
    const applied = applyLabCatchUp(career, this.opts.run.getCargo(), result, nowMs);
    const ref = result.labs.filter((l) => l.status === 'running').map((l) => l.id).join(',');
    const ok = this.commit({ after, career: applied.career, ledger: applied.ledger, cargo: result.batches.length > 0 ? applied.cargo : null }, { heldId, ref });
    if (!ok) {
      this.log('[labs] could not save the lab card');
      return 'error';
    }
    const upkeep = result.charges.reduce((s, c) => s + c.usd, 0);
    this.log(`[labs] lab card ${heldId}: ${result.batches.length} batch(es) completed, upkeep $${upkeep}`);
    this.page(result.batches, result.periods, 0, false);
    this.pushIfChanged();
    return 'ok';
  }

  /** The yield modifiers at every lab now (one territory read per call). */
  private modsFor(nowMs: number): (lab: Lab) => LabYieldMods {
    let territoryBonus = 0;
    try {
      territoryBonus = this.opts.territory.bonus(nowMs)?.labBonus ?? 0;
    } catch (err) {
      this.log(`[labs] no territory bonus: ${err instanceof Error ? err.message : String(err)}`);
    }
    const roster = this.opts.getRoster?.() ?? [];
    const extra = new Map<string, number>();
    return (lab) => {
      let extraUnits = extra.get(lab.code);
      if (extraUnits === undefined) {
        extraUnits = this.opts.territory.holdPerksAt(lab.code)?.labBatchExtraUnits ?? 0;
        extra.set(lab.code, extraUnits);
      }
      return { territoryBonus, foremanBonus: crewLabProductionBonus(roster, lab.code), extraUnits };
    };
  }

  /** Hands one change to the RunService (with the lab card it used, if any); on success it becomes the held state. */
  private commit(step: LabStep, cardUsed?: { heldId: string; ref: string | null }): boolean {
    const careerId = this.opts.getIdentity()?.careerId ?? null;
    if (careerId === null) return false;
    const changes = labChangesBetween(this.state, step.after);
    const released = this.releasedInfluence(step.after);
    const ok = this.opts.run.commitLabChange({
      career: step.career,
      cargo: step.cargo,
      ledger: step.ledger,
      labs: labChangesEmpty(changes) ? null : { careerId, ...changes },
      influence: released.length > 0 ? { careerId, entries: released } : null,
      ...(cardUsed ? { cardUsed } : {}),
    });
    if (!ok) return false;
    const codesBefore = labCodesOf(this.state).join(',');
    this.state = step.after;
    if (labCodesOf(this.state).join(',') !== codesBefore) this.opts.territory.labsChanged();
    return true;
  }

  /** A turf war is on at the airport (TerritoryService.turfWarAt); false without the host or when it fails. */
  private contested(code: string): boolean {
    try {
      return (this.opts.territory.turfWarAt?.(code) ?? null) !== null;
    } catch (err) {
      this.log(`[labs] could not read the turf wars: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** [D] The player's entries at the fields `after` no longer pins, at their value without the lab (none on failure). */
  private releasedInfluence(after: LabsState): InfluenceEntry[] {
    const t = this.opts.territory;
    if (!t.entriesNow || !t.decayContextNow) return [];
    try {
      return labReleaseInfluence(t.entriesNow(), this.state, after, this.now(), t.decayContextNow());
    } catch (err) {
      this.log(`[labs] could not read the influence to release: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /**
   * Runs the periods due now (all missed ones on the first call after a
   * launch, capped); saves and pushes. False when there was something to save
   * and it couldn't be saved (the labs stay as they were). `nowMs` lets a
   * caller that needs the same instant afterwards read the clock once.
   */
  tick(nowMs: number = this.now()): boolean {
    const identity = this.opts.getIdentity();
    const before = this.current();
    const first = !this.launched;
    this.launched = true;
    if (!identity || before.labs.length === 0) {
      this.pushIfChanged();
      return true;
    }
    const result = labCatchUp(before.labs, nowMs, this.modsFor(nowMs));
    const after: LabsState = { ...before, labs: result.labs };
    if (labChangesEmpty(labChangesBetween(before, after))) return true;
    const applied = applyLabCatchUp(this.opts.run.getCareer(), this.opts.run.getCargo(), result, nowMs);
    const ok = this.commit({ after, career: applied.career, ledger: applied.ledger, cargo: result.batches.length > 0 ? applied.cargo : null });
    if (!ok) {
      // Not saved: keep the labs as they were, so the next tick runs these periods again (same result).
      this.log('[labs] could not save the lab tick');
      return false;
    }
    const upkeep = result.charges.reduce((s, c) => s + c.usd, 0);
    this.log(`[labs] ${result.periods} period(s), ${result.batches.length} batch(es), upkeep $${upkeep}${result.skippedPeriods > 0 ? `; ${result.skippedPeriods} older period(s) lost (cap)` : ''}`);
    this.page(result.batches, result.periods, result.skippedPeriods, first);
    this.pushIfChanged();
    return true;
  }

  /** Pager lines for a tick (see PagerService.labNotice). */
  private page(batches: readonly LabBatch[], periods: number, skipped: number, launch: boolean): void {
    if (!this.opts.notice) return;
    try {
      const t = LAB_TEXT.pager;
      if (launch && (periods > 0 || skipped > 0)) {
        let text = renderTemplate(t.caughtUp, { count: String(batches.length) });
        if (skipped > 0) text = `${text} ${renderTemplate(t.capped, { hours: String(balance.labs.catchUpCapHours) })}`;
        this.opts.notice(text, { read: false });
        return;
      }
      if (batches.length === 0) return;
      const totals = new Map<string, { units: number; product: string; code: string }>();
      for (const b of batches) {
        const key = `${b.code}\u0000${b.commodityId}`;
        const lab = this.state.labs.find((l) => l.id === b.labId);
        const product = lab ? labProductOf(lab.line).name : b.commodityId;
        const prev = totals.get(key);
        totals.set(key, { units: (prev?.units ?? 0) + b.units, product, code: b.code });
      }
      const list = [...totals.values()].map((v) => renderTemplate(t.batchItem, { units: String(v.units), product: v.product, code: v.code })).join(', ');
      this.opts.notice(renderTemplate(t.batches, { list }), { read: true });
    } catch (err) {
      this.log(`[labs] could not page: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  getView(): LabsView {
    const identity = this.opts.getIdentity();
    const career = this.opts.run.getCareer();
    const location = this.opts.getLocation();
    const nowMs = this.now();
    let controls = false;
    if (location) {
      try {
        controls = this.opts.territory.playerControls(location.code);
      } catch (err) {
        this.log(`[labs] no control check: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return labsViewOf({
      state: this.current(),
      cargo: this.opts.run.getCargo(),
      nowMs,
      level: career.level,
      hasCareer: identity !== null,
      runActive: this.opts.run.isRunActive(),
      location: location ? { code: location.code, name: location.name, country: this.opts.countryOf(location.code) } : null,
      controlsLocation: controls,
      locationContested: location ? this.contested(location.code) : false,
      cashUsd: career.cashUsd,
      factionId: identity?.factionId ?? null,
      modsOf: this.modsFor(nowMs),
      nameOf: this.opts.nameOf,
      discovered: this.opts.getDiscovered(),
    });
  }

  /** Something the view shows may have changed (cash, level, location, crew, territory): push when it did. */
  refresh(): void {
    this.pushIfChanged();
  }

  /** The view's key without the clock (progress moves every second; the tab animates it from periodEndsAtMs). */
  private static keyOf(view: LabsView): string {
    return JSON.stringify({ ...view, nowMs: 0, labs: view.labs.map((l) => ({ ...l, progress: 0 })) });
  }

  private pushIfChanged(): void {
    const view = this.getView();
    const key = LabService.keyOf(view);
    if (key === this.pushedKey) return;
    this.pushedKey = key;
    this.opts.onUpdate(view);
  }

  private labResult(failure: LabFailure | null): LabResult {
    const view = this.getView();
    if (failure !== null) return { ok: false, reason: failure, view };
    this.pushedKey = LabService.keyOf(view);
    this.opts.onUpdate(view);
    return { ok: true, view };
  }

  private safehouseResult(failure: SafehouseFailure | null): SafehouseResult {
    const view = this.getView();
    if (failure !== null) return { ok: false, reason: failure, view };
    this.pushedKey = LabService.keyOf(view);
    this.opts.onUpdate(view);
    return { ok: true, view };
  }

  /**
   * Runs the catch-up, then hands back the state, the money and whether there
   * is a career; null when the catch-up couldn't be saved (the command is
   * refused: it would act on labs whose finished batches aren't stored).
   */
  private ready(nowMs: number = this.now()): { state: LabsState; career: ReturnType<LabRun['getCareer']>; hasCareer: boolean } | null {
    if (!this.tick(nowMs)) return null;
    return { state: this.current(), career: this.opts.run.getCareer(), hasCareer: this.opts.getIdentity() !== null };
  }

  /** Build a line where you stand (engine buildLab). */
  build(line: LabLine): LabResult {
    const ready = this.ready();
    if (!ready) return this.labResult('error');
    const { state, career, hasCareer } = ready;
    const location = this.opts.getLocation();
    const nowMs = this.now();
    const outcome = buildLab({
      state,
      career,
      access: {
        hasCareer,
        level: career.level,
        runActive: this.opts.run.isRunActive(),
        locationCode: location?.code ?? null,
        controlsLocation: location ? this.opts.territory.playerControls(location.code) : false,
        contested: location ? this.contested(location.code) : false,
      },
      line,
      nowMs,
    });
    if (!outcome.ok) return this.labResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career: outcome.career, ledger: outcome.ledger, cargo: null })) return this.labResult('error');
    this.log(`[labs] built line ${line} at ${outcome.lab?.code ?? '?'} (${outcome.lab?.id ?? '?'})`);
    return this.labResult(null);
  }

  /** Upgrade a lab to its next tier (engine upgradeLab). */
  upgrade(labId: string): LabResult {
    const ready = this.ready();
    if (!ready) return this.labResult('error');
    const { state, career } = ready;
    const outcome = upgradeLab({ state, career, labId, nowMs: this.now() });
    if (!outcome.ok) return this.labResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career: outcome.career, ledger: outcome.ledger, cargo: null })) return this.labResult('error');
    this.log(`[labs] ${labId} upgraded to tier ${outcome.lab?.tier ?? '?'}`);
    return this.labResult(null);
  }

  /** Pause a lab: the batch in progress is thrown away (engine pauseLab). */
  pause(labId: string): LabResult {
    const ready = this.ready();
    if (!ready) return this.labResult('error');
    const { state, career } = ready;
    const outcome = pauseLab(state, labId, this.now());
    if (!outcome.ok) return this.labResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career, ledger: [], cargo: null })) return this.labResult('error');
    this.log(`[labs] ${labId} paused`);
    return this.labResult(null);
  }

  /** Resume a paused lab: a fresh batch starts (engine resumeLab). */
  resume(labId: string): LabResult {
    const ready = this.ready();
    if (!ready) return this.labResult('error');
    const { state, career } = ready;
    const outcome = resumeLab(state, labId, this.now());
    if (!outcome.ok) return this.labResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career, ledger: [], cargo: null })) return this.labResult('error');
    this.log(`[labs] ${labId} resumed`);
    return this.labResult(null);
  }

  /** Move a lab to a discovered airport for the flat fee (engine relocateLab). */
  relocate(labId: string, destCode: string): LabResult {
    const ready = this.ready();
    if (!ready) return this.labResult('error');
    const { state, career } = ready;
    const discoveredCodes = this.opts.getDiscovered().map((d) => d.code);
    const outcome = relocateLab({ state, career, labId, destCode, discoveredCodes, nowMs: this.now(), contested: (code) => this.contested(code) });
    if (!outcome.ok) return this.labResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career: outcome.career, ledger: outcome.ledger, cargo: null })) return this.labResult('error');
    this.log(`[labs] ${labId} moved to ${outcome.lab?.code ?? '?'}`);
    return this.labResult(null);
  }

  /** Tear a lab down for its refund, debt first (engine demolishLab); its finished batches are in the stash first. */
  demolish(labId: string): LabResult {
    const ready = this.ready();
    if (!ready) return this.labResult('error');
    const { state, career } = ready;
    const outcome = demolishLab({ state, career, labId, nowMs: this.now() });
    if (!outcome.ok) return this.labResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career: outcome.career, ledger: outcome.ledger, cargo: null })) return this.labResult('error');
    this.log(`[labs] ${labId} torn down`);
    return this.labResult(null);
  }

  /** Buy the safehouse where you stand (engine buySafehouse). */
  buySafehouse(): SafehouseResult {
    const ready = this.ready();
    if (!ready) return this.safehouseResult('error');
    const { state, career, hasCareer } = ready;
    const location = this.opts.getLocation();
    const outcome = buySafehouse({
      state,
      career,
      access: {
        hasCareer,
        level: career.level,
        runActive: this.opts.run.isRunActive(),
        locationCode: location?.code ?? null,
        locationCountry: location ? this.opts.countryOf(location.code) : null,
        factionId: this.opts.getIdentity()?.factionId ?? null,
        contested: location ? this.contested(location.code) : false,
      },
      nowMs: this.now(),
    });
    if (!outcome.ok) return this.safehouseResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career: outcome.career, ledger: outcome.ledger, cargo: null })) return this.safehouseResult('error');
    this.log(`[labs] safehouse bought at ${outcome.safehouse.code} (${outcome.safehouse.country})`);
    return this.safehouseResult(null);
  }

  /** Sell a safehouse (engine sellSafehouse): a smelter there goes with it, its finished batches in the stash first. */
  sellSafehouse(safehouseId: string): SafehouseResult {
    const ready = this.ready();
    if (!ready) return this.safehouseResult('error');
    const { state, career } = ready;
    const outcome = sellSafehouse({ state, career, safehouseId, nowMs: this.now() });
    if (!outcome.ok) return this.safehouseResult(outcome.reason);
    if (!this.commit({ after: outcome.state, career: outcome.career, ledger: outcome.ledger, cargo: null })) return this.safehouseResult('error');
    this.log(`[labs] safehouse ${safehouseId} sold${(outcome.removedLabIds ?? []).length > 0 ? ` with ${(outcome.removedLabIds ?? []).join(', ')}` : ''}`);
    return this.safehouseResult(null);
  }
}

/** Without a healthy player.db: no stored labs (this session's live in the LabService's memory). */
export function memoryLabStore(): LabStore {
  return { load: () => ({ labs: [], safehouses: [] }) };
}
