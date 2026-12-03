import { describe, expect, it } from 'vitest';
import {
  createOnlineClient,
  DEFAULT_ONLINE_SERVER_URL,
  isAllowedServerUrl,
  isLeaderboardId,
  isPlayerKey,
  LOCAL_DEV_SERVER_URL,
  normaliseDisplayName,
  PLAYER_KEY_HEADER,
  type OnlineFetch,
} from '../src/online';

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A fetch that records each request and answers with `reply`. */
function fakeFetch(reply: (sent: Sent) => { status: number; body: unknown } | Error): { fetch: OnlineFetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: OnlineFetch = async (url, init) => {
    const s: Sent = { url, method: init.method, headers: init.headers, body: init.body };
    sent.push(s);
    const r = reply(s);
    if (r instanceof Error) throw r;
    return { status: r.status, json: async () => r.body };
  };
  return { fetch, sent };
}

const KEY = 'ab'.repeat(32);

describe('online client', () => {
  it('sends the player key only on calls that need it, and JSON bodies', async () => {
    const { fetch, sent } = fakeFetch(() => ({ status: 200, body: { ok: true } }));
    const c = createOnlineClient({ baseUrl: 'https://example.test/', playerKey: KEY, fetch });
    await c.leaderboard('moneyEarned', 10);
    await c.postPosition({ displayName: 'Ace', latDeg: 1, lonDeg: 2, headingDeg: 3, level: 4, factionId: null, aircraftClass: 1 });
    expect(sent[0]).toMatchObject({ url: 'https://example.test/v1/leaderboards/moneyEarned?limit=10', method: 'GET', body: undefined });
    expect(sent[0]?.headers[PLAYER_KEY_HEADER]).toBeUndefined();
    expect(sent[1]).toMatchObject({ url: 'https://example.test/v1/live', method: 'POST' });
    expect(sent[1]?.headers[PLAYER_KEY_HEADER]).toBe(KEY);
    expect(sent[1]?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(sent[1]?.body ?? '')).toEqual({ displayName: 'Ace', latDeg: 1, lonDeg: 2, headingDeg: 3, level: 4, factionId: null, aircraftClass: 1 });
  });

  it('builds the other paths (codes upper-cased and escaped, bbox as w,s,e,n)', async () => {
    const { fetch, sent } = fakeFetch(() => ({ status: 200, body: { ok: true } }));
    const c = createOnlineClient({ baseUrl: 'http://127.0.0.1:8787', playerKey: KEY, fetch });
    await c.route(' abc234 ');
    await c.submitRouteResult('abc234', { displayName: 'Ace', airTimeSec: 1, fuelUsedKg: 2, landingFpm: 3 });
    await c.livePlayers({ west: -10, south: 40, east: 10, north: 60 });
    await c.deletePosition();
    await c.deleteSummary();
    await c.myRoutes();
    await c.myRanks();
    await c.deleteMe();
    await c.health();
    expect(sent.map((s) => `${s.method} ${s.url.replace('http://127.0.0.1:8787', '')}`)).toEqual([
      'GET /v1/routes/ABC234',
      'POST /v1/routes/ABC234/results',
      'GET /v1/live?bbox=-10,40,10,60',
      'DELETE /v1/live',
      'DELETE /v1/leaderboards/me',
      'GET /v1/me/routes',
      'GET /v1/me/ranks',
      'DELETE /v1/me',
      'GET /v1/health',
    ]);
  });

  it('without a key, calls that need one fail locally with noKey and send nothing', async () => {
    const { fetch, sent } = fakeFetch(() => ({ status: 200, body: { ok: true } }));
    const c = createOnlineClient({ baseUrl: 'https://example.test', playerKey: null, fetch });
    const r = await c.deletePosition();
    expect(r).toMatchObject({ ok: false, error: 'noKey' });
    expect(sent).toHaveLength(0);
  });

  it('maps server errors, network errors and unexpected replies', async () => {
    const rate = createOnlineClient({
      baseUrl: 'https://example.test',
      playerKey: KEY,
      fetch: fakeFetch(() => ({ status: 429, body: { ok: false, error: 'rateLimited', message: 'slow down' } })).fetch,
    });
    expect(await rate.health()).toEqual({ ok: false, error: 'rateLimited', status: 429, message: 'slow down' });
    const down = createOnlineClient({ baseUrl: 'https://example.test', playerKey: KEY, fetch: fakeFetch(() => new Error('ECONNREFUSED')).fetch });
    expect(await down.health()).toMatchObject({ ok: false, error: 'network', message: 'ECONNREFUSED' });
    const odd = createOnlineClient({ baseUrl: 'https://example.test', playerKey: KEY, fetch: fakeFetch(() => ({ status: 502, body: '<html>' })).fetch });
    expect(await odd.health()).toMatchObject({ ok: false, error: 'serverError', status: 502 });
  });
});

describe('online validators', () => {
  it('server URLs: https anywhere, http only to this PC', () => {
    expect(isAllowedServerUrl('https://smuggler-online.example.workers.dev')).toBe(true);
    expect(isAllowedServerUrl('https://example.test:8443/api')).toBe(true);
    expect(isAllowedServerUrl('http://127.0.0.1:8787')).toBe(true);
    expect(isAllowedServerUrl('http://localhost:8787')).toBe(true);
    expect(isAllowedServerUrl('http://example.test')).toBe(false);
    expect(isAllowedServerUrl('https://user:pw@example.test')).toBe(false);
    expect(isAllowedServerUrl('https://example.test/?q=1')).toBe(false);
    expect(isAllowedServerUrl('ftp://example.test')).toBe(false);
    expect(isAllowedServerUrl('')).toBe(false);
  });

  it('the default is the hosted Worker (deployed 2026-12-03) over https; the local dev URL is plain http to this PC', () => {
    expect(DEFAULT_ONLINE_SERVER_URL).toBe('https://smuggler-online.pycrawl.workers.dev');
    expect(isAllowedServerUrl(DEFAULT_ONLINE_SERVER_URL)).toBe(true);
    expect(LOCAL_DEV_SERVER_URL).toBe('http://127.0.0.1:8787');
    expect(isAllowedServerUrl(LOCAL_DEV_SERVER_URL)).toBe(true);
    expect(isAllowedServerUrl('http://smuggler-online.pycrawl.workers.dev')).toBe(false);
  });

  it('display names: trimmed, inner spaces collapsed, 3-20 of letters, digits, space - _ .', () => {
    const limits = { minLength: 3, maxLength: 20 };
    expect(normaliseDisplayName('  Night   Owl ', limits)).toBe('Night Owl');
    expect(normaliseDisplayName('Zoë_42.x-y', limits)).toBe('Zoë_42.x-y');
    expect(normaliseDisplayName('ab', limits)).toBeNull();
    expect(normaliseDisplayName('abc', limits)).toBe('abc');
    expect(normaliseDisplayName('a'.repeat(20), limits)).toBe('a'.repeat(20));
    expect(normaliseDisplayName('a'.repeat(21), limits)).toBeNull();
    expect(normaliseDisplayName('<script>', limits)).toBeNull();
    expect(normaliseDisplayName(42, limits)).toBeNull();
  });

  it('player keys are 64 lowercase hex chars; board ids are the three [C] boards', () => {
    expect(isPlayerKey(KEY)).toBe(true);
    expect(isPlayerKey(KEY.toUpperCase())).toBe(false);
    expect(isPlayerKey(KEY.slice(1))).toBe(false);
    expect(['moneyEarned', 'contrabandMoved', 'distanceFlown'].every(isLeaderboardId)).toBe(true);
    expect(isLeaderboardId('fastest')).toBe(false);
  });
});
