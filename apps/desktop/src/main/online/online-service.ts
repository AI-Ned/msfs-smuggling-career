/**
 * The desktop side of the optional online services (BUILD_PLAN §6 M9,
 * phases 1 and 2a). OFF by default: while `enabled` is false (or no valid
 * display name or server URL is set, or there is no career) nothing is sent,
 * and no player key is even made.
 *
 * When on, it sends only these to the configured server:
 * - after each logged job, the career totals with the display name (leaderboards);
 * - while airborne and `shareLocation` is on, a position every 12 s
 *   (rounded to ~0.6 nm by the server before it is stored), and one "off the
 *   map" once landed or when sharing is turned off (deep dive §11, §17.1);
 * - SHARE ROUTE on a debrief (M9 2c-i): the delivery's origin, destination
 *   and distance (from the logbook) with the display name, once per logbook entry;
 * - after a completed flight of a shared route (M9 2c-ii): its time, fuel and
 *   landing with the display name, once per logbook entry (route-result.ts);
 * - when the Tablet's Ranks app asks: the top of each board and the player's placement;
 * - while the Map tab shows the live layer: GET /v1/live for its map area,
 *   with no player key (reading needs none);
 * - when the Tablet's Network app asks: a pasted route code's standings (no
 *   key), and My Routes (only with a key this server already has);
 * - FLY THIS ROUTE: the route read again by its code (no key) and pinned on
 *   the board as this career's job;
 * - the Tablet's Crews app (M9 3b; mp/mp-service.ts), once the player passed
 *   its gate: the MP profile, crew and board requests, through mpClient();
 * - REPORT (M9 3c): a crew or player id, a reason and an optional note, with the MP key.
 *
 * Leaving sends one DELETE /v1/me with the key that server knows, so it
 * forgets everything about the player (leaderboards, live map, route results):
 * - turning online off;
 * - "Remove me from online services" (then online is off);
 * - another server URL while online (the old server, with the old key; keys
 *   are per server URL, so the new server gets a key of its own);
 * - a new career (the old career's key; it is kept as a "retired" key, used
 *   for nothing but that DELETE, until the DELETE succeeds).
 * Multiplayer crews use a separate key per server (M9 3c, mpClient): a new
 * career doesn't touch it, so a career reset never wipes the MP profile, crew
 * seat or wallet (the user's decision 2026-12-02).
 * Opting out and "Remove me" delete with every key that server may know: the
 * current one, any retired ones and the MP key. Each DELETE waits for the writes still in
 * flight with its key, and no new write goes out with a key being forgotten.
 *
 * A sandbox career (M8 item 2; SandboxService.isUsed, sticky) is offline
 * (user decision 2026-12-02): while it is the current career nothing above is
 * sent for it (no posts, no reads, no live map, no Crews). The one gate is
 * this service's fetch (`gatedFetch`): every client made here, and so every
 * MP request (mp-service.ts goes through these clients), uses it. The
 * method-level checks (isActive, readsOn) only turn that into a quiet 'off'
 * state instead of an error. [D] Two erase-only requests still go out:
 * DELETE /v1/me (turning online off, another server, "Remove me"), so a player
 * can always take their data back; and DELETE /v1/live, so a career marked
 * sandbox mid-flight drops its live-map marker at once instead of after the
 * 90 s expiry. Nothing else, of any method, on any other path.
 *
 * No pilot name, career id, cash, aircraft title or anything else leaves the
 * machine. Network errors are logged and shown on the settings line; nothing is
 * retried in a loop (the next sample or job simply tries again).
 */
import { ONLINE } from '@smuggler/content';
import { outsideUnlockedRegions, type RegionContext } from '@smuggler/engine';
import {
  createOnlineClient,
  isAllowedServerUrl,
  LEADERBOARD_IDS,
  normaliseDisplayName,
  normaliseRouteCode,
  type BBox,
  type Debrief,
  type ImportedRouteJob,
  type ImportRouteFailure,
  type ImportRouteState,
  type LiveViewState,
  type LogbookEntry,
  type MyRoutesState,
  type OnlineClient,
  type OnlineFetch,
  type OnlineResult,
  type OnlineSettingsPatch,
  type OnlineSettingsResult,
  type OnlineSettingsView,
  type RanksBoardView,
  type RanksState,
  type RemoveMeResult,
  type RouteLookupState,
  type ShareRouteResult,
  type TelemetrySample,
} from '@smuggler/shared';
import { sharedRouteKey, type OnlineSettingsStore, type PlayerKey, type StoredOnlineSettings } from '../db/online-settings-store';
import { playerIdOfKey } from './live-view';
import { routeResultOf } from './route-result';
import { isShareableJobId, type ShareableFlight } from './route-share';
import { sanitiseLeaderboardEntries, sanitiseLivePlayers, sanitisePlacement, sanitiseRouteInfo, sanitiseRouteList, sanitiseStandings, sanitiseTotal } from './sanitise';
import type { OnlineTotals } from './online-summary';
import type { RouteRunFacts } from '../db/career-store';

export interface OnlineServiceOptions {
  store: OnlineSettingsStore;
  fetch: OnlineFetch;
  now: () => number;
  /** 32 random bytes as 64 lowercase hex characters (Node's crypto in main). */
  randomKey: () => string;
  getCareerId: () => string | null;
  getLevel: () => number;
  getFactionId: () => string | null;
  /** The recognised aircraft's class 1-6, or null. */
  getAircraftClass: () => number | null;
  /** Career totals from the logbook; null while player.db is unavailable. */
  getTotals: () => OnlineTotals | null;
  onUpdate: (view: OnlineSettingsView) => void;
  log: (message: string) => void;
  /** Waits (the live view's minimum gap between reads); default setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** The latest completed logbook entry of a job, if it may be shared (route-share.ts); absent: nothing is shareable. */
  getShareableFlight?: (jobId: string) => ShareableFlight | null;
  /** The career's unlocked regions (the Network app's warning); absent or null: no warning. */
  getRegions?: () => RegionContext | null;
  /** Pins a shared route (read from the server here) on the board as this career's job (BoardService.importSharedRoute); absent: unavailable. */
  importRoute?: (route: { code: string; originCode: string; destinationCode: string }) => { ok: true; imported: ImportedRouteJob } | { ok: false; reason: ImportRouteFailure };
  /**
   * Online was switched off, moved to another server, or "Remove me" succeeded:
   * whatever is kept locally about the old server (the multiplayer crews' load, M9 3b) goes.
   */
  onLeft?: () => void;
  /** The career used Settings → Sandbox (M8 item 2, sticky): it is offline (see the module notes). Absent: never. */
  isSandboxCareer?: () => boolean;
}

/**
 * [D] The only requests a sandbox career still sends: DELETE /v1/me and
 * DELETE /v1/live. Both only erase what the server already holds.
 */
function isEraseOnly(method: string, url: string): boolean {
  if (method !== 'DELETE') return false;
  const path = url.split('?')[0] ?? '';
  return path.endsWith('/v1/me') || path.endsWith('/v1/live');
}

export class OnlineService {
  private settings: StoredOnlineSettings;
  private lastError: string | null = null;
  /** When the last position post went out (ms); null when none is live on the server. */
  private lastPostAtMs: number | null = null;
  private postInFlight = false;
  /** Writes (summary, position, route) still in flight, per player key: a DELETE /v1/me waits for them. */
  private readonly pendingWrites = new Map<string, Set<Promise<unknown>>>();
  /** Keys being forgotten: no new write goes out with them (it would recreate what the DELETE removes). */
  private readonly forgetting = new Set<string>();
  /** The only fetch any client made here uses: the sandbox gate (module notes). */
  private readonly fetch: OnlineFetch;

  constructor(private readonly opts: OnlineServiceOptions) {
    this.settings = opts.store.load();
    this.fetch = (url, init) => this.gatedFetch(url, init);
  }

  /** The current career is a sandbox career: it is offline (nothing is sent for it but DELETE /v1/me). */
  isSandboxOffline(): boolean {
    return this.opts.isSandboxCareer?.() === true;
  }

  /**
   * The career was just marked as a sandbox career (or the career changed):
   * the settings line shows it, and a live-map marker still up is taken off now.
   */
  sandboxChanged(): void {
    if (this.isSandboxOffline()) this.removePosition();
    this.push();
  }

  /**
   * Every request of every client made here passes through this. For a
   * sandbox career it refuses all but the two erase-only DELETEs (module
   * notes) before anything leaves the machine (the client turns the throw
   * into a 'network' result).
   */
  private gatedFetch(url: string, init: Parameters<OnlineFetch>[1]): ReturnType<OnlineFetch> {
    if (this.isSandboxOffline() && !isEraseOnly(init.method, url)) {
      this.opts.log(`[online] sandbox career is offline: ${init.method} not sent`);
      return Promise.reject(new Error('sandbox career is offline'));
    }
    return this.opts.fetch(url, init);
  }

  getSettings(): OnlineSettingsView {
    const s = this.settings;
    return {
      enabled: s.enabled,
      shareLocation: s.shareLocation,
      displayName: s.displayName,
      serverUrl: s.serverUrl,
      lastError: this.lastError,
      serverMayHoldData: this.keysFor(s.serverUrl).length > 0,
      sandboxOffline: this.isSandboxOffline(),
    };
  }

  /** Validates and saves a change. Turning online on needs a valid display name and server URL. */
  setSettings(patch: OnlineSettingsPatch): OnlineSettingsResult {
    const next: StoredOnlineSettings = { ...this.settings };
    if (patch.displayName !== undefined) {
      if (patch.displayName.trim() === '') next.displayName = '';
      else {
        const name = normaliseDisplayName(patch.displayName, ONLINE.displayName);
        if (name === null) return { ok: false, reason: 'displayName', settings: this.getSettings() };
        next.displayName = name;
      }
    }
    if (patch.serverUrl !== undefined) {
      const url = patch.serverUrl.trim().replace(/\/+$/, '');
      if (!isAllowedServerUrl(url)) return { ok: false, reason: 'serverUrl', settings: this.getSettings() };
      next.serverUrl = url;
    }
    if (patch.shareLocation !== undefined) next.shareLocation = patch.shareLocation;
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    if (next.enabled && next.displayName === '') return { ok: false, reason: 'needsName', settings: this.getSettings() };

    const wasSharing = this.sharing();
    const wasEnabled = this.settings.enabled;
    const oldServer = this.settings.serverUrl;
    if (wasEnabled && (!next.enabled || next.serverUrl !== oldServer)) {
      // Opting out, or another server while online: the old server forgets the player with the key it knows
      // (one DELETE /v1/me, which takes the live-map entry too; no key is made just to delete).
      this.lastPostAtMs = null;
      void this.forget(oldServer);
      this.opts.onLeft?.();
    } else if (wasSharing && !next.shareLocation) {
      // Sharing turned off: off the live map now (§17.1).
      this.removePosition();
    }

    // forget() may not have finished: keep whatever keys are stored by then (it drops its own on success).
    this.settings = { ...next, playerKeys: this.settings.playerKeys, retiredKeys: this.settings.retiredKeys, sharedRoutes: this.settings.sharedRoutes, mpKeys: this.settings.mpKeys };
    this.opts.store.save(this.settings, this.opts.now());
    if (!next.enabled) this.lastError = null;
    this.push();
    // Just switched on, or on another server: its leaderboards get the current totals.
    if (next.enabled && (!wasEnabled || next.serverUrl !== oldServer)) this.noteCareerChanged();
    return { ok: true, settings: this.getSettings() };
  }

  /** Online is on with everything it needs (and a career to speak for that isn't a sandbox career). */
  isActive(): boolean {
    return this.readsOn() && normaliseDisplayName(this.settings.displayName, ONLINE.displayName) !== null && this.opts.getCareerId() !== null;
  }

  /** Keyless reads may go out: online is on, the URL is usable, and the career isn't a sandbox career. */
  private readsOn(): boolean {
    const s = this.settings;
    return s.enabled && isAllowedServerUrl(s.serverUrl) && !this.isSandboxOffline();
  }

  private sharing(): boolean {
    return this.isActive() && this.settings.shareLocation;
  }

  /**
   * A client for the configured server with this career's player key for that
   * server (made now if needed); null while online is off. Route codes use it directly.
   */
  client(): OnlineClient | null {
    if (!this.isActive()) return null;
    const careerId = this.opts.getCareerId();
    if (careerId === null) return null;
    const url = this.settings.serverUrl;
    let pk = this.settings.playerKeys[url];
    if (pk === undefined || pk.careerId !== careerId) {
      // A new career: the old career's key is retired (kept, for DELETE only, until that succeeds) and replaced.
      const old = pk;
      pk = { careerId, key: this.opts.randomKey() };
      if (old !== undefined) {
        this.lastPostAtMs = null;
        this.setRetired(url, [...(this.settings.retiredKeys[url] ?? []), old.key]);
      }
      this.setKey(url, pk);
      if (old !== undefined) void this.forgetKey(url, old.key);
    }
    return this.trackedClient(url, pk.key);
  }

  /**
   * A client whose writes (summary, position, route share and result) are
   * tracked for `key`, so forget() can wait for them; once the key is being
   * forgotten they are not sent at all (a write landing after DELETE /v1/me
   * would recreate the player's rows, with nobody left holding the key).
   */
  private trackedClient(url: string, key: string): OnlineClient {
    const base = createOnlineClient({ baseUrl: url, playerKey: key, fetch: this.fetch });
    const write = <T>(send: () => Promise<OnlineResult<T>>): Promise<OnlineResult<T>> => {
      if (this.forgetting.has(key) || Object.values(this.settings.retiredKeys).some((keys) => keys.includes(key))) return Promise.resolve({ ok: false, error: 'noKey', status: 0, message: 'removed from this server' });
      const p = send();
      let set = this.pendingWrites.get(key);
      if (!set) this.pendingWrites.set(key, (set = new Set()));
      const tracked = set;
      tracked.add(p);
      void p.finally(() => {
        tracked.delete(p);
        if (tracked.size === 0 && this.pendingWrites.get(key) === tracked) this.pendingWrites.delete(key);
      });
      return p;
    };
    return {
      ...base,
      submitSummary: (summary) => write(() => base.submitSummary(summary)),
      postPosition: (position) => write(() => base.postPosition(position)),
      createRoute: (route) => write(() => base.createRoute(route)),
      submitRouteResult: (code, result) => write(() => base.submitRouteResult(code, result)),
      // Multiplayer crews (M9 3b): every keyed MP request, reads too (GET /v1/mp/crew/board refreshes the
      // board's hauls on the server), so a DELETE /v1/me waits for them and none goes out after it.
      mpGet: (path) => write(() => base.mpGet(path)),
      mpPost: (path, body) => write(() => base.mpPost(path, body)),
      submitReport: (report) => write(() => base.submitReport(report)),
    };
  }

  /**
   * A client for the configured server with the multiplayer-crews key for that
   * server (made now if needed; M9 3c), on the tracked write path; null while
   * online is off. Unlike client() it does not change with the career.
   */
  mpClient(): OnlineClient | null {
    if (!this.isActive()) return null;
    const url = this.settings.serverUrl;
    let key = this.settings.mpKeys[url];
    if (key === undefined) {
      key = this.opts.randomKey();
      this.settings = { ...this.settings, mpKeys: { ...this.settings.mpKeys, [url]: key } };
      this.opts.store.save(this.settings, this.opts.now());
    }
    return this.trackedClient(url, key);
  }

  /** The public ids of every key the configured server may know for this player (to leave them out, or refuse a self-report). */
  ownPlayerIds(): string[] {
    return this.keysFor(this.settings.serverUrl).map(playerIdOfKey);
  }

  /** A keyless client for the configured server (public reads: crew ranks, MP territory); null while online is off. */
  publicClient(): OnlineClient | null {
    return this.readsOn() ? this.reader() : null;
  }

  /** A keyless client for the configured server (callers check readsOn() first). */
  private reader(): OnlineClient {
    return createOnlineClient({ baseUrl: this.settings.serverUrl, playerKey: null, fetch: this.fetch });
  }

  /** The display name the player chose (valid whenever isActive()). */
  displayName(): string {
    return this.settings.displayName;
  }

  /**
   * A client with the key already stored for this server URL (whatever career
   * it belongs to), for removals and "my" reads; null when no key was ever
   * made there (so nothing was ever sent) or the URL isn't usable. Never makes a key.
   */
  private existingKeyClient(url: string = this.settings.serverUrl): OnlineClient | null {
    const pk = this.settings.playerKeys[url];
    if (pk === undefined || !isAllowedServerUrl(url)) return null;
    return createOnlineClient({ baseUrl: url, playerKey: pk.key, fetch: this.fetch });
  }

  /** Stores the key for one server URL, or with null drops it. */
  private setKey(url: string, pk: PlayerKey | null): void {
    const keys: Record<string, PlayerKey> = { ...this.settings.playerKeys };
    if (pk) keys[url] = pk;
    else delete keys[url];
    this.settings = { ...this.settings, playerKeys: keys };
    this.opts.store.save(this.settings, this.opts.now());
  }

  /** Stores the retired keys of one server URL (an empty list drops the entry). */
  private setRetired(url: string, keys: readonly string[]): void {
    const retired: Record<string, readonly string[]> = { ...this.settings.retiredKeys };
    if (keys.length > 0) retired[url] = [...new Set(keys)];
    else delete retired[url];
    this.settings = { ...this.settings, retiredKeys: retired };
    this.opts.store.save(this.settings, this.opts.now());
  }

  /** Every key the server at `url` may know: the current one, then any retired ones, then the MP key. */
  private keysFor(url: string): string[] {
    const current = this.settings.playerKeys[url]?.key;
    const mp = this.settings.mpKeys[url];
    const keys = [...(current === undefined ? [] : [current]), ...(this.settings.retiredKeys[url] ?? []), ...(mp === undefined ? [] : [mp])];
    return [...new Set(keys)];
  }

  /** forgetKey() runs in progress, per key (a second request for the same key joins the first: one DELETE). */
  private readonly forgetRuns = new Map<string, Promise<OnlineResult<unknown>>>();

  /**
   * DELETE /v1/me on `url` with one key, sent only after every write already
   * in flight with that key has settled; from the moment this starts, no new
   * write goes out with the key. On success the key is dropped (as the current
   * key, unless it was replaced meanwhile, and from the retired list). On a
   * failure it is kept: a retired key stays retired (deletion only), the current
   * key is usable again; either way "Remove me" can try again.
   */
  private forgetKey(url: string, key: string): Promise<OnlineResult<unknown>> {
    const running = this.forgetRuns.get(key);
    if (running) return running;
    this.forgetting.add(key);
    const client = createOnlineClient({ baseUrl: url, playerKey: key, fetch: this.fetch });
    const run = (async () => {
      await Promise.allSettled([...(this.pendingWrites.get(key) ?? [])]);
      const r = await client.deleteMe();
      if (r.ok) {
        if (this.settings.playerKeys[url]?.key === key) this.setKey(url, null);
        if (this.settings.mpKeys[url] === key) {
          const mpKeys: Record<string, string> = { ...this.settings.mpKeys };
          delete mpKeys[url];
          this.settings = { ...this.settings, mpKeys };
          this.opts.store.save(this.settings, this.opts.now());
        }
        const retired = this.settings.retiredKeys[url] ?? [];
        if (retired.includes(key)) this.setRetired(url, retired.filter((k) => k !== key));
      } else if (!(this.settings.retiredKeys[url] ?? []).includes(key)) this.forgetting.delete(key);
      this.forgetRuns.delete(key);
      this.noteResult('remove me', r);
      return r;
    })();
    this.forgetRuns.set(key, run);
    return run;
  }

  /**
   * The server at `url` forgets the player under every key it may know (the
   * current one and any retired ones): one DELETE /v1/me per key. The first
   * failure, else the last success; 'none' when no key was stored (nothing sent).
   */
  private async forget(url: string): Promise<OnlineResult<unknown> | 'none'> {
    const keys = this.keysFor(url);
    if (keys.length === 0 || !isAllowedServerUrl(url)) return 'none';
    const results = await Promise.all(keys.map((key) => this.forgetKey(url, key)));
    const failed = results.find((r) => !r.ok);
    if (!failed) this.dropSharedRoutes(url);
    return failed ?? results[results.length - 1] ?? 'none';
  }

  /** Forgets which route codes this player shared on `url` (once that server has forgotten the player). */
  private dropSharedRoutes(url: string): void {
    // sharedRouteKey is JSON [url, careerId, logbookId]: the entries of `url` start with `["<url>",`.
    const prefix = `${JSON.stringify([url]).slice(0, -1)},`;
    const kept = Object.entries(this.settings.sharedRoutes).filter(([key]) => !key.startsWith(prefix));
    if (kept.length === Object.keys(this.settings.sharedRoutes).length) return;
    this.settings = { ...this.settings, sharedRoutes: Object.fromEntries(kept) };
    this.opts.store.save(this.settings, this.opts.now());
  }

  /**
   * "Remove me from online services" (behind a confirm step in the UI): the
   * server forgets the player, then online is off (without a second DELETE).
   * While online is off it still works when a key (current or retired) is
   * stored for this server (deletion only: nothing else is sent); with no key
   * it sends nothing ('off').
   * After a failure the settings stay as they were, so the player can try again.
   */
  async removeMe(): Promise<RemoveMeResult> {
    if (!this.settings.enabled && this.keysFor(this.settings.serverUrl).length === 0) return { ok: false, reason: 'off', message: '', settings: this.getSettings() };
    const r = await this.forget(this.settings.serverUrl);
    if (r !== 'none' && !r.ok) return { ok: false, reason: 'failed', message: r.message || r.error, settings: this.getSettings() };
    this.lastPostAtMs = null;
    this.settings = { ...this.settings, enabled: false };
    this.opts.store.save(this.settings, this.opts.now());
    this.lastError = null;
    this.push();
    // The server forgot the player (its MP profile, crew seat and loads too): nothing of it is kept here either.
    this.opts.onLeft?.();
    return { ok: true, removed: r !== 'none', settings: this.getSettings() };
  }

  /**
   * The Tablet's Ranks app: the top ONLINE.leaderboards.ranksTopN of each
   * board, plus the player's own placement when this server knows the current
   * career's key (no key is made just to look). 'off', with nothing sent,
   * while online is off.
   */
  async getRanks(): Promise<RanksState> {
    const s = this.settings;
    if (!this.readsOn()) return { status: 'off' };
    const reader = this.reader();
    const pk = s.playerKeys[s.serverUrl];
    const mine = pk !== undefined && pk.careerId === this.opts.getCareerId() ? this.existingKeyClient(s.serverUrl) : null;
    const [tops, me] = await Promise.all([
      Promise.all(LEADERBOARD_IDS.map((board) => reader.leaderboard(board, ONLINE.leaderboards.ranksTopN))),
      mine ? mine.myRanks() : Promise.resolve(null),
    ]);
    const boards: RanksBoardView[] = [];
    for (const [i, board] of LEADERBOARD_IDS.entries()) {
      const r = tops[i];
      if (r === undefined) continue;
      if (!r.ok) {
        this.noteResult('ranks', r);
        return { status: 'error', message: r.message || r.error };
      }
      // Untrusted reply: rebuilt from its known fields (sanitise.ts).
      const entries = sanitiseLeaderboardEntries((r.value as unknown as Record<string, unknown>)['entries']);
      if (entries === null) return this.badReply('ranks');
      const myRanks: unknown = me?.ok ? (me.value as unknown as Record<string, unknown>)['ranks'] : null;
      const mine = typeof myRanks === 'object' && myRanks !== null ? sanitisePlacement((myRanks as Record<string, unknown>)[board]) : null;
      boards.push({ board, entries, total: sanitiseTotal((r.value as unknown as Record<string, unknown>)['total'], entries.length), me: mine });
    }
    this.noteResult('ranks', me ?? { ok: true, value: null });
    return { status: 'ok', boards, fetchedAtMs: this.opts.now() };
  }

  /**
   * The Map tab's live layer (M9 2b): the other players in `bbox` (already
   * normalised, live-view.ts), read without a key; the player's own entries
   * (current and retired keys) are left out, and at most maxPlayersPerView are
   * returned. 'off', with nothing sent, while online is off.
   */
  async livePlayers(bbox: BBox): Promise<LiveViewState> {
    if (!this.readsOn()) return { status: 'off' };
    // At most one read per ONLINE.liveMap.viewerMinGapMs, whatever the renderer asks (the trust boundary):
    // inside the gap the call waits for it, and every call that arrives meanwhile shares that one read
    // (of the latest area asked for).
    const waiting = this.liveWaiting;
    if (waiting) {
      waiting.bbox = bbox;
      return waiting.promise;
    }
    if (this.liveInFlight === null && this.liveWaitMs() <= 0) return this.readLive(bbox);
    const next: { bbox: BBox; promise: Promise<LiveViewState> } = { bbox, promise: Promise.resolve({ status: 'off' }) };
    next.promise = (async () => {
      try {
        if (this.liveInFlight) await this.liveInFlight;
        const ms = this.liveWaitMs();
        if (ms > 0) await (this.opts.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
      } finally {
        // Even if the wait fails, later calls must not keep joining this one.
        if (this.liveWaiting === next) this.liveWaiting = null;
      }
      return this.readLive(next.bbox);
    })();
    this.liveWaiting = next;
    return next.promise;
  }

  /** The live view's last read started at this time (ms); null before the first. */
  private liveLastReadAtMs: number | null = null;
  private liveInFlight: Promise<LiveViewState> | null = null;
  private liveWaiting: { bbox: BBox; promise: Promise<LiveViewState> } | null = null;

  private liveWaitMs(): number {
    return this.liveLastReadAtMs === null ? 0 : this.liveLastReadAtMs + ONLINE.liveMap.viewerMinGapMs - this.opts.now();
  }

  /** One GET /v1/live, keyless; the reply is rebuilt field by field and the player's own entries are left out. */
  private readLive(bbox: BBox): Promise<LiveViewState> {
    const run = (async (): Promise<LiveViewState> => {
      const s = this.settings;
      // Online may have been turned off (or the career marked as a sandbox) while this read waited for the gap.
      if (!this.readsOn()) return { status: 'off' };
      this.liveLastReadAtMs = this.opts.now();
      const reader = this.reader();
      const r = await reader.livePlayers(bbox);
      if (!r.ok) {
        this.noteResult('live map', r);
        return { status: 'error', message: r.message || r.error };
      }
      const all = sanitiseLivePlayers((r.value as unknown as Record<string, unknown>)['players']);
      if (all === null) return this.badReply('live map');
      this.noteResult('live map', r);
      const own = new Set(this.keysFor(s.serverUrl).map(playerIdOfKey));
      const players = all.filter((p) => !own.has(p.playerId)).slice(0, ONLINE.liveMap.maxPlayersPerView);
      return { status: 'ok', players, fetchedAtMs: this.opts.now() };
    })();
    this.liveInFlight = run;
    void run.finally(() => {
      if (this.liveInFlight === run) this.liveInFlight = null;
    });
    return run;
  }

  /** Shares in flight, by sharedRouteKey: a second click while the first is on its way joins it (one POST). */
  private readonly shareRuns = new Map<string, Promise<ShareRouteResult>>();

  /**
   * The debrief's SHARE ROUTE (M9 2c-i): the delivery of `jobId` (its latest
   * completed logbook entry, read in main) as a route code. One code per
   * logbook entry: once shared, the stored code comes back without a request.
   * 'off' (nothing sent) while online is off; 'notShareable' for the tutorial,
   * trade sales and runs without a completed entry.
   */
  async shareRoute(jobId: string): Promise<ShareRouteResult> {
    const careerId = this.opts.getCareerId();
    if (!this.isActive() || careerId === null) return { ok: false, reason: 'off', message: '' };
    const flight = isShareableJobId(jobId) ? (this.opts.getShareableFlight?.(jobId) ?? null) : null;
    if (flight === null) return { ok: false, reason: 'notShareable', message: '' };
    const url = this.settings.serverUrl;
    const cacheKey = sharedRouteKey(url, careerId, flight.logbookId);
    const stored = this.settings.sharedRoutes[cacheKey];
    if (stored !== undefined) return { ok: true, code: stored, reused: true };
    const running = this.shareRuns.get(cacheKey);
    if (running) return running;
    const client = this.client();
    if (!client) return { ok: false, reason: 'off', message: '' };
    const run = (async (): Promise<ShareRouteResult> => {
      const r = await client.createRoute({
        displayName: this.settings.displayName,
        originCode: flight.originCode,
        destinationCode: flight.destinationCode,
        distanceNm: flight.distanceNm,
      });
      if (!r.ok) {
        this.noteResult('routes', r);
        return { ok: false, reason: 'failed', message: r.message || r.error };
      }
      // Untrusted reply: the code must be a valid code, for the route that was sent.
      const route = sanitiseRouteInfo((r.value as unknown as Record<string, unknown>)['route']);
      const code = route ? normaliseRouteCode(route.code, ONLINE.routes) : null;
      if (route === null || code === null || route.originCode !== flight.originCode || route.destinationCode !== flight.destinationCode) {
        return { ok: false, reason: 'failed', message: this.badReply('routes').message };
      }
      this.noteResult('routes', r);
      this.settings = { ...this.settings, sharedRoutes: { ...this.settings.sharedRoutes, [cacheKey]: code } };
      this.opts.store.save(this.settings, this.opts.now());
      return { ok: true, code, reused: false };
    })();
    this.shareRuns.set(cacheKey, run);
    void run.finally(() => this.shareRuns.delete(cacheKey));
    return run;
  }

  /**
   * The Network app's route lookup (M9 2c-i): a pasted code's route and the top
   * ONLINE.routes.networkTopN of its standings, read without a key. The code
   * is checked with the server's rule first: a bad one sends nothing. The
   * player's own place comes from the current career's key (as a player id;
   * the key itself never leaves main), when it is in the rows returned.
   */
  async lookupRoute(raw: string): Promise<RouteLookupState> {
    const s = this.settings;
    if (!this.readsOn()) return { status: 'off' };
    const code = normaliseRouteCode(raw, ONLINE.routes);
    if (code === null) return { status: 'badCode' };
    const reader = this.reader();
    const r = await reader.route(code);
    // An unknown code is an answer, not a fault: nothing on the settings line.
    if (!r.ok && r.error === 'notFound') return { status: 'notFound' };
    if (!r.ok) {
      this.noteResult('routes', r);
      return { status: 'error', message: r.message || r.error };
    }
    const reply = r.value as unknown as Record<string, unknown>;
    const route = sanitiseRouteInfo(reply['route']);
    const standings = sanitiseStandings(reply['standings']);
    if (route === null || standings === null) return this.badReply('routes');
    this.noteResult('routes', r);
    const total = sanitiseTotal(reply['total'], standings.length);
    const pk = s.playerKeys[s.serverUrl];
    const myId = pk !== undefined && pk.careerId === this.opts.getCareerId() ? playerIdOfKey(pk.key) : null;
    const mine = myId === null ? undefined : standings.find((x) => x.playerId === myId);
    const regions = this.opts.getRegions?.() ?? null;
    return {
      status: 'ok',
      view: {
        route,
        standings: standings.slice(0, ONLINE.routes.networkTopN),
        total,
        me: mine ? { rank: mine.rank, of: Math.max(total, mine.rank) } : null,
        outsideRegions: outsideUnlockedRegions(route.originCode, regions) || outsideUnlockedRegions(route.destinationCode, regions),
      },
    };
  }

  /**
   * The Network app's My Routes: GET /v1/me/routes with the key this server
   * already has for the current career. 'noKey' when there is none (nothing
   * was ever sent there, so there are no routes): no key is made just to look.
   */
  async myRoutes(): Promise<MyRoutesState> {
    const s = this.settings;
    if (!this.readsOn()) return { status: 'off' };
    const pk = s.playerKeys[s.serverUrl];
    const usable = pk !== undefined && pk.careerId === this.opts.getCareerId() && !this.forgetting.has(pk.key);
    const client = usable ? this.existingKeyClient(s.serverUrl) : null;
    if (client === null) return { status: 'noKey' };
    const r = await client.myRoutes();
    if (!r.ok) {
      this.noteResult('routes', r);
      return { status: 'error', message: r.message || r.error };
    }
    const routes = sanitiseRouteList((r.value as unknown as Record<string, unknown>)['routes']);
    if (routes === null) return this.badReply('routes');
    this.noteResult('routes', r);
    return { status: 'ok', routes };
  }

  /**
   * FLY THIS ROUTE (M9 2c-ii): the route read again from the server by its
   * code alone (keyless; nothing from the renderer but the code), then pinned
   * on the board as this career's job. 'off' and 'badCode' send nothing.
   */
  async importRoute(raw: string): Promise<ImportRouteState> {
    if (!this.readsOn()) return { status: 'off' };
    const code = normaliseRouteCode(raw, ONLINE.routes);
    if (code === null) return { status: 'badCode' };
    const reader = this.reader();
    const r = await reader.route(code);
    if (!r.ok && r.error === 'notFound') return { status: 'notFound' };
    if (!r.ok) {
      this.noteResult('routes', r);
      return { status: 'error', message: r.message || r.error };
    }
    const route = sanitiseRouteInfo((r.value as unknown as Record<string, unknown>)['route']);
    // The reply must be the route asked for.
    if (route === null || normaliseRouteCode(route.code, ONLINE.routes) !== code) return this.badReply('routes');
    this.noteResult('routes', r);
    const pinned = this.opts.importRoute?.({ code, originCode: route.originCode, destinationCode: route.destinationCode }) ?? { ok: false, reason: 'unavailable' as const };
    if (!pinned.ok) return { status: 'notFlyable', reason: pinned.reason };
    return { status: 'ok', code, outsideRegions: pinned.imported.outsideRegions };
  }

  /** Logbook entries whose result already went out this session (one POST per entry). */
  private readonly routeResultsSent = new Set<string>();

  /**
   * Every logbook entry as it is written, with the run's debrief and how it
   * was flown (RunCommit.routeRun): a completed, eligible shared-route flight
   * (route-result.ts) posts its result to that route's standings once,
   * through the tracked write path (blocked while the key is being forgotten;
   * DELETE /v1/me waits for it). Nothing while online is off; no retry.
   */
  noteLoggedRun(entry: LogbookEntry, debrief: Debrief | null, run: RouteRunFacts | null | undefined): void {
    const flight = routeResultOf(entry, debrief, run);
    if (!flight || !this.isActive()) return;
    const once = `${entry.jobId}#${entry.endedAtMs}`;
    if (this.routeResultsSent.has(once)) return;
    const client = this.client();
    if (!client) return;
    this.routeResultsSent.add(once);
    void client.submitRouteResult(flight.code, { displayName: this.settings.displayName, ...flight.result }).then((r) => {
      this.noteResult('routes', r);
      if (!r.ok) return;
      // Untrusted reply: only a sane rank is logged.
      const v = r.value as unknown as Record<string, unknown>;
      const rank = v['rank'];
      const of = v['of'];
      if (typeof rank === 'number' && Number.isInteger(rank) && rank >= 1 && typeof of === 'number' && Number.isInteger(of) && of >= rank) {
        this.opts.log(`[online] route ${flight.code}: place ${rank} of ${of}`);
      }
    });
  }

  /** A reply that passed the client's checks but not ours (a list that isn't a list): an error state, noted. */
  private badReply(what: string): { status: 'error'; message: string } {
    const message = 'malformed reply';
    this.noteResult(what, { ok: false, error: 'serverError', status: 200, message });
    return { status: 'error', message };
  }

  /** Every telemetry sample: a position every postIntervalSec while airborne; off the map once on the ground. */
  noteSample(sample: TelemetrySample): void {
    if (!this.sharing()) {
      // Marked as a sandbox career while a marker is up: off the map now ([D], erase-only).
      if (this.isSandboxOffline()) this.removePosition();
      return;
    }
    const now = this.opts.now();
    if (sample.onGround !== false) {
      // Landed (or unknown): take the marker off now instead of waiting for the 90 s expiry.
      if (this.lastPostAtMs !== null && sample.onGround === true) this.removePosition();
      return;
    }
    if (sample.latDeg === null || sample.lonDeg === null) return;
    if (this.postInFlight) return;
    if (this.lastPostAtMs !== null && now - this.lastPostAtMs < ONLINE.liveMap.postIntervalSec * 1000) return;
    const client = this.client();
    if (!client) return;
    this.postInFlight = true;
    this.lastPostAtMs = now;
    const heading = sample.headingTrueDeg ?? 0;
    void client
      .postPosition({
        displayName: this.settings.displayName,
        latDeg: sample.latDeg,
        lonDeg: sample.lonDeg,
        headingDeg: ((heading % 360) + 360) % 360,
        level: this.opts.getLevel(),
        factionId: this.opts.getFactionId(),
        aircraftClass: this.opts.getAircraftClass(),
      })
      .then((r) => this.noteResult('live map', r))
      .finally(() => {
        this.postInFlight = false;
      });
  }

  /** After a job was logged (and when online is switched on): the career totals to the leaderboards. */
  noteCareerChanged(): void {
    if (!this.isActive()) return;
    const totals = this.opts.getTotals();
    const client = this.client();
    if (!totals || !client) return;
    void client
      .submitSummary({ displayName: this.settings.displayName, level: this.opts.getLevel(), factionId: this.opts.getFactionId(), ...totals })
      .then((r) => this.noteResult('leaderboards', r));
  }

  private removePosition(): void {
    if (this.lastPostAtMs === null) return;
    this.lastPostAtMs = null;
    // The key that posted it (never a fresh one).
    const url = this.settings.serverUrl;
    const key = this.settings.playerKeys[url]?.key;
    const client = this.existingKeyClient(url);
    if (!client || key === undefined) return;
    const send = (): void => void client.deletePosition().then((r) => this.noteResult('live map', r));
    // A POST /v1/live still in flight with this key could land after the DELETE and put the marker
    // back: the DELETE goes out once the key's writes in flight have settled (as forgetKey does).
    const inFlight = [...(this.pendingWrites.get(key) ?? [])];
    if (inFlight.length === 0) send();
    else void Promise.allSettled(inFlight).then(send);
  }

  private noteResult(what: string, r: OnlineResult<unknown>): void {
    const before = this.lastError;
    if (r.ok) this.lastError = null;
    else {
      this.lastError = `${what}: ${r.error}${r.message ? ` (${r.message})` : ''}`;
      this.opts.log(`[online] ${this.lastError}`);
    }
    if (before !== this.lastError) this.push();
  }

  private push(): void {
    this.opts.onUpdate(this.getSettings());
  }
}
