/**
 * The Crew tab (M6 items 1–2; deep dive §8). The engine (crew/crew.ts,
 * crew/bonuses.ts) holds every rule; this service keeps the career's roster
 * and draw counters (player.db crew_member / crew_draw, migration 23), builds
 * the tab's view, and answers the RunService's questions about the crew.
 *
 * - The roster is loaded for the current career on first use and kept in
 *   memory; a new career (onboarding) starts empty.
 * - hire(candidateId): the id must be in the rank's CURRENT draw (main never
 *   trusts the renderer: the draw is rebuilt from the career, the rank's
 *   counter and the level). The RunService pays it (one commit: the
 *   crewRecruit ledger row, the member row, the next draw counter). The
 *   recruit starts at the base: the faction's home airport [C "recruits start
 *   at your base"].
 * - fire(memberId): free, no refund [D]; the row keeps fired_at. A member
 *   flying a crew run (M6 item 3) can't be let go (`memberOnRun`).
 * - applyRunChanges: a crew run's end (saved by RunService.commitCrewRuns)
 *   changed members (loyalty, skill, station) or a betrayer left.
 * - reroll(rank): FIND NEW CANDIDATES, free [D]: the rank's counter + 1.
 *   Only for a rank that can take a hire now.
 * - effectsFor(job) / rentDiscount(): the roster's effects for the run
 *   (station continents come from airports.db; unknown → no continent bonus).
 * - refresh(): pushes the view when it changed (cash, level or the roster);
 *   the host calls it on every run push.
 *
 * Nothing here touches the sim.
 */
import { factionById } from '@smuggler/content';
import {
  crewRentDiscount,
  crewRunEffects,
  crewSellPriceBonus,
  crewStateOf,
  drawCandidates,
  fireCrew,
  parseCrewMember,
  rankClosed,
  type CrewRunEffects,
} from '@smuggler/engine';
import { CREW_RANK_VALUES, type BoardJob, type CareerIdentity, type CrewFailure, type CrewLoyaltyChange, type CrewMember, type CrewRank, type CrewResult, type CrewState } from '@smuggler/shared';
import type { CrewStore } from '../db/crew-store';
import type { CrewHireOutcome, CrewHireRequest } from '../run/run-service';

export interface CrewServiceOptions {
  store: CrewStore;
  getIdentity: () => CareerIdentity | null;
  /** Level and cash now, and the hire payment (RunService). */
  run: { getLevel(): number; getCareer(): { cashUsd: number }; hireCrew(req: CrewHireRequest): CrewHireOutcome };
  /** airports.db continent of an airport code; null when unknown or airports.db is unavailable. */
  continentOfCode: (code: string) => string | null;
  /** airports.db continent of an airport ident (board jobs carry both); null when unknown. */
  continentOfIdent: (ident: string) => string | null;
  onUpdate: (state: CrewState) => void;
  /** Members flying a crew run now (M6 item 3; CrewRunService); none when absent. */
  getBusyMemberIds?: () => readonly string[];
  now?: () => number;
  log?: (message: string) => void;
}

const CANDIDATE_ID = /^([123])\.(\d+)\.(\d+)$/;

export class CrewService {
  private readonly store: CrewStore;
  private readonly getIdentity: () => CareerIdentity | null;
  private readonly run: CrewServiceOptions['run'];
  private readonly continentOfCode: (code: string) => string | null;
  private readonly continentOfIdent: (ident: string) => string | null;
  private readonly onUpdate: (state: CrewState) => void;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly opts: CrewServiceOptions;
  /** The career the roster below belongs to; null before the first load. */
  private loadedFor: string | null = null;
  private roster: CrewMember[] = [];
  private counters: Partial<Record<CrewRank, number>> = {};
  private pushedJson = '';

  constructor(opts: CrewServiceOptions) {
    this.opts = opts;
    this.store = opts.store;
    this.getIdentity = opts.getIdentity;
    this.run = opts.run;
    this.continentOfCode = opts.continentOfCode;
    this.continentOfIdent = opts.continentOfIdent;
    this.onUpdate = opts.onUpdate;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
  }

  /** The roster of the current career (loads it on first use; empty without a career). */
  getRoster(): readonly CrewMember[] {
    this.ensureLoaded();
    return this.roster;
  }

  getState(): CrewState {
    this.ensureLoaded();
    const identity = this.getIdentity();
    const baseCode = this.baseCode();
    return crewStateOf({
      level: this.run.getLevel(),
      cashUsd: this.run.getCareer().cashUsd,
      baseCode,
      baseContinent: baseCode ? this.continentOfCode(baseCode) : null,
      roster: this.roster,
      careerId: identity?.careerId ?? null,
      counters: this.counters,
    });
  }

  /** Hire a candidate of the current draw (see the class notes). */
  hire(candidateId: string): CrewResult {
    this.ensureLoaded();
    const identity = this.getIdentity();
    const baseCode = this.baseCode();
    if (!identity || !baseCode) return this.refuse('noCareer');
    const m = CANDIDATE_ID.exec(candidateId);
    const rank = m ? (Number(m[1]) as CrewRank) : null;
    const counter = this.counters[rank ?? 1] ?? 0;
    const candidate =
      rank !== null && Number(m?.[2]) === counter
        ? drawCandidates(identity.careerId, rank, counter, this.run.getLevel()).find((c) => c.id === candidateId)
        : undefined;
    if (!candidate || rank === null) return this.refuse('candidateNotFound');
    const outcome = this.run.hireCrew({
      careerId: identity.careerId,
      roster: this.roster,
      candidate,
      stationCode: baseCode,
      stationContinent: this.continentOfCode(baseCode),
      nextDrawCounter: counter + 1,
    });
    if (!outcome.ok) return this.refuse(outcome.reason);
    this.roster = [...this.roster, outcome.member];
    this.counters = { ...this.counters, [rank]: counter + 1 };
    return { ok: true, state: this.push() };
  }

  /** Let a member go (free, no refund). */
  fire(memberId: string): CrewResult {
    this.ensureLoaded();
    const identity = this.getIdentity();
    if (!identity) return this.refuse('noCareer');
    if ((this.opts.getBusyMemberIds?.() ?? []).includes(memberId)) return this.refuse('memberOnRun');
    const outcome = fireCrew(this.roster, memberId);
    if (!outcome.ok) return this.refuse(outcome.reason);
    try {
      if (!this.store.fire(identity.careerId, memberId, this.now())) return this.refuse('notFound');
    } catch (err) {
      this.log(`[crew] could not let ${memberId} go: ${err instanceof Error ? err.message : String(err)}`);
      return this.refuse('error');
    }
    this.roster = outcome.roster;
    this.log(`[crew] let ${outcome.member.name} go (${outcome.member.role}, rank ${outcome.member.rank})`);
    return { ok: true, state: this.push() };
  }

  /** FIND NEW CANDIDATES for a rank that can take a hire now. */
  reroll(rank: CrewRank): CrewResult {
    this.ensureLoaded();
    const identity = this.getIdentity();
    if (!identity) return this.refuse('noCareer');
    const level = this.run.getLevel();
    const closed = rankClosed(rank, this.roster, level);
    if (closed !== null) return this.refuse(closed === 'locked' ? 'rankLocked' : closed === 'full' ? 'rankFull' : 'lowerRankNotFull');
    const next = (this.counters[rank] ?? 0) + 1;
    try {
      this.store.saveDraw(identity.careerId, rank, next, this.now());
    } catch (err) {
      this.log(`[crew] could not save the new draw: ${err instanceof Error ? err.message : String(err)}`);
      return this.refuse('error');
    }
    this.counters = { ...this.counters, [rank]: next };
    return { ok: true, state: this.push() };
  }

  /** The roster's effects on a flight of this job (RunCrewHost); null without a crew. */
  effectsFor(job: BoardJob): CrewRunEffects | null {
    const roster = this.getRoster();
    if (roster.length === 0) return null;
    return crewRunEffects(roster, {
      originCode: job.origin.code,
      destinationCode: job.destination.code,
      originContinent: this.continentOfIdent(job.origin.ident),
      destinationContinent: this.continentOfIdent(job.destination.ident),
    });
  }

  /** The roster's rental fee discount now (RunCrewHost). */
  rentDiscount(): number {
    return crewRentDiscount(this.getRoster());
  }

  /** The roster's sell price bonus now (haggler; the M4 trade perk seam adds it to the hold's sell bonus). */
  sellPriceBonus(): number {
    return crewSellPriceBonus(this.getRoster());
  }

  /** A crew run's end changed these members (already saved): keep them, drop the ones who left, and push. */
  applyRunChanges(members: readonly CrewMember[], leftIds: readonly string[]): void {
    this.ensureLoaded();
    const byId = new Map(members.map((m) => [m.id, m] as const));
    const left = new Set(leftIds);
    this.roster = this.roster.filter((m) => !left.has(m.id)).map((m) => byId.get(m.id) ?? m);
    this.push();
  }

  /**
   * Loyalty a lost turf war took (M5 item 3b): the rival save already wrote
   * it to player.db; this keeps the roster in step and pushes. Unknown ids
   * are ignored.
   */
  noteLoyalty(changes: readonly CrewLoyaltyChange[]): void {
    if (changes.length === 0) return;
    this.ensureLoaded();
    const by = new Map(changes.map((c) => [c.memberId, c.loyalty] as const));
    this.roster = this.roster.map((m) => {
      const loyalty = by.get(m.id);
      return loyalty === undefined ? m : { ...m, loyalty };
    });
    this.push();
  }

  /** Pushes the view when it changed (cash, level, career or roster). */
  refresh(): void {
    this.push();
  }

  private baseCode(): string | null {
    const identity = this.getIdentity();
    return identity ? (factionById(identity.factionId)?.homeCode ?? null) : null;
  }

  private refuse(reason: CrewFailure): CrewResult {
    return { ok: false, reason, state: this.push() };
  }

  /** Loads the roster and draw counters of the current career when it changed (a malformed row is left out and logged). */
  private ensureLoaded(): void {
    const careerId = this.getIdentity()?.careerId ?? null;
    if (careerId === this.loadedFor) return;
    this.loadedFor = careerId;
    this.roster = [];
    this.counters = {};
    if (careerId === null) return;
    try {
      for (const raw of this.store.loadRoster(careerId)) {
        const member = parseCrewMember(raw);
        if (member) this.roster.push(member);
        else this.log(`[crew] a stored crew member is malformed and was left out: ${JSON.stringify(raw)}`);
      }
      const draws = this.store.loadDraws(careerId);
      for (const rank of CREW_RANK_VALUES) if (draws[rank] !== undefined) this.counters[rank] = draws[rank];
      if (this.roster.length > 0) this.log(`[crew] ${this.roster.length} crew member(s) on the roster`);
    } catch (err) {
      this.log(`[crew] could not load the crew: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private push(): CrewState {
    const state = this.getState();
    const json = JSON.stringify(state);
    if (json !== this.pushedJson) {
      this.pushedJson = json;
      this.onUpdate(state);
    }
    return state;
  }
}
