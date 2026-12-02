import { ONLINE } from '@smuggler/content';
import { PLAYER_KEY_HEADER, type CareerSummaryInput, type LivePositionInput } from '@smuggler/shared';
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { respond } from '../src/app';
import { playerIdOf } from '../src/identity';

// Integration tests: the real router, the local D1 (with the real migrations)
// and the live-map Durable Object, all inside the local Workers runtime. The
// clock is passed in, so windows and expiry are tested without waiting.

const BASE = 'https://online.test';
/** A live-map GET over the whole world (bbox is required). */
const LIVE_WORLD = '/v1/live?bbox=-180,-90,180,90';
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0);

/** A fresh, well-formed player key per call site (64 hex chars). */
let keyCounter = 0;
function newKey(): string {
  keyCounter++;
  return keyCounter.toString(16).padStart(64, 'a');
}

interface Call {
  method?: string;
  key?: string;
  body?: unknown;
  rawBody?: string;
  at?: number;
}

async function call(path: string, opts: Call = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (opts.key) headers[PLAYER_KEY_HEADER] = opts.key;
  let body: string | undefined;
  if (opts.rawBody !== undefined) body = opts.rawBody;
  else if (opts.body !== undefined) body = JSON.stringify(opts.body);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const init: RequestInit = { method: opts.method ?? (body === undefined ? 'GET' : 'POST'), headers };
  if (body !== undefined) init.body = body;
  const res = await respond(new Request(`${BASE}${path}`, init), env, opts.at ?? T0);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const summary = (over: Partial<CareerSummaryInput> = {}): CareerSummaryInput => ({
  displayName: 'Night Owl',
  level: 7,
  factionId: 'placeholder-faction',
  moneyEarnedCents: 5_000_000,
  contrabandKg: 900,
  distanceNm: 2_000,
  airTimeSec: 40_000,
  flights: 20,
  ...over,
});

const position = (over: Partial<LivePositionInput> = {}): LivePositionInput => ({
  displayName: 'Night Owl',
  latDeg: 41.53412,
  lonDeg: -93.66311,
  headingDeg: 272.4,
  level: 7,
  factionId: null,
  aircraftClass: 1,
  ...over,
});

describe('worker entry', () => {
  it('serves /v1/health through the default export', async () => {
    const res = await SELF.fetch(`${BASE}/v1/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: 'smuggler-online', apiVersion: 1 });
  });

  it('answers unknown paths with a JSON 404', async () => {
    const r = await call('/v2/nothing');
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ ok: false, error: 'notFound' });
  });

  it('refuses a body over the size limit (413) and a non-JSON body (400)', async () => {
    const big = JSON.stringify({ ...summary(), pad: 'x'.repeat(ONLINE.maxBodyBytes) });
    expect((await call('/v1/leaderboards', { key: newKey(), rawBody: big })).status).toBe(413);
    expect((await call('/v1/leaderboards', { key: newKey(), rawBody: '{nope' })).status).toBe(400);
  });
});

describe('player identity', () => {
  it('the public id is a 16-hex one-way hash of the key; the key is never echoed', async () => {
    const key = newKey();
    const r = await call('/v1/leaderboards', { key, body: summary() });
    expect(r.status).toBe(200);
    expect(r.body['playerId']).toBe(await playerIdOf(key));
    expect(r.body['playerId']).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(r.body)).not.toContain(key);
  });

  it('writes need a well-formed key (401)', async () => {
    expect((await call('/v1/leaderboards', { body: summary() })).status).toBe(401);
    expect((await call('/v1/leaderboards', { key: 'short', body: summary() })).status).toBe(401);
    expect((await call('/v1/live', { body: position() })).status).toBe(401);
    expect((await call('/v1/routes', { body: { displayName: 'Ace', originCode: 'KDSM', destinationCode: 'KAMW', distanceNm: 25 } })).status).toBe(401);
  });
});

describe('leaderboards', () => {
  it('validates the shape (400) and the plausibility (422)', async () => {
    const key = newKey();
    expect((await call('/v1/leaderboards', { key, body: summary({ displayName: 'x' }) })).status).toBe(400);
    expect((await call('/v1/leaderboards', { key, body: { ...summary(), level: 51 } })).status).toBe(400);
    expect((await call('/v1/leaderboards', { key, body: { ...summary(), distanceNm: -1 } })).status).toBe(400);
    expect((await call('/v1/leaderboards', { key, body: { ...summary(), flights: 1.5 } })).status).toBe(400);
    // 2,000 nm in 10 min of air time.
    const r = await call('/v1/leaderboards', { key, body: summary({ airTimeSec: 600 }) });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ ok: false, error: 'implausible' });
  });

  it('ranks each board and lists the top N best first with shared ranks on ties', async () => {
    const at = T0 + 3_600_000;
    const a = newKey();
    const b = newKey();
    const c = newKey();
    await call('/v1/leaderboards', { key: a, at, body: summary({ displayName: 'Alpha', moneyEarnedCents: 9_000_000, distanceNm: 3_000 }) });
    await call('/v1/leaderboards', { key: b, at: at + 1, body: summary({ displayName: 'Bravo', moneyEarnedCents: 7_000_000, distanceNm: 3_000 }) });
    const rc = await call('/v1/leaderboards', { key: c, at: at + 2, body: summary({ displayName: 'Charlie', moneyEarnedCents: 8_000_000, contrabandKg: null, distanceNm: 1 }) });
    expect(rc.status).toBe(200);
    const ranks = rc.body['ranks'] as Record<string, number | null>;
    expect(ranks['contrabandMoved']).toBeNull();

    const money = await call('/v1/leaderboards/moneyEarned?limit=100');
    expect(money.status).toBe(200);
    const entries = money.body['entries'] as { displayName: string; rank: number; value: number }[];
    const names = entries.map((e) => e.displayName);
    expect(names.indexOf('Alpha')).toBeLessThan(names.indexOf('Charlie'));
    expect(names.indexOf('Charlie')).toBeLessThan(names.indexOf('Bravo'));
    const alpha = entries.find((e) => e.displayName === 'Alpha');
    expect(alpha?.value).toBe(9_000_000);

    const dist = await call('/v1/leaderboards/distanceFlown?limit=100');
    const d = dist.body['entries'] as { displayName: string; rank: number }[];
    const ra = d.find((e) => e.displayName === 'Alpha')?.rank;
    expect(d.find((e) => e.displayName === 'Bravo')?.rank).toBe(ra);
    // Charlie has no contraband entry.
    const cb = await call('/v1/leaderboards/contrabandMoved?limit=100');
    expect((cb.body['entries'] as { displayName: string }[]).some((e) => e.displayName === 'Charlie')).toBe(false);
  });

  it('unknown board → 404; limit is clamped to topMax', async () => {
    expect((await call('/v1/leaderboards/fastest')).status).toBe(404);
    const r = await call('/v1/leaderboards/moneyEarned?limit=100000');
    expect((r.body['entries'] as unknown[]).length).toBeLessThanOrEqual(ONLINE.leaderboards.topMax);
  });

  it('rate-limits per player: 2 per 60 s window, the 3rd is 429; the next window is open again', async () => {
    const key = newKey();
    const at = T0 + 7_200_000; // a window boundary
    expect((await call('/v1/leaderboards', { key, at, body: summary() })).status).toBe(200);
    expect((await call('/v1/leaderboards', { key, at: at + 1_000, body: summary() })).status).toBe(200);
    const third = await call('/v1/leaderboards', { key, at: at + 2_000, body: summary() });
    expect(third.status).toBe(429);
    expect(third.body).toMatchObject({ error: 'rateLimited' });
    // Another player is not affected.
    expect((await call('/v1/leaderboards', { key: newKey(), at: at + 2_000, body: summary() })).status).toBe(200);
    expect((await call('/v1/leaderboards', { key, at: at + 60_000, body: summary() })).status).toBe(200);
  });

  it('refuses totals that go down, and air time that outruns the clock', async () => {
    const key = newKey();
    const at = T0 + 10_800_000;
    expect((await call('/v1/leaderboards', { key, at, body: summary() })).status).toBe(200);
    const down = await call('/v1/leaderboards', { key, at: at + 120_000, body: summary({ distanceNm: 1_999 }) });
    expect(down.status).toBe(422);
    // 2 minutes later with an hour more air time (slack is 600 s).
    const fast = await call('/v1/leaderboards', { key, at: at + 240_000, body: summary({ airTimeSec: 40_000 + 3_600 }) });
    expect(fast.status).toBe(422);
    expect(String(fast.body['message'])).toMatch(/clock/);
  });

  it('DELETE /v1/leaderboards/me takes the player off every board', async () => {
    const key = newKey();
    const at = T0 + 14_400_000;
    await call('/v1/leaderboards', { key, at, body: summary({ displayName: 'Leaver', moneyEarnedCents: 9_900_000 }) });
    const before = await call('/v1/leaderboards/moneyEarned?limit=100');
    expect((before.body['entries'] as { displayName: string }[]).some((e) => e.displayName === 'Leaver')).toBe(true);
    expect((await call('/v1/leaderboards/me', { method: 'DELETE', key })).status).toBe(200);
    const after = await call('/v1/leaderboards/moneyEarned?limit=100');
    expect((after.body['entries'] as { displayName: string }[]).some((e) => e.displayName === 'Leaver')).toBe(false);
  });
});

interface LiveReply {
  players: { playerId: string; latDeg: number; lonDeg: number; headingDeg: number; ageSec: number; displayName: string }[];
  expirySec: number;
}

describe('live map', () => {
  it('stores only the rounded position and shows it to viewers in the area', async () => {
    const key = newKey();
    const id = await playerIdOf(key);
    expect((await call('/v1/live', { key, body: position() })).status).toBe(200);
    const r = await call('/v1/live?bbox=-95,40,-92,43', { at: T0 + 3_000 });
    const body = r.body as unknown as LiveReply;
    expect(body.expirySec).toBe(90);
    const me = body.players.find((p) => p.playerId === id);
    expect(me).toBeDefined();
    expect(me?.latDeg).toBe(41.53);
    expect(me?.latDeg).not.toBe(41.53412);
    expect(me?.lonDeg).not.toBe(-93.66311);
    expect(me?.headingDeg).toBe(270);
    expect(me?.ageSec).toBe(3);
    // Outside the viewer's area: not sent.
    const far = (await call('/v1/live?bbox=0,0,10,10', { at: T0 + 3_000 })).body as unknown as LiveReply;
    expect(far.players.some((p) => p.playerId === id)).toBe(false);
  });

  it('refuses a post sooner than 10 s after the last (429); 12 s later is fine', async () => {
    const key = newKey();
    const at = T0 + 100_000;
    expect((await call('/v1/live', { key, at, body: position() })).status).toBe(200);
    expect((await call('/v1/live', { key, at: at + 9_999, body: position() })).status).toBe(429);
    expect((await call('/v1/live', { key, at: at + 12_000, body: position() })).status).toBe(200);
  });

  it('drops a player 90 s after the last post: live at +90 s, gone at +90.001 s', async () => {
    const key = newKey();
    const id = await playerIdOf(key);
    const at = T0 + 200_000;
    await call('/v1/live', { key, at, body: position() });
    const live = (await call(LIVE_WORLD, { at: at + 90_000 })).body as unknown as LiveReply;
    expect(live.players.some((p) => p.playerId === id)).toBe(true);
    const gone = (await call(LIVE_WORLD, { at: at + 90_001 })).body as unknown as LiveReply;
    expect(gone.players.some((p) => p.playerId === id)).toBe(false);
    // Deleted from storage on the way, not just hidden: an earlier clock doesn't bring it back.
    const again = (await call(LIVE_WORLD, { at: at + 1_000 })).body as unknown as LiveReply;
    expect(again.players.some((p) => p.playerId === id)).toBe(false);
  });

  it('DELETE /v1/live removes the position at once (sharing turned off)', async () => {
    const key = newKey();
    const id = await playerIdOf(key);
    const at = T0 + 300_000;
    await call('/v1/live', { key, at, body: position() });
    expect((await call('/v1/live', { method: 'DELETE', key, at: at + 1_000 })).status).toBe(200);
    const r = (await call(LIVE_WORLD, { at: at + 2_000 })).body as unknown as LiveReply;
    expect(r.players.some((p) => p.playerId === id)).toBe(false);
  });

  it('validates coordinates and the bbox (400)', async () => {
    expect((await call('/v1/live', { key: newKey(), body: position({ latDeg: 91 }) })).status).toBe(400);
    expect((await call('/v1/live', { key: newKey(), body: position({ aircraftClass: 7 }) })).status).toBe(400);
    expect((await call('/v1/live?bbox=1,2,3')).status).toBe(400);
    // The map area is required: a viewer never gets the whole set by default (deep dive §17.1).
    const noBox = await call('/v1/live');
    expect(noBox.status).toBe(400);
    expect(noBox.body).toMatchObject({ ok: false, error: 'badRequest' });
    expect((await call('/v1/live?bbox=0,50,10,40')).status).toBe(400);
  });
});

describe('route share codes and standings', () => {
  const route = { displayName: 'Night Owl', originCode: 'kdsm', destinationCode: 'KAMW', distanceNm: 25.04 };

  it('creates a code once per origin → destination and returns the same code again', async () => {
    const key = newKey();
    const first = await call('/v1/routes', { key, body: route });
    expect(first.status).toBe(200);
    const info = first.body['route'] as { code: string; originCode: string; distanceNm: number; createdBy: string };
    expect(info.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    expect(info.originCode).toBe('KDSM');
    expect(info.distanceNm).toBe(25);
    expect(info.createdBy).toBe('Night Owl');
    expect(first.body['created']).toBe(true);
    const again = await call('/v1/routes', { key, body: route });
    expect((again.body['route'] as { code: string }).code).toBe(info.code);
    expect(again.body['created']).toBe(false);
    // Another player sharing the same pair gets their own code.
    const other = await call('/v1/routes', { key: newKey(), body: route });
    expect((other.body['route'] as { code: string }).code).not.toBe(info.code);
  });

  it('records results and lists standings (rank 2 of 2); lowercase codes work', async () => {
    const creator = newKey();
    const code = ((await call('/v1/routes', { key: creator, body: { ...route, destinationCode: 'KCID', distanceNm: 100 } })).body['route'] as { code: string }).code;
    const empty = await call(`/v1/routes/${code}`);
    expect(empty.status).toBe(200);
    expect(empty.body['standings']).toEqual([]);
    expect(empty.body['total']).toBe(0);

    const slow = await call(`/v1/routes/${code.toLowerCase()}/results`, { key: newKey(), body: { displayName: 'Slow Joe', airTimeSec: 3600, fuelUsedKg: 60, landingFpm: -430 } });
    expect(slow.status).toBe(200);
    expect(slow.body).toMatchObject({ rank: 1, of: 1 });
    const fast = await call(`/v1/routes/${code}/results`, { key: creator, body: { displayName: 'Night Owl', airTimeSec: 1800, fuelUsedKg: 30, landingFpm: 50 } });
    expect(fast.body).toMatchObject({ rank: 1, of: 2 });

    const s = await call(`/v1/routes/${code}`);
    const standings = s.body['standings'] as { rank: number; displayName: string; score: number; landingFpm: number }[];
    expect(standings.map((x) => [x.rank, x.displayName, x.score])).toEqual([
      [1, 'Night Owl', 100],
      [2, 'Slow Joe', 50],
    ]);
    // The sign of the touchdown rate is dropped.
    expect(standings[1]?.landingFpm).toBe(430);
    expect(s.body['total']).toBe(2);
  });

  it('refuses an implausibly fast result (422) and unknown or malformed codes (404)', async () => {
    const key = newKey();
    const code = ((await call('/v1/routes', { key, body: { ...route, destinationCode: 'KMSP', distanceNm: 2_400 } })).body['route'] as { code: string }).code;
    // 2,400 nm needs ≥ 3,600 s at the 2,400 kt cap.
    expect((await call(`/v1/routes/${code}/results`, { key, body: { displayName: 'Ace', airTimeSec: 3_599, fuelUsedKg: 10, landingFpm: 100 } })).status).toBe(422);
    expect((await call(`/v1/routes/${code}/results`, { key, body: { displayName: 'Ace', airTimeSec: 3_600, fuelUsedKg: 10, landingFpm: 100 } })).status).toBe(200);
    expect((await call('/v1/routes/ZZZZZZ')).status).toBe(404);
    expect((await call('/v1/routes/0O1IL0')).status).toBe(404);
    expect((await call('/v1/routes/%E0%A4%A')).status).toBe(404);
    expect((await call('/v1/routes/ZZZZZZ/results', { key, body: { displayName: 'Ace', airTimeSec: 3_600, fuelUsedKg: 10, landingFpm: 100 } })).status).toBe(404);
  });

  it('validates route input: same origin and destination, bad codes (400), zero distance (422)', async () => {
    const key = newKey();
    expect((await call('/v1/routes', { key, body: { ...route, destinationCode: 'KDSM' } })).status).toBe(400);
    expect((await call('/v1/routes', { key, body: { ...route, originCode: 'K D S M' } })).status).toBe(400);
    expect((await call('/v1/routes', { key, body: { ...route, distanceNm: 0 } })).status).toBe(422);
  });

  it('My Routes lists the routes I shared or flew, not others', async () => {
    const me = newKey();
    const friend = newKey();
    const mine = ((await call('/v1/routes', { key: me, body: { ...route, destinationCode: 'KOMA', distanceNm: 110 } })).body['route'] as { code: string }).code;
    const theirs = ((await call('/v1/routes', { key: friend, body: { ...route, destinationCode: 'KMCI', distanceNm: 160 } })).body['route'] as { code: string }).code;
    const untouched = ((await call('/v1/routes', { key: friend, body: { ...route, destinationCode: 'KSTL', distanceNm: 250 } })).body['route'] as { code: string }).code;
    await call(`/v1/routes/${theirs}/results`, { key: me, body: { displayName: 'Night Owl', airTimeSec: 4_000, fuelUsedKg: 50, landingFpm: 120 } });
    const r = await call('/v1/me/routes', { key: me });
    const codes = (r.body['routes'] as { code: string }[]).map((x) => x.code);
    expect(codes).toContain(mine);
    expect(codes).toContain(theirs);
    expect(codes).not.toContain(untouched);
  });

  it('rate-limits route creation per player (20 per hour)', async () => {
    const key = newKey();
    const at = T0 + 36_000_000; // an hour boundary
    for (let i = 0; i < ONLINE.routes.createLimit.max; i++) {
      const r = await call('/v1/routes', { key, at, body: { ...route, destinationCode: `KX${String(i).padStart(2, '0')}`, distanceNm: 50 } });
      expect(r.status).toBe(200);
    }
    expect((await call('/v1/routes', { key, at, body: { ...route, destinationCode: 'KY01', distanceNm: 50 } })).status).toBe(429);
  });
});
