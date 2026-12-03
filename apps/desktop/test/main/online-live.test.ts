import { webcrypto } from 'node:crypto';
import { ONLINE } from '@smuggler/content';
import { IPC_CHANNELS, PLAYER_KEY_HEADER, type LivePlayer, type OnlineFetch } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { memoryOnlineSettingsStore, type OnlineSettingsStore } from '../../src/main/db/online-settings-store';
import { normaliseViewBBox, playerIdOfKey } from '../../src/main/online/live-view';
import { registerOnlineIpc } from '../../src/main/online/online-ipc';
import { OnlineService } from '../../src/main/online/online-service';

// The Map tab's live layer in main (M9 2b): online:livePlayers(bbox).

const LOCAL = 'http://127.0.0.1:8787';
const MY_KEY = 'a'.repeat(64);
const RETIRED_KEY = 'b'.repeat(64);

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
}

const player = (playerId: string, over: Partial<LivePlayer> = {}): LivePlayer => ({
  playerId,
  displayName: `Pilot ${playerId.slice(0, 4)}`,
  latDeg: 41.5,
  lonDeg: -93.6,
  headingDeg: 90,
  level: 7,
  factionId: null,
  aircraftClass: 2,
  ageSec: 3,
  ...over,
});

function setup(opts: { store?: OnlineSettingsStore; players?: unknown[]; status?: number; body?: unknown } = {}) {
  const sent: Sent[] = [];
  // A fake clock: sleeping advances it (the live view's minimum gap).
  let now = 5_000;
  const sleeps: number[] = [];
  const fetch: OnlineFetch = async (url, init) => {
    sent.push({ url, method: init.method, headers: init.headers });
    const body = opts.body ?? { ok: true, players: opts.players ?? [], expirySec: 90 };
    return { status: opts.status ?? 200, json: async () => body };
  };
  const svc = new OnlineService({
    store: opts.store ?? memoryOnlineSettingsStore({ serverUrl: LOCAL, enabled: true, displayName: 'Night Owl' }),
    fetch,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    randomKey: () => 'c'.repeat(64),
    getCareerId: () => 'career-1',
    getLevel: () => 6,
    getFactionId: () => null,
    getAircraftClass: () => null,
    getTotals: () => null,
    onUpdate: () => {},
    log: () => {},
  });
  return { svc, sent, sleeps, tick: (ms: number) => (now += ms) };
}

const BOX = { west: -100, south: 30, east: -80, north: 50 };

describe('online:livePlayers in main', () => {
  it('online off: "off" and no request', async () => {
    const { svc, sent } = setup({ store: memoryOnlineSettingsStore({ serverUrl: LOCAL, displayName: 'Night Owl', playerKeys: { [LOCAL]: { careerId: 'career-1', key: MY_KEY } } }) });
    expect(await svc.livePlayers(BOX)).toEqual({ status: 'off' });
    expect(sent).toHaveLength(0);
  });

  it('online on: exactly one GET per refresh, with the bbox and no player key (even when one is stored)', async () => {
    const { svc, sent, tick } = setup({
      store: memoryOnlineSettingsStore({ serverUrl: LOCAL, enabled: true, displayName: 'Night Owl', playerKeys: { [LOCAL]: { careerId: 'career-1', key: MY_KEY } } }),
      players: [player('1111222233334444')],
    });
    const r = await svc.livePlayers(BOX);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'GET', url: `${LOCAL}/v1/live?bbox=-100,30,-80,50` });
    expect(sent[0]!.headers[PLAYER_KEY_HEADER]).toBeUndefined();
    expect(r).toEqual({ status: 'ok', players: [player('1111222233334444')], fetchedAtMs: 5_000 });
    tick(ONLINE.liveMap.viewerMinGapMs);
    await svc.livePlayers(BOX);
    expect(sent).toHaveLength(2);
  });

  it("leaves out the player's own entries (current and retired keys)", async () => {
    const mine = playerIdOfKey(MY_KEY);
    const retired = playerIdOfKey(RETIRED_KEY);
    const { svc } = setup({
      store: memoryOnlineSettingsStore({
        enabled: true,
        displayName: 'Night Owl',
        serverUrl: LOCAL,
        playerKeys: { [LOCAL]: { careerId: 'career-1', key: MY_KEY } },
        retiredKeys: { [LOCAL]: [RETIRED_KEY] },
      }),
      players: [player(mine), player('1111222233334444'), player(retired)],
    });
    const r = await svc.livePlayers(BOX);
    expect(r.status === 'ok' && r.players.map((p) => p.playerId)).toEqual(['1111222233334444']);
  });

  it(`never returns more than maxPlayersPerView (${ONLINE.liveMap.maxPlayersPerView})`, async () => {
    const many = Array.from({ length: ONLINE.liveMap.maxPlayersPerView + 7 }, (_, i) => player(i.toString(16).padStart(16, '0')));
    const { svc } = setup({ players: many });
    const r = await svc.livePlayers(BOX);
    expect(r.status === 'ok' && r.players.length).toBe(ONLINE.liveMap.maxPlayersPerView);
  });

  it('a server error gives the error state (with the reason)', async () => {
    const { svc } = setup({ status: 503, body: { ok: false, error: 'serverError', message: 'down' } });
    expect(await svc.livePlayers(BOX)).toEqual({ status: 'error', message: 'down' });
  });

  it("the player id matches the server's derivation (SHA-256 of smuggler-player:<key>, 16 hex chars)", async () => {
    const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(`smuggler-player:${MY_KEY}`));
    const hex = Buffer.from(digest).toString('hex').slice(0, 16);
    expect(playerIdOfKey(MY_KEY)).toBe(hex);
  });
});

describe('the live view bbox ([D] antimeridian: wrap into -180..180; west > east crosses it)', () => {
  it('passes a normal box through', () => {
    expect(normaliseViewBBox({ west: -100, south: 30, east: -80, north: 50 })).toEqual({ west: -100, south: 30, east: -80, north: 50 });
  });

  it('clamps latitude to ±90', () => {
    expect(normaliseViewBBox({ west: -10, south: -95, east: 10, north: 120 })).toEqual({ west: -10, south: -90, east: 10, north: 90 });
  });

  it('a view 360° or wider becomes the whole world', () => {
    expect(normaliseViewBBox({ west: -250, south: -80, east: 250, north: 80 })).toEqual({ west: -180, south: -80, east: 180, north: 80 });
    expect(normaliseViewBBox({ west: -180, south: 0, east: 180, north: 1 })).toEqual({ west: -180, south: 0, east: 180, north: 1 });
  });

  it('a view past ±180 wraps, giving west > east across the antimeridian', () => {
    expect(normaliseViewBBox({ west: 170, south: -20, east: 190, north: 0 })).toEqual({ west: 170, south: -20, east: -170, north: 0 });
    expect(normaliseViewBBox({ west: -190, south: -20, east: -170, north: 0 })).toEqual({ west: 170, south: -20, east: -170, north: 0 });
  });

  it('rejects anything that is not four finite numbers with south ≤ north', () => {
    for (const bad of [null, [], 'x', {}, { west: 0, south: 0, east: 1 }, { west: Number.NaN, south: 0, east: 1, north: 1 }, { west: 0, south: 0, east: Infinity, north: 1 }, { west: '0', south: 0, east: 1, north: 1 }, { west: 0, south: 10, east: 1, north: 5 }]) {
      expect(() => normaliseViewBBox(bad), JSON.stringify(bad)).toThrow(TypeError);
    }
  });
});

describe('online:livePlayers IPC', () => {
  it('normalises the argument before the service sees it, and refuses a bad one', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const seen: unknown[] = [];
    registerOnlineIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        getSettings: () => {
          throw new Error('not used');
        },
        setSettings: () => {
          throw new Error('not used');
        },
        getRanks: () => Promise.reject(new Error('not used')),
        removeMe: () => Promise.reject(new Error('not used')),
        shareRoute: () => Promise.reject(new Error('not used')),
        lookupRoute: () => Promise.reject(new Error('not used')),
        myRoutes: () => Promise.reject(new Error('not used')),
        importRoute: () => Promise.reject(new Error('not used')),
        livePlayers: async (bbox) => {
          seen.push(bbox);
          return { status: 'off' };
        },
      },
    );
    const handle = handlers.get(IPC_CHANNELS.onlineLivePlayers)!;
    expect(await handle(null, { west: 170, south: -95, east: 190, north: 10 })).toEqual({ status: 'off' });
    expect(seen).toEqual([{ west: 170, south: -90, east: -170, north: 10 }]);
    expect(() => handle(null, { west: 0, south: 0, east: 1 })).toThrow(TypeError);
    expect(seen).toHaveLength(1);
  });
});

describe('live view: untrusted replies and the minimum gap', () => {
  it('rebuilds each player from its known fields; drops bad ones; trims long names', async () => {
    const long = 'N'.repeat(200);
    const { svc } = setup({
      players: [
        { ...player('aaaa000000000001'), extra: 'dropped field', displayName: long },
        { ...player('aaaa000000000002'), latDeg: 91 },
        { ...player('aaaa000000000003'), lonDeg: -181 },
        { ...player('aaaa000000000004'), headingDeg: Number.NaN },
        { ...player('aaaa000000000005'), level: 'high' },
        { ...player('aaaa000000000006'), playerId: 42 },
        'not an object',
        null,
        { ...player('aaaa000000000007'), headingDeg: -90, factionId: 'Not A Slug!', aircraftClass: 9, ageSec: -5 },
      ],
    });
    const r = await svc.livePlayers(BOX);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.players.map((p) => p.playerId)).toEqual(['aaaa000000000001', 'aaaa000000000007']);
    expect(r.players[0]!.displayName).toBe('N'.repeat(ONLINE.displayName.maxLength));
    expect(Object.keys(r.players[0]!).sort()).toEqual(['ageSec', 'aircraftClass', 'displayName', 'factionId', 'headingDeg', 'latDeg', 'level', 'lonDeg', 'playerId']);
    expect(r.players[1]).toMatchObject({ headingDeg: 270, factionId: null, aircraftClass: null, ageSec: 0 });
  });

  it('a reply whose players is not a list is an error state', async () => {
    const { svc } = setup({ body: { ok: true, players: 'lots', expirySec: 90 } });
    expect(await svc.livePlayers(BOX)).toEqual({ status: 'error', message: 'malformed reply' });
  });

  it(`at most one read per ${ONLINE.liveMap.viewerMinGapMs} ms: a call inside the gap waits, and calls meanwhile share one read of the latest area`, async () => {
    const { svc, sent, sleeps, tick } = setup({ players: [player('1111222233334444')] });
    await svc.livePlayers(BOX);
    expect(sent).toHaveLength(1);
    tick(1_000);
    const a = svc.livePlayers(BOX);
    const b = svc.livePlayers({ west: 0, south: 0, east: 10, north: 10 });
    const [ra, rb] = await Promise.all([a, b]);
    expect(sleeps).toEqual([ONLINE.liveMap.viewerMinGapMs - 1_000]);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.url).toBe(`${LOCAL}/v1/live?bbox=0,0,10,10`);
    expect(ra).toEqual(rb);
    // After the gap: straight away, no wait.
    tick(ONLINE.liveMap.viewerMinGapMs);
    await svc.livePlayers(BOX);
    expect(sleeps).toHaveLength(1);
    expect(sent).toHaveLength(3);
  });

  it('a successful read clears the last server error', async () => {
    let fail = true;
    const sent: string[] = [];
    let now = 0;
    const svc = new OnlineService({
      store: memoryOnlineSettingsStore({ serverUrl: LOCAL, enabled: true, displayName: 'Night Owl' }),
      fetch: async (url) => {
        sent.push(url);
        return fail ? { status: 503, json: async () => ({ ok: false, error: 'serverError', message: 'down' }) } : { status: 200, json: async () => ({ ok: true, players: [], expirySec: 90 }) };
      },
      now: () => now,
      sleep: async (ms) => void (now += ms),
      randomKey: () => 'c'.repeat(64),
      getCareerId: () => 'career-1',
      getLevel: () => 1,
      getFactionId: () => null,
      getAircraftClass: () => null,
      getTotals: () => null,
      onUpdate: () => {},
      log: () => {},
    });
    await svc.livePlayers(BOX);
    expect(svc.getSettings().lastError).toBe('live map: serverError (down)');
    fail = false;
    now += ONLINE.liveMap.viewerMinGapMs;
    await svc.livePlayers(BOX);
    expect(svc.getSettings().lastError).toBeNull();
  });
});

describe('Ranks: untrusted replies', () => {
  it('entries are rebuilt and filtered; entries that are not a list give an error state', async () => {
    const good = { rank: 1, playerId: 'p1', displayName: 'Top Dog', level: 5, factionId: null, value: 100, junk: true };
    const bodyFor = (entries: unknown) => ({ ok: true, board: 'moneyEarned', entries, total: 'many' });
    const { svc } = setup({ body: bodyFor([good, { ...good, playerId: 'p2', rank: 0 }, { ...good, playerId: 'p3', value: -1 }, { ...good, playerId: 'p4', displayName: 7 }]) });
    const r = await svc.getRanks();
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.boards[0]!.entries).toEqual([{ rank: 1, playerId: 'p1', displayName: 'Top Dog', level: 5, factionId: null, value: 100 }]);
    expect(r.boards[0]!.total).toBe(1);
    const bad = setup({ body: bodyFor({ not: 'a list' }) });
    expect(await bad.svc.getRanks()).toEqual({ status: 'error', message: 'malformed reply' });
  });
});
