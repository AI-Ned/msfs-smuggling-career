/**
 * The desktop side of multiplayer crews (BUILD_PLAN §6 M9 3b; deep dive §14).
 * Opt-in on top of the online services: while online is off (or the career is
 * a sandbox career, which is offline: OnlineService's gate) nothing is sent and
 * every call answers 'off' / 'sandbox'. The Tablet's Crews app only calls in
 * after its beta gate was ticked. A sandbox option can't be turned on while a
 * load is active (SandboxService), so a sandbox career never needs a request
 * to hand a load back.
 *
 * - Every keyed request goes through OnlineService.mpClient(), the tracked
 *   write path with the MP key of the server (M9 3c: kept across careers, so a
 *   career reset never wipes MP): "Remove me" waits for them, and none goes out
 *   with a key being forgotten. Ranks and territory are keyless reads.
 * - Every reply is rebuilt field by field (mp-sanitise.ts); the key never
 *   crosses to the renderer.
 * - The crew base is any airport with a paved runway of at least
 *   MP_CREWS.baseRule.minRunwayFt (M9 3c): the renderer sends a code, main
 *   looks it up in airports.db (mp-airports.ts) and sends its name and position.
 * - The crew chooses each haul's drop (M9 3c) from this app's airports.db: the
 *   airports in the lane band whose runways suit the lane's drop class,
 *   nearest first (engine mpDropOptions), with the haul seed's pick
 *   (mpDropPick) as the suggestion. The first member to choose sets it; the
 *   boss may change it before anyone takes a load. The server checks the band.
 * - REPORT (M9 3c): a crew or another player, with the same gates as the MP writes.
 * - The flight tracker feeds the player's load: a landing within
 *   MP_CREWS.pickupRadiusNm of the crew base picks it up; a landing within
 *   deliveryRadiusNm of the drop delivers it with the sim airborne time since
 *   the pickup (pauses excluded; every flight since counts, so a fuel stop is
 *   fine); a crash returns it ('crashed'). A flight the tracker didn't track
 *   (slew, teleport) neither picks up nor delivers [D].
 * - MP runs never touch the career: no cash, XP, logbook, territory or wear
 *   (index.ts skips the career's landing hooks while a load is active), and a
 *   load can't be taken during a career run, nor a career run accepted while a
 *   load is active (RunService isMpLoadActive) [D].
 *
 * The active load (with its air time so far) is kept in the settings table
 * for the server it belongs to (not the career: MP outlives a career reset), written on every change and every
 * landing, and read back at launch with no request: after a restart the load
 * still blocks career runs and its air time still counts. Before a delivery,
 * the server's air-time minimum (MP_CREWS.plausibility) is checked here
 * first: a delivery that would only earn an anti-cheat strike isn't sent.
 * Crews opens after the first flight (deep dive §14 [C]): while the tutorial
 * is pending or under way nothing is sent ('tutorial').
 */
import { CREWS_APP_TEXT, MP_CREWS, mpHomeBaseByCode, REPORT_TEXT } from '@smuggler/content';
import { mpDropOptions, mpDropPick, type DestinationCandidate, type MpDropBase } from '@smuggler/engine';
import {
  haversineNm,
  isMpLaneId,
  type MpActionResult,
  type MpActiveLoadView,
  type MpBaseSearchState,
  type MpBaseView,
  type MpCrewCreateRequest,
  type MpDropOption,
  type MpDropOptionsState,
  type MpSetDropRequest,
  type MpCrewRankBoard,
  type MpCrewRanksState,
  type MpCrewView,
  type MpInviteResult,
  type MpLaneId,
  type MpHaulView,
  type MpLaneView,
  type MpNotice,
  type MpState,
  type MpTakeLoadRequest,
  type MpTerritoryState,
  type OnlineClient,
  type OnlineResult,
  type ReportInput,
  type ReportResult,
} from '@smuggler/shared';
import type { FlightEvent } from '@smuggler/sim/tracker';
import type { OnlineService } from '../online/online-service';
import type { KeyValueSettings } from '../preferences/preferences';
import type { MpAirports } from './mp-airports';
import {
  sanitiseInviteCode,
  sanitiseMessage,
  sanitiseMpBoard,
  sanitiseMpCrew,
  sanitiseMpCrewRanks,
  sanitiseMpDelivery,
  sanitiseMpHaul,
  sanitiseMpProfile,
  sanitiseMpTerritory,
} from './mp-sanitise';

export interface MpServiceOptions {
  online: Pick<OnlineService, 'isActive' | 'isSandboxOffline' | 'mpClient' | 'publicClient' | 'displayName' | 'getSettings' | 'ownPlayerIds'>;
  /** Where the active load is kept between launches (the settings table; no migration). */
  store: KeyValueSettings;
  /** airports.db (mp-airports.ts); null when it isn't available: only the suggested bases, and no drop can be chosen. */
  airports: MpAirports | null;
  now: () => number;
  /** A career run is active (or the tutorial is open): no MP load is taken, and the tracker leaves the load alone [D]. */
  hasCareerRun: () => boolean;
  /** The first flight (tutorial) is pending or under way: Crews waits for it (deep dive §14 [C]). Default: never. */
  isTutorialOpen?: () => boolean;
  /** Pushes the state after the tracker changed the load, or the local state was cleared. */
  onUpdate: (state: MpState) => void;
  log: (message: string) => void;
}

type OkState = Extract<MpState, { status: 'ok' }>;
type Rec = Record<string, unknown>;

const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const T = CREWS_APP_TEXT.refusals;

/** The settings key of the active load. */
export const MP_ACTIVE_LOAD_KEY = 'mp.activeLoad';

/** What is kept of the active load: the server it belongs to, and the load with its air time so far. */
export interface StoredMpLoad {
  serverUrl: string;
  load: MpActiveLoadView;
}

const whole = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The stored load, checked field by field (a damaged value is ignored). A value
 * from before M9 3c may carry a careerId (ignored) and no base position (the
 * content suggestion of its base code, else it is ignored).
 */
export function parseStoredMpLoad(raw: unknown): StoredMpLoad | null {
  const r = rec(raw);
  const l = rec(r['load']);
  const d = rec(l['drop']);
  const { serverUrl } = r;
  if (typeof serverUrl !== 'string') return null;
  const { loadId, haulId, lane, crates, crateKg, aircraftId, state, baseCode, airTimeSec } = l;
  if (!whole(loadId, 1) || !whole(haulId, 1) || !isMpLaneId(lane) || !whole(crates, 1) || !finite(crateKg) || typeof aircraftId !== 'string') return null;
  if ((state !== 'claimed' && state !== 'loaded') || typeof baseCode !== 'string' || !finite(airTimeSec) || airTimeSec < 0) return null;
  const code = d['code'];
  const latDeg = d['latDeg'];
  const lonDeg = d['lonDeg'];
  const distanceNm = d['distanceNm'];
  if (typeof code !== 'string' || !finite(latDeg) || !finite(lonDeg) || !finite(distanceNm)) return null;
  const stored = { latDeg: l['baseLatDeg'], lonDeg: l['baseLonDeg'] };
  const base = finite(stored.latDeg) && finite(stored.lonDeg) ? { latDeg: stored.latDeg, lonDeg: stored.lonDeg } : (mpHomeBaseByCode(baseCode) ?? null);
  if (base === null) return null;
  return {
    serverUrl,
    load: { loadId, haulId, lane, crates, crateKg, aircraftId, state, baseCode, baseLatDeg: base.latDeg, baseLonDeg: base.lonDeg, airTimeSec, drop: { code, latDeg, lonDeg, distanceNm } },
  };
}

/**
 * The server doesn't know this load for this player (404 no such load, 403 not
 * theirs): e.g. a load kept from before M9 3c, taken with the old career key
 * and now asked about with the MP key. Nothing can be done with it.
 *
 * Only when the Worker itself said so (its error codes, apps/server
 * board.ts ownLoad/returnLoad and crews.ts requireCrew): the shared client
 * keeps the HTTP status of a reply that isn't the Worker's JSON (a WAF or
 * proxy block page, a captive portal) as 'network' / 'serverError', and such
 * a reply must not clear a valid load and its air time.
 */
function loadGone(r: OnlineResult<unknown>): boolean {
  return !r.ok && ((r.status === 404 && r.error === 'notFound') || (r.status === 403 && r.error === 'forbidden'));
}

/** Nobody has taken a load from this haul (the boss may still change its drop; the server checks it again). */
function unstarted(h: MpHaulView): boolean {
  return h.loads.length === 0 && h.inFlightCrates === 0 && h.deliveredCrates === 0 && h.availableCrates === h.totalCrates;
}

/** The least sim air time the server accepts for a delivery over `distanceNm` (apps/server rules.ts deliveryImplausibility). */
export function mpMinAirTimeSec(distanceNm: number): number {
  const P = MP_CREWS.plausibility;
  return (distanceNm / (P.maxAvgSpeedKt / P.maxSimRate)) * 3600;
}

export class MpService {
  private last: OkState | null = null;
  private active: MpActiveLoadView | null = null;
  private notice: MpNotice | null = null;
  /** Bumped when the local state is cleared: a reply that arrives after that is ignored. */
  private epoch = 0;
  /** Tracker events are handled one at a time, in order. */
  private queue: Promise<void> = Promise.resolve();
  private readonly candidateCache = new Map<string, readonly DestinationCandidate[]>();
  /** Bumped whenever the tracker or an action changes the load: a board read that started before is not used for it. */
  private loadVersion = 0;

  constructor(private readonly opts: MpServiceOptions) {
    // The load kept from the last session, for this server (no request is made here).
    const stored = parseStoredMpLoad(opts.store.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY));
    const settings = opts.online.getSettings();
    if (stored && settings.enabled && stored.serverUrl === settings.serverUrl) this.active = stored.load;
    else if (stored) this.persist(null);
  }

  /** Sets the active load and keeps it (or its absence) in the settings table. */
  private setActive(next: MpActiveLoadView | null): void {
    this.active = next;
    this.persist(next);
  }

  private persist(load: MpActiveLoadView | null): void {
    const value: StoredMpLoad | null = load ? { serverUrl: this.opts.online.getSettings().serverUrl, load } : null;
    this.opts.store.write([[MP_ACTIVE_LOAD_KEY, value]], this.opts.now());
  }

  /** An MP load is claimed or loaded (the career's landing hooks and run accepts stand aside). */
  hasActiveLoad(): boolean {
    return this.active !== null;
  }

  /** Why nothing may be sent now, or null when MP may talk to the server. */
  private gate(): 'off' | 'sandbox' | 'tutorial' | null {
    // First: a sandbox career is offline whatever the online settings say (and isActive() is false for it).
    if (this.opts.online.isSandboxOffline()) return 'sandbox';
    if (!this.opts.online.isActive()) return 'off';
    if (this.opts.isTutorialOpen?.() === true) return 'tutorial';
    return null;
  }

  private refusal(gate: 'off' | 'sandbox' | 'tutorial'): string {
    return gate === 'sandbox' ? T.sandbox : gate === 'tutorial' ? T.tutorial : T.off;
  }

  /** Online left (off, another server, "Remove me"): the load, the notice and the cached view go. */
  clearLocal(): void {
    this.dropLocal();
    this.opts.onUpdate({ status: 'off' });
  }

  /** The Crews app's view: profile (made on first use), crew and board. */
  async getState(): Promise<MpState> {
    const gate = this.gate();
    if (gate !== null) {
      // Online off: nothing of the old server is kept. A tutorial career keeps its load; so does a sandbox career
      // (only one marked before a load blocked the sandbox options can have one), until online is left.
      if (gate === 'off' && (this.active !== null || this.last !== null)) this.dropLocal();
      return { status: gate };
    }
    const client = this.opts.online.mpClient();
    if (!client) return { status: 'off' };
    const epoch = this.epoch;
    const version = this.loadVersion;
    let p = await client.mpGet('profile');
    if (!p.ok && p.error === 'notFound') p = await client.mpPost('profile', { displayName: this.opts.online.displayName() });
    if (!p.ok) return this.failed(p);
    const prof = sanitiseMpProfile(p.value);
    if (prof === null) return this.malformed();
    let crew: MpCrewView | null = null;
    let lanes: MpLaneView[] | null = null;
    if (prof.profile.crewId !== null) {
      const c = await client.mpGet('crew');
      if (c.ok) {
        crew = sanitiseMpCrew(rec(c.value)['crew']);
        if (crew === null) return this.malformed();
      } else if (c.error !== 'notFound') return this.failed(c);
    }
    if (crew !== null) {
      const b = await client.mpGet('crew/board');
      if (!b.ok) return this.failed(b);
      lanes = sanitiseMpBoard(b.value);
      if (lanes === null) return this.malformed();
    }
    if (epoch !== this.epoch || this.gate() !== null) return { status: this.gate() ?? 'off' };
    // A pickup, delivery or return that landed while this read was under way is newer than the board it read.
    if (version === this.loadVersion) this.setActive(this.activeFrom(prof.profile.playerId, crew, lanes));
    const state: OkState = {
      status: 'ok',
      profile: prof.profile,
      hangar: prof.hangar,
      crew,
      lanes,
      activeLoad: this.active,
      notice: this.notice,
      fetchedAtMs: this.opts.now(),
    };
    this.last = state;
    return state;
  }

  private dropLocal(): void {
    this.epoch++;
    this.loadVersion++;
    this.setActive(null);
    this.notice = null;
    this.last = null;
  }

  /** The player's load in flight, from the board; its air time carried over while it is the same load. */
  private activeFrom(playerId: string, crew: MpCrewView | null, lanes: MpLaneView[] | null): MpActiveLoadView | null {
    if (crew === null || lanes === null) return null;
    for (const lane of lanes) {
      for (const haul of [lane.fresh, ...lane.finishing]) {
        const load = haul.loads.find((l) => l.playerId === playerId && (l.state === 'claimed' || l.state === 'loaded'));
        if (!load || haul.drop === null) continue;
        // The same load already picked up here: a board still saying 'claimed' is behind (keep what the tracker did).
        if (this.active?.loadId === load.id && this.active.state === 'loaded' && load.state === 'claimed') return this.active;
        const same = this.active?.loadId === load.id && this.active.state === load.state;
        return {
          loadId: load.id,
          haulId: haul.id,
          lane: haul.lane,
          crates: load.crates,
          crateKg: haul.crateKg,
          aircraftId: load.aircraftId,
          state: load.state as 'claimed' | 'loaded',
          baseCode: crew.homeBase.code,
          baseLatDeg: crew.homeBase.latDeg,
          baseLonDeg: crew.homeBase.lonDeg,
          drop: haul.drop,
          airTimeSec: same && this.active ? this.active.airTimeSec : 0,
        };
      }
    }
    return null;
  }

  /** Drop candidates around a base for a lane (airports.db, cached per base and lane); empty without airports.db. */
  private candidatesFor(base: MpDropBase, lane: MpLaneId): readonly DestinationCandidate[] {
    if (!this.opts.airports) return [];
    const key = JSON.stringify([base.code, base.latDeg, base.lonDeg, lane]);
    let candidates = this.candidateCache.get(key);
    if (!candidates) {
      candidates = this.opts.airports.candidates(base, lane);
      this.candidateCache.set(key, candidates);
    }
    return candidates;
  }

  /** The suggested drop of a haul: the haul seed's pick (engine mpDropPick); null without airports.db or when nothing qualifies. */
  pickDrop(base: MpDropBase, lane: MpLaneId, seed: number): { code: string; latDeg: number; lonDeg: number } | null {
    const pick = mpDropPick(seed, base, MP_CREWS.lanes[lane], this.candidatesFor(base, lane));
    return pick ? { code: pick.candidate.code, latDeg: pick.candidate.latDeg, lonDeg: pick.candidate.lonDeg } : null;
  }

  /** Every drop a haul may have (in the band, a runway for the lane's class), nearest first. */
  private allDropOptions(base: MpBaseView, lane: MpLaneId): MpDropOption[] {
    return mpDropOptions(base, MP_CREWS.lanes[lane], this.candidatesFor(base, lane)).map((o) => ({
      code: o.candidate.code,
      name: o.candidate.name,
      latDeg: o.candidate.latDeg,
      lonDeg: o.candidate.lonDeg,
      distanceNm: Math.round(o.distanceNm * 10) / 10,
      longestRunwayFt: o.longestRunwayFt,
      surface: o.surface,
      maxClass: o.maxClass,
    }));
  }

  /** The crew, the haul and whether this player may choose its drop now, from the last state read. */
  private haulInView(haulId: number): { crew: MpCrewView; haul: MpHaulView; canChoose: boolean } | null {
    const s = this.last;
    if (s === null || s.crew === null || s.lanes === null) return null;
    for (const lane of s.lanes) {
      for (const haul of [lane.fresh, ...lane.finishing]) {
        if (haul.id !== haulId) continue;
        const open = haul.status === 'fresh' || haul.status === 'finishing';
        const canChoose = open && (haul.drop === null || (s.crew.bossId === s.profile.playerId && unstarted(haul)));
        return { crew: s.crew, haul, canChoose };
      }
    }
    return null;
  }

  /**
   * The Crews app's drop picker (M9 3c): the haul's options from airports.db,
   * nearest first (at most MP_CREWS.dropOptionsMax; the suggestion always
   * listed), and the seeded suggestion. Nothing is sent.
   */
  async dropOptions(haulId: number): Promise<MpDropOptionsState> {
    const gate = this.gate();
    if (gate !== null) return { status: gate };
    if (this.last === null) {
      const s = await this.getState();
      if (s.status !== 'ok') return s;
    }
    const found = this.haulInView(haulId);
    if (found === null) return { status: 'error', message: T.badDrop };
    if (!this.opts.airports) return { status: 'error', message: T.noAirports };
    const { crew, haul, canChoose } = found;
    const all = this.allDropOptions(crew.homeBase, haul.lane);
    const suggested = this.pickDrop(crew.homeBase, haul.lane, haul.seed);
    let options = all.slice(0, MP_CREWS.dropOptionsMax);
    const pick = suggested === null ? undefined : all.find((o) => o.code === suggested.code);
    if (pick && !options.includes(pick)) options = [...options.slice(0, MP_CREWS.dropOptionsMax - 1), pick];
    return { status: 'ok', haulId, lane: haul.lane, options, suggestedCode: suggested?.code ?? null, currentCode: haul.drop?.code ?? null, canChoose };
  }

  /**
   * Choose a haul's drop (M9 3c): only one of the haul's options (checked here
   * against airports.db; the renderer sends a code only). The first member to
   * choose sets it; the boss may change it before anyone takes a load. When
   * someone else chose first, the answer says which drop it is.
   */
  setDrop(req: MpSetDropRequest): Promise<MpActionResult> {
    let choice: { code: string; latDeg: number; lonDeg: number; replace?: true } | null = null;
    return this.act(
      async (c) => {
        const sent = choice;
        if (sent === null) return { ok: false, error: 'badRequest', status: 0, message: T.badDrop };
        const r = await c.mpPost(`crew/hauls/${req.haulId}/drop`, sent);
        if (!r.ok) return r;
        const h = sanitiseMpHaul(rec(r.value)['haul']);
        if (h?.drop && h.drop.code !== sent.code) return { ok: false, error: 'conflict', status: 409, message: CREWS_APP_TEXT.board.dropTaken(h.drop.code) };
        return r;
      },
      undefined,
      () => {
        const found = this.haulInView(req.haulId);
        if (found === null) return T.badDrop;
        if (!this.opts.airports) return T.noAirports;
        if (!found.canChoose) return T.notChooser;
        const o = this.allDropOptions(found.crew.homeBase, found.haul.lane).find((x) => x.code === req.code);
        if (!o) return T.badDrop;
        choice = { code: o.code, latDeg: o.latDeg, lonDeg: o.lonDeg, ...(found.haul.drop !== null ? { replace: true as const } : {}) };
        return null;
      },
    );
  }

  /** Crew-base search in airports.db (M9 3c; paved runway ≥ MP_CREWS.baseRule.minRunwayFt). Nothing is sent. */
  searchBases(text: string): MpBaseSearchState {
    return this.opts.airports ? { status: 'ok', results: this.opts.airports.searchBases(text) } : { status: 'unavailable' };
  }

  /** The base for a code: airports.db when it meets the rule, else a content suggestion (without airports.db); null otherwise. */
  private baseFor(code: string): MpBaseView | null {
    const hit = this.opts.airports?.base(code) ?? null;
    if (hit) return { code: hit.code, name: hit.name, latDeg: hit.latDeg, lonDeg: hit.lonDeg };
    if (this.opts.airports) return null;
    const s = mpHomeBaseByCode(code);
    return s ? { code: s.code, name: s.name, latDeg: s.latDeg, lonDeg: s.lonDeg } : null;
  }

  private failed(r: Extract<OnlineResult<unknown>, { ok: false }>): MpState {
    this.opts.log(`[mp] ${r.error}${r.message ? ` (${r.message})` : ''}`);
    return { status: 'error', message: sanitiseMessage(r.message || r.error) };
  }

  private malformed(): MpState {
    this.opts.log('[mp] malformed reply');
    return { status: 'error', message: T.malformed };
  }

  /**
   * One write, then the fresh state. Refused before anything is sent while
   * online is off, the career is a sandbox career or the tutorial is open
   * (`allow`: the gates a return of the load still passes; a sandbox career is
   * offline, so never); `before` may refuse too.
   */
  private async act(
    send: (client: OnlineClient) => Promise<OnlineResult<unknown>>,
    after?: (value: unknown) => void,
    before?: () => string | null,
    allow: readonly ('sandbox' | 'tutorial')[] = [],
  ): Promise<MpActionResult> {
    const gate = this.gate();
    if (gate !== null && !(gate !== 'off' && allow.includes(gate))) return { ok: false, message: this.refusal(gate), state: { status: gate } };
    const refused = before?.() ?? null;
    if (refused !== null) return { ok: false, message: refused, state: this.last ?? (await this.getState()) };
    const client = this.opts.online.mpClient();
    if (!client) return { ok: false, message: T.off, state: { status: 'off' } };
    const r = await send(client);
    if (!r.ok) {
      this.opts.log(`[mp] ${r.error}${r.message ? ` (${r.message})` : ''}`);
      return { ok: false, message: sanitiseMessage(r.message || r.error), state: await this.getState() };
    }
    after?.(r.value);
    return { ok: true, state: await this.getState() };
  }

  /** Start a crew at any airport meeting the base rule: its name and position come from airports.db, not the renderer. */
  createCrew(req: MpCrewCreateRequest): Promise<MpActionResult> {
    const base = this.baseFor(req.homeBaseCode);
    return this.act(
      (c) => c.mpPost('crews', { ...req, homeBaseCode: base?.code, homeBaseName: base?.name, homeBaseLatDeg: base?.latDeg, homeBaseLonDeg: base?.lonDeg }),
      undefined,
      () => (base === null ? T.badBase(MP_CREWS.baseRule.minRunwayFt) : null),
    );
  }

  joinCrew(inviteCode: string): Promise<MpActionResult> {
    return this.act((c) => c.mpPost('crews/join', { inviteCode }));
  }

  leaveCrew(): Promise<MpActionResult> {
    return this.act((c) => c.mpPost('crew/leave', {}));
  }

  kick(playerId: string): Promise<MpActionResult> {
    return this.act((c) => c.mpPost('crew/kick', { playerId }));
  }

  buyGaragePlane(aircraftId: string): Promise<MpActionResult> {
    return this.act((c) => c.mpPost('crew/garage', { aircraftId }));
  }

  buyPlane(aircraftId: string): Promise<MpActionResult> {
    return this.act((c) => c.mpPost('hangar', { aircraftId }));
  }

  sellPlane(hangarId: number): Promise<MpActionResult> {
    return this.act((c) => c.mpPost(`hangar/${hangarId}/sell`, {}));
  }

  swapLane(lane: MpLaneId): Promise<MpActionResult> {
    return this.act((c) => c.mpPost(`crew/lanes/${lane}/swap`, {}));
  }

  /** Take a load: refused during a career run (one run at a time [D]). */
  takeLoad(req: MpTakeLoadRequest): Promise<MpActionResult> {
    return this.act(
      (c) => c.mpPost(`crew/hauls/${req.haulId}/loads`, { crates: req.crates, aircraftId: req.aircraftId }),
      () => {
        this.notice = null;
      },
      () => (this.opts.hasCareerRun() ? T.careerRun : null),
    );
  }

  /**
   * The player's own load back on the ramp. Not a gameplay write: it goes out
   * while the tutorial is open too, so a load taken before it isn't stuck. A
   * sandbox career is offline: nothing is sent (no sandbox option can be
   * turned on while a load is active, SandboxService).
   */
  putBack(): Promise<MpActionResult> {
    const load = this.active;
    let gone = false;
    return this.act(
      async (c) => {
        const r = await c.mpPost(`crew/loads/${load?.loadId ?? 0}/return`, { reason: 'putBack' });
        // A load the server doesn't know for us: cleared here (nothing left to return).
        gone = loadGone(r);
        return gone ? { ok: true, value: null } : r;
      },
      () => {
        this.loadVersion++;
        this.setActive(null);
        this.notice = gone ? { kind: 'refused', message: CREWS_APP_TEXT.notice.loadGone } : { kind: 'returned', reason: 'putBack' };
      },
      () => (load === null ? T.noLoad : null),
      ['tutorial'],
    );
  }

  /**
   * REPORT (M9 3c): a crew or another player, to the operator (stored; nothing
   * happens automatically). The same gates as the MP writes; reporting
   * yourself is refused here with nothing sent.
   */
  async report(input: ReportInput): Promise<ReportResult> {
    const R = REPORT_TEXT.refusals;
    const gate = this.gate();
    if (gate !== null) return { ok: false, message: R[gate] };
    if (input.targetType === 'player' && this.opts.online.ownPlayerIds().includes(input.targetId)) return { ok: false, message: R.self };
    const client = this.opts.online.mpClient();
    if (!client) return { ok: false, message: R.off };
    const r = await client.submitReport(input);
    if (!r.ok) {
      this.opts.log(`[mp] report: ${r.error}${r.message ? ` (${r.message})` : ''}`);
      return { ok: false, message: REPORT_TEXT.failed(sanitiseMessage(r.message || r.error)) };
    }
    return { ok: true };
  }

  /** Reveal (only when asked) or rotate the invite code; the code is never part of MpState. */
  async invite(rotate: boolean): Promise<MpInviteResult> {
    const gate = this.gate();
    if (gate !== null) return { ok: false, message: this.refusal(gate) };
    const client = this.opts.online.mpClient();
    if (!client) return { ok: false, message: T.off };
    const r = rotate ? await client.mpPost('crew/invite/rotate', {}) : await client.mpGet('crew/invite');
    if (!r.ok) return { ok: false, message: sanitiseMessage(r.message || r.error) };
    const code = sanitiseInviteCode(r.value);
    return code === null ? { ok: false, message: T.malformed } : { ok: true, inviteCode: code };
  }

  /** Crew ranks (keyless). */
  async ranks(board: MpCrewRankBoard): Promise<MpCrewRanksState> {
    const reader = this.gate() === null ? this.opts.online.publicClient() : null;
    if (!reader) return { status: 'off' };
    const r = await reader.mpPublic(`crews/ranks/${board}?limit=${MP_CREWS.ranksTopDefault}`);
    if (!r.ok) return { status: 'error', message: sanitiseMessage(r.message || r.error) };
    return sanitiseMpCrewRanks(r.value, board);
  }

  /** Who holds an airport in MP territory (keyless). */
  async territory(airportCode: string): Promise<MpTerritoryState> {
    const reader = this.gate() === null ? this.opts.online.publicClient() : null;
    if (!reader) return { status: 'off' };
    const r = await reader.mpPublic(`territory/${airportCode}`);
    if (!r.ok) return { status: 'error', message: sanitiseMessage(r.message || r.error) };
    const view = sanitiseMpTerritory(r.value, airportCode);
    return view === null ? { status: 'error', message: T.malformed } : { status: 'ok', view };
  }

  /**
   * The flight tracker's events (index.ts onTracker): pickup, delivery and
   * crash of the active load, one event at a time. Returns when they are handled (tests).
   */
  noteFlightEvents(events: readonly FlightEvent[]): Promise<void> {
    for (const e of events) {
      if (e.type !== 'Stopped' && e.type !== 'CrashDetected') continue;
      if (this.active === null) continue;
      this.queue = this.queue.then(
        () => this.handle(e),
        () => this.handle(e),
      );
    }
    return this.queue.catch((err: unknown) => this.opts.log(`[mp] tracker: ${err instanceof Error ? err.message : String(err)}`));
  }

  private async handle(e: Extract<FlightEvent, { type: 'Stopped' | 'CrashDetected' }>): Promise<void> {
    const load = this.active;
    // A career run's landing or crash is the career's (both active is refused at accept; this is the guard).
    if (load === null || this.gate() !== null || this.opts.hasCareerRun()) return;
    const client = this.opts.online.mpClient();
    if (!client) return;
    const epoch = this.epoch;
    const version = ++this.loadVersion;
    const at = { latDeg: e.latDeg, lonDeg: e.lonDeg };
    let changed = false;
    if (e.type === 'CrashDetected') {
      const r = await client.mpPost(`crew/loads/${load.loadId}/return`, { reason: 'crashed' });
      if (epoch !== this.epoch) return;
      if (r.ok) {
        this.setActive(null);
        this.notice = { kind: 'returned', reason: 'crashed' };
      } else if (loadGone(r)) {
        this.setActive(null);
        this.notice = { kind: 'refused', message: CREWS_APP_TEXT.notice.loadGone };
      } else this.notice = { kind: 'refused', message: sanitiseMessage(r.message || r.error) };
      changed = true;
    } else if (load.state === 'claimed') {
      // The crew base the load was taken at (any airport since M9 3c).
      if (haversineNm(at, { latDeg: load.baseLatDeg, lonDeg: load.baseLonDeg }) <= MP_CREWS.pickupRadiusNm) {
        if (e.flight.notTracked) this.notice = { kind: 'refused', message: CREWS_APP_TEXT.notice.notTracked };
        else {
          const r = await client.mpPost(`crew/loads/${load.loadId}/pickup`, at);
          if (epoch !== this.epoch) return;
          if (r.ok) {
            this.setActive({ ...load, state: 'loaded', airTimeSec: 0 });
            this.notice = { kind: 'pickedUp', baseCode: load.baseCode };
          } else if (loadGone(r)) {
            this.setActive(null);
            this.notice = { kind: 'refused', message: CREWS_APP_TEXT.notice.loadGone };
          } else this.notice = { kind: 'refused', message: sanitiseMessage(r.message || r.error) };
        }
        changed = true;
      }
    } else {
      // Every flight since the pickup adds its sim airborne time (pauses excluded; tracker types.ts).
      const airTimeSec = load.airTimeSec + Math.max(0, e.flight.simAirborneSec);
      // Kept at every landing, so a restart doesn't lose the air time flown so far.
      this.setActive({ ...load, airTimeSec });
      const minSec = mpMinAirTimeSec(load.drop.distanceNm);
      if (haversineNm(at, load.drop) <= MP_CREWS.deliveryRadiusNm) {
        if (e.flight.notTracked) this.notice = { kind: 'refused', message: CREWS_APP_TEXT.notice.notTracked };
        else if (Math.round(airTimeSec) < minSec) {
          // The server would refuse it and add an anti-cheat strike: not sent; the load stays loaded.
          this.notice = { kind: 'refused', message: CREWS_APP_TEXT.notice.airTimeShort(Math.floor(airTimeSec / 60), Math.ceil(minSec / 60)) };
        } else {
          const r = await client.mpPost(`crew/loads/${load.loadId}/deliver`, { ...at, airTimeSec: Math.round(airTimeSec) });
          if (epoch !== this.epoch) return;
          const paid = r.ok ? sanitiseMpDelivery(r.value) : null;
          if (r.ok) {
            this.setActive(null);
            this.notice = paid ? { kind: 'delivered', ...paid } : { kind: 'refused', message: T.malformed };
          } else this.notice = { kind: 'refused', message: sanitiseMessage(r.message || r.error) };
        }
        changed = true;
      }
    }
    if (!changed) return;
    // Board reads that started before this event are stale for the load; this one starts after it.
    if (version !== this.loadVersion) return;
    const next = await this.getState();
    if (epoch !== this.epoch) return;
    // The board couldn't be read again: the last view with the load's news.
    this.opts.onUpdate(next.status === 'ok' || this.last === null ? next : { ...this.last, activeLoad: this.active, notice: this.notice });
  }
}
