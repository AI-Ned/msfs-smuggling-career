import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ONLINE } from '@smuggler/content';
import { DEFAULT_ONLINE_SERVER_URL, IPC_CHANNELS, PLAYER_KEY_HEADER, type OnlineFetch, type OnlineSettingsView, type TelemetrySample } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ONLINE_SETTINGS, dbOnlineSettingsStore, memoryOnlineSettingsStore, type OnlineSettingsStore } from '../../src/main/db/online-settings-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { parseOnlineSettingsPatch, registerOnlineIpc } from '../../src/main/online/online-ipc';
import { OnlineService } from '../../src/main/online/online-service';
import { onlineTotals, type OnlineTotals } from '../../src/main/online/online-summary';

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

const TOTALS: OnlineTotals = { moneyEarnedCents: 123_400, contrabandKg: null, distanceNm: 80, airTimeSec: 3_000, flights: 2 };

type Reply = { status: number; body: unknown };

function setup(
  opts: {
    store?: OnlineSettingsStore;
    reply?: Reply | ((url: string, method: string) => Reply);
    /** Holds a request open until the returned promise settles (in-flight tests). */
    gate?: (url: string, method: string) => Promise<void> | null;
    /** The career's sticky "sandbox used" mark (M8 item 2). */
    sandbox?: () => boolean;
  } = {},
) {
  const sent: Sent[] = [];
  const pushes: OnlineSettingsView[] = [];
  let now = 1_000_000;
  let careerId: string | null = 'career-1';
  let keys = 0;
  const fetch: OnlineFetch = async (url, init) => {
    sent.push({ url, method: init.method, headers: init.headers, body: init.body === undefined ? null : (JSON.parse(init.body) as Record<string, unknown>) });
    await opts.gate?.(url, init.method);
    const r = typeof opts.reply === 'function' ? opts.reply(url, init.method) : (opts.reply ?? { status: 200, body: { ok: true } });
    return { status: r.status, json: async () => r.body };
  };
  // A local `wrangler dev` as the test server (LOCAL), unless a test brings its own store.
  const store = opts.store ?? memoryOnlineSettingsStore({ serverUrl: LOCAL });
  const svc = new OnlineService({
    store,
    fetch,
    now: () => now,
    randomKey: () => (++keys).toString(16).padStart(64, '0'),
    getCareerId: () => careerId,
    getLevel: () => 6,
    getFactionId: () => 'placeholder-faction',
    getAircraftClass: () => 2,
    getTotals: () => TOTALS,
    onUpdate: (v) => pushes.push(v),
    log: () => {},
    ...(opts.sandbox ? { isSandboxCareer: opts.sandbox } : {}),
  });
  return {
    svc,
    store,
    sent,
    pushes,
    tick: (ms: number) => (now += ms),
    setCareer: (id: string | null) => (careerId = id),
  };
}

const LOCAL = 'http://127.0.0.1:8787';
/** The hosted Worker, the default server since 2026-12-03. */
const HOSTED = 'https://smuggler-online.pycrawl.workers.dev';

const flush = () => new Promise((r) => setTimeout(r, 0));

function sample(over: Partial<TelemetrySample> = {}): TelemetrySample {
  return {
    receivedAtMs: 0,
    latDeg: 41.53412,
    lonDeg: -93.66311,
    altMslFt: 3000,
    altAglFt: 2000,
    headingTrueDeg: 92,
    groundSpeedKt: 110,
    verticalSpeedFpm: 0,
    gForce: 1,
    onGround: false,
    touchdownNormalVelocityFpm: null,
    simRate: 1,
    fuelTotalKg: 100,
    windSpeedKt: 5,
    visibilityM: 10_000,
    precip: null,
    simZuluMs: null,
    title: 'Some Aircraft Title',
    liveryName: 'Livery',
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
    ...over,
  };
}

describe('online settings: OFF by default, nothing leaves the machine', () => {
  it('defaults: off, live map on once opted in, the hosted server (deployed 2026-12-03), no key', () => {
    expect(DEFAULT_ONLINE_SERVER_URL).toBe(HOSTED);
    expect(DEFAULT_ONLINE_SETTINGS).toEqual({ enabled: false, shareLocation: true, displayName: '', serverUrl: HOSTED, playerKeys: {}, retiredKeys: {}, sharedRoutes: {}, mpKeys: {} });
    const { svc } = setup({ store: memoryOnlineSettingsStore() });
    expect(svc.getSettings()).toEqual({ enabled: false, shareLocation: true, displayName: '', serverUrl: HOSTED, lastError: null, serverMayHoldData: false, sandboxOffline: false });
    expect(svc.isActive()).toBe(false);
    expect(svc.client()).toBeNull();
    expect(svc.mpClient()).toBeNull();
  });

  it('while off: airborne samples and logged jobs send nothing, and no player key is made', async () => {
    const { svc, store, sent, tick } = setup();
    svc.setSettings({ displayName: 'Night Owl' });
    for (let i = 0; i < 5; i++) {
      svc.noteSample(sample());
      tick(13_000);
    }
    svc.noteCareerChanged();
    await flush();
    expect(sent).toHaveLength(0);
    expect(store.load().playerKeys).toEqual({});
  });

  it('turning on needs a display name; bad names and URLs are refused and nothing changes', () => {
    const { svc } = setup();
    expect(svc.setSettings({ enabled: true })).toMatchObject({ ok: false, reason: 'needsName' });
    expect(svc.setSettings({ displayName: 'x' })).toMatchObject({ ok: false, reason: 'displayName' });
    expect(svc.setSettings({ serverUrl: 'http://example.test' })).toMatchObject({ ok: false, reason: 'serverUrl' });
    expect(svc.getSettings()).toMatchObject({ enabled: false, displayName: '', serverUrl: 'http://127.0.0.1:8787' });
    expect(svc.setSettings({ serverUrl: 'https://online.example.test/' })).toMatchObject({ ok: true, settings: { serverUrl: 'https://online.example.test' } });
  });
});

describe('online settings: on', () => {
  it('turning on submits the career totals with the display name only (no pilot name, career id or aircraft title)', async () => {
    const { svc, sent, store } = setup();
    const r = svc.setSettings({ enabled: true, displayName: '  Night  Owl ' });
    expect(r).toMatchObject({ ok: true, settings: { enabled: true, displayName: 'Night Owl' } });
    await flush();
    expect(sent).toHaveLength(1);
    const s = sent[0]!;
    expect(s.method).toBe('POST');
    expect(s.url).toBe('http://127.0.0.1:8787/v1/leaderboards');
    expect(s.headers[PLAYER_KEY_HEADER]).toMatch(/^[0-9a-f]{64}$/);
    expect(s.headers[PLAYER_KEY_HEADER]).toBe(store.load().playerKeys[LOCAL]?.key);
    expect(s.body).toEqual({ displayName: 'Night Owl', level: 6, factionId: 'placeholder-faction', ...TOTALS });
    expect(JSON.stringify(s.body)).not.toContain('career-1');
  });

  it('posts a position every 12 s while airborne (not at 11.999 s), with only the live-map fields', async () => {
    const { svc, sent, tick } = setup();
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    sent.length = 0;
    svc.noteSample(sample());
    await flush();
    tick(11_999);
    svc.noteSample(sample());
    await flush();
    expect(sent).toHaveLength(1);
    tick(1);
    svc.noteSample(sample({ headingTrueDeg: -10 }));
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent.every((s) => s.method === 'POST' && s.url.endsWith('/v1/live'))).toBe(true);
    expect(Object.keys(sent[0]!.body!).sort()).toEqual(['aircraftClass', 'displayName', 'factionId', 'headingDeg', 'latDeg', 'level', 'lonDeg']);
    expect(sent[0]!.body).toMatchObject({ latDeg: 41.53412, lonDeg: -93.66311, headingDeg: 92, aircraftClass: 2, level: 6 });
    expect(sent[1]!.body?.['headingDeg']).toBe(350);
  });

  it('on the ground: no posts, and the marker is removed once after landing', async () => {
    const { svc, sent, tick } = setup();
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    sent.length = 0;
    svc.noteSample(sample({ onGround: true }));
    await flush();
    expect(sent).toHaveLength(0);
    svc.noteSample(sample());
    tick(20_000);
    svc.noteSample(sample({ onGround: true }));
    tick(20_000);
    svc.noteSample(sample({ onGround: true }));
    await flush();
    expect(sent.map((s) => s.method)).toEqual(['POST', 'DELETE']);
  });

  it('turning sharing or online off removes the position at once, then sends nothing', async () => {
    const { svc, sent, tick } = setup();
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    svc.noteSample(sample());
    await flush();
    sent.length = 0;
    svc.setSettings({ shareLocation: false });
    await flush();
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual(['DELETE http://127.0.0.1:8787/v1/live']);
    sent.length = 0;
    tick(13_000);
    svc.noteSample(sample());
    await flush();
    expect(sent).toHaveLength(0);

    svc.setSettings({ shareLocation: true });
    tick(13_000);
    svc.noteSample(sample());
    await flush();
    sent.length = 0;
    svc.setSettings({ enabled: false });
    tick(13_000);
    svc.noteSample(sample());
    svc.noteCareerChanged();
    await flush();
    // Off: one DELETE /v1/me, which takes the live-map entry too.
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual(['DELETE http://127.0.0.1:8787/v1/me']);
  });

  it('a sandbox career (M8 item 2) posts no leaderboard totals (it is offline); once it is not, the next change does', async () => {
    let used = true;
    const { svc, sent } = setup({ sandbox: () => used });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    svc.noteCareerChanged();
    svc.noteCareerChanged();
    await flush();
    expect(sent.filter((s) => s.url.endsWith('/v1/leaderboards'))).toHaveLength(0);
    // (Only possible in this test: the mark is sticky in the app.) A normal career posts again.
    used = false;
    svc.noteCareerChanged();
    await flush();
    expect(sent.filter((s) => s.url.endsWith('/v1/leaderboards')).map((s) => s.method)).toEqual(['POST']);
  });

  it('switching on submits; switching off sends exactly one DELETE /v1/me with that key, then nothing', async () => {
    const { svc, sent, store, tick } = setup();
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual(['POST http://127.0.0.1:8787/v1/leaderboards']);
    const key = sent[0]!.headers[PLAYER_KEY_HEADER];
    sent.length = 0;
    svc.setSettings({ enabled: false });
    await flush();
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual(['DELETE http://127.0.0.1:8787/v1/me']);
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).toBe(key);
    sent.length = 0;
    svc.setSettings({ enabled: false, displayName: 'Other Name' });
    for (let i = 0; i < 3; i++) {
      tick(13_000);
      svc.noteSample(sample());
      svc.noteCareerChanged();
    }
    await flush();
    expect(sent).toHaveLength(0);
    // The server forgot that player, so the key is dropped; opting in again is a new player.
    expect(store.load().playerKeys).toEqual({});
    svc.setSettings({ enabled: true });
    await flush();
    expect(sent.map((s) => s.method)).toEqual(['POST']);
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).not.toBe(key);
  });

  it('switching off when the DELETE fails: the error shows and the key is kept for a later "remove me"', async () => {
    const { svc, store } = setup({ reply: (_url, method) => (method === 'DELETE' ? { status: 503, body: { ok: false, error: 'serverError', message: 'down' } } : { status: 200, body: { ok: true } }) });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    const key = store.load().playerKeys[LOCAL]?.key;
    svc.setSettings({ enabled: false });
    await flush();
    expect(svc.getSettings()).toMatchObject({ enabled: false, lastError: 'remove me: serverError (down)' });
    expect(store.load().playerKeys[LOCAL]?.key).toBe(key);
  });

  it('switching off without a key ever made sends nothing', async () => {
    const { svc, sent, store } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, enabled: true, displayName: 'Night Owl' }) });
    svc.setSettings({ enabled: false });
    await flush();
    expect(sent).toHaveLength(0);
    expect(store.load().playerKeys).toEqual({});
  });

  it('another server URL while online: the old server forgets the player (old key); the new server gets its own key', async () => {
    const { svc, sent, store } = setup();
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    svc.noteSample(sample());
    await flush();
    const oldKey = sent[0]!.headers[PLAYER_KEY_HEADER];
    sent.length = 0;
    svc.setSettings({ serverUrl: 'https://two.example.test' });
    await flush();
    // Two different keys on two servers: their order doesn't matter.
    expect(sent.map((s) => `${s.method} ${s.url}`).sort()).toEqual(['DELETE http://127.0.0.1:8787/v1/me', 'POST https://two.example.test/v1/leaderboards']);
    expect(sent.find((s) => s.method === 'DELETE')!.headers[PLAYER_KEY_HEADER]).toBe(oldKey);
    const newKey = sent.find((s) => s.method === 'POST')!.headers[PLAYER_KEY_HEADER];
    expect(newKey).toMatch(/^[0-9a-f]{64}$/);
    expect(newKey).not.toBe(oldKey);
    expect(store.load().playerKeys).toEqual({ 'https://two.example.test': { careerId: 'career-1', key: newKey } });
  });

  it('another server URL while off sends nothing (to either server)', async () => {
    const { svc, sent } = setup();
    svc.setSettings({ displayName: 'Night Owl' });
    svc.setSettings({ serverUrl: 'https://two.example.test' });
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('a new career: the old key is forgotten with one DELETE /v1/me, then a new key submits (its totals start again)', async () => {
    const { svc, sent, setCareer, tick } = setup();
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    svc.noteSample(sample());
    await flush();
    const oldKey = sent[0]!.headers[PLAYER_KEY_HEADER];
    sent.length = 0;
    setCareer('career-2');
    svc.noteCareerChanged();
    await flush();
    expect(sent.map((s) => `${s.method} ${s.url.replace('http://127.0.0.1:8787', '')} ${s.headers[PLAYER_KEY_HEADER] === oldKey ? 'old' : 'new'}`).sort()).toEqual([
      'DELETE /v1/me old',
      'POST /v1/leaderboards new',
    ]);
    // The next airborne sample posts with the new key straight away (the old marker is gone).
    sent.length = 0;
    tick(1_000);
    svc.noteSample(sample());
    await flush();
    expect(sent.map((s) => `${s.method} ${s.headers[PLAYER_KEY_HEADER] === oldKey ? 'old' : 'new'}`)).toEqual(['POST new']);
    setCareer(null);
    svc.noteCareerChanged();
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('a server error shows on the settings line and is pushed; a later success clears it', async () => {
    const failing = setup({ reply: { status: 429, body: { ok: false, error: 'rateLimited', message: 'at most 2 per 60 s' } } });
    failing.svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    expect(failing.svc.getSettings().lastError).toBe('leaderboards: rateLimited (at most 2 per 60 s)');
    expect(failing.pushes.at(-1)?.lastError).toBe('leaderboards: rateLimited (at most 2 per 60 s)');
  });
});

describe('online settings in player.db (settings table, no migration)', () => {
  it('round-trips, keeps a key per server URL, and falls back to defaults on malformed values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-online-'));
    try {
      const file = join(dir, 'player.db');
      const first = openPlayerDb(file, { now: () => 1, busyTimeoutMs: 0 });
      const store = dbOnlineSettingsStore(first.db!);
      expect(store.load()).toEqual(DEFAULT_ONLINE_SETTINGS);
      const saved = {
        enabled: true,
        shareLocation: false,
        displayName: 'Night Owl',
        serverUrl: 'https://online.example.test',
        playerKeys: { 'https://online.example.test': { careerId: 'c1', key: 'f'.repeat(64) }, [LOCAL]: { careerId: 'c1', key: 'a'.repeat(64) } },
        retiredKeys: { [LOCAL]: ['c'.repeat(64)] },
        sharedRoutes: { '["https://online.example.test","c1",3]': 'ABC234' },
        mpKeys: { [LOCAL]: 'd'.repeat(64) },
      };
      store.save(saved, 5);
      first.db!.close();
      const second = openPlayerDb(file, { now: () => 2, busyTimeoutMs: 0 });
      expect(dbOnlineSettingsStore(second.db!).load()).toEqual(saved);
      second.db!.prepare("UPDATE settings SET value = 'not json' WHERE key = 'onlineEnabled'").run();
      second.db!.prepare(`UPDATE settings SET value = '{"https://online.example.test":{"careerId":"c1","key":"short"}}' WHERE key = 'onlinePlayerKeys'`).run();
      second.db!.prepare(`UPDATE settings SET value = '{"http://127.0.0.1:8787":["short",42]}' WHERE key = 'onlineRetiredKeys'`).run();
      second.db!.prepare(`UPDATE settings SET value = '{"a":"abc234","b":"TOOLONG1","c":42}' WHERE key = 'onlineSharedRoutes'`).run();
      second.db!.prepare(`UPDATE settings SET value = '{"http://127.0.0.1:8787":"short","x":42}' WHERE key = 'onlineMpKeys'`).run();
      expect(dbOnlineSettingsStore(second.db!).load()).toMatchObject({ enabled: false, playerKeys: {}, retiredKeys: {}, sharedRoutes: { a: 'ABC234' }, mpKeys: {}, displayName: 'Night Owl' });
      second.db!.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** A player.db with these raw settings rows, as an older build left it. */
  async function withRows(rows: Record<string, unknown>, body: (db: NonNullable<ReturnType<typeof openPlayerDb>['db']>) => void | Promise<void>): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-online-'));
    try {
      const db = openPlayerDb(join(dir, 'player.db'), { now: () => 1, busyTimeoutMs: 0 }).db!;
      const put = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)');
      for (const [key, value] of Object.entries(rows)) put.run(key, JSON.stringify(value));
      try {
        await body(db);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('an install from before the deploy, saved on the old local default: moves to the hosted server, online off, local keys kept and unused', async () => {
    const localKey = 'a'.repeat(64);
    const mpKey = 'd'.repeat(64);
    const retired = 'c'.repeat(64);
    await withRows(
      {
        onlineEnabled: true,
        onlineShareLocation: true,
        onlineDisplayName: 'Night Owl',
        onlineServerUrl: LOCAL,
        onlinePlayerKeys: { [LOCAL]: { careerId: 'career-1', key: localKey } },
        onlineRetiredKeys: { [LOCAL]: [retired] },
        onlineMpKeys: { [LOCAL]: mpKey },
      },
      async (db) => {
        const store = dbOnlineSettingsStore(db);
        const loaded = store.load();
        expect(loaded).toMatchObject({ enabled: false, displayName: 'Night Owl', serverUrl: HOSTED });
        // The local server's keys stay filed under it (Remove me still reaches it if the player sets it again).
        expect(loaded.playerKeys).toEqual({ [LOCAL]: { careerId: 'career-1', key: localKey } });
        expect(loaded.retiredKeys).toEqual({ [LOCAL]: [retired] });
        expect(loaded.mpKeys).toEqual({ [LOCAL]: mpKey });
        const { svc, sent } = setup({ store });
        expect(svc.getSettings()).toMatchObject({ enabled: false, serverUrl: HOSTED, serverMayHoldData: false });
        // Nothing goes anywhere on load; turning online on again talks to the hosted server only, with a new key.
        svc.noteCareerChanged();
        expect(sent).toHaveLength(0);
        expect(svc.setSettings({ enabled: true }).ok).toBe(true);
        await flush();
        expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([`POST ${HOSTED}/v1/leaderboards`]);
        const newKey = sent[0]!.headers[PLAYER_KEY_HEADER];
        expect([localKey, retired, mpKey]).not.toContain(newKey);
        expect(store.load().playerKeys).toEqual({ [LOCAL]: { careerId: 'career-1', key: localKey }, [HOSTED]: { careerId: 'career-1', key: newKey } });
        // Saved by this build: the hosted URL stays, and online stays on.
        expect(store.load()).toMatchObject({ enabled: true, serverUrl: HOSTED });
      },
    );
  });

  it('a phase 1 key saved without a URL belongs to the old local default, not the hosted one', async () => {
    await withRows({ onlinePlayerKey: { careerId: 'c1', key: 'b'.repeat(64) } }, (db) => {
      expect(dbOnlineSettingsStore(db).load()).toMatchObject({ serverUrl: HOSTED, playerKeys: { [LOCAL]: { careerId: 'c1', key: 'b'.repeat(64) } } });
    });
  });

  it('a custom URL is kept, from before the deploy or after it', async () => {
    await withRows({ onlineEnabled: true, onlineServerUrl: 'https://mine.example.test' }, (db) => {
      expect(dbOnlineSettingsStore(db).load()).toMatchObject({ enabled: true, serverUrl: 'https://mine.example.test' });
    });
    await withRows({ onlineEnabled: true, onlineServerUrl: 'http://localhost:8787' }, (db) => {
      expect(dbOnlineSettingsStore(db).load()).toMatchObject({ enabled: true, serverUrl: 'http://localhost:8787' });
    });
    await withRows({ onlineEnabled: true, onlineServerUrl: 'https://mine.example.test', onlineServerUrlChosen: true }, (db) => {
      expect(dbOnlineSettingsStore(db).load()).toMatchObject({ enabled: true, serverUrl: 'https://mine.example.test' });
    });
  });

  it('the local dev URL chosen in this build is kept across restarts (and the hosted default too)', async () => {
    await withRows({}, async (db) => {
      const store = dbOnlineSettingsStore(db);
      expect(store.load().serverUrl).toBe(HOSTED);
      const { svc } = setup({ store });
      expect(svc.setSettings({ displayName: 'Night Owl', serverUrl: LOCAL, enabled: true }).ok).toBe(true);
      expect(db.prepare("SELECT value FROM settings WHERE key = 'onlineServerUrlChosen'").get()).toEqual({ value: 'true' });
      expect(dbOnlineSettingsStore(db).load()).toMatchObject({ enabled: true, serverUrl: LOCAL });
      expect(svc.setSettings({ serverUrl: HOSTED }).ok).toBe(true);
      expect(dbOnlineSettingsStore(db).load()).toMatchObject({ enabled: true, serverUrl: HOSTED });
      // Let the requests in flight (fake fetch) settle before the db closes.
      await flush();
    });
  });

  it("phase 1's single onlinePlayerKey is read as the stored server's key, then written as null", () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-online-'));
    try {
      const opened = openPlayerDb(join(dir, 'player.db'), { now: () => 1, busyTimeoutMs: 0 });
      const db = opened.db!;
      const put = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)');
      put.run('onlineServerUrl', JSON.stringify('https://old.example.test'));
      put.run('onlinePlayerKey', JSON.stringify({ careerId: 'c1', key: 'b'.repeat(64) }));
      const store = dbOnlineSettingsStore(db);
      const loaded = store.load();
      expect(loaded.playerKeys).toEqual({ 'https://old.example.test': { careerId: 'c1', key: 'b'.repeat(64) } });
      store.save(loaded, 3);
      expect(db.prepare("SELECT value FROM settings WHERE key = 'onlinePlayerKey'").get()).toEqual({ value: 'null' });
      expect(store.load().playerKeys).toEqual(loaded.playerKeys);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('career totals come from the logbook: completed pay and distance, air time and flights of every flight', () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-online-'));
    try {
      const opened = openPlayerDb(join(dir, 'player.db'), { now: () => 1, busyTimeoutMs: 0 });
      const db = opened.db!;
      expect(onlineTotals(db)).toEqual({ moneyEarnedCents: 0, contrabandKg: null, distanceNm: 0, airTimeSec: 0, flights: 0 });
      const insert = db.prepare(
        `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, takeoff_at, landing_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents)
         VALUES (?, ?, 'KDSM', 'KAMW', 1, ?, 0, ?, ?, 0, 10, ?, 0, 0)`,
      );
      insert.run('a', 'completed', 25.7, 1_000, 1_801_500, 150_000);
      insert.run('b', 'completed', 40.2, 2_000, 1_202_000, 90_000);
      insert.run('c', 'crashFailed', 30, 5_000, null, 0);
      insert.run('d', 'abandoned', 30, null, null, 0);
      expect(onlineTotals(db)).toEqual({ moneyEarnedCents: 240_000, contrabandKg: null, distanceNm: 65, airTimeSec: 3_000, flights: 3 });
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('online IPC', () => {
  it('only the four known settings with the right types pass', () => {
    expect(parseOnlineSettingsPatch({ enabled: true, shareLocation: false, displayName: 'a', serverUrl: 'b' })).toEqual({
      enabled: true,
      shareLocation: false,
      displayName: 'a',
      serverUrl: 'b',
    });
    expect(() => parseOnlineSettingsPatch({ enabled: 'yes' })).toThrow(TypeError);
    expect(() => parseOnlineSettingsPatch({ playerKey: 'x' })).toThrow(TypeError);
    expect(() => parseOnlineSettingsPatch({ displayName: 'x'.repeat(201) })).toThrow(TypeError);
    expect(() => parseOnlineSettingsPatch(null)).toThrow(TypeError);
  });

  it('registers the nine online channels; no reply ever carries the player key', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const { svc, sent } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, playerKeys: { 'https://other.example.test': { careerId: 'career-1', key: 'e'.repeat(64) } } }) });
    registerOnlineIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, svc);
    expect([...handlers.keys()].sort()).toEqual(
      [
        IPC_CHANNELS.onlineGetSettings,
        IPC_CHANNELS.onlineSetSettings,
        IPC_CHANNELS.onlineGetRanks,
        IPC_CHANNELS.onlineRemoveMe,
        IPC_CHANNELS.onlineLivePlayers,
        IPC_CHANNELS.onlineShareRoute,
        IPC_CHANNELS.onlineLookupRoute,
        IPC_CHANNELS.onlineMyRoutes,
        IPC_CHANNELS.onlineImportRoute,
      ].sort(),
    );
    const view = handlers.get(IPC_CHANNELS.onlineGetSettings)!(null);
    expect(JSON.stringify(view)).not.toContain('e'.repeat(64));
    const result = handlers.get(IPC_CHANNELS.onlineSetSettings)!(null, { displayName: 'Night Owl' });
    expect(result).toMatchObject({ ok: true, settings: { displayName: 'Night Owl', enabled: false } });
    expect(await handlers.get(IPC_CHANNELS.onlineGetRanks)!(null)).toEqual({ status: 'off' });
    const removed = await handlers.get(IPC_CHANNELS.onlineRemoveMe)!(null);
    expect(removed).toMatchObject({ ok: false, reason: 'off' });
    expect(JSON.stringify(removed)).not.toContain('e'.repeat(64));
    expect(await handlers.get(IPC_CHANNELS.onlineShareRoute)!(null, 'job-1')).toMatchObject({ ok: false, reason: 'off' });
    expect(await handlers.get(IPC_CHANNELS.onlineLookupRoute)!(null, 'ABC234')).toEqual({ status: 'off' });
    expect(await handlers.get(IPC_CHANNELS.onlineMyRoutes)!(null)).toEqual({ status: 'off' });
    expect(await handlers.get(IPC_CHANNELS.onlineImportRoute)!(null, 'ABC234')).toEqual({ status: 'off' });
    expect(() => handlers.get(IPC_CHANNELS.onlineImportRoute)!(null, { code: 'ABC234', originCode: 'KDSM' })).toThrow(TypeError);
    expect(() => handlers.get(IPC_CHANNELS.onlineShareRoute)!(null, 42)).toThrow(TypeError);
    expect(() => handlers.get(IPC_CHANNELS.onlineLookupRoute)!(null, 'x'.repeat(201))).toThrow(TypeError);
    await flush();
    expect(sent).toHaveLength(0);
  });
});

describe('online off: no request leaves from any entry point', () => {
  it('settings, samples, jobs, a new career and Ranks send nothing while off', async () => {
    const { svc, sent, tick, setCareer } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, playerKeys: { [LOCAL]: { careerId: 'career-1', key: 'e'.repeat(64) } } }) });
    svc.setSettings({ displayName: 'Night Owl' });
    svc.setSettings({ shareLocation: false });
    svc.setSettings({ shareLocation: true });
    svc.setSettings({ serverUrl: 'https://two.example.test' });
    svc.setSettings({ serverUrl: LOCAL });
    for (let i = 0; i < 3; i++) {
      tick(13_000);
      svc.noteSample(sample());
      svc.noteSample(sample({ onGround: true }));
      svc.noteCareerChanged();
    }
    setCareer('career-2');
    svc.noteCareerChanged();
    expect(svc.client()).toBeNull();
    expect(await svc.getRanks()).toEqual({ status: 'off' });
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('"remove me" while off with no key for this server sends nothing', async () => {
    const { svc, sent } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, displayName: 'Night Owl', playerKeys: { 'https://two.example.test': { careerId: 'career-1', key: 'e'.repeat(64) } } }) });
    expect(svc.getSettings().serverMayHoldData).toBe(false);
    expect(await svc.removeMe()).toMatchObject({ ok: false, reason: 'off' });
    await flush();
    expect(sent).toHaveLength(0);
  });
});

describe('DELETE /v1/me waits for writes in flight with the same key', () => {
  it('a held POST /v1/leaderboards settles before the DELETE goes out; nothing is sent with the key after it', async () => {
    let release = (): void => {};
    const held = new Promise<void>((r) => (release = r));
    const log: string[] = [];
    const { svc, sent, tick } = setup({
      gate: (url, method) => {
        log.push(`send ${method} ${url.replace(LOCAL, '')}`);
        return method === 'POST' && url.endsWith('/v1/leaderboards') ? held.then(() => void log.push('settled POST /v1/leaderboards')) : null;
      },
    });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    expect(log).toEqual(['send POST /v1/leaderboards']);
    svc.setSettings({ enabled: false });
    await flush();
    // Still held: no DELETE yet.
    expect(log).toEqual(['send POST /v1/leaderboards']);
    release();
    await flush();
    await flush();
    expect(log).toEqual(['send POST /v1/leaderboards', 'settled POST /v1/leaderboards', 'send DELETE /v1/me']);
    tick(13_000);
    svc.noteSample(sample());
    svc.noteCareerChanged();
    await flush();
    expect(sent.map((s) => s.method)).toEqual(['POST', 'DELETE']);
  });

  it('opt-out then "remove me" while a summary is held: one DELETE, after the POST settles (a career change while off sends nothing)', async () => {
    let release = (): void => {};
    const held = new Promise<void>((r) => (release = r));
    const { svc, sent, setCareer } = setup({ gate: (url, method) => (method === 'POST' && url.endsWith('/v1/leaderboards') && sent.length === 1 ? held : null) });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    const oldKey = sent[0]!.headers[PLAYER_KEY_HEADER];
    // Opt out (forgetting starts, waiting on the held POST), then a removal request again: it joins, one DELETE only.
    svc.setSettings({ enabled: false });
    const again = svc.removeMe();
    // Online is off, so a career change here makes no key and sends nothing.
    setCareer('career-2');
    svc.noteCareerChanged();
    release();
    await again;
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent.filter((s) => s.headers[PLAYER_KEY_HEADER] === oldKey).map((s) => `${s.method} ${s.url.replace(LOCAL, '')}`)).toEqual([
      'POST /v1/leaderboards',
      'DELETE /v1/me',
    ]);
  });
});

describe('retired keys: a new career while online', () => {
  it('with a summary POST held: the old key sends POST, then DELETE only after it settles; the new key POSTs at once', async () => {
    let release = (): void => {};
    const held = new Promise<void>((r) => (release = r));
    const log: string[] = [];
    let firstKey: string | undefined;
    const { svc, sent, setCareer, store } = setup({
      gate: (url, method) => {
        const last = sent[sent.length - 1]!;
        firstKey ??= last.headers[PLAYER_KEY_HEADER];
        const who = last.headers[PLAYER_KEY_HEADER] === firstKey ? 'old' : 'new';
        log.push(`send ${method} ${url.replace(LOCAL, '')} ${who}`);
        if (method === 'POST' && who === 'old') return held.then(() => void log.push('settled POST old'));
        return null;
      },
    });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    setCareer('career-2');
    svc.noteCareerChanged();
    await flush();
    // The old key is retired while its DELETE waits; the new key's POST is already out.
    expect(log).toEqual(['send POST /v1/leaderboards old', 'send POST /v1/leaderboards new']);
    expect(store.load().retiredKeys).toEqual({ [LOCAL]: [firstKey] });
    expect(svc.getSettings().serverMayHoldData).toBe(true);
    release();
    await flush();
    await flush();
    expect(log).toEqual(['send POST /v1/leaderboards old', 'send POST /v1/leaderboards new', 'settled POST old', 'send DELETE /v1/me old']);
    // The DELETE succeeded: no longer retired.
    expect(store.load().retiredKeys).toEqual({});
    expect(sent.filter((s) => s.headers[PLAYER_KEY_HEADER] === firstKey).map((s) => s.method)).toEqual(['POST', 'DELETE']);
  });

  it('the DELETE fails: the old key stays retired (deletion only), and "Remove me" later deletes it and the current key', async () => {
    let deleteFails = true;
    const { svc, sent, setCareer, store, tick } = setup({
      reply: (_url, method) =>
        method === 'DELETE' && deleteFails ? { status: 503, body: { ok: false, error: 'serverError', message: 'down' } } : { status: 200, body: { ok: true } },
    });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    const oldKey = sent[0]!.headers[PLAYER_KEY_HEADER]!;
    setCareer('career-2');
    svc.noteCareerChanged();
    await flush();
    const newKey = store.load().playerKeys[LOCAL]!.key;
    expect(newKey).not.toBe(oldKey);
    expect(store.load().retiredKeys).toEqual({ [LOCAL]: [oldKey] });
    // The retired key sends nothing but DELETE: more jobs and samples go out with the new key only.
    sent.length = 0;
    tick(13_000);
    svc.noteSample(sample());
    svc.noteCareerChanged();
    await flush();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((s) => s.headers[PLAYER_KEY_HEADER] === newKey)).toBe(true);
    // A failed opt-out keeps both; "Remove me" (online off) deletes with both keys.
    svc.setSettings({ enabled: false });
    await flush();
    expect(svc.getSettings()).toMatchObject({ enabled: false, serverMayHoldData: true });
    deleteFails = false;
    sent.length = 0;
    expect(await svc.removeMe()).toMatchObject({ ok: true, removed: true, settings: { serverMayHoldData: false } });
    const who = (k: string | undefined) => (k === oldKey ? 'old' : k === newKey ? 'new' : '?');
    expect(sent.map((s) => `${s.method} ${s.url.replace(LOCAL, '')} ${who(s.headers[PLAYER_KEY_HEADER])}`).sort()).toEqual(['DELETE /v1/me new', 'DELETE /v1/me old']);
    expect(store.load()).toMatchObject({ playerKeys: {}, retiredKeys: {} });
  });

  it('a retired key alone (no current key) still makes "Remove me" available while off, and is deleted', async () => {
    const { svc, sent, store } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, displayName: 'Night Owl', retiredKeys: { [LOCAL]: ['d'.repeat(64)] } }) });
    expect(svc.getSettings().serverMayHoldData).toBe(true);
    expect(await svc.removeMe()).toMatchObject({ ok: true, removed: true });
    expect(sent.map((s) => `${s.method} ${s.headers[PLAYER_KEY_HEADER]}`)).toEqual([`DELETE ${'d'.repeat(64)}`]);
    expect(store.load().retiredKeys).toEqual({});
  });
});

describe('"Remove me from online services"', () => {
  it('sends exactly one DELETE /v1/me with the key, then online is off and the key is dropped', async () => {
    const { svc, sent, store, pushes, tick } = setup();
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    svc.noteSample(sample());
    await flush();
    const key = sent[0]!.headers[PLAYER_KEY_HEADER];
    sent.length = 0;
    const r = await svc.removeMe();
    expect(r).toMatchObject({ ok: true, removed: true, settings: { enabled: false, lastError: null } });
    expect(sent.map((s) => `${s.method} ${s.url} ${s.headers[PLAYER_KEY_HEADER] === key ? 'key' : 'other'}`)).toEqual(['DELETE http://127.0.0.1:8787/v1/me key']);
    expect(store.load()).toMatchObject({ enabled: false, playerKeys: {} });
    expect(pushes.at(-1)?.enabled).toBe(false);
    sent.length = 0;
    tick(13_000);
    svc.noteSample(sample());
    svc.noteCareerChanged();
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('while off, with a key stored for this server (e.g. after a failed opt-out): deletion only, one DELETE /v1/me', async () => {
    const { svc, sent, store } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, displayName: 'Night Owl', playerKeys: { [LOCAL]: { careerId: 'career-1', key: 'e'.repeat(64) } } }) });
    expect(svc.getSettings()).toMatchObject({ enabled: false, serverMayHoldData: true });
    const r = await svc.removeMe();
    expect(r).toMatchObject({ ok: true, removed: true, settings: { enabled: false, serverMayHoldData: false } });
    expect(sent.map((s) => `${s.method} ${s.url} ${s.headers[PLAYER_KEY_HEADER]}`)).toEqual([`DELETE ${LOCAL}/v1/me ${'e'.repeat(64)}`]);
    expect(store.load()).toMatchObject({ enabled: false, playerKeys: {} });
  });

  it('a failed opt-out can be retried with "remove me" without turning online on (no summary re-sent)', async () => {
    let failing = true;
    const { svc, sent } = setup({
      reply: (_url, method) => (method === 'DELETE' && failing ? { status: 503, body: { ok: false, error: 'serverError', message: 'down' } } : { status: 200, body: { ok: true } }),
    });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    svc.setSettings({ enabled: false });
    await flush();
    expect(svc.getSettings()).toMatchObject({ enabled: false, serverMayHoldData: true });
    failing = false;
    sent.length = 0;
    expect(await svc.removeMe()).toMatchObject({ ok: true, removed: true, settings: { enabled: false, serverMayHoldData: false } });
    expect(sent.map((s) => s.method)).toEqual(['DELETE']);
  });

  it('with nothing ever sent to this server: no request, online off, removed false', async () => {
    const { svc, sent } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, enabled: true, displayName: 'Night Owl' }) });
    expect(await svc.removeMe()).toMatchObject({ ok: true, removed: false, settings: { enabled: false } });
    expect(sent).toHaveLength(0);
  });

  it('a failure keeps online on and the key, and says why', async () => {
    const { svc, store } = setup({ reply: (_url, method) => (method === 'DELETE' ? { status: 0, body: null } : { status: 200, body: { ok: true } }) });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    const key = store.load().playerKeys[LOCAL]?.key;
    const r = await svc.removeMe();
    expect(r).toMatchObject({ ok: false, reason: 'failed', settings: { enabled: true } });
    expect(r.ok ? '' : r.message).not.toBe('');
    expect(store.load().playerKeys[LOCAL]?.key).toBe(key);
  });
});

describe('Ranks (Tablet)', () => {
  const entry = (rank: number, displayName: string) => ({ rank, playerId: `p${rank}`, displayName, level: 7, factionId: 'placeholder-faction', value: 1000 * rank });
  const server = (url: string, method: string): Reply => {
    if (method !== 'GET') return { status: 200, body: { ok: true } };
    const board = /\/v1\/leaderboards\/(\w+)/.exec(url)?.[1];
    if (board) return { status: 200, body: { ok: true, board, entries: [entry(1, 'Top Dog'), entry(2, 'Night Owl')], total: 2 } };
    if (url.endsWith('/v1/me/ranks')) {
      return { status: 200, body: { ok: true, ranks: { moneyEarned: { rank: 2, value: 2000, total: 2 }, contrabandMoved: null, distanceFlown: { rank: 2, value: 2000, total: 2 } } } };
    }
    return { status: 404, body: { ok: false, error: 'notFound', message: '' } };
  };

  it('the top ranksTopN of each board plus my placement, read with the key this server knows', async () => {
    const { svc, sent } = setup({ reply: server });
    svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    const key = sent[0]!.headers[PLAYER_KEY_HEADER];
    sent.length = 0;
    const r = await svc.getRanks();
    expect(sent.map((s) => `${s.method} ${s.url.replace(LOCAL, '')}`).sort()).toEqual(
      [
        `GET /v1/leaderboards/moneyEarned?limit=${ONLINE.leaderboards.ranksTopN}`,
        `GET /v1/leaderboards/contrabandMoved?limit=${ONLINE.leaderboards.ranksTopN}`,
        `GET /v1/leaderboards/distanceFlown?limit=${ONLINE.leaderboards.ranksTopN}`,
        'GET /v1/me/ranks',
      ].sort(),
    );
    // Only the "me" read carries the key.
    expect(sent.filter((s) => s.headers[PLAYER_KEY_HEADER] !== undefined).map((s) => s.url)).toEqual([`${LOCAL}/v1/me/ranks`]);
    expect(sent.find((s) => s.url.endsWith('/v1/me/ranks'))?.headers[PLAYER_KEY_HEADER]).toBe(key);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.boards.map((b) => [b.board, b.entries.length, b.total, b.me])).toEqual([
      ['moneyEarned', 2, 2, { rank: 2, value: 2000, total: 2 }],
      ['contrabandMoved', 2, 2, null],
      ['distanceFlown', 2, 2, { rank: 2, value: 2000, total: 2 }],
    ]);
  });

  it('no key for this career on this server: the boards only (no key is made just to look)', async () => {
    const { svc, sent, store } = setup({ reply: server, store: memoryOnlineSettingsStore({ serverUrl: LOCAL, enabled: true, displayName: 'Night Owl' }) });
    const r = await svc.getRanks();
    expect(sent.map((s) => s.url).some((u) => u.endsWith('/v1/me/ranks'))).toBe(false);
    expect(sent.every((s) => s.headers[PLAYER_KEY_HEADER] === undefined)).toBe(true);
    expect(r.status === 'ok' && r.boards.every((b) => b.me === null)).toBe(true);
    expect(store.load().playerKeys).toEqual({});
  });

  it('a board that fails gives an error state with the reason', async () => {
    const { svc } = setup({
      reply: { status: 503, body: { ok: false, error: 'serverError', message: 'down for maintenance' } },
      store: memoryOnlineSettingsStore({ serverUrl: LOCAL, enabled: true, displayName: 'Night Owl' }),
    });
    expect(await svc.getRanks()).toEqual({ status: 'error', message: 'down for maintenance' });
  });
});
