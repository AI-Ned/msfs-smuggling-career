/**
 * The SYNTHETIC telemetry fixtures (BUILD_PLAN §2, §8). Each scenario is a
 * short traffic pattern built with FlightBuilder; scripts/write-fixtures.ts
 * writes them to ../synthetic/<name>.json. They are generated, not recorded:
 * real flights recorded with the dev recorder go in ../recorded/.
 *
 * Sample rates are lower than the real adapter's near-ground rate (2 Hz on the
 * runway and below 200 ft, 20 Hz for 1.5 s either side of touchdown) to keep
 * the files small; the tracker's rules are rate-independent.
 */
import type { TelemetrySample } from '@smuggler/shared';
import type { TelemetryFixture } from '@smuggler/sim/tracker';
import { CALM, FlightBuilder, type LandOpts, type Weather } from './builder.ts';

export interface Scenario {
  name: string;
  description: string;
  build: () => TelemetrySample[];
}

/** A fictional field; fixtures never need a real airport. 2027-01-01T12:00:00Z. */
const START = {
  startMs: Date.UTC(2027, 0, 1, 12, 0, 0),
  latDeg: 35,
  lonDeg: -100,
  headingDeg: 90,
  elevationFt: 1200,
  fuelKg: 200,
};

interface PatternOpts {
  land: LandOpts;
  /** Previous landing's PLANE TOUCHDOWN NORMAL VELOCITY at the start. */
  touchdownFpmAtStart?: number;
  /** The downwind leg (default: 30 s level at 90 kt). */
  downwind?: (b: FlightBuilder) => FlightBuilder;
  /** Replaces the default single circuit's after-climb part (for go-arounds). */
  afterTakeoff?: (b: FlightBuilder) => FlightBuilder;
}

const defaultDownwind = (b: FlightBuilder): FlightBuilder => b.air(30, { gsKt: 90, vsFpm: 0 });

/** Parked 5 s, taxi out, takeoff roll, initial climb to ~200 ft AGL at 2 Hz. */
function departure(b: FlightBuilder): FlightBuilder {
  return b
    .ground(5, 0, 1) // parked
    .ground(20, 12, 1) // taxi out
    .ground(20, 65, 2) // takeoff roll, GS passes 40 kt after ~11 s
    .air(17, { gsKt: 70, vsFpm: 700, hz: 2 }); // liftoff, climb to ~198 ft AGL
}

/** Climb to ~500 ft AGL, downwind, descent and final to ~1 ft AGL, 1.5 s flare at 20 Hz. */
function circuit(b: FlightBuilder, downwind: (b: FlightBuilder) => FlightBuilder, flareFpm: number): FlightBuilder {
  b.air(26, { gsKt: 80, vsFpm: 700 }).heading(270);
  downwind(b);
  return b
    .heading(90)
    .air(36, { gsKt: 80, vsFpm: -500 }) // to ~200 ft
    .air(24, { gsKt: 65, vsFpm: -500, hz: 2 }) // final
    .air(1.5, { gsKt: 60, vsFpm: -flareFpm, hz: 20 }); // flare, 20 Hz around touchdown
}

/** Touchdown, 1.5 s at 20 Hz, rollout to a stop, 3 s stopped. */
function landAndStop(b: FlightBuilder, land: LandOpts): FlightBuilder {
  return b.land(land).ground(1.5, 55, 20).ground(20, 3, 2).ground(3, 0, 1);
}

function pattern(opts: PatternOpts): TelemetrySample[] {
  const b = new FlightBuilder({ ...START, touchdownFpm: opts.touchdownFpmAtStart ?? 0 });
  departure(b);
  if (opts.afterTakeoff) opts.afterTakeoff(b);
  circuit(b, opts.downwind ?? defaultDownwind, opts.land.touchdownFpm);
  return landAndStop(b, opts.land).build();
}

/**
 * A light first touchdown, then a bounce: ~1 s back in the air (up at 400 fpm,
 * down at 1,000 fpm, at 20 Hz) and a second touchdown with its own values,
 * then the rollout to a stop.
 */
function bouncePattern(first: LandOpts, bounce: LandOpts, downFpm = bounce.touchdownFpm): TelemetrySample[] {
  const b = new FlightBuilder(START);
  departure(b);
  circuit(b, defaultDownwind, first.touchdownFpm);
  b.land(first)
    .ground(0.3, 58, 20)
    .air(1, { gsKt: 57, vsFpm: 400, hz: 20 }) // the bounce, ~6.7 ft up
    .air(0.4, { gsKt: 56, vsFpm: -downFpm, hz: 20 }); // back down
  return landAndStop(b, bounce).build();
}

/** [D] rough: wind 25 kt with rain (balance.modifiers.rough: wind ≥ 20 kt or precipitation). */
const ROUGH: Weather = { windKt: 25, visibilityM: 8000, precip: 'rain' };

/**
 * A short cross-country for the M3 modifier fixtures, heading east at 90 kt
 * in a piston aircraft: departure to ~198 ft AGL, climb at 600 fpm for 180 s
 * to ~1,998 ft, the `cruise` part, a 600 fpm descent for 180 s back to
 * ~198 ft, a 500 fpm final, a 60 fpm flare and the rollout to a stop.
 */
function crossCountry(start: typeof START, cruise: (b: FlightBuilder) => FlightBuilder, weather: Weather = CALM): TelemetrySample[] {
  const b = new FlightBuilder({ ...start, engineType: 'piston', weather });
  departure(b);
  b.air(180, { gsKt: 90, vsFpm: 600 });
  cruise(b);
  b.air(180, { gsKt: 90, vsFpm: -600 })
    .air(23, { gsKt: 70, vsFpm: -500, hz: 2 })
    .air(1.5, { gsKt: 60, vsFpm: -60, hz: 20 });
  return landAndStop(b, { touchdownFpm: 60, gSeries: [1.05] }).build();
}

/**
 * Cruise for the ceiling fixtures (2,500 ft AGL Low Level ceiling): level at
 * ~1,998 ft, climb at 1,000 fpm for 30 s to ~2,498 ft (still at or below),
 * then one sample at ~2,508 ft (above), `aboveLevelSec` more 1 Hz samples level
 * there, one sample back at ~2,498 ft, and level cruise again. The excursion
 * is `aboveLevelSec` sim seconds from its first to its last above-ceiling sample.
 */
function ceilingExcursion(aboveLevelSec: number): (b: FlightBuilder) => FlightBuilder {
  return (b) =>
    b
      .air(60, { gsKt: 90, vsFpm: 0 })
      .air(30, { gsKt: 90, vsFpm: 1000 })
      .air(1, { gsKt: 90, vsFpm: 600 })
      .air(aboveLevelSec, { gsKt: 90, vsFpm: 0 })
      .air(1, { gsKt: 90, vsFpm: -600 })
      .air(30, { gsKt: 90, vsFpm: -1000 })
      .air(60, { gsKt: 90, vsFpm: 0 });
}

/** 2027-01-01T04:00Z at the fictional field (35° N, 100° W): about 21:20 local solar time, well after sunset. */
const NIGHT_START = { ...START, startMs: Date.UTC(2027, 0, 1, 4, 0, 0) };

export const SCENARIOS: readonly Scenario[] = [
  {
    name: 'normal-butter',
    description: 'Normal pattern, butter landing: 45 fpm, 1.08 G.',
    build: () => pattern({ land: { touchdownFpm: 45, gSeries: [1.08] } }),
  },
  {
    name: 'firm-600fpm-2.8g',
    description: 'Firm landing at 600 fpm / 2.8 G: VS is below 800, so no crash.',
    build: () => pattern({ land: { touchdownFpm: 600, gSeries: [2.8, 1.6] } }),
  },
  {
    name: 'hard-crash-900fpm-2.7g',
    description: 'Hard-landing crash: 900 fpm, peak 2.7 G one sample (50 ms) after the edge.',
    build: () => pattern({ land: { touchdownFpm: 900, gSeries: [2.1, 2.7, 1.8] } }),
  },
  {
    name: 'hard-900fpm-2.0g',
    description: 'Hard but not a crash: 900 fpm, 2.0 G. A 2.9 G jolt 800 ms after the edge is outside the ±0.5 s window.',
    build: () =>
      pattern({
        land: { touchdownFpm: 900, gSeries: [2.0, 1.7, ...Array<number>(14).fill(1), 2.9] },
      }),
  },
  {
    name: 'midair-5.5g',
    description: 'Mid-air 5.5 G spikes 5 s after liftoff (inside the 10 s grace, ignored) and 15 s after (crash).',
    build: () => {
      const b = new FlightBuilder(START);
      b.ground(5, 0, 1)
        .ground(20, 12, 1)
        .ground(20, 65, 2)
        .air(5, { gsKt: 70, vsFpm: 700, hz: 2 }) // liftoff L … L+4.5 s
        .spikeG(5.5)
        .air(10, { gsKt: 70, vsFpm: 700, hz: 2 }) // first sample at L+5 s carries the spike
        .spikeG(5.5)
        .air(2, { gsKt: 70, vsFpm: 700, hz: 2 }); // first sample at L+15 s carries the spike
      circuit(b, defaultDownwind, 120);
      return landAndStop(b, { touchdownFpm: 120, gSeries: [1.2] }).build();
    },
  },
  {
    name: 'touch-and-go',
    description: 'Touch-and-go at 150 fpm, climb-away at 700 fpm (go-around after 10 s), second circuit, land at 90 fpm.',
    build: () =>
      pattern({
        land: { touchdownFpm: 90, gSeries: [1.1] },
        afterTakeoff: (b) => {
          circuit(b, defaultDownwind, 150);
          return b
            .land({ touchdownFpm: 150, gSeries: [1.3] })
            .ground(1.5, 55, 20)
            .ground(4, 60, 2)
            .air(17, { gsKt: 70, vsFpm: 700, hz: 2 });
        },
      }),
  },
  {
    name: 'go-around-low-pass',
    description: 'Low pass to ~50 ft AGL without touching down, climb-away at 800 fpm (go-around), second circuit, land at 70 fpm.',
    build: () =>
      pattern({
        land: { touchdownFpm: 70, gSeries: [1.05] },
        afterTakeoff: (b) =>
          b
            .air(26, { gsKt: 80, vsFpm: 700 })
            .heading(270)
            .air(30, { gsKt: 90, vsFpm: 0 })
            .heading(90)
            .air(36, { gsKt: 80, vsFpm: -500 })
            .air(18, { gsKt: 65, vsFpm: -500, hz: 2 }) // down to ~51 ft AGL
            .air(11, { gsKt: 75, vsFpm: 800, hz: 2 }), // climb-away back to ~198 ft
      }),
  },
  {
    name: 'paused-mid-flight',
    description: 'Normal pattern with a 60 s pause on the downwind leg; the pause must not count as airborne time.',
    build: () =>
      pattern({
        land: { touchdownFpm: 110, gSeries: [1.15] },
        downwind: (b) => b.air(15, { gsKt: 90, vsFpm: 0 }).pause(60).air(15, { gsKt: 90, vsFpm: 0 }),
      }),
  },
  {
    name: 'simrate-x4',
    description: 'Normal pattern with 120 sim-seconds of downwind at ×4 sim rate (30 wall seconds).',
    build: () =>
      pattern({
        land: { touchdownFpm: 130, gSeries: [1.2] },
        downwind: (b) => b.setSimRate(4).air(120, { gsKt: 90, vsFpm: 0 }).setSimRate(1),
      }),
  },
  {
    name: 'slew-jump',
    description: 'Normal pattern with a 10 nm instant position jump on the downwind leg (slew/teleport).',
    build: () =>
      pattern({
        land: { touchdownFpm: 100, gSeries: [1.1] },
        downwind: (b) => b.air(15, { gsKt: 90, vsFpm: 0 }).jump(10).air(15, { gsKt: 90, vsFpm: 0 }),
      }),
  },
  {
    name: 'bounce-crash-950fpm-2.8g',
    description:
      'Light first touchdown (150 fpm, 1.3 G), bounce, then a second touchdown at 950 fpm with a 2.8 G peak: a hard-landing crash on the bounce.',
    build: () => bouncePattern({ touchdownFpm: 150, gSeries: [1.3] }, { touchdownFpm: 950, gSeries: [2.2, 2.8, 1.6] }),
  },
  {
    name: 'bounce-firm-450fpm-1.9g',
    description:
      'Light first touchdown (120 fpm, 1.2 G), bounce, then a second touchdown at 450 fpm / 1.9 G: no crash; the landing is graded on the worse 450 fpm.',
    build: () => bouncePattern({ touchdownFpm: 120, gSeries: [1.2] }, { touchdownFpm: 450, gSeries: [1.9, 1.4] }),
  },
  {
    name: 'stale-touchdown-vs',
    description:
      'PLANE TOUCHDOWN NORMAL VELOCITY still shows 950 fpm from an earlier landing for 2 samples after the edge, then 300. Peak 2.6 G: the stale value would wrongly crash.',
    build: () =>
      pattern({
        touchdownFpmAtStart: 950,
        land: { touchdownFpm: 300, gSeries: [2.6, 1.5], staleSamples: 2 },
      }),
  },
  {
    name: 'settle-after-liftoff-implausible-tdv',
    description:
      'Mirrors the 2026-12-02 live QA log (King Air, auto-trim): liftoff, ~30 ft, a gentle settle back onto the runway 18 s after liftoff (last airborne VS -70 fpm) where PLANE TOUCHDOWN NORMAL VELOCITY reads 4,178 fpm with 0.84 G on the edge (peak 1.0 G in the window), rollout to a stop, then a second takeoff. The plausibility guard uses the 70 fpm VS.',
    build: () => {
      const b = new FlightBuilder(START);
      b.ground(5, 0, 1)
        .ground(20, 12, 1)
        .ground(20, 65, 2) // takeoff roll
        .air(6, { gsKt: 75, vsFpm: 300, hz: 2 }) // liftoff, up to ~30 ft
        .air(10.5, { gsKt: 80, vsFpm: -150, hz: 2 }) // settling, to ~4 ft
        .air(1.5, { gsKt: 80, vsFpm: -70, hz: 20 }) // 18 s after liftoff
        .land({ touchdownFpm: 4178, gSeries: [0.84, 0.9] })
        .ground(1.5, 75, 20)
        .ground(25, 3, 2) // rollout to a stop
        .ground(3, 0, 1)
        .ground(10, 12, 1) // taxi again
        .ground(20, 65, 2) // second takeoff roll
        .air(10, { gsKt: 75, vsFpm: 700, hz: 2 });
      return b.build();
    },
  },
  {
    name: 'bounce-implausible-tdv',
    description:
      'Light first touchdown (120 fpm, 1.1 G), bounce, then a second touchdown coming down at 80 fpm where PLANE TOUCHDOWN NORMAL VELOCITY reads 4,800 fpm at 0.95 G (peak 1.0 G): the guard uses the 80 fpm VS; the landing keeps the 120 fpm first touch.',
    build: () => bouncePattern({ touchdownFpm: 120, gSeries: [1.1] }, { touchdownFpm: 4800, gSeries: [0.95] }, 80),
  },
  {
    name: 'brief-contact-touch-and-go',
    description:
      'A sub-second ground contact soon after takeoff: liftoff, ~27 ft, a 90 fpm touch about 16.5 s after liftoff, 0.4 s on the runway at 78 kt, then a 700 fpm climb-away (go-around after 10 s), a circuit and a 60 fpm landing with a stop. Only the final stop ends the flight.',
    build: () => {
      const b = new FlightBuilder(START);
      b.ground(5, 0, 1)
        .ground(20, 12, 1)
        .ground(20, 65, 2)
        .air(8, { gsKt: 75, vsFpm: 200, hz: 2 }) // liftoff, up to ~27 ft
        .air(8, { gsKt: 78, vsFpm: -200, hz: 2 })
        .air(0.5, { gsKt: 78, vsFpm: -90, hz: 20 })
        .land({ touchdownFpm: 90, gSeries: [1.1] })
        .ground(0.4, 78, 20) // the brief contact
        .air(12, { gsKt: 85, vsFpm: 700, hz: 2 }); // climb-away
      circuit(b, defaultDownwind, 60);
      return landAndStop(b, { touchdownFpm: 60, gSeries: [1.05] }).build();
    },
  },
  {
    name: 'modifier-low-level-blip-3s',
    description:
      'M3 Low Level (2,500 ft ceiling): cruise at ~2,000 ft with one excursion to ~2,508 ft lasting exactly 3 s between its first and last above-ceiling samples (inside the 3 s grace, inclusive): passes.',
    build: () => crossCountry(START, ceilingExcursion(3)),
  },
  {
    name: 'modifier-low-level-excursion-10s',
    description: 'M3 Low Level (2,500 ft ceiling): as the 3 s blip, but the excursion above the ceiling lasts 10 s: fails.',
    build: () => crossCountry(START, ceilingExcursion(10)),
  },
  {
    name: 'modifier-rough-pass',
    description: 'M3 Rough Weather: 25 kt wind and rain the whole flight except 40 s of calm in cruise (about 93% rough): passes the 80% share.',
    build: () =>
      crossCountry(
        START,
        (b) => b.air(60, { gsKt: 90, vsFpm: 0 }).weather(CALM).air(40, { gsKt: 90, vsFpm: 0 }).weather(ROUGH).air(60, { gsKt: 90, vsFpm: 0 }),
        ROUGH,
      ),
  },
  {
    name: 'modifier-rough-fail',
    description: 'M3 Rough Weather: rough (25 kt, rain) only for the climb; calm from the start of the cruise on (well under 80% rough): fails.',
    build: () => crossCountry(START, (b) => b.weather(CALM).air(160, { gsKt: 90, vsFpm: 0 }), ROUGH),
  },
  {
    name: 'modifier-night-pass',
    description: 'M3 After Dark: the cross-country flown at about 21:20 local solar time on 1 January at 35° N (sun well below the horizon at takeoff and landing): passes.',
    build: () => crossCountry(NIGHT_START, (b) => b.air(120, { gsKt: 90, vsFpm: 0 })),
  },
  {
    name: 'template-op-overfly-hold-reveal',
    description:
      'M3 mission template runner (the example-sweep template): the cross-country east at ~2,000 ft AGL; 120 s on, the marker is the first northbound sample, where a square orbit of four 30 s legs (N, E, S, W at 90 kt, within ~1.1 nm of the marker) is flown twice (240 s); then 120 s on east and the descent and landing. The test places the marker, the revealed field (the stop) and a cover field.',
    build: () =>
      crossCountry(START, (b) => {
        b.air(120, { gsKt: 90, vsFpm: 0 });
        for (let lap = 0; lap < 2; lap++) {
          for (const hdg of [0, 90, 180, 270]) b.heading(hdg).air(30, { gsKt: 90, vsFpm: 0 });
        }
        return b.heading(90).air(120, { gsKt: 90, vsFpm: 0 });
      }),
  },
  {
    name: 'special-op-3-full',
    description:
      'M3 patron special op #3 (depart, overfly, info call, 4-min hold, accept/decline call, reveal, land): the cross-country east at ~2,000 ft AGL; 60 s on, the overfly marker; 120 s on, the first northbound sample starts a square orbit of four 30 s legs (N, E, S, W at 90 kt, within ~1.1 nm of its start) flown three times (360 s); then 120 s on east and the descent and landing. The test places the overfly field at the marker, the hold field at the orbit start, the revealed field at the stop and the paperwork destination 15 nm north of the origin.',
    build: () =>
      crossCountry(START, (b) => {
        b.air(60, { gsKt: 90, vsFpm: 0 }).air(120, { gsKt: 90, vsFpm: 0 });
        for (let lap = 0; lap < 3; lap++) {
          for (const hdg of [0, 90, 180, 270]) b.heading(hdg).air(30, { gsKt: 90, vsFpm: 0 });
        }
        return b.heading(90).air(120, { gsKt: 90, vsFpm: 0 });
      }),
  },
  {
    name: 'pickup-run-full',
    description:
      'M3 Pickup Run (two flights): the cross-country east at ~2,000 ft AGL with 300 s of cruise, a 60 fpm landing and a full stop at the pickup field (the load), 3 s parked, then a second departure, the same climb, 300 s cruise east, descent and a 60 fpm landing with a stop at the buyer. The test places the pickup at the first stop and the destination at the second.',
    build: () => {
      const b = new FlightBuilder({ ...START, engineType: 'piston' });
      for (let leg = 0; leg < 2; leg++) {
        departure(b);
        b.air(180, { gsKt: 90, vsFpm: 600 })
          .air(300, { gsKt: 90, vsFpm: 0 })
          .air(180, { gsKt: 90, vsFpm: -600 })
          .air(23, { gsKt: 70, vsFpm: -500, hz: 2 })
          .air(1.5, { gsKt: 60, vsFpm: -60, hz: 20 });
        landAndStop(b, { touchdownFpm: 60, gSeries: [1.05] });
      }
      return b.build();
    },
  },
  {
    name: 'radar-spotted',
    description:
      'M3 radar heat: the cross-country east at ~2,000 ft AGL (climb at 600 fpm, 300 s cruise at 90 kt, descent), a 60 fpm landing and a stop. The test centres a 12 nm ring on the middle of the cruise: well over 3 nm flown visible (above 500 ft AGL inside the ring), so SPOTTED.',
    build: () => crossCountry(START, (b) => b.air(300, { gsKt: 90, vsFpm: 0 })),
  },
  {
    name: 'radar-clean-low',
    description:
      'M3 radar heat: the same route kept low: departure to ~198 ft AGL, a 300 fpm climb for 20 s to ~298 ft, 300 s level at 90 kt, a 300 fpm descent for 20 s, final, a 60 fpm landing and a stop. Never above 500 ft AGL, so never visible inside the ring: a clean run.',
    build: () => {
      const b = new FlightBuilder({ ...START, engineType: 'piston' });
      departure(b);
      b.air(20, { gsKt: 90, vsFpm: 300 })
        .air(300, { gsKt: 90, vsFpm: 0 })
        .air(20, { gsKt: 80, vsFpm: -300 })
        .air(23, { gsKt: 70, vsFpm: -500, hz: 2 })
        .air(1.5, { gsKt: 60, vsFpm: -60, hz: 20 });
      return landAndStop(b, { touchdownFpm: 60, gSeries: [1.05] }).build();
    },
  },
  {
    name: 'heat-call-accepted',
    description:
      'M3 heat call: departure east, a 600 fpm climb at 90 kt for 180 s to ~1,998 ft AGL, 120 s level east at 90 kt (3 nm), then a turn north and a 1,500 fpm descent for 64 s to ~398 ft AGL, 600 s low north at 90 kt (15 nm), a 500 fpm descent for 24 s, final, a 60 fpm landing and a stop. The test puts a destination ring just past the turn, so heat reaches 50% before it; the alternate field is the landing spot, well outside the ring.',
    build: () => {
      const b = new FlightBuilder({ ...START, engineType: 'piston' });
      departure(b);
      b.air(180, { gsKt: 90, vsFpm: 600 })
        .air(120, { gsKt: 90, vsFpm: 0 })
        .heading(0)
        .air(64, { gsKt: 90, vsFpm: -1500 })
        .air(600, { gsKt: 90, vsFpm: 0 })
        .air(24, { gsKt: 80, vsFpm: -500 })
        .air(23, { gsKt: 70, vsFpm: -500, hz: 2 })
        .air(1.5, { gsKt: 60, vsFpm: -60, hz: 20 });
      return landAndStop(b, { touchdownFpm: 60, gSeries: [1.05] }).build();
    },
  },
];

export function scenarioFixture(s: Scenario): TelemetryFixture {
  return {
    // Literal duplicated from FIXTURE_FORMAT: this file runs under Node type
    // stripping, which can't load @smuggler/sim at runtime; tsc checks the literal.
    format: 'smuggler.telemetry-fixture',
    version: 1,
    meta: { name: s.name, synthetic: true, description: `SYNTHETIC (generated): ${s.description}` },
    samples: s.build(),
  };
}

/** Stable JSON layout: one sample per line, so diffs stay readable. */
export function fixtureToJson(f: TelemetryFixture): string {
  const head = JSON.stringify({ format: f.format, version: f.version, meta: f.meta });
  const samples = f.samples.map((s) => `    ${JSON.stringify(s)}`).join(',\n');
  return `${head.slice(0, -1)},\n  "samples": [\n${samples}\n  ]\n}\n`;
}
