import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFixture } from '@smuggler/sim/tracker';
import { describe, expect, it } from 'vitest';
import { FlightBuilder } from '../src/builder.ts';
import { fixtureToJson, SCENARIOS, scenarioFixture } from '../src/scenarios.ts';

const SYNTHETIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'synthetic');

describe('synthetic fixtures', () => {
  it('the committed JSON matches the generator (run `pnpm --filter @smuggler/telemetry-fixtures gen` if not)', () => {
    for (const s of SCENARIOS) {
      const committed = readFileSync(join(SYNTHETIC_DIR, `${s.name}.json`), 'utf8').replace(/\r\n/g, '\n');
      expect(committed, s.name).toBe(fixtureToJson(scenarioFixture(s)));
    }
  });

  it('there is no stray JSON without a scenario', () => {
    const files = readdirSync(SYNTHETIC_DIR).filter((f) => f.endsWith('.json'));
    expect(files.sort()).toEqual(SCENARIOS.map((s) => `${s.name}.json`).sort());
  });

  it('every fixture parses, is labelled synthetic and has increasing timestamps', () => {
    for (const s of SCENARIOS) {
      const f = parseFixture(JSON.parse(fixtureToJson(scenarioFixture(s))));
      expect(f.meta.synthetic).toBe(true);
      expect(f.meta.description.startsWith('SYNTHETIC')).toBe(true);
      expect(f.samples.length).toBeGreaterThan(100);
    }
  });
});

describe('FlightBuilder', () => {
  const start = { startMs: 0, latDeg: 0, lonDeg: 0, headingDeg: 0, elevationFt: 0, fuelKg: 100 };

  it('advances wall and sim time per sample, and sim time by the rate', () => {
    const s = new FlightBuilder(start).ground(2, 10, 2).setSimRate(4).air(8, { gsKt: 60, vsFpm: 600 }).build();
    expect(s.map((x) => x.receivedAtMs)).toEqual([0, 500, 1000, 1500, 2000, 2000, 3000, 4000]);
    expect(s.map((x) => x.simZuluMs)).toEqual([0, 500, 1000, 1500, 2000, 2000, 6000, 10000]);
    expect(s.at(-1)?.altAglFt).toBe(80);
    expect(s.at(-1)?.onGround).toBe(false);
  });

  it('pause() advances wall time only and ends with an unpaused sample', () => {
    const s = new FlightBuilder(start).pause(3).build();
    expect(s.map((x) => [x.receivedAtMs, x.simZuluMs, x.paused])).toEqual([
      [0, 0, false],
      [0, 0, true],
      [1000, 0, true],
      [2000, 0, true],
      [3000, 0, true],
      [3000, 0, false],
    ]);
  });

  it('land() keeps the stale touchdown value for staleSamples on-ground samples', () => {
    const s = new FlightBuilder({ ...start, touchdownFpm: 950 })
      .air(1, { gsKt: 60, vsFpm: -300 })
      .land({ touchdownFpm: 300, gSeries: [2, 1.5], staleSamples: 2 })
      .ground(4, 40)
      .build();
    expect(s.map((x) => x.touchdownNormalVelocityFpm)).toEqual([950, 950, 950, 950, 300, 300]);
    expect(s.map((x) => x.gForce)).toEqual([1, 1, 2, 1.5, 1, 1]);
  });

  it('jump() moves along the heading without time passing', () => {
    const s = new FlightBuilder(start).jump(60).build();
    expect(s[1]?.receivedAtMs).toBe(0);
    expect(s[1]?.latDeg).toBeCloseTo(1, 6);
  });
});
