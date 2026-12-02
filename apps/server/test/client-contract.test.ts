import { createOnlineClient, type OnlineFetch } from '@smuggler/shared';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { respond } from '../src/app';

// The desktop's typed client (@smuggler/shared) against the real Worker
// routes: the wire contract both sides compile against, exercised end to end.

const T0 = Date.UTC(2026, 11, 2, 15, 0, 0);
let now = T0;
const fetch: OnlineFetch = async (url, init) => {
  const req = new Request(url, init.body === undefined ? { method: init.method, headers: init.headers } : { method: init.method, headers: init.headers, body: init.body });
  return respond(req, env, now);
};

describe('shared client ↔ worker', () => {
  it('runs the whole phase-1 flow: summary, board, live map, route code, result, standings, My Routes', async () => {
    const me = createOnlineClient({ baseUrl: 'https://online.test/', playerKey: 'c'.repeat(64), fetch });
    const friend = createOnlineClient({ baseUrl: 'https://online.test', playerKey: 'd'.repeat(64), fetch });
    const reader = createOnlineClient({ baseUrl: 'https://online.test', playerKey: null, fetch });

    expect(await reader.health()).toMatchObject({ ok: true });

    const sub = await me.submitSummary({ displayName: 'Night Owl', level: 4, factionId: null, moneyEarnedCents: 250_000, contrabandKg: null, distanceNm: 120, airTimeSec: 4_000, flights: 3 });
    expect(sub.ok && sub.value.ranks).toEqual({ moneyEarned: 1, contrabandMoved: null, distanceFlown: 1 });
    const board = await reader.leaderboard('moneyEarned', 5);
    expect(board.ok && board.value.entries.map((e) => [e.rank, e.displayName, e.value])).toEqual([[1, 'Night Owl', 250_000]]);

    expect((await me.postPosition({ displayName: 'Night Owl', latDeg: 51.4775, lonDeg: -0.4614, headingDeg: 268, level: 4, factionId: null, aircraftClass: 1 })).ok).toBe(true);
    now += 12_000;
    const live = await reader.livePlayers({ west: -1, south: 51, east: 0, north: 52 });
    expect(live.ok && live.value.players.map((p) => [p.displayName, p.latDeg, p.headingDeg, p.ageSec])).toEqual([['Night Owl', 51.48, 270, 12]]);
    expect((await me.deletePosition()).ok).toBe(true);
    const after = await reader.livePlayers({ west: -1, south: 51, east: 0, north: 52 });
    expect(after.ok && after.value.players).toEqual([]);

    const created = await me.createRoute({ displayName: 'Night Owl', originCode: 'EGLL', destinationCode: 'EGKK', distanceNm: 22 });
    expect(created.ok).toBe(true);
    const code = created.ok ? created.value.route.code : '';
    const r1 = await friend.submitRouteResult(code.toLowerCase(), { displayName: 'Wingman', airTimeSec: 900, fuelUsedKg: 20, landingFpm: 250 });
    expect(r1.ok && r1.value).toEqual({ ok: true, rank: 1, of: 1 });
    const standings = await reader.route(code);
    expect(standings.ok && standings.value.standings.map((s) => s.displayName)).toEqual(['Wingman']);
    const mine = await friend.myRoutes();
    expect(mine.ok && mine.value.routes.map((r) => r.code)).toEqual([code]);

    const missing = await reader.route('ZZZZZZ');
    expect(missing).toMatchObject({ ok: false, error: 'notFound', status: 404 });
    expect(await reader.deletePosition()).toMatchObject({ ok: false, error: 'noKey' });
  });

  it('submitReport (M9 3c): keyed, de-duplicated per day, refused without a key', async () => {
    const me = createOnlineClient({ baseUrl: 'https://online.test', playerKey: '9'.repeat(64), fetch });
    const target = createOnlineClient({ baseUrl: 'https://online.test', playerKey: '8'.repeat(64), fetch });
    const reader = createOnlineClient({ baseUrl: 'https://online.test', playerKey: null, fetch });
    const sub = await target.submitSummary({ displayName: 'Loud Name', level: 1, factionId: null, moneyEarnedCents: 1, contrabandKg: null, distanceNm: 1, airTimeSec: 60, flights: 1 });
    const targetId = sub.ok ? sub.value.playerId : '';
    const report = { targetType: 'player', targetId, reason: 'offensiveName', note: 'see the board' } as const;
    expect(await me.submitReport(report)).toEqual({ ok: true, value: { ok: true, recorded: true } });
    expect(await me.submitReport(report)).toEqual({ ok: true, value: { ok: true, recorded: false } });
    expect(await reader.submitReport(report)).toMatchObject({ ok: false, error: 'noKey' });
  });
});
