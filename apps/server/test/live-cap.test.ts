import { ONLINE } from '@smuggler/content';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { respond } from '../src/app';
import { liveMapStub, type StoredPosition } from '../src/live-map';

// GET /v1/live never returns more than ONLINE.liveMap.maxPlayersPerView players (deep dive §17.1:
// viewers only get their map area; the cap bounds one reply). Its own isolated storage.

const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);
const MAX = ONLINE.liveMap.maxPlayersPerView;

describe('live map cap', () => {
  it(`a crowded area returns at most ${MAX} players, the newest first`, async () => {
    const stub = liveMapStub(env);
    await runInDurableObject(stub, async (_instance, state) => {
      const entries: Record<string, StoredPosition> = {};
      for (let i = 0; i < MAX + 25; i++) {
        const playerId = i.toString(16).padStart(16, '0');
        entries[`p:${playerId}`] = {
          playerId,
          displayName: `Pilot ${i}`,
          latDeg: 10 + (i % 50) * 0.01,
          lonDeg: 20 + Math.floor(i / 50) * 0.01,
          headingDeg: 0,
          level: 5,
          factionId: null,
          aircraftClass: 1,
          updatedAtMs: T0 - i,
        };
      }
      // storage.put takes at most 128 keys per call.
      const all = Object.entries(entries);
      for (let i = 0; i < all.length; i += 100) await state.storage.put(Object.fromEntries(all.slice(i, i + 100)));
    });
    const res = await respond(new Request('https://online.test/v1/live?bbox=-180,-90,180,90'), env, T0);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { players: { playerId: string }[] };
    expect(body.players).toHaveLength(MAX);
    expect(body.players[0]?.playerId).toBe('0'.repeat(16));
    // Through the object directly too.
    const direct = await stub.list({ west: 19, south: 9, east: 21, north: 11 }, T0);
    expect(direct.length).toBe(MAX);
  });
});
