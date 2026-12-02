/**
 * The rival AI in the main process (M5 item 3a; deep dive §7 "Rivals" and
 * "Attitude", §15 "a 1-minute real-time tick ... on launch, catch up on
 * elapsed time"). Holds the career's rival world (player.db `rival_state`,
 * `rival_clock`, migration 25; `turf_war`, migration 27) and runs the pure
 * engine (rivals/tick.ts, rivals/wars.ts):
 * - `start()` catches up on the ticks missed while the app was closed (capped
 *   at balance.rivals.catchUpCapHours; wars due in the skipped span still
 *   resolve at their deadline), then ticks every tickMs;
 * - each tick's world, moved influence, ended wars and crew loyalty are saved
 *   in one transaction, then handed to the TerritoryService (`mergeSaved`,
 *   `warsChanged`), which pushes `territory:updated`;
 * - turf wars (M5 item 3b): when a tick won wars, the save goes through the
 *   RunService's commit (`rewards.payTurfWarWins`) with the cash and XP, so
 *   the win and its reward are written together. Started, won and lost wars
 *   are paged (`onWarEvents`); crew loyalty lost wars took goes back to the
 *   CrewService (`onCrewLoyalty`). The crew (muscle repels attacks, members
 *   lose loyalty) and the airport positions (the 200 nm spacing, the nearest
 *   targets) come from `getCrew` and `positionOf`;
 * - a completed run moves the rivals' attitude (`noteRun`, from the
 *   TerritoryService's run hook, with the influence as it was before the run);
 * - `rivals:get` / `rivals:updated` carry the Rivals tab's RivalsState.
 *
 * Expansion candidates come from airports.db near each rival's homes
 * (`candidatesFor`, cached per rival).
 *
 * Hits (M5 item 4; engine rivals/hits.ts): the career's delivered hits
 * (player.db `rival_hit`, migration 30) are loaded with its world. The board
 * reads the open contracts (`hitTargets`); a completed hit's run asks for its
 * rival save (`hitSave`: the record and the rival's influence loss, from the
 * influence after the run's own changes), which the RunService writes in the
 * run's commit, then hands back (`hitApplied`) so the records, the territory
 * and the Hits section move on. RivalsState.hits is the Hits section.
 */
import { balance } from '@smuggler/content';
import {
  emptyRivalWorld,
  hitAlreadyDone,
  hitInfluenceChanges,
  hitRecordOf,
  hitsViewOf,
  hitTargetsOf,
  mergeInfluence,
  type BoardHitTarget,
  influenceSideOf,
  rivalAttitudeAfterRun,
  rivalCatchUp,
  rivalsFacing,
  rivalsStateOf,
  turfWarRefOf,
  type DecayContext,
  type RivalCandidates,
  type RivalTickContext,
  type WarCrewMember,
} from '@smuggler/engine';
import type { CareerIdentity, CrewLoyaltyChange, InfluenceChange, InfluenceEntry, JobHit, LatLon, RivalHitRecord, RivalsState, RivalWorld, TurfWar, TurfWarEvent, TurfWarReward } from '@smuggler/shared';
import type { RivalSave, RivalStore } from '../db/rival-store';

/** The parts of the TerritoryService the rivals use. */
export interface RivalTerritoryHost {
  entriesNow(): InfluenceEntry[];
  decayContextNow(): DecayContext;
  mergeSaved(change: InfluenceChange): void;
  /** A war started or ended: the territory view (contested airports, the Contested section) changed. */
  warsChanged(): void;
}

/** Who pays a won war's reward (the RunService: cash and XP live in its career state). */
export interface RivalRewardHost {
  /** Pays the rewards and writes `save` in the same commit; false when it failed (nothing written). */
  payTurfWarWins(rewards: readonly TurfWarReward[], save: RivalSave): boolean;
}

export interface RivalServiceOptions {
  store: RivalStore;
  territory: RivalTerritoryHost;
  getIdentity: () => CareerIdentity | null;
  getLevel: () => number;
  /** Candidate airport codes near these home airports (airports.db), nearest first; [] without airports.db. */
  candidatesFor: (homeCodes: readonly string[]) => string[];
  onUpdate: (state: RivalsState) => void;
  /** The crew roster now (M6); none when absent. */
  getCrew?: () => readonly WarCrewMember[];
  /** airports.db position of a code; null when unknown or airports.db is unavailable. */
  positionOf?: (code: string) => LatLon | null;
  /** Pays won wars with the save (M5 3b). Without it a won war's save is written alone and its reward is only logged. */
  rewards?: RivalRewardHost;
  /** Turf war events, after their save succeeded (the pager). */
  onWarEvents?: (events: readonly TurfWarEvent[]) => void;
  /** Crew loyalty lost wars took, after their save succeeded (the CrewService). */
  onCrewLoyalty?: (changes: readonly CrewLoyaltyChange[]) => void;
  now?: () => number;
  /** Timer functions (tests pass fakes). */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  log?: (message: string) => void;
}

export class RivalService {
  private readonly opts: RivalServiceOptions;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private world: RivalWorld | null = null;
  /** The current career's delivered hits (M5 item 4), loaded with its world. */
  private hitRecords: RivalHitRecord[] = [];
  private readonly candidates = new Map<string, string[]>();
  private timer: unknown = null;
  private lastPushed: string | null = null;

  constructor(opts: RivalServiceOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
  }

  /** Catch up now, then tick every balance.rivals.tickMs. */
  start(): void {
    this.tick();
    if (this.timer !== null) return;
    const every = this.opts.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
    this.timer = every(() => this.tick(), balance.rivals.tickMs);
  }

  stop(): void {
    if (this.timer === null) return;
    const clear = this.opts.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>));
    clear(this.timer);
    this.timer = null;
  }

  /** The current career's world, loaded once per career id; null without a career. */
  private current(identity: CareerIdentity | null): RivalWorld | null {
    if (!identity) return null;
    if (this.world?.careerId !== identity.careerId) {
      let loaded: RivalWorld | null = null;
      try {
        loaded = this.opts.store.load(identity.careerId, this.now());
      } catch (err) {
        this.log(`[rivals] could not load the rival state: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.world = loaded ?? emptyRivalWorld(identity.careerId);
      try {
        this.hitRecords = this.opts.store.loadHits(identity.careerId);
      } catch (err) {
        this.hitRecords = [];
        this.log(`[rivals] could not load the hits: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return this.world;
  }

  private context(identity: CareerIdentity): RivalTickContext {
    const level = this.opts.getLevel();
    let crew: readonly WarCrewMember[] = [];
    try {
      crew = this.opts.getCrew?.() ?? [];
    } catch (err) {
      this.log(`[rivals] could not read the crew: ${err instanceof Error ? err.message : String(err)}`);
    }
    return {
      factionId: identity.factionId,
      level,
      sideId: influenceSideOf(level, identity.factionId),
      decay: this.opts.territory.decayContextNow(),
      crew,
      positionOf: (code) => {
        try {
          return this.opts.positionOf?.(code) ?? null;
        } catch {
          return null;
        }
      },
    };
  }

  private candidatesOf(ctx: RivalTickContext): RivalCandidates {
    const out: Record<string, readonly string[]> = {};
    for (const rival of rivalsFacing(ctx.factionId, ctx.level)) {
      let codes = this.candidates.get(rival.id);
      if (!codes) {
        try {
          codes = this.opts.candidatesFor(rival.homeCodes);
        } catch (err) {
          this.log(`[rivals] no candidates for ${rival.id}: ${err instanceof Error ? err.message : String(err)}`);
          codes = [];
        }
        this.candidates.set(rival.id, codes);
      }
      out[rival.id] = codes;
    }
    return out;
  }

  /** Runs the ticks due now (all missed ones on the first call after a launch, capped); saves and pushes. */
  tick(): void {
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    if (!identity || !world) return;
    const ctx = this.context(identity);
    const nowMs = this.now();
    const result = rivalCatchUp(world, this.opts.territory.entriesNow(), this.candidatesOf(ctx), nowMs, ctx);
    if (result.ticks === 0) return;
    if (result.skippedTicks > 0) this.log(`[rivals] caught up ${result.ticks} ticks; skipped ${result.skippedTicks} older ones (cap)`);
    else if (result.ticks > 1) this.log(`[rivals] caught up ${result.ticks} ticks`);
    const save: RivalSave = { world: result.world, influence: result.changes, resolved: result.resolved, crewLoyalty: result.crewLoyalty };
    try {
      if (result.rewards.length > 0 && this.opts.rewards) {
        // Not saved: keep the world as it was, so the next tick runs these minutes again (same seeds, same result).
        if (!this.opts.rewards.payTurfWarWins(result.rewards, save)) {
          this.log('[rivals] could not save the rival tick with its turf war reward');
          return;
        }
      } else {
        if (result.rewards.length > 0) this.log(`[rivals] no reward host: ${result.rewards.length} turf war reward(s) not paid`);
        this.opts.store.save(save.world, save.influence, nowMs, { resolved: save.resolved ?? [], crewLoyalty: save.crewLoyalty ?? [] });
      }
    } catch (err) {
      this.log(`[rivals] could not save the rival tick: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.world = result.world;
    if (result.changes.length > 0) {
      this.log(`[rivals] influence: ${result.changes.map((e) => `${e.code} ${e.factionId} ${e.value.toFixed(1)}`).join(', ')}`);
      this.opts.territory.mergeSaved({ careerId: identity.careerId, entries: result.changes });
    }
    if (result.events.length > 0) this.afterWarEvents(result.events, result.crewLoyalty);
    this.pushIfChanged();
  }

  /** Logs the war events and hands them (and the crew loyalty) on; a failing listener is logged. */
  private afterWarEvents(events: readonly TurfWarEvent[], loyalty: readonly CrewLoyaltyChange[]): void {
    for (const e of events) {
      if (e.kind === 'repelled') this.log(`[rivals] ${e.rivalId} attacked ${e.code}; the crew's muscle beat it off`);
      else this.log(`[rivals] turf war ${e.kind}: ${turfWarRefOf(e.war)}${e.kind === 'lost' && e.crewHit.length > 0 ? ` (crew loyalty hit: ${e.crewHit.join(', ')})` : ''}`);
    }
    const call = (what: string, fn: () => void): void => {
      try {
        fn();
      } catch (err) {
        this.log(`[rivals] ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    call('the territory push', () => this.opts.territory.warsChanged());
    if (loyalty.length > 0) call('the crew loyalty update', () => this.opts.onCrewLoyalty?.(loyalty));
    call('the war pages', () => this.opts.onWarEvents?.(events));
  }

  /** The turf wars in progress for the current career (none without one). */
  activeWars(): TurfWar[] {
    return [...(this.current(this.opts.getIdentity())?.wars ?? [])];
  }

  /** A completed run was saved (`entriesBefore`: the influence before it moved it): the rivals' attitude moves. */
  noteRun(run: { originCode: string; destinationCode: string; atMs: number }, entriesBefore: readonly InfluenceEntry[]): void {
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    if (!identity || !world) return;
    const ctx = this.context(identity);
    const next = rivalAttitudeAfterRun(world, entriesBefore, { originCode: run.originCode, destinationCode: run.destinationCode, nowMs: run.atMs }, ctx);
    try {
      this.opts.store.save(next, [], this.now());
    } catch (err) {
      this.log(`[rivals] could not save the attitude: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.world = next;
    this.pushIfChanged();
  }

  /** The level or the career may have changed (who the career faces): push when the view changed. */
  refresh(): void {
    this.pushIfChanged();
  }

  getState(): RivalsState {
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    const ctx = identity ? this.context(identity) : null;
    const state = rivalsStateOf(world, this.opts.territory.entriesNow(), this.now(), ctx);
    if (!identity || !ctx) return state;
    return { ...state, hits: hitsViewOf({ careerId: identity.careerId, level: ctx.level, rivals: state.rivals, records: this.hitRecords }) };
  }

  /** The open contracts the board offers (M5 item 4); none without a career or below the unlock. */
  hitTargets(): BoardHitTarget[] {
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    if (!identity) return [];
    const ctx = this.context(identity);
    const state = rivalsStateOf(world, this.opts.territory.entriesNow(), this.now(), ctx);
    return hitTargetsOf({ careerId: identity.careerId, level: ctx.level, rivals: state.rivals, records: this.hitRecords });
  }

  /**
   * The rival save a completed hit writes with its run's commit: its record
   * and the rival's influence loss, measured at `atMs` from the influence
   * after the run's own changes (`runChanges`). Null without a career;
   * `{ noEffect: true }` when that rank is already done (a stale contract:
   * no effect, nothing written, the debrief says so).
   */
  hitSave(run: { hit: JobHit; jobId: string; destinationCode: string; atMs: number; runChanges: readonly InfluenceEntry[] }): RivalSave | { noEffect: true } | null {
    const identity = this.opts.getIdentity();
    const world = this.current(identity);
    if (!identity || !world) return null;
    if (hitAlreadyDone(this.hitRecords, run.hit)) {
      this.log(`[rivals] ${run.hit.rivalId}'s ${run.hit.rank} was already hit: no effect`);
      return { noEffect: true };
    }
    const entries = mergeInfluence(this.opts.territory.entriesNow(), run.runChanges);
    const influence = hitInfluenceChanges(entries, run.hit, run.destinationCode, run.atMs, this.opts.territory.decayContextNow());
    return { world, influence, hits: [hitRecordOf(run.hit, run.jobId, run.atMs)] };
  }

  /** The run's commit saved a hit's save: keep its records, hand its influence to the territory, push. */
  hitApplied(save: RivalSave): void {
    const identity = this.opts.getIdentity();
    if (!identity || save.world.careerId !== identity.careerId) return;
    this.current(identity);
    for (const h of save.hits ?? []) {
      if (!hitAlreadyDone(this.hitRecords, h)) this.hitRecords = [...this.hitRecords, { ...h }];
      this.log(`[rivals] hit: ${h.rivalId}'s ${h.rank} ${h.targetName} taken out`);
    }
    if (save.influence.length > 0) {
      this.log(`[rivals] hit influence: ${save.influence.map((e) => `${e.code} ${e.factionId} ${e.value.toFixed(1)}`).join(', ')}`);
      try {
        this.opts.territory.mergeSaved({ careerId: identity.careerId, entries: [...save.influence] });
      } catch (err) {
        this.log(`[rivals] the territory update failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.pushIfChanged();
  }

  private pushIfChanged(): void {
    const state = this.getState();
    const key = JSON.stringify(state);
    if (key === this.lastPushed) return;
    this.lastPushed = key;
    this.opts.onUpdate(state);
  }
}
