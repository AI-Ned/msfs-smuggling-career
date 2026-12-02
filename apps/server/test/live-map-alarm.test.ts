import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { liveMapStub, type StoredPosition } from '../src/live-map';

// The live-map object's alarm sweeps expired positions with the real clock
// (its own storage: this file runs with its own isolated bindings).

const record = (playerId: string, updatedAtMs: number): StoredPosition => ({
  playerId,
  displayName: playerId,
  latDeg: 41.53,
  lonDeg: -93.667096,
  headingDeg: 270,
  level: 3,
  factionId: null,
  aircraftClass: 1,
  updatedAtMs,
});

describe('live map alarm', () => {
  it('a post arms the alarm; the alarm deletes expired positions and re-arms while any remain', async () => {
    const stub = liveMapStub(env);
    expect(await stub.post(record('stale', Date.now() - 91_000))).toBe('ok');
    expect(await stub.post(record('fresh', Date.now()))).toBe('ok');
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm())).not.toBeNull();

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const keys = await runInDurableObject(stub, async (_instance, state) => [...(await state.storage.list({ prefix: 'p:' })).keys()]);
    expect(keys).toEqual(['p:fresh']);
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm())).not.toBeNull();
  });
});
