/**
 * Territory in the main process (M5 items 1, 2 and 5; deep dive §7, §1
 * "Break-away at L12"). Holds the career's influence entries (player.db
 * `influence`, migration 24) and answers, through the pure engine
 * (territory/influence.ts, territory/bonus.ts):
 * - the territory bonus in force (RunService passes it to the run engine);
 * - the influence a completed run moves (RunService writes it in the run's
 *   own commit, then hands it back with `applied`);
 * - the TerritoryState for the Territory view and the Map (`territory:get`,
 *   pushed on `territory:updated` after a run moved influence or the level
 *   crossed the break-away).
 *
 * Decay is lazy (computed from the stored entries at read time), so there is
 * no timer and nothing to catch up after the app was closed. (The rival AI's
 * timer is RivalService's; it hands its saved changes back with `mergeSaved`.)
 * The patron is the career's faction; its home airport is the player's base
 * (the player's influence never decays there) and its home turf (its own never
 * decays there). Every other owner's home turf is its homes (the rival
 * organisations' and the other factions', engine homeCodesOfInfluenceOwner).
 * Lab airports (pinned; M7 item 1) come from the LabService through
 * `getLabCodes`; it calls `labsChanged` when they change, which pushes.
 *
 * Landing grace (deep dive §7 "every landing grants a grace window" [C]): a
 * full-stop landing within the discovery radius of a field (the same rules as
 * discovery by landing: not after a crash or slew, engine landingDiscovers)
 * restarts the grace of your side's existing entry there, with no gain.
 *
 * Turf wars (M5 item 3b): the RivalService runs them (`getWars`). A completed
 * run into or out of a war airport builds the turf-war push there, plus the
 * crew's Guard (sentry) defence (`getCrew`); the view marks those airports
 * `contested` and lists the wars (TerritoryState.wars: the Contested section
 * and the Map's dashed rings).
 *
 * The Map's TERRITORY faction list (deep dive §12): TerritoryState.regions
 * counts the airports each faction controls per region (engine
 * territoryRegionCounts over the view's controllerId; `regionOf` names an
 * airport's region), so it rides every territory:updated push.
 */
import { balance, factionById } from '@smuggler/content';
import {
  breakAwayLevel,
  crewTurfDefence,
  DEFAULT_RIVAL_CONFIG,
  homeCodesOfInfluenceOwner,
  influenceSideOf,
  isIndependent,
  landingDiscovers,
  landingGraceEntry,
  mergeInfluence,
  runInfluenceChanges,
  territoryBonusOf,
  territoryRegionCounts,
  territoryViewOf,
  turfWarViewsOf,
  withContested,
  type AirportPlace,
  type CrewBonusMember,
  type DecayContext,
  type StoppedFlight,
} from '@smuggler/engine';
import { PLAYER_INFLUENCE_ID, type CareerIdentity, type HoldPerks, type InfluenceChange, type InfluenceEntry, type TerritoryBonus, type TerritoryState, type TurfWar, type TurfWarView } from '@smuggler/shared';
import type { InfluenceStore } from '../db/influence-store';

export interface TerritoryServiceOptions {
  store: InfluenceStore;
  getIdentity: () => CareerIdentity | null;
  getLevel: () => number;
  /** Airport name and position (airports.db); null when unknown. */
  place?: (code: string) => AirportPlace | null;
  /** The Map's faction list region of an airport (airports.db continent, [D]); null when unknown. All unknown when absent. */
  regionOf?: (code: string) => string | null;
  /** Lab airports (M7, LabService): the player's influence there is pinned. None when absent. */
  getLabCodes?: () => readonly string[];
  onUpdate: (state: TerritoryState) => void;
  /** The airports.db field nearest to a position within `radiusNm` (landing grace); none without airports.db. */
  nearestCode?: (latDeg: number, lonDeg: number, radiusNm: number) => string | null;
  /** A completed run's influence was saved (`entriesBefore`: as they were before it moved them); the rivals' attitude reads it. */
  onRunApplied?: (run: NonNullable<InfluenceChange['run']>, entriesBefore: readonly InfluenceEntry[]) => void;
  /** The turf wars in progress (M5 item 3b; RivalService): runs into or out of them build the turf-war push; the view marks them. */
  getWars?: () => readonly TurfWar[];
  /** The crew roster (M6; CrewService): its sentries add turf defence at a war airport they are stationed at. */
  getCrew?: () => readonly CrewBonusMember[];
  now?: () => number;
  log?: (message: string) => void;
}

export class TerritoryService {
  private readonly opts: TerritoryServiceOptions;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  /** The career the entries belong to; null before they were loaded. */
  private loadedFor: string | null = null;
  private entries: InfluenceEntry[] = [];
  /** Whether the last push was for an independent career (a level change across the break-away pushes). */
  private pushedIndependent: boolean | null = null;

  constructor(opts: TerritoryServiceOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
  }

  /** The career's entries, loaded once per career id. */
  private current(): InfluenceEntry[] {
    const careerId = this.opts.getIdentity()?.careerId ?? null;
    if (careerId === null) return [];
    if (this.loadedFor !== careerId) {
      try {
        this.entries = this.opts.store.load(careerId);
      } catch (err) {
        this.log(`[territory] could not load the influence: ${err instanceof Error ? err.message : String(err)}`);
        this.entries = [];
      }
      this.loadedFor = careerId;
    }
    return this.entries;
  }

  private decayContext(identity: CareerIdentity | null): DecayContext {
    const patron = identity ? factionById(identity.factionId) : undefined;
    return {
      baseCode: patron?.homeCode ?? null,
      labCodes: this.opts.getLabCodes?.() ?? [],
      // Every owner's homes are its home turf: the factions' and the rival organisations'.
      homeCodesOf: homeCodesOfInfluenceOwner,
    };
  }

  /** The current career's decay rules (the rival tick reads the same ones). */
  decayContextNow(): DecayContext {
    return this.decayContext(this.opts.getIdentity());
  }

  /** The current career's entries as stored (a copy; empty without a career). */
  entriesNow(): InfluenceEntry[] {
    return [...this.current()];
  }

  /** The territory bonus in force at `nowMs`: by the airports the player controls then. */
  bonus(nowMs: number): TerritoryBonus {
    const identity = this.opts.getIdentity();
    const view = territoryViewOf(this.current(), nowMs, this.decayContext(identity), null);
    return territoryBonusOf(view.playerControlled);
  }

  /** The influence a completed run moves (the patron's before the break-away, yours from it on); null without a career. */
  changesForRun(run: { originCode: string; destinationCode: string; levelBefore: number; nowMs: number }): InfluenceChange | null {
    const identity = this.opts.getIdentity();
    if (!identity) return null;
    const gainerId = influenceSideOf(run.levelBefore, identity.factionId);
    // Turf wars (M5 3b): the push replaces the gain into or out of a war airport, plus the Guards (sentries) stationed there.
    const turfWarCodes = this.wars().map((w) => w.code);
    const crew = this.crew();
    const turfDefence: Record<string, number> = {};
    for (const code of turfWarCodes) turfDefence[code] = crewTurfDefence(crew, [code]);
    const entries = runInfluenceChanges(
      this.current(),
      { source: 'mission', gainerId, originCode: run.originCode, destinationCode: run.destinationCode, nowMs: run.nowMs, turfWarCodes, turfDefence },
      this.decayContext(identity),
    );
    return { careerId: identity.careerId, entries, run: { originCode: run.originCode, destinationCode: run.destinationCode, atMs: run.nowMs } };
  }

  /** A run's commit saved these entries: keep them and push. */
  applied(change: InfluenceChange): void {
    // Loads the current career's entries first if needed (merging a change already stored there changes nothing).
    this.current();
    if (change.careerId !== this.loadedFor) return;
    const before = this.entries;
    this.entries = mergeInfluence(this.entries, change.entries);
    const moved = change.entries.map((e) => `${e.code} ${e.factionId} ${e.value.toFixed(1)}`).join(', ');
    this.log(`[territory] influence: ${moved}`);
    this.push();
    if (change.run) {
      try {
        this.opts.onRunApplied?.(change.run, before);
      } catch (err) {
        this.log(`[territory] the run hook failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Entries saved elsewhere (the rival ticks): keep them and push, without a log line per entry. */
  mergeSaved(change: InfluenceChange): void {
    this.current();
    if (change.careerId !== this.loadedFor || change.entries.length === 0) return;
    this.entries = mergeInfluence(this.entries, change.entries);
    this.push();
  }

  /**
   * The tracker's Stopped event: a full-stop landing near a field restarts the
   * grace of your side's entry there (no gain). Returns the field's code when
   * it did, else null.
   */
  noteLanding(event: { latDeg: number; lonDeg: number; flight: StoppedFlight }): string | null {
    const identity = this.opts.getIdentity();
    if (!identity || !this.opts.nearestCode || !landingDiscovers(event.flight)) return null;
    const code = this.opts.nearestCode(event.latDeg, event.lonDeg, balance.markets.landingDiscoveryRadiusNm);
    if (code === null) return null;
    const factionId = influenceSideOf(this.opts.getLevel(), identity.factionId);
    const entry = landingGraceEntry(this.current(), { code, factionId, nowMs: this.now() }, this.decayContext(identity));
    if (!entry) return null;
    const change: InfluenceChange = { careerId: identity.careerId, entries: [entry] };
    try {
      this.opts.store.write(change);
    } catch (err) {
      this.log(`[territory] could not save the landing grace at ${code}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
    this.entries = mergeInfluence(this.entries, [entry]);
    this.log(`[territory] landing grace at ${code} (${factionId})`);
    this.push();
    return code;
  }

  /**
   * The hold perks at a field now (M4 trading: buy discount, sell bonus): the
   * Strong / Fortified perks when your side (the patron's before the
   * break-away, yours from it on; the Territory view's "yours") controls it;
   * null otherwise or without a career.
   */
  holdPerksAt(code: string): HoldPerks | null {
    const identity = this.opts.getIdentity();
    if (!identity) return null;
    const sideId = influenceSideOf(this.opts.getLevel(), identity.factionId);
    const view = territoryViewOf(this.current(), this.now(), this.decayContext(identity), sideId);
    const airport = view.airports.find((a) => a.code === code);
    return airport?.yours ? airport.perks : null;
  }

  /**
   * True when you (the player's own outfit, PLAYER_INFLUENCE_ID) control the
   * field now: the Lab's territory lock (M7: build only where you control).
   */
  playerControls(code: string): boolean {
    const identity = this.opts.getIdentity();
    if (!identity) return false;
    const view = territoryViewOf(this.current(), this.now(), this.decayContext(identity), PLAYER_INFLUENCE_ID);
    return view.airports.find((a) => a.code === code)?.controllerId === PLAYER_INFLUENCE_ID;
  }

  /** The lab airports changed (built, moved, torn down; M7): the pinned fields read differently, so push. */
  labsChanged(): void {
    this.push();
  }

  /** The turf wars in progress (none without the host or when it fails). */
  private wars(): readonly TurfWar[] {
    try {
      return this.opts.getWars?.() ?? [];
    } catch (err) {
      this.log(`[territory] could not read the turf wars: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** The crew roster (none without the host or when it fails). */
  private crew(): readonly CrewBonusMember[] {
    try {
      return this.opts.getCrew?.() ?? [];
    } catch (err) {
      this.log(`[territory] could not read the crew: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** The turf wars changed (one started or ended; RivalService): push the view. */
  warsChanged(): void {
    this.push();
  }

  /** The level or the career may have changed: push when the break-away side changed. */
  refresh(): void {
    const identity = this.opts.getIdentity();
    const independent = identity ? isIndependent(this.opts.getLevel()) : null;
    if (independent !== this.pushedIndependent) this.push();
  }

  getState(): TerritoryState {
    const identity = this.opts.getIdentity();
    const level = this.opts.getLevel();
    const sideId = identity ? influenceSideOf(level, identity.factionId) : null;
    const nowMs = this.now();
    const place = this.opts.place ?? (() => null);
    const decay = this.decayContext(identity);
    const view = territoryViewOf(this.current(), nowMs, decay, sideId, place);
    const wars = identity && sideId ? this.wars() : [];
    const regionOf = this.opts.regionOf ?? (() => null);
    return {
      sideId,
      patronId: identity?.factionId ?? null,
      independent: identity ? isIndependent(level) : false,
      breakAwayLevel: breakAwayLevel(),
      bonus: territoryBonusOf(view.playerControlled),
      airports: withContested(view.airports, wars),
      wars: sideId ? turfWarViewsOf(wars, this.current(), nowMs, { sideId, decay }, place, DEFAULT_RIVAL_CONFIG) : [],
      // The Map's TERRITORY faction list (§12): who controls how many airports, per region (the engine's control rule).
      regions: territoryRegionCounts(view.airports, regionOf, sideId),
    };
  }

  /** The turf war at this airport now (the Map's airport panel), or null when it isn't contested. */
  turfWarAt(code: string): TurfWarView | null {
    const identity = this.opts.getIdentity();
    if (!identity) return null;
    const sideId = influenceSideOf(this.opts.getLevel(), identity.factionId);
    const key = code.trim().toUpperCase();
    const wars = this.wars().filter((w) => w.code.trim().toUpperCase() === key);
    if (wars.length === 0) return null;
    const views = turfWarViewsOf(wars, this.current(), this.now(), { sideId, decay: this.decayContext(identity) }, this.opts.place ?? (() => null), DEFAULT_RIVAL_CONFIG);
    return views[0] ?? null;
  }

  private push(): void {
    const state = this.getState();
    this.pushedIndependent = state.patronId === null ? null : state.independent;
    this.opts.onUpdate(state);
  }
}
