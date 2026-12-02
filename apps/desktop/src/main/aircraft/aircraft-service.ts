/**
 * Recognition of the player's MSFS aircraft, the player's ASSIGN choices, the
 * owned aircraft and the custom aircraft, hosted in the main process
 * (BUILD_PLAN §6 M2 item 2, tasks 2a and 2c; deep dive §2 "Recognition",
 * "Custom aircraft").
 *
 * Reads TITLE and LIVERY NAME (and SIM ON GROUND) from the telemetry samples
 * the read-only SimConnect adapter already delivers: no new SimConnect
 * requests and never a write to the sim. "Detect from MSFS" returns the same
 * title. The rules are pure engine functions (@smuggler/engine
 * aircraft/aircraft.ts, showroom.ts); the store is player.db (or memory when
 * it is unavailable).
 *
 * The catalogue the app uses is the built-in one followed by the player's
 * custom aircraft (engine withCustomAircraft): recognition, ASSIGN, the
 * accept checks, prices and the Showroom all read it (catalogue()).
 *
 * Pushes the AircraftState only when something the player sees changed:
 * the recognition, whether remapping is allowed, the mappings, the owned
 * list (with each aircraft's condition label, repair quote, resale value and
 * sale quote) or the custom aircraft; the ShowroomState likewise. A sample
 * whose title, livery and on-ground flag are unchanged pushes nothing and
 * builds no state.
 */
import {
  AIRCRAFT_CLASSES,
  assignableCatalogue,
  assignMapping,
  catalogEntry,
  classUnlockLevel,
  conditionLabel,
  createCustomAircraft,
  customAircraftPriceUsd,
  customLimitsOf,
  DEFAULT_CATALOGUE,
  deleteCustomAircraft,
  discountedRentUsd,
  isClassOpen,
  NO_SANDBOX,
  isCustomId,
  mappingFor,
  matchTitle,
  removeMapping,
  repairQuote,
  resaleValueUsd,
  sellAircraft,
  withCustomAircraft,
  type Catalogue,
  type HangarContext,
  type RemapOutcome,
} from '@smuggler/engine';
import type {
  AircraftAssignResult,
  AircraftMapping,
  AircraftRecognition,
  AircraftState,
  CustomAircraft,
  CustomAircraftFailure,
  CustomAircraftField,
  DetectedTitle,
  OwnedAircraft,
  OwnedAircraftView,
  SandboxFlags,
  ShowroomState,
  TelemetrySample,
} from '@smuggler/shared';
import type { AircraftStore } from '../db/aircraft-store';

/** Cash and crash debt, whole USD. */
export interface CareerMoney {
  cashUsd: number;
  crashDebtUsd: number;
}

/** What a custom aircraft create or delete returns to the IPC layer (which adds the states). */
export type CustomOutcome = { ok: true; id: string } | { ok: false; reason: CustomAircraftFailure; fields: CustomAircraftField[] };

export interface AircraftServiceOptions {
  store: AircraftStore;
  /** The career level (class unlocks). */
  getLevel: () => number;
  /** True while a run (or the tutorial flight) is active: no remapping then. */
  isRunActive: () => boolean;
  /** The owned aircraft flying the active run, or null (no repair or sale for it). */
  getActiveOwnedId?: () => string | null;
  /** The catalogue id the active run flies (owned or rented), or null (a custom entry in use can't be deleted). */
  getActiveCatalogId?: () => string | null;
  /** Cash and crash debt (sale quotes, the Showroom). */
  getMoney?: () => CareerMoney;
  /** The player's current location (airport code), where a purchase is parked; null when unknown. */
  getLocationCode?: () => string | null;
  /** Owned aircraft carrying trade goods (M4 item 3; no sale with cargo aboard); none when absent. */
  getCargoAboardIds?: () => readonly string[];
  /** Owned aircraft a crew member is flying on a dispatch run (M6 item 3; no repair or sale until it lands); none when absent. */
  getCrewFlownIds?: () => readonly string[];
  /** Called with the new state after every visible change (wire to the aircraft:updated push). */
  onUpdate: (state: AircraftState) => void;
  /** Called with the new Showroom state after every visible change (wire to the showroom:updated push). */
  onShowroomUpdate?: (state: ShowroomState) => void;
  now?: () => number;
  log?: (message: string) => void;
  /** The built-in catalogue (tests may pass their own); custom aircraft are appended. */
  catalogue?: Catalogue;
  /** The crew's rental fee discount now (M6, a share; CrewService.rentDiscount). Default: none. */
  getRentDiscount?: () => number;
  /** The career's sandbox options (M8 item 2): Unlock All Aircraft opens every class here. All off when absent. */
  getSandbox?: () => SandboxFlags;
  /** A custom aircraft was deleted (M8 images: its image goes with it). */
  onCustomDeleted?: (id: string) => void;
}

export class AircraftService {
  private readonly store: AircraftStore;
  private readonly getLevel: () => number;
  private readonly isRunActive: () => boolean;
  private readonly getActiveOwnedId: () => string | null;
  private readonly getActiveCatalogId: () => string | null;
  private readonly getMoney: () => CareerMoney;
  private readonly getLocationCode: () => string | null;
  private readonly getCargoAboardIds: () => readonly string[];
  private readonly getCrewFlownIds: () => readonly string[];
  private readonly getRentDiscount: () => number;
  private readonly getSandbox: () => SandboxFlags;
  private readonly onCustomDeleted: (id: string) => void;
  private readonly onUpdate: (state: AircraftState) => void;
  private readonly onShowroomUpdate: (state: ShowroomState) => void;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly baseCatalogue: Catalogue;

  /** TITLE / LIVERY NAME / SIM ON GROUND of the latest sample; all null while not connected. */
  private title: string | null = null;
  private livery: string | null = null;
  private onGround: boolean | null = null;
  private mappings: AircraftMapping[];
  private owned: OwnedAircraft[];
  private customs: CustomAircraft[];
  /** The built-in catalogue followed by the custom aircraft. */
  private merged: Catalogue;
  /** JSON of the last pushed states (pushes only on change). */
  private pushedKey: string | null = null;
  private pushedShowroomKey: string | null = null;

  constructor(opts: AircraftServiceOptions) {
    this.store = opts.store;
    this.getLevel = opts.getLevel;
    this.isRunActive = opts.isRunActive;
    this.getActiveOwnedId = opts.getActiveOwnedId ?? (() => null);
    this.getActiveCatalogId = opts.getActiveCatalogId ?? (() => null);
    this.getMoney = opts.getMoney ?? (() => ({ cashUsd: 0, crashDebtUsd: 0 }));
    this.getLocationCode = opts.getLocationCode ?? (() => null);
    this.getCargoAboardIds = opts.getCargoAboardIds ?? (() => []);
    this.getCrewFlownIds = opts.getCrewFlownIds ?? (() => []);
    this.getRentDiscount = opts.getRentDiscount ?? (() => 0);
    this.getSandbox = opts.getSandbox ?? (() => NO_SANDBOX);
    this.onCustomDeleted = opts.onCustomDeleted ?? (() => {});
    this.onUpdate = opts.onUpdate;
    this.onShowroomUpdate = opts.onShowroomUpdate ?? (() => {});
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
    this.baseCatalogue = opts.catalogue ?? DEFAULT_CATALOGUE;
    this.mappings = this.store.listMappings();
    this.owned = this.store.listOwned();
    this.customs = this.store.listCustom();
    this.merged = withCustomAircraft(this.customs, this.baseCatalogue);
  }

  /** The catalogue the app uses: built-in entries, then the player's custom aircraft. */
  catalogue(): Catalogue {
    return this.merged;
  }

  recognition(): AircraftRecognition {
    return matchTitle(this.title, this.livery, this.merged, this.mappings);
  }

  getState(): AircraftState {
    const recognition = this.recognition();
    const level = this.getLevel();
    return {
      recognition,
      mapping: recognition.state === 'notConnected' ? null : mappingFor(this.mappings, recognition.title, recognition.livery),
      assignableIds: assignableCatalogue(level, this.merged, this.getSandbox()).map((a) => a.id),
      owned: this.owned.map((o) => this.viewOf(o)),
      canRemap: recognition.state !== 'notConnected' && this.onGround !== false && !this.isRunActive(),
      customAircraft: this.customs.map((c) => ({ ...c })),
    };
  }

  /** The context of the engine's hangar rules (repairs, sales) with the given career money. */
  hangarContext<M extends CareerMoney>(career: M): HangarContext<M> {
    return {
      owned: this.owned,
      activeOwnedId: this.getActiveOwnedId(),
      career,
      entryOf: (catalogId) => catalogEntry(catalogId, this.merged),
      // Repairs are instant (deep dive §2 [C]), so nothing is ever in the repair shop.
      inRepairIds: [],
      cargoAboardIds: this.getCargoAboardIds(),
      crewFlownIds: this.getCrewFlownIds(),
    };
  }

  private viewOf(o: OwnedAircraft): OwnedAircraftView {
    const entry = catalogEntry(o.catalogId, this.merged);
    const sale = sellAircraft(this.hangarContext(this.getMoney()), o.id);
    return {
      ...o,
      condition: { ...o.condition },
      name: entry?.name ?? o.catalogId,
      label: conditionLabel(o.condition),
      repairQuote: repairQuote(entry, o.condition),
      resaleUsd: resaleValueUsd(entry, o.condition),
      sale: sale.ok ? { proceedsUsd: sale.proceedsUsd, debtRepaidUsd: sale.debtRepaidUsd, toCashUsd: sale.toCashUsd } : null,
      saleBlocked: sale.ok ? null : sale.reason,
      onActiveRun: this.getActiveOwnedId() === o.id,
    };
  }

  /** The Showroom: every class (locked ones browsable), its entries with prices, and where a purchase is parked. */
  getShowroom(): ShowroomState {
    const level = this.getLevel();
    const money = this.getMoney();
    // The crew's rent discount (M6): the same engine rule accept charges with (checkAircraftForJob).
    const rentDiscount = this.getRentDiscount();
    const crewDiscount = Number.isFinite(rentDiscount) && rentDiscount > 0 ? rentDiscount : 0;
    const sandbox = this.getSandbox();
    return {
      classes: AIRCRAFT_CLASSES.map((cls) => ({
        class: cls,
        unlockLevel: classUnlockLevel(cls),
        // Unlock All Aircraft (M8 sandbox) opens every class; the prices are unchanged.
        unlocked: isClassOpen(cls, level, sandbox),
        customPriceUsd: customAircraftPriceUsd(cls),
        customLimits: customLimitsOf(cls),
        entries: this.merged
          .filter((e) => e.class === cls)
          .map((e) => {
            const custom = isCustomId(e.id) ? this.customs.find((c) => c.id === e.id) : undefined;
            return {
              catalogId: e.id,
              name: e.name,
              class: e.class,
              cargoKg: e.cargoKg,
              cruiseKt: e.cruiseKt,
              rangeNm: e.rangeNm,
              rentUsd: e.rentUsd,
              priceUsd: e.priceUsd,
              minRunwayFt: e.minRunwayFt ?? null,
              custom: custom !== undefined,
              msfsTitle: custom ? custom.msfsTitle : null,
              ownedCount: this.owned.filter((o) => o.catalogId === e.id).length,
              ...(crewDiscount > 0 ? { crewRentUsd: discountedRentUsd(e.rentUsd, crewDiscount) } : {}),
            };
          }),
      })),
      locationCode: this.getLocationCode(),
      cashUsd: money.cashUsd,
      level,
      runActive: this.isRunActive(),
      ...(crewDiscount > 0 ? { crewRentDiscount: crewDiscount } : {}),
    };
  }

  /** What RunService's accept check, repairs, sales and purchases need (RunFleet). */
  acceptContext(): { recognition: AircraftRecognition; owned: readonly OwnedAircraft[]; catalogue: Catalogue } {
    return { recognition: this.recognition(), owned: this.owned, catalogue: this.merged };
  }

  /** "Detect from MSFS": the title and livery of the latest sample (null when not connected). */
  detectTitle(): DetectedTitle {
    return { title: this.title, livery: this.livery };
  }

  /** Every telemetry sample (title, livery, on ground). */
  noteSample(sample: TelemetrySample): void {
    const title = sample.title !== null && sample.title.trim().length > 0 ? sample.title : null;
    // Up to ~20 Hz near the ground: nothing the state shows can have changed unless one of these did.
    if (title === this.title && sample.liveryName === this.livery && sample.onGround === this.onGround) return;
    if (title !== this.title || sample.liveryName !== this.livery) {
      const before = this.recognition();
      this.title = title;
      this.livery = sample.liveryName;
      const after = this.recognition();
      if (after.state !== before.state || (after.state === 'recognised' && before.state === 'recognised' && after.catalogId !== before.catalogId)) {
        this.log(`[aircraft] ${after.state === 'recognised' ? `recognised as ${after.catalogId} (${after.via})` : after.state}: "${title ?? ''}" / "${sample.liveryName ?? ''}"`);
      }
    }
    this.onGround = sample.onGround;
    this.pushIfChanged();
  }

  /** The sim disconnected: the aircraft is unknown until the next sample. */
  onSimDisconnected(): void {
    this.title = null;
    this.livery = null;
    this.onGround = null;
    this.pushIfChanged();
  }

  /** Something outside changed what the states show (a run started or ended, the level, cash or location changed). */
  refresh(): void {
    this.pushIfChanged();
  }

  /** Owned aircraft changed in player.db (a run moved one, a grant was fulfilled, a purchase): reload and push. */
  reloadOwned(): void {
    this.owned = this.store.listOwned();
    this.pushIfChanged();
  }

  /** ASSIGN (or REASSIGN) the current title + livery to a catalogue or custom aircraft. */
  assign(catalogId: string): AircraftAssignResult {
    const outcome = assignMapping(this.mappings, this.recognition(), catalogId, this.remapContext(), this.now(), this.merged);
    return this.applyRemap(outcome, (mappings) => {
      const saved = mappings[mappings.length - 1];
      if (saved) this.store.saveMapping(saved);
      this.log(`[aircraft] assigned "${saved?.title ?? ''}" / "${saved?.livery ?? ''}" to ${catalogId}`);
    });
  }

  /** Remove the assignment of the current title + livery. */
  unassign(): AircraftAssignResult {
    const recognition = this.recognition();
    const outcome = removeMapping(this.mappings, recognition, this.remapContext());
    return this.applyRemap(outcome, () => {
      if (recognition.state === 'notConnected') return;
      this.store.deleteMapping(recognition.title, recognition.livery);
      this.log(`[aircraft] removed the assignment of "${recognition.title}" / "${recognition.livery ?? ''}"`);
    });
  }

  /** Create a custom aircraft from untrusted form input (engine createCustomAircraft); saved, then pushed. */
  createCustom(raw: unknown): CustomOutcome {
    const outcome = createCustomAircraft(this.customs, raw, {
      level: this.getLevel(),
      nowMs: this.now(),
      takenIds: new Set(this.merged.map((e) => e.id)),
      sandbox: this.getSandbox(),
    });
    if (!outcome.ok) return outcome;
    const c = outcome.custom;
    try {
      this.store.saveCustom(c);
    } catch (err) {
      this.log(`[aircraft] could not save the custom aircraft: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'error', fields: [] };
    }
    this.reloadCustoms();
    this.log(`[aircraft] custom aircraft ${c.id} "${c.name}" (class ${c.class}, title "${c.msfsTitle}") created`);
    this.pushIfChanged();
    return { ok: true, id: c.id };
  }

  /** Delete a custom aircraft no copy of which is owned (engine deleteCustomAircraft); its mappings go with it. */
  deleteCustom(id: string): CustomOutcome {
    const outcome = deleteCustomAircraft(this.customs, id, { owned: this.owned, activeCatalogId: this.getActiveCatalogId() });
    if (!outcome.ok) return { ok: false, reason: outcome.reason, fields: [] };
    try {
      this.store.deleteCustom(id);
    } catch (err) {
      this.log(`[aircraft] could not delete the custom aircraft: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'error', fields: [] };
    }
    this.reloadCustoms();
    this.mappings = this.store.listMappings();
    this.log(`[aircraft] custom aircraft ${id} deleted`);
    this.onCustomDeleted(id);
    this.pushIfChanged();
    return { ok: true, id };
  }

  private reloadCustoms(): void {
    this.customs = this.store.listCustom();
    this.merged = withCustomAircraft(this.customs, this.baseCatalogue);
  }

  private remapContext() {
    return { onGround: this.onGround, runActive: this.isRunActive(), level: this.getLevel(), sandbox: this.getSandbox() };
  }

  /** Persists an allowed remap (write first, so a failed write changes nothing) and pushes. */
  private applyRemap(outcome: RemapOutcome, persist: (mappings: AircraftMapping[]) => void): AircraftAssignResult {
    if (!outcome.ok) return { ok: false, reason: outcome.reason, state: this.getState() };
    try {
      persist(outcome.mappings);
    } catch (err) {
      this.log(`[aircraft] could not save the assignment: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'error', state: this.getState() };
    }
    this.mappings = this.store.listMappings();
    const state = this.getState();
    this.pushedKey = JSON.stringify(state);
    this.onUpdate(state);
    return { ok: true, state };
  }

  private pushIfChanged(): void {
    const state = this.getState();
    const key = JSON.stringify(state);
    if (key !== this.pushedKey) {
      this.pushedKey = key;
      this.onUpdate(state);
    }
    const showroom = this.getShowroom();
    const showroomKey = JSON.stringify(showroom);
    if (showroomKey !== this.pushedShowroomKey) {
      this.pushedShowroomKey = showroomKey;
      this.onShowroomUpdate(showroom);
    }
  }
}
