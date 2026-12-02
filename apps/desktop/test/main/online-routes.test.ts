import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, ONLINE } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  haversineNm,
  M_PER_NM,
  normaliseRouteCode,
  PLAYER_KEY_HEADER,
  TUTORIAL_JOB_ID,
  type BoardJob,
  type Debrief,
  type ImportedRouteJob,
  type ImportRouteFailure,
  type LatLon,
  type LogbookEntry,
  type OnlineFetch,
  type RouteInfo,
  type RouteStanding,
} from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import { describe, expect, it } from 'vitest';
import type { RunCommit } from '../../src/main/db/career-store';
import { memoryOnlineSettingsStore, sharedRouteKey, type OnlineSettingsStore } from '../../src/main/db/online-settings-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { playerIdOfKey } from '../../src/main/online/live-view';
import { OnlineService } from '../../src/main/online/online-service';
import { routeResultOf } from '../../src/main/online/route-result';
import { RunService } from '../../src/main/run/run-service';
import { isShareableJobId, shareableFlight, type ShareableFlight } from '../../src/main/online/route-share';

// Shared routes in main (M9 2c-i): online:shareRoute(jobId), online:lookupRoute(code), online:myRoutes().

const LOCAL = 'http://127.0.0.1:8787';
const MY_KEY = 'a'.repeat(64);
const OTHER_CAREER_KEY = 'd'.repeat(64);
const NEW_KEY = 'c'.repeat(64);

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

type Reply = { status: number; body: unknown };

const route = (over: Partial<RouteInfo> = {}): RouteInfo => ({
  code: 'ABC234',
  originCode: 'KDSM',
  destinationCode: 'KMKC',
  distanceNm: 167,
  createdBy: 'Night Owl',
  createdAtMs: 1_000,
  ...over,
});

const standing = (rank: number, playerId: string): RouteStanding => ({
  rank,
  playerId,
  displayName: `Pilot ${rank}`,
  score: 1000 - rank,
  airTimeSec: 3600 + rank,
  fuelUsedKg: 80,
  landingFpm: 120,
});

const FLIGHT: ShareableFlight = { logbookId: 7, originCode: 'KDSM', destinationCode: 'KMKC', distanceNm: 167 };

function setup(
  opts: {
    store?: OnlineSettingsStore;
    reply?: Reply | ((url: string, method: string) => Reply);
    /** Holds a request open until the returned promise settles; null lets it through. */
    gate?: (url: string, method: string) => Promise<void> | null;
    flight?: ShareableFlight | null;
    outside?: readonly string[] | null;
    /** The board's answer to a pin (default: pinned, inside the regions). */
    pin?: { ok: false; reason: ImportRouteFailure } | { ok: true; outsideRegions: boolean };
    /** The career's sticky "sandbox used" mark (M8 item 2). */
    sandbox?: boolean;
  } = {},
) {
  const sent: Sent[] = [];
  const flightAsked: string[] = [];
  const pinned: { code: string; originCode: string; destinationCode: string }[] = [];
  const logs: string[] = [];
  const fetch: OnlineFetch = async (url, init) => {
    sent.push({ url, method: init.method, headers: init.headers, body: init.body === undefined ? null : (JSON.parse(init.body) as Record<string, unknown>) });
    await opts.gate?.(url, init.method);
    const r = typeof opts.reply === 'function' ? opts.reply(url, init.method) : (opts.reply ?? { status: 200, body: { ok: true, route: route(), created: true } });
    return { status: r.status, json: async () => r.body };
  };
  const store = opts.store ?? memoryOnlineSettingsStore({ enabled: true, displayName: 'Night Owl', serverUrl: LOCAL, playerKeys: { [LOCAL]: { careerId: 'career-1', key: MY_KEY } } });
  const outside = opts.outside === undefined ? [] : opts.outside;
  const svc = new OnlineService({
    store,
    fetch,
    now: () => 50_000,
    randomKey: () => NEW_KEY,
    getCareerId: () => 'career-1',
    getLevel: () => 6,
    getFactionId: () => null,
    getAircraftClass: () => null,
    getTotals: () => null,
    onUpdate: () => {},
    log: (m) => logs.push(m),
    importRoute: (r) => {
      pinned.push(r);
      const pin = opts.pin ?? { ok: true, outsideRegions: false };
      if (!pin.ok) return pin;
      const imported: ImportedRouteJob = { code: r.code, job: { id: `route:${r.code}:${r.originCode}:${r.destinationCode}:1` } as BoardJob, outsideRegions: pin.outsideRegions };
      return { ok: true, imported };
    },
    getShareableFlight: (jobId) => {
      flightAsked.push(jobId);
      return opts.flight === undefined ? FLIGHT : opts.flight;
    },
    getRegions: () => (outside === null ? null : { isInUnlockedRegion: (code) => !outside.includes(code) }),
    isSandboxCareer: () => opts.sandbox ?? false,
  });
  return { svc, store, sent, flightAsked, pinned, logs };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('normaliseRouteCode (shared with the server)', () => {
  it('trims and upper-cases; exactly codeLength characters of the alphabet', () => {
    expect(ONLINE.routes.codeLength).toBe(6);
    expect(normaliseRouteCode('  abc234 ', ONLINE.routes)).toBe('ABC234');
    for (const bad of ['ABC23', 'ABC2345', 'ABC0O1', 'ABCI23', 'ABC L2', '', 42, null, undefined, 'ÄBC234']) {
      expect(normaliseRouteCode(bad, ONLINE.routes), String(bad)).toBeNull();
    }
  });
});

describe('route-share: which flight SHARE ROUTE shares', () => {
  it('never the tutorial or a trade sale', () => {
    expect(isShareableJobId(TUTORIAL_JOB_ID)).toBe(false);
    expect(isShareableJobId('trade:owned-1:KMKC:5')).toBe(false);
    expect(isShareableJobId('')).toBe(false);
    expect(isShareableJobId('job-1')).toBe(true);
  });

  // Airport positions as airports.db would give them (approximate; only consistency matters here).
  const AIRPORTS: Record<string, LatLon> = {
    KDSM: { latDeg: 41.534, lonDeg: -93.663 },
    KMKC: { latDeg: 39.123, lonDeg: -94.593 },
    KAMW: { latDeg: 41.992, lonDeg: -93.622 },
    KOMA: { latDeg: 41.303, lonDeg: -95.894 },
    KCID: { latDeg: 41.885, lonDeg: -91.711 },
  };
  const positionOf = (code: string): LatLon | null => AIRPORTS[code] ?? null;
  const direct = (a: string, b: string) => Math.round(haversineNm(AIRPORTS[a]!, AIRPORTS[b]!));

  function withLogbook(fn: (db: import('better-sqlite3').Database) => void): void {
    const dir = mkdtempSync(join(tmpdir(), 'route-share-'));
    try {
      const { db } = openPlayerDb(join(dir, 'player.db'), { now: () => 1, busyTimeoutMs: 0 });
      fn(db!);
      db!.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const INSERT = `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents,
       crash_penalty_cents, pickup_code, diverted, original_destination_code, template_id, template_name)
     VALUES (?, ?, ?, ?, 1, ?, 0, 0, 0, 0, 0, 0, ?, ?, ?, ?, ?)`;

  it('the latest completed logbook entry of the job, with the direct airports.db distance', () => {
    withLogbook((db) => {
      const insert = db.prepare(INSERT);
      insert.run('job-1', 'completed', 'KDSM', 'KMKC', 166.6, null, 0, null, null, null);
      insert.run('job-2', 'crashFailed', 'KDSM', 'KOMA', 100, null, 0, null, null, null);
      insert.run('job-3', 'opFailed', 'KDSM', 'KOMA', 100, null, 0, null, null, null);
      insert.run('job-4', 'pickupMissing', 'KDSM', 'KOMA', 100, null, 0, null, null, null);
      insert.run(TUTORIAL_JOB_ID, 'completed', 'KDSM', 'KAMW', 25, null, 0, null, null, null);
      insert.run('trade:o1:KOMA:9', 'completed', 'KDSM', 'KOMA', 100, null, 0, null, null, null);
      expect(shareableFlight(db, 'job-1', positionOf)).toEqual({ logbookId: 1, originCode: 'KDSM', destinationCode: 'KMKC', distanceNm: direct('KDSM', 'KMKC') });
      for (const id of ['job-2', 'job-3', 'job-4', 'job-9', TUTORIAL_JOB_ID, 'trade:o1:KOMA:9']) expect(shareableFlight(db, id, positionOf), id).toBeNull();
    });
  });

  it('a pickup run: origin → destination direct, not the job distance via the pickup', () => {
    withLogbook((db) => {
      // Flown KDSM → KCID (pickup) → KMKC: the job distance counts the dog-leg.
      const viaPickup = haversineNm(AIRPORTS['KDSM']!, AIRPORTS['KCID']!) + haversineNm(AIRPORTS['KCID']!, AIRPORTS['KMKC']!);
      db.prepare(INSERT).run('job-p', 'completed', 'KDSM', 'KMKC', viaPickup, 'KCID', 0, null, null, null);
      const f = shareableFlight(db, 'job-p', positionOf);
      expect(f).toMatchObject({ originCode: 'KDSM', destinationCode: 'KMKC', distanceNm: direct('KDSM', 'KMKC') });
      expect(f!.distanceNm).toBeLessThan(Math.round(viaPickup));
    });
  });

  it('a diverted run: the airport actually reached, at its direct distance (not the original job distance)', () => {
    withLogbook((db) => {
      // Booked KDSM → KMKC (167 nm), diverted to KOMA.
      db.prepare(INSERT).run('job-d', 'completed', 'KDSM', 'KOMA', 166.6, null, 1, 'KMKC', null, null);
      expect(shareableFlight(db, 'job-d', positionOf)).toMatchObject({ originCode: 'KDSM', destinationCode: 'KOMA', distanceNm: direct('KDSM', 'KOMA') });
      expect(direct('KDSM', 'KOMA')).not.toBe(167);
    });
  });

  it('[D] pending user: a completed special operation is never shared; nor a route with an unknown airport', () => {
    withLogbook((db) => {
      const insert = db.prepare(INSERT);
      insert.run('op-1', 'completed', 'KDSM', 'KMKC', 166.6, null, 0, null, 'patron-op-1', 'Night Drop');
      insert.run('job-x', 'completed', 'KDSM', 'XX99', 50, null, 0, null, null, null);
      expect(shareableFlight(db, 'op-1', positionOf)).toBeNull();
      expect(shareableFlight(db, 'job-x', positionOf)).toBeNull();
    });
  });
});

describe('online:shareRoute', () => {
  it('online off: nothing is sent and the logbook is not even read', async () => {
    const { svc, sent, flightAsked } = setup({ store: memoryOnlineSettingsStore({ displayName: 'Night Owl', serverUrl: LOCAL }) });
    expect(await svc.shareRoute('job-1')).toEqual({ ok: false, reason: 'off', message: '' });
    await flush();
    expect(sent).toHaveLength(0);
    expect(flightAsked).toHaveLength(0);
  });

  it('the tutorial, trade sales and runs without a completed entry are refused, with nothing sent', async () => {
    const { svc, sent, flightAsked } = setup();
    expect(await svc.shareRoute(TUTORIAL_JOB_ID)).toMatchObject({ ok: false, reason: 'notShareable' });
    expect(await svc.shareRoute('trade:o1:KOMA:9')).toMatchObject({ ok: false, reason: 'notShareable' });
    // Excluded kinds never reach the logbook lookup.
    expect(flightAsked).toEqual([]);
    const noEntry = setup({ flight: null });
    expect(await noEntry.svc.shareRoute('job-2')).toMatchObject({ ok: false, reason: 'notShareable' });
    expect(noEntry.flightAsked).toEqual(['job-2']);
    await flush();
    expect(sent).toHaveLength(0);
    expect(noEntry.sent).toHaveLength(0);
  });

  it('one POST per logbook entry, with what main read and the display name; a repeat reuses the code; no key in any reply', async () => {
    const { svc, store, sent } = setup();
    const first = await svc.shareRoute('job-1');
    expect(first).toEqual({ ok: true, code: 'ABC234', reused: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: `${LOCAL}/v1/routes`, method: 'POST' });
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).toBe(MY_KEY);
    // Only what the debrief shows (origin → destination) plus the job's distance and the display name.
    expect(sent[0]!.body).toEqual({ displayName: 'Night Owl', originCode: 'KDSM', destinationCode: 'KMKC', distanceNm: 167 });
    const again = await svc.shareRoute('job-1');
    expect(again).toEqual({ ok: true, code: 'ABC234', reused: true });
    expect(sent).toHaveLength(1);
    // Remembered in player.db's settings: a restart still reuses it.
    expect(store.load().sharedRoutes).toEqual({ [sharedRouteKey(LOCAL, 'career-1', 7)]: 'ABC234' });
    for (const r of [first, again]) expect(JSON.stringify(r)).not.toContain(MY_KEY);
  });

  it('two clicks while the first is on its way: one POST, the same code', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { svc, sent } = setup({ gate: () => gate });
    const a = svc.shareRoute('job-1');
    const b = svc.shareRoute('job-1');
    release();
    expect(await a).toMatchObject({ ok: true, code: 'ABC234' });
    expect(await b).toMatchObject({ ok: true, code: 'ABC234' });
    expect(sent).toHaveLength(1);
  });

  it('no key yet: the write path makes one (the first thing sent to this server)', async () => {
    const { svc, sent } = setup({ store: memoryOnlineSettingsStore({ enabled: true, displayName: 'Night Owl', serverUrl: LOCAL }) });
    expect(await svc.shareRoute('job-1')).toMatchObject({ ok: true });
    expect(sent.filter((s) => s.url.endsWith('/v1/routes'))[0]!.headers[PLAYER_KEY_HEADER]).toBe(NEW_KEY);
  });

  it('a failure is reported and not remembered: the next click tries again', async () => {
    let status = 503;
    const { svc, sent, store } = setup({ reply: () => (status === 200 ? { status, body: { ok: true, route: route(), created: true } } : { status, body: { ok: false, error: 'serverError', message: 'down' } }) });
    expect(await svc.shareRoute('job-1')).toEqual({ ok: false, reason: 'failed', message: 'down' });
    expect(svc.getSettings().lastError).toContain('routes');
    expect(store.load().sharedRoutes).toEqual({});
    status = 200;
    expect(await svc.shareRoute('job-1')).toEqual({ ok: true, code: 'ABC234', reused: false });
    expect(sent).toHaveLength(2);
    expect(svc.getSettings().lastError).toBeNull();
  });

  it('an untrusted reply: a bad code or another route is refused, not stored', async () => {
    for (const body of [
      { ok: true, route: route({ code: 'NOT-A-CODE' }), created: true },
      { ok: true, route: route({ destinationCode: 'KORD' }), created: true },
      { ok: true, route: 'nope', created: true },
    ]) {
      const { svc, store } = setup({ reply: { status: 200, body } });
      expect(await svc.shareRoute('job-1'), JSON.stringify(body)).toEqual({ ok: false, reason: 'failed', message: 'malformed reply' });
      expect(store.load().sharedRoutes).toEqual({});
    }
  });
});

describe('online:shareRoute and Remove me', () => {
  const DELETE_OK: Reply = { status: 200, body: { ok: true } };
  const reply = (_url: string, method: string): Reply => (method === 'DELETE' ? DELETE_OK : { status: 200, body: { ok: true, route: route(), created: true } });

  it('a share in flight when Remove me starts: the DELETE waits for that POST', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const { svc, sent } = setup({ reply, gate: (_url, method) => (method === 'POST' ? held : null) });
    const share = svc.shareRoute('job-1');
    await flush();
    const removing = svc.removeMe();
    await flush();
    expect(sent.map((s) => s.method)).toEqual(['POST']);
    release();
    expect(await share).toMatchObject({ ok: true, code: 'ABC234' });
    expect(await removing).toMatchObject({ ok: true, removed: true });
    expect(sent.map((s) => s.method)).toEqual(['POST', 'DELETE']);
  });

  it('a share clicked while the key is being forgotten sends nothing', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const { svc, sent, store } = setup({ reply, gate: (_url, method) => (method === 'DELETE' ? held : null) });
    const removing = svc.removeMe();
    await flush();
    expect(sent.map((s) => s.method)).toEqual(['DELETE']);
    expect(await svc.shareRoute('job-1')).toMatchObject({ ok: false, reason: 'failed' });
    expect(sent.map((s) => s.method)).toEqual(['DELETE']);
    expect(store.load().sharedRoutes).toEqual({});
    release();
    expect(await removing).toMatchObject({ ok: true });
    expect(sent.map((s) => s.method)).toEqual(['DELETE']);
  });

  it('once the server forgot the player, the codes shared there are forgotten too (other servers keep theirs)', async () => {
    const other = sharedRouteKey('https://other.example.test', 'career-1', 3);
    const store = memoryOnlineSettingsStore({
      enabled: true,
      displayName: 'Night Owl',
      serverUrl: LOCAL,
      playerKeys: { [LOCAL]: { careerId: 'career-1', key: MY_KEY } },
      sharedRoutes: { [other]: 'XYZ789' },
    });
    const { svc } = setup({ store, reply });
    expect(await svc.shareRoute('job-1')).toMatchObject({ ok: true });
    expect(Object.keys(store.load().sharedRoutes)).toHaveLength(2);
    expect(await svc.removeMe()).toMatchObject({ ok: true, removed: true });
    expect(store.load().sharedRoutes).toEqual({ [other]: 'XYZ789' });
  });
});

describe('online:lookupRoute', () => {
  const MY_ID = playerIdOfKey(MY_KEY);

  it('online off: nothing is sent', async () => {
    const { svc, sent } = setup({ store: memoryOnlineSettingsStore({ displayName: 'Night Owl', serverUrl: LOCAL }) });
    expect(await svc.lookupRoute('ABC234')).toEqual({ status: 'off' });
    expect(sent).toHaveLength(0);
  });

  it('a bad code is rejected before any request', async () => {
    const { svc, sent } = setup();
    for (const bad of ['ABC23', 'ABC0O1', '../me', 'ABC 23', '']) expect(await svc.lookupRoute(bad), bad).toEqual({ status: 'badCode' });
    expect(sent).toHaveLength(0);
  });

  it('a 404 is "not found" (and not an error on the settings line)', async () => {
    const { svc, sent } = setup({ reply: { status: 404, body: { ok: false, error: 'notFound', message: 'no such route code' } } });
    expect(await svc.lookupRoute(' abc234 ')).toEqual({ status: 'notFound' });
    expect(sent[0]).toMatchObject({ url: `${LOCAL}/v1/routes/ABC234`, method: 'GET' });
    expect(svc.getSettings().lastError).toBeNull();
  });

  it('keyless read: the route, the top networkTopN, the total and your place (rank of total)', async () => {
    const rows = Array.from({ length: 14 }, (_, i) => standing(i + 1, i === 11 ? MY_ID : `p${String(i).padStart(15, '0')}`));
    const { svc, sent } = setup({ reply: { status: 200, body: { ok: true, route: route(), standings: rows, total: 20 } } });
    const r = await svc.lookupRoute('abc234');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).toBeUndefined();
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.view.route).toEqual(route());
    expect(r.view.standings).toHaveLength(ONLINE.routes.networkTopN);
    expect(r.view.total).toBe(20);
    expect(r.view.me).toEqual({ rank: 12, of: 20 });
    expect(r.view.outsideRegions).toBe(false);
    expect(JSON.stringify(r)).not.toContain(MY_KEY);
  });

  it('no result of this player: me is null; another career\'s key does not count', async () => {
    const rows = [standing(1, playerIdOfKey(OTHER_CAREER_KEY))];
    const store = memoryOnlineSettingsStore({ enabled: true, displayName: 'Night Owl', serverUrl: LOCAL, playerKeys: { [LOCAL]: { careerId: 'career-0', key: OTHER_CAREER_KEY } } });
    const { svc } = setup({ store, reply: { status: 200, body: { ok: true, route: route(), standings: rows, total: 1 } } });
    const r = await svc.lookupRoute('ABC234');
    expect(r).toMatchObject({ status: 'ok', view: { me: null, total: 1 } });
  });

  it('outside the unlocked regions: a warning flag, the route still shows; no region data: no warning', async () => {
    const body = { ok: true, route: route(), standings: [], total: 0 };
    const outside = setup({ outside: ['KMKC'], reply: { status: 200, body } });
    expect(await outside.svc.lookupRoute('ABC234')).toMatchObject({ status: 'ok', view: { outsideRegions: true, standings: [], me: null } });
    const none = setup({ outside: null, reply: { status: 200, body } });
    expect(await none.svc.lookupRoute('ABC234')).toMatchObject({ status: 'ok', view: { outsideRegions: false } });
  });

  it('errors and malformed replies are error states', async () => {
    const down = setup({ reply: { status: 503, body: { ok: false, error: 'serverError', message: 'down' } } });
    expect(await down.svc.lookupRoute('ABC234')).toEqual({ status: 'error', message: 'down' });
    const bad = setup({ reply: { status: 200, body: { ok: true, route: route(), standings: 'x', total: 1 } } });
    expect(await bad.svc.lookupRoute('ABC234')).toEqual({ status: 'error', message: 'malformed reply' });
  });
});

describe('online:myRoutes', () => {
  it('no key for this server: no request, and no key is made', async () => {
    const store = memoryOnlineSettingsStore({ enabled: true, displayName: 'Night Owl', serverUrl: LOCAL });
    const { svc, sent } = setup({ store });
    expect(await svc.myRoutes()).toEqual({ status: 'noKey' });
    expect(sent).toHaveLength(0);
    expect(store.load().playerKeys).toEqual({});
  });

  it('a key of another career only: no request', async () => {
    const store = memoryOnlineSettingsStore({ enabled: true, displayName: 'Night Owl', serverUrl: LOCAL, playerKeys: { [LOCAL]: { careerId: 'career-0', key: OTHER_CAREER_KEY } } });
    const { svc, sent } = setup({ store });
    expect(await svc.myRoutes()).toEqual({ status: 'noKey' });
    expect(sent).toHaveLength(0);
  });

  it('online off: nothing is sent', async () => {
    const { svc, sent } = setup({ store: memoryOnlineSettingsStore({ displayName: 'Night Owl', serverUrl: LOCAL, playerKeys: { [LOCAL]: { careerId: 'career-1', key: MY_KEY } } }) });
    expect(await svc.myRoutes()).toEqual({ status: 'off' });
    expect(sent).toHaveLength(0);
  });

  it('with the existing key: GET /v1/me/routes, sanitised; the key never in the reply', async () => {
    const { svc, sent } = setup({ reply: { status: 200, body: { ok: true, routes: [route(), { code: 7 }, route({ code: 'xyz789', createdBy: null })] } } });
    const r = await svc.myRoutes();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: `${LOCAL}/v1/me/routes`, method: 'GET' });
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).toBe(MY_KEY);
    expect(r).toEqual({ status: 'ok', routes: [route(), route({ code: 'XYZ789', createdBy: null })] });
    expect(JSON.stringify(r)).not.toContain(MY_KEY);
  });
});

describe('online:importRoute (FLY THIS ROUTE)', () => {
  const STANDINGS = { ok: true, route: route(), standings: [], total: 0 };

  it('online off, or a bad code: nothing is sent and nothing is pinned', async () => {
    const off = setup({ store: memoryOnlineSettingsStore({ displayName: 'Night Owl', serverUrl: LOCAL }) });
    expect(await off.svc.importRoute('ABC234')).toEqual({ status: 'off' });
    const on = setup();
    for (const bad of ['ABC23', 'ABC0O1', 'KDSM>KMKC']) expect(await on.svc.importRoute(bad), bad).toEqual({ status: 'badCode' });
    expect([...off.sent, ...on.sent]).toHaveLength(0);
    expect([...off.pinned, ...on.pinned]).toHaveLength(0);
  });

  it('resolved from the code alone: one keyless GET, and the board gets the airports the server holds for that code', async () => {
    const { svc, sent, pinned } = setup({ reply: { status: 200, body: STANDINGS } });
    expect(await svc.importRoute(' abc234 ')).toEqual({ status: 'ok', code: 'ABC234', outsideRegions: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: `${LOCAL}/v1/routes/ABC234`, method: 'GET', body: null });
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).toBeUndefined();
    expect(pinned).toEqual([{ code: 'ABC234', originCode: 'KDSM', destinationCode: 'KMKC' }]);
  });

  it('never blocked by the regions: pinned with the warning', async () => {
    const { svc } = setup({ reply: { status: 200, body: STANDINGS }, pin: { ok: true, outsideRegions: true } });
    expect(await svc.importRoute('ABC234')).toEqual({ status: 'ok', code: 'ABC234', outsideRegions: true });
  });

  it('not found, errors, a reply for another code, and a route the board cannot fly', async () => {
    const missing = setup({ reply: { status: 404, body: { ok: false, error: 'notFound', message: 'no such route code' } } });
    expect(await missing.svc.importRoute('ABC234')).toEqual({ status: 'notFound' });
    const down = setup({ reply: { status: 503, body: { ok: false, error: 'serverError', message: 'down' } } });
    expect(await down.svc.importRoute('ABC234')).toEqual({ status: 'error', message: 'down' });
    const other = setup({ reply: { status: 200, body: { ...STANDINGS, route: route({ code: 'XYZ789' }) } } });
    expect(await other.svc.importRoute('ABC234')).toEqual({ status: 'error', message: 'malformed reply' });
    const unflyable = setup({ reply: { status: 200, body: STANDINGS }, pin: { ok: false, reason: 'noSuitableClass' } });
    expect(await unflyable.svc.importRoute('ABC234')).toEqual({ status: 'notFlyable', reason: 'noSuitableClass' });
    for (const s of [missing, down, other]) expect(s.pinned).toHaveLength(0);
  });
});

describe('route results (a completed shared-route flight)', () => {
  const JOB_ID = 'route:ABC234:KDSM:KMKC:5000';
  const entry = (over: Partial<LogbookEntry> = {}): LogbookEntry => ({
    jobId: JOB_ID,
    outcome: 'completed',
    originCode: 'KDSM',
    destinationCode: 'KMKC',
    tier: 1,
    distanceNm: 167,
    acceptedAtMs: 0,
    takeoffAtMs: 100_000,
    landingAtMs: 3_700_500,
    stopAtMs: 3_760_000,
    endedAtMs: 3_760_000,
    landingGrade: 'smooth',
    timeGrade: 'normal',
    fuelGrade: 'normal',
    vsFpm: 140,
    xp: 100,
    payoutUsd: 1000,
    debtRepaidUsd: 0,
    crashCause: null,
    crashPenaltyUsd: 0,
    ...over,
  });
  const debrief = (over: Partial<Debrief> = {}): Debrief => ({
    jobId: JOB_ID,
    originCode: 'KDSM',
    destinationCode: 'KMKC',
    completedAtMs: 3_760_000,
    baseXp: 100,
    rows: [
      { kind: 'fuel', grade: 'normal', burnKg: 84.5, expectedKg: 80, ratio: 1.06, bonus: 0, xp: 0 },
      { kind: 'time', grade: 'normal', airborneSec: 3412.7, benchmarkSec: 3500, bonus: 0, xp: 0 },
    ],
    totalXp: 100,
    cashUsd: 1000,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 1000,
    levelUp: null,
    aircraftWear: null,
    ...over,
  });
  /** One tracked, non-stop flight accepted at the origin. */
  const RUN = { forced: false, stopsEnRoute: 0, legs: 1 };
  const RESULT_REPLY: Reply = { status: 200, body: { ok: true, rank: 2, of: 5 } };
  const reply = (_url: string, method: string): Reply => (method === 'DELETE' ? { status: 200, body: { ok: true } } : RESULT_REPLY);

  it('routeResultOf: the debrief airborne time (not the wall clock), the graded fuel burn and the touchdown rate', () => {
    // Wall clock takeoff → landing is 3,600.5 s; the debrief's airborne time (sim time, pauses out) is what counts.
    expect(routeResultOf(entry(), debrief(), RUN)).toEqual({ code: 'ABC234', result: { airTimeSec: 3412, fuelUsedKg: 84.5, landingFpm: 140 } });
    expect(routeResultOf(entry({ vsFpm: -95 }), debrief(), RUN)?.result.landingFpm).toBe(95);
  });

  it('sim rate 2×: half the wall-clock time in the air still posts the debrief airborne time', () => {
    // At 2× the wall clock shows 1,800 s for a leg the sim flew in 3,600 s (runAirborneSec corrects for the rate).
    const fast = entry({ takeoffAtMs: 100_000, landingAtMs: 1_900_000 });
    const rows = debrief().rows.map((r) => (r.kind === 'time' ? { ...r, airborneSec: 3600 } : r));
    expect(routeResultOf(fast, debrief({ rows }), RUN)?.result.airTimeSec).toBe(3600);
  });

  it('never a forced run, a fuel stop or several legs, or an untracked leg', () => {
    expect(routeResultOf(entry(), debrief(), { ...RUN, forced: true })).toBeNull();
    expect(routeResultOf(entry(), debrief(), { ...RUN, stopsEnRoute: 1, legs: 2 })).toBeNull();
    expect(routeResultOf(entry(), debrief(), { ...RUN, legs: 2 })).toBeNull();
    expect(routeResultOf(entry(), debrief(), null)).toBeNull();
    // An untracked leg (slew, joined airborne, disconnect): runAirborneSec is null, so the time row has none.
    const untracked = debrief().rows.map((r) => (r.kind === 'time' ? { ...r, grade: 'notTimed' as const, airborneSec: null } : r));
    expect(routeResultOf(entry(), debrief({ rows: untracked }), RUN)).toBeNull();
    // A fuel grade that wasn't graded.
    const ungradedFuel = debrief().rows.map((r) => (r.kind === 'fuel' ? { ...r, grade: 'notGraded' as const } : r));
    expect(routeResultOf(entry(), debrief({ rows: ungradedFuel }), RUN)).toBeNull();
  });

  it('routeResultOf: nothing for other outcomes, other jobs, a flight taken elsewhere, or unmeasured values', () => {
    for (const outcome of ['crashFailed', 'abandoned', 'opFailed', 'pickupMissing'] as const) expect(routeResultOf(entry({ outcome }), debrief(), RUN), outcome).toBeNull();
    expect(routeResultOf(entry({ jobId: 'KDSM-3-0-KMKC' }), debrief({ jobId: 'KDSM-3-0-KMKC' }), RUN)).toBeNull();
    // A divert or heat call: logged at another destination.
    expect(routeResultOf(entry({ destinationCode: 'KOMA', diverted: true, originalDestinationCode: 'KMKC' }), debrief(), RUN)).toBeNull();
    expect(routeResultOf(entry(), null, RUN)).toBeNull();
    expect(routeResultOf(entry(), debrief({ jobId: 'other' }), RUN)).toBeNull();
    expect(routeResultOf(entry({ vsFpm: null }), debrief(), RUN)).toBeNull();
    const noBurn = debrief().rows.map((r) => (r.kind === 'fuel' ? { ...r, burnKg: null } : r));
    expect(routeResultOf(entry(), debrief({ rows: noBurn }), RUN)).toBeNull();
    expect(routeResultOf(entry(), debrief({ rows: [] }), RUN)).toBeNull();
  });

  it('one POST per completed logbook entry, through the key, with the display name; no key in what is logged', async () => {
    const { svc, sent, logs } = setup({ reply });
    svc.noteLoggedRun(entry(), debrief(), RUN);
    svc.noteLoggedRun(entry(), debrief(), RUN);
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: `${LOCAL}/v1/routes/ABC234/results`, method: 'POST' });
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).toBe(MY_KEY);
    expect(sent[0]!.body).toEqual({ displayName: 'Night Owl', airTimeSec: 3412, fuelUsedKg: 84.5, landingFpm: 140 });
    expect(logs.some((l) => l.includes('place 2 of 5'))).toBe(true);
    expect(logs.join('\n')).not.toContain(MY_KEY);
    // A later flight of the same route is another entry: another POST.
    svc.noteLoggedRun(entry({ jobId: 'route:ABC234:KDSM:KMKC:9000', endedAtMs: 9_000_000 }), debrief({ jobId: 'route:ABC234:KDSM:KMKC:9000' }), RUN);
    await flush();
    expect(sent).toHaveLength(2);
  });

  it('no POST for a forced run, a fuel stop or an untracked leg', async () => {
    const { svc, sent } = setup({ reply });
    svc.noteLoggedRun(entry(), debrief(), { ...RUN, forced: true });
    svc.noteLoggedRun(entry({ endedAtMs: 1 }), debrief(), { ...RUN, stopsEnRoute: 1, legs: 2 });
    const untracked = debrief().rows.map((r) => (r.kind === 'time' ? { ...r, grade: 'notTimed' as const, airborneSec: null } : r));
    svc.noteLoggedRun(entry({ endedAtMs: 2 }), debrief({ rows: untracked }), RUN);
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('no POST for other outcomes, other jobs, or while online is off', async () => {
    const on = setup({ reply });
    for (const outcome of ['crashFailed', 'abandoned', 'opFailed', 'pickupMissing'] as const) on.svc.noteLoggedRun(entry({ outcome }), debrief(), RUN);
    on.svc.noteLoggedRun(entry({ jobId: 'KDSM-3-0-KMKC' }), debrief({ jobId: 'KDSM-3-0-KMKC' }), RUN);
    const off = setup({ reply, store: memoryOnlineSettingsStore({ displayName: 'Night Owl', serverUrl: LOCAL, playerKeys: { [LOCAL]: { careerId: 'career-1', key: MY_KEY } } }) });
    off.svc.noteLoggedRun(entry(), debrief(), RUN);
    await flush();
    expect(on.sent).toHaveLength(0);
    expect(off.sent).toHaveLength(0);
  });

  it('no route-standing POST from a sandbox career (M8 item 2; it is offline)', async () => {
    const { svc, sent } = setup({ reply, sandbox: true });
    svc.noteLoggedRun(entry(), debrief(), RUN);
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('Remove me during a submission: the DELETE waits for it', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const { svc, sent } = setup({ reply, gate: (_url, method) => (method === 'POST' ? held : null) });
    svc.noteLoggedRun(entry(), debrief(), RUN);
    await flush();
    const removing = svc.removeMe();
    await flush();
    expect(sent.map((s) => s.method)).toEqual(['POST']);
    release();
    expect(await removing).toMatchObject({ ok: true, removed: true });
    expect(sent.map((s) => s.method)).toEqual(['POST', 'DELETE']);
  });

  it('a flight logged while the key is being forgotten sends nothing', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const { svc, sent } = setup({ reply, gate: (_url, method) => (method === 'DELETE' ? held : null) });
    const removing = svc.removeMe();
    await flush();
    svc.noteLoggedRun(entry(), debrief(), RUN);
    await flush();
    expect(sent.map((s) => s.method)).toEqual(['DELETE']);
    release();
    await removing;
    expect(sent.map((s) => s.method)).toEqual(['DELETE']);
  });
  it('Normal mode: a crash away from the destination, then a clean flight completes: two legs, nothing posted', async () => {
    // SYNTHETIC fixtures (tools/telemetry-fixtures/synthetic) through the real FlightTracker and RunService.
    const fixtures = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
    const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(fixtures, `${name}.json`), 'utf8')));
    const crash = load('hard-crash-900fpm-2.7g');
    const clean = load('normal-butter');
    const nmPerDeg = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
    const first = crash.samples[0]!;
    const last = crash.samples[crash.samples.length - 1]!;
    // The destination is 10 nm north of where the crash stops: beyond the Normal-mode penalty radius, so the job stays on.
    const offsetNm = 10;
    expect(offsetNm).toBeGreaterThan(balance.crash.normalPenaltyRadiusNm);
    const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
    const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: last.latDeg! + offsetNm / nmPerDeg, lonDeg: last.lonDeg! };
    const jobId = 'route:ABC234:ZZOR:ZZDS:5000';
    const job: BoardJob = {
      id: jobId,
      slot: 0,
      starter: false,
      tier: 1,
      commodityId: 't1-herb-bales',
      cargoKg: 60,
      requiredClass: 1,
      origin,
      destination,
      distanceNm: haversineNm(origin, destination),
      payoutUsd: 512,
      xp: 30,
      payVariance: 1,
      validation: 'msfs',
      sharedRoute: { code: 'ABC234' },
    };
    const commits: RunCommit[] = [];
    const run = new RunService({
      board: { findJob: (id) => (id === jobId ? job : null), regenerate: () => {} },
      onUpdate: () => {},
      commit: (c) => commits.push(c),
      getCareerMode: () => 'normal',
    });
    const fly = (samples: TelemetryFixture['samples']) => {
      const tracker = new FlightTracker();
      for (const s of samples) run.noteTracker(s, tracker.update(s));
    };
    run.noteTracker(first, []);
    expect(run.accept(jobId).ok).toBe(true);
    fly(crash.samples);
    expect(run.getState().active).toMatchObject({ crashed: true, job: { id: jobId } });
    expect(run.getState().lastCrash).toMatchObject({ jobFailed: false, penaltyUsd: 0 });
    expect(commits.some((c) => c.logbook?.outcome === 'completed')).toBe(false);
    // The clean flight, moved 10 nm north and an hour later: it starts where the crash ended and stops at the destination.
    const laterMs = 3_600_000;
    fly(
      clean.samples.map((s) => ({
        ...s,
        latDeg: s.latDeg === null ? null : s.latDeg + offsetNm / nmPerDeg,
        receivedAtMs: s.receivedAtMs + laterMs,
        simZuluMs: s.simZuluMs === null ? null : s.simZuluMs + laterMs,
      })),
    );
    const done = commits.find((c) => c.logbook?.outcome === 'completed');
    expect(done?.logbook?.jobId).toBe(jobId);
    expect(done?.routeRun).toEqual({ forced: false, stopsEnRoute: 0, legs: 2 });
    const logged = done!.logbook!;
    const facts = done!.routeRun!;
    const d = run.getState().lastDebrief;
    // Two legs is the only reason: the same flight counted as one leg would post.
    expect(routeResultOf(logged, d, { ...facts, legs: 1 })).not.toBeNull();
    expect(routeResultOf(logged, d, facts)).toBeNull();
    const { svc, sent } = setup({ reply });
    svc.noteLoggedRun(logged, d, facts);
    await flush();
    expect(sent).toHaveLength(0);
  });
});
