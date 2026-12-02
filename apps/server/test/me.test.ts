import { PLAYER_KEY_HEADER } from '@smuggler/shared';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { respond } from '../src/app';
import { playerIdOf } from '../src/identity';
import { liveMapStub } from '../src/live-map';

// GET /v1/me/ranks and DELETE /v1/me ("remove me"), on this file's own local D1 and live-map object.

const BASE = 'https://online.test';
const T0 = Date.UTC(2026, 11, 3, 9, 0, 0);

async function call(path: string, opts: { method?: string; key?: string; body?: unknown; at?: number } = {}) {
  const headers: Record<string, string> = {};
  if (opts.key) headers[PLAYER_KEY_HEADER] = opts.key;
  const init: RequestInit = { method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), headers };
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await respond(new Request(`${BASE}${path}`, init), env, opts.at ?? T0);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const summary = (displayName: string, moneyEarnedCents: number, factionId: string | null = 'placeholder-faction') => ({
  displayName,
  level: 9,
  factionId,
  moneyEarnedCents,
  contrabandKg: null,
  distanceNm: 1_000,
  airTimeSec: 20_000,
  flights: 10,
});

/** Every row of every D1 table, as one string (for "nothing about the player is left"). */
async function dumpD1(): Promise<string> {
  const out: unknown[] = [];
  for (const table of ['players', 'career_summaries', 'routes', 'route_results', 'rate_limits']) {
    const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
    out.push(table, results);
  }
  return JSON.stringify(out);
}

async function dumpLiveMap(): Promise<string> {
  return runInDurableObject(liveMapStub(env), async (_instance, state) => JSON.stringify([...(await state.storage.list()).entries()]));
}

describe('GET /v1/me/ranks', () => {
  it("returns the caller's rank, value and the board size; null where they have no entry; 401 without a key", async () => {
    const a = 'a1'.repeat(32);
    const b = 'b2'.repeat(32);
    await call('/v1/leaderboards', { key: a, body: summary('Top Dog', 900_000) });
    await call('/v1/leaderboards', { key: b, body: summary('Runner Up', 500_000) });
    const r = await call('/v1/me/ranks', { key: b });
    expect(r.status).toBe(200);
    expect(r.body['ranks']).toEqual({
      moneyEarned: { rank: 2, value: 500_000, total: 2 },
      contrabandMoved: null,
      distanceFlown: { rank: 1, value: 1_000, total: 2 },
    });
    const nobody = await call('/v1/me/ranks', { key: 'c3'.repeat(32) });
    expect(nobody.body['ranks']).toEqual({ moneyEarned: null, contrabandMoved: null, distanceFlown: null });
    expect((await call('/v1/me/ranks')).status).toBe(401);
    // Board entries carry the faction id for the faction column.
    const top = await call('/v1/leaderboards/moneyEarned');
    expect((top.body['entries'] as { factionId: string | null }[])[0]?.factionId).toBe('placeholder-faction');
  });
});

describe('DELETE /v1/me', () => {
  it("leaves no row with the player's id or name; their shared route stays with no creator; others' data stays", async () => {
    const leaver = 'd4'.repeat(32);
    const friend = 'e5'.repeat(32);
    const id = await playerIdOf(leaver);
    const NAME = 'Vanishing Act';

    // Everything a player can leave behind: a summary, a live position, a shared route, a route result, rate-limit counters.
    expect((await call('/v1/leaderboards', { key: leaver, body: summary(NAME, 300_000) })).status).toBe(200);
    expect(
      (await call('/v1/live', { key: leaver, body: { displayName: NAME, latDeg: 10, lonDeg: 10, headingDeg: 0, level: 9, factionId: null, aircraftClass: 1 } })).status,
    ).toBe(200);
    const created = await call('/v1/routes', { key: leaver, body: { displayName: NAME, originCode: 'KDSM', destinationCode: 'KAMW', distanceNm: 25 } });
    const code = (created.body['route'] as { code: string }).code;
    expect((await call(`/v1/routes/${code}/results`, { key: leaver, body: { displayName: NAME, airTimeSec: 900, fuelUsedKg: 10, landingFpm: 100 } })).status).toBe(200);
    expect((await call(`/v1/routes/${code}/results`, { key: friend, body: { displayName: 'Stayer', airTimeSec: 1_000, fuelUsedKg: 12, landingFpm: 120 } })).status).toBe(200);
    // A second route of the same pair by another removed creator must not collide when both are detached.
    const other = 'f6'.repeat(32);
    await call('/v1/routes', { key: other, body: { displayName: 'Also Gone', originCode: 'KDSM', destinationCode: 'KAMW', distanceNm: 25 } });

    const before = (await dumpD1()) + (await dumpLiveMap());
    expect(before).toContain(id);
    expect(before).toContain(NAME);

    const r = await call('/v1/me', { method: 'DELETE', key: leaver, at: T0 + 5_000 });
    expect(r.status).toBe(200);
    expect((await call('/v1/me', { method: 'DELETE', key: other, at: T0 + 5_000 })).status).toBe(200);

    const after = (await dumpD1()) + (await dumpLiveMap());
    expect(after).not.toContain(id);
    expect(after).not.toContain(NAME);
    expect(after).not.toContain(await playerIdOf(other));
    expect(after).not.toContain('Also Gone');

    // The shared route survives without a creator; the friend's result and name are still there.
    const route = await call(`/v1/routes/${code}`);
    expect(route.status).toBe(200);
    expect((route.body['route'] as { createdBy: string | null }).createdBy).toBeNull();
    expect((route.body['standings'] as { displayName: string }[]).map((s) => s.displayName)).toEqual(['Stayer']);
    expect(after).toContain('Stayer');
    // The placeholder creator rows carry the routes' own time, not the removal time.
    const { results: placeholders } = await env.DB.prepare("SELECT created_at, updated_at, display_name FROM players WHERE player_id LIKE 'route:%'").all();
    expect(placeholders).toEqual([
      { created_at: T0, updated_at: T0, display_name: '' },
      { created_at: T0, updated_at: T0, display_name: '' },
    ]);

    // Off the boards and the map.
    const board = await call('/v1/leaderboards/moneyEarned');
    expect((board.body['entries'] as { displayName: string }[]).some((e) => e.displayName === NAME)).toBe(false);
    const live = await call('/v1/live?bbox=-180,-90,180,90', { at: T0 + 6_000 });
    expect((live.body['players'] as unknown[]).length).toBe(0);

    // Idempotent, and the key can start over as a new player.
    expect((await call('/v1/me', { method: 'DELETE', key: leaver, at: T0 + 7_000 })).status).toBe(200);
    expect((await call('/v1/leaderboards', { key: leaver, at: T0 + 120_000, body: summary('Back Again', 1_000) })).status).toBe(200);
  });

  it('needs a key (401)', async () => {
    expect((await call('/v1/me', { method: 'DELETE' })).status).toBe(401);
  });
});
