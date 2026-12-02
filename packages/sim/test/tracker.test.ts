import { balance } from '@smuggler/content';
import { haversineNm, type TelemetrySample } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { FlightTracker, isWithinArrival, type FlightEvent } from '../src/tracker/index.js';
import { only, sample, types } from './tracker-helpers.js';

/**
 * Most sequences here are short hops (a few seconds airborne, landing where they lifted off), which
 * the rejected-takeoff rule would end as RejectedTakeoff. They test other rules, so they run with
 * that rule off; its own describe below runs with the real balance (new FlightTracker()).
 */
const SHORT_HOPS = { crash: balance.crash, tracker: { ...balance.tracker, rejectedTakeoffAirborneSecBelow: 0 } };
const hopTracker = (): FlightTracker => new FlightTracker(SHORT_HOPS);

function run(samples: readonly TelemetrySample[], tracker = hopTracker()): FlightEvent[] {
  const events = samples.flatMap((s) => tracker.update(s));
  return [...events, ...tracker.flush()];
}

const air = (t: number, o: Partial<TelemetrySample> = {}): TelemetrySample =>
  sample(t, { onGround: false, groundSpeedKt: 70, verticalSpeedFpm: 500, altAglFt: 300, ...o });

/** Parked, taxi (off-block at 1 s), roll, liftoff at 3 s, airborne at 1 Hz until `airborneUntilMs`. */
function departure(airborneUntilMs = 8000, airOverrides: (t: number) => Partial<TelemetrySample> = () => ({})) {
  const out = [sample(0), sample(1000, { groundSpeedKt: 10 }), sample(2000, { groundSpeedKt: 50 })];
  for (let t = 3000; t <= airborneUntilMs; t += 1000) out.push(air(t, airOverrides(t)));
  return out;
}

/** Departure, then a touchdown edge at 9 s with the given values, rollout and stop. */
function landing(vsFpm: number, g: number, extra: Partial<TelemetrySample> = {}): TelemetrySample[] {
  return [
    ...departure(8000),
    sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: vsFpm, gForce: g, ...extra }),
    sample(9600, { groundSpeedKt: 40, touchdownNormalVelocityFpm: vsFpm }),
    sample(10600, { groundSpeedKt: 2, touchdownNormalVelocityFpm: vsFpm }),
  ];
}

describe('FlightTracker states and basic flight', () => {
  it('walks PARKED → TAXI → TAKEOFF_ROLL → AIRBORNE → LANDED → STOPPED', () => {
    const tr = hopTracker();
    const seen: string[] = [tr.getState()];
    for (const s of landing(120, 1.2)) {
      tr.update(s);
      if (seen.at(-1) !== tr.getState()) seen.push(tr.getState());
    }
    expect(seen).toEqual(['DISCONNECTED', 'PARKED', 'TAXI', 'TAKEOFF_ROLL', 'AIRBORNE', 'LANDED', 'STOPPED']);
  });

  it('emits OffBlock, TakeoffDetected, TouchdownDetected, Stopped with the flight record', () => {
    const events = run(landing(120, 1.2));
    expect(types(events)).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'Stopped']);
    const [stopped] = only(events, 'Stopped');
    expect(stopped?.flight).toMatchObject({
      offBlockAtMs: 1000,
      takeoffAtMs: 3000,
      takeoffPosition: expect.objectContaining({ latDeg: expect.any(Number), lonDeg: expect.any(Number) }),
      landingAtMs: 9000,
      onBlockAtMs: 10600,
      simAirborneSec: 6,
      crash: null,
      notTracked: false,
      touchdown: { atMs: 9000, vsFpm: 120, peakG: 1.2, vsSource: 'touchdownVar' },
    });
  });

  it('ignores samples without position or on-ground state', () => {
    const tr = hopTracker();
    expect(tr.update(sample(0, { latDeg: null }))).toEqual([]);
    expect(tr.update(sample(0, { onGround: null }))).toEqual([]);
    expect(tr.getState()).toBe('DISCONNECTED');
  });

  it('a stop during taxi is not Stopped; only a stop after landing is', () => {
    const events = run([sample(0), sample(1000, { groundSpeedKt: 10 }), sample(2000, { groundSpeedKt: 0 })]);
    expect(types(events)).toEqual(['OffBlock']);
  });

  it('is deterministic', () => {
    expect(run(landing(450, 1.9))).toEqual(run(landing(450, 1.9)));
  });
});

describe('takeoff rule: airborne > 3 s with GS > 40 kt', () => {
  it('exactly 3 s airborne is not yet a takeoff; the next sample is', () => {
    const tr = hopTracker();
    const s = departure(7000);
    const atSix = s.filter((x) => x.receivedAtMs <= 6000).flatMap((x) => tr.update(x));
    expect(types(atSix)).toEqual(['OffBlock']); // liftoff 3000 → 6000 is exactly 3 s
    const next = tr.update(s.find((x) => x.receivedAtMs === 7000) as TelemetrySample);
    expect(next).toEqual([
      { type: 'TakeoffDetected', atMs: 3000, detectedAtMs: 7000, latDeg: 35, lonDeg: -100, fuelKg: 100 },
    ]);
  });

  it('GS exactly 40 kt is not enough', () => {
    expect(types(run(departure(10_000, () => ({ groundSpeedKt: 40 }))))).toEqual(['OffBlock']);
    expect(types(run(departure(10_000, () => ({ groundSpeedKt: 40.01 }))))).toContain('TakeoffDetected');
  });

  it('a bounce back onto the runway restarts the 3 s', () => {
    const events = run([
      sample(0),
      sample(1000, { groundSpeedKt: 10 }),
      sample(2000, { groundSpeedKt: 50 }),
      air(3000),
      air(5000),
      sample(5500, { groundSpeedKt: 55 }), // bounce
      air(6000),
      air(9000), // 3 s after 6000: not yet
      air(9001),
    ]);
    expect(only(events, 'TakeoffDetected')).toMatchObject([{ atMs: 6000, detectedAtMs: 9001 }]);
  });

  it('uses sim time: at ×4 sim rate 1 wall second is 4 sim seconds', () => {
    const tr = hopTracker();
    const s = [
      sample(0),
      sample(1000, { groundSpeedKt: 10 }),
      sample(2000, { groundSpeedKt: 50 }),
      air(3000, { simRate: 4 }),
      air(4000, { simRate: 4 }),
    ];
    expect(types(run(s, tr))).toEqual(['OffBlock', 'TakeoffDetected']);
  });
});

describe('touchdown capture', () => {
  it('captures VS from the touchdown variable (positive = descent) and the peak G within ±0.5 s', () => {
    const s = [
      ...departure(8000),
      air(8500, { gForce: 2.4, verticalSpeedFpm: -300 }), // T − 500: inside
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 300, gForce: 1.6 }),
      sample(9500, { groundSpeedKt: 50, touchdownNormalVelocityFpm: 300, gForce: 2.2 }), // T + 500: inside
      sample(9501, { groundSpeedKt: 50, touchdownNormalVelocityFpm: 300, gForce: 3.5 }), // outside
    ];
    const events = run(s);
    expect(only(events, 'TouchdownDetected')).toEqual([
      {
        type: 'TouchdownDetected',
        atMs: 9000,
        latDeg: 35,
        lonDeg: -100,
        vsFpm: 300,
        vsSource: 'touchdownVar',
        g: 2.4,
        fuelKg: 100,
        rejectedTouchdownVarFpm: null,
      },
    ]);
  });

  it('a G peak 0.6 s before the edge is outside the window', () => {
    const s = [
      ...departure(8000),
      air(8400, { gForce: 3 }),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 900, gForce: 1.5 }),
      sample(9600, { groundSpeedKt: 40 }),
    ];
    const events = run(s);
    expect(only(events, 'TouchdownDetected')[0]?.g).toBe(1.5);
    expect(types(events)).not.toContain('CrashDetected');
  });

  it('skips a stale touchdown value left from an earlier landing and reads the refreshed one', () => {
    const stale = 950;
    const s = [
      ...departure(8000, () => ({ touchdownNormalVelocityFpm: stale })),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: stale, gForce: 2.6 }),
      sample(9100, { groundSpeedKt: 54, touchdownNormalVelocityFpm: stale }),
      sample(9200, { groundSpeedKt: 53, touchdownNormalVelocityFpm: 310 }),
      sample(9800, { groundSpeedKt: 40, touchdownNormalVelocityFpm: 310 }),
    ];
    const events = run(s);
    expect(only(events, 'TouchdownDetected')).toMatchObject([{ vsFpm: 310, vsSource: 'touchdownVar', g: 2.6 }]);
    expect(types(events)).not.toContain('CrashDetected');
  });

  it('a refreshed value arriving after the window is ignored: falls back to the last airborne VS', () => {
    const s = [
      ...departure(8000, () => ({ touchdownNormalVelocityFpm: 450, verticalSpeedFpm: -220 })),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 450 }),
      sample(9400, { groundSpeedKt: 54, touchdownNormalVelocityFpm: 450 }),
      sample(9600, { groundSpeedKt: 53, touchdownNormalVelocityFpm: 999 }),
    ];
    expect(only(run(s), 'TouchdownDetected')).toMatchObject([{ vsFpm: 220, vsSource: 'verticalSpeed' }]);
  });

  it('records fuel at takeoff (liftoff sample) and at landing (edge sample)', () => {
    const s = [
      sample(0, { fuelTotalKg: 100 }),
      sample(1000, { groundSpeedKt: 10, fuelTotalKg: 99 }),
      sample(2000, { groundSpeedKt: 50, fuelTotalKg: 98 }),
      air(3000, { fuelTotalKg: 97 }),
      air(7000, { fuelTotalKg: 90 }),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 100, fuelTotalKg: 80 }),
      sample(10000, { groundSpeedKt: 1, fuelTotalKg: 79 }),
    ];
    const [stopped] = only(run(s), 'Stopped');
    expect(stopped?.flight.fuelAtTakeoffKg).toBe(97);
    expect(stopped?.flight.fuelAtLandingKg).toBe(80);
  });
});

describe('touchdown plausibility guard ([D] > 600 fpm, > 3× the last airborne descent, G < 1.2; all strict)', () => {
  /**
   * Departure whose last airborne sample descends at `lastVsFpm`, then an edge at 9 s with a fresh
   * `tdv`. Every sample inside the ±0.5 s window reads `g`, so `g` is the peak.
   */
  function settle(tdv: number, g: number | null, lastVsFpm: number | null = -100): TelemetrySample[] {
    return [
      ...departure(8000),
      air(8800, { verticalSpeedFpm: lastVsFpm, altAglFt: 1, gForce: g }),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: tdv, gForce: g }),
      sample(9300, { groundSpeedKt: 54, touchdownNormalVelocityFpm: tdv, gForce: g }),
      sample(10600, { groundSpeedKt: 2, touchdownNormalVelocityFpm: tdv }),
    ];
  }
  const td = (s: TelemetrySample[], tracker?: FlightTracker) => only(run(s, tracker), 'TouchdownDetected')[0];

  it('the logged case: 4,178 fpm at 0.84 G after a gentle settle falls back to the last airborne VS', () => {
    expect(td(settle(4178.06, 0.837, -70))).toMatchObject({ vsFpm: 70, vsSource: 'verticalSpeed', g: 0.837, rejectedTouchdownVarFpm: 4178.06 });
    const [stopped] = only(run(settle(4178.06, 0.837, -70)), 'Stopped');
    expect(stopped?.flight.touchdown).toMatchObject({ vsFpm: 70, vsSource: 'verticalSpeed' });
  });

  it('601 fpm at 1.19 G is distrusted; exactly 600 fpm, or exactly 1.2 G, is kept', () => {
    expect(td(settle(601, 1.19))).toMatchObject({ vsFpm: 100, vsSource: 'verticalSpeed', rejectedTouchdownVarFpm: 601 });
    expect(td(settle(600, 1.19))).toMatchObject({ vsFpm: 600, vsSource: 'touchdownVar', rejectedTouchdownVarFpm: null });
    expect(td(settle(601, 1.2))).toMatchObject({ vsFpm: 601, vsSource: 'touchdownVar', rejectedTouchdownVarFpm: null });
  });

  it('the ratio is strict: 601 fpm over a 200 fpm descent (3× = 600) is distrusted, 603 over 201 (3× = 603) is kept', () => {
    expect(td(settle(601, 1.0, -200))).toMatchObject({ vsFpm: 200, vsSource: 'verticalSpeed' });
    expect(td(settle(603, 1.0, -201))).toMatchObject({ vsFpm: 603, vsSource: 'touchdownVar' });
  });

  it('a climbing last sample counts as 0 descent, and the fallback is 0 fpm (not a negative or |climb| rate)', () => {
    expect(td(settle(4178, 0.9, 250))).toMatchObject({ vsFpm: 0, vsSource: 'verticalSpeed', rejectedTouchdownVarFpm: 4178 });
  });

  it('without a last airborne VS or a G peak the value stands', () => {
    expect(td(settle(4178, 0.9, null))).toMatchObject({ vsFpm: 4178, vsSource: 'touchdownVar' });
    expect(td(settle(4178, null))).toMatchObject({ vsFpm: 4178, vsSource: 'touchdownVar' });
  });

  it('never hides a hard-landing crash (that needs G > 2.5)', () => {
    const events = run(settle(4178, 2.6, -70));
    expect(only(events, 'TouchdownDetected')[0]).toMatchObject({ vsFpm: 4178, vsSource: 'touchdownVar' });
    expect(types(events)).toContain('CrashDetected');
  });

  it('applies to a bounce re-touch too, and the flight keeps the worse real touchdown', () => {
    const s = [
      ...departure(8000),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 120, gForce: 1.2 }),
      sample(9200, { groundSpeedKt: 54, touchdownNormalVelocityFpm: 120 }),
      air(9600, { groundSpeedKt: 54, verticalSpeedFpm: 300, altAglFt: 3, touchdownNormalVelocityFpm: 120 }),
      air(10000, { groundSpeedKt: 53, verticalSpeedFpm: -80, altAglFt: 1, touchdownNormalVelocityFpm: 120 }),
      sample(10500, { groundSpeedKt: 52, touchdownNormalVelocityFpm: 4800, gForce: 0.95 }),
      sample(11100, { groundSpeedKt: 30, touchdownNormalVelocityFpm: 4800 }),
      sample(12000, { groundSpeedKt: 2, touchdownNormalVelocityFpm: 4800 }),
    ];
    const events = run(s);
    expect(only(events, 'TouchdownDetected')).toMatchObject([
      { atMs: 9000, vsFpm: 120, vsSource: 'touchdownVar', rejectedTouchdownVarFpm: null },
      { atMs: 10500, vsFpm: 80, vsSource: 'verticalSpeed', rejectedTouchdownVarFpm: 4800 },
    ]);
    expect(only(events, 'Stopped')[0]?.flight.touchdown).toMatchObject({ atMs: 9000, vsFpm: 120 });
  });

  it('reads its thresholds from balance', () => {
    expect(balance.tracker).toMatchObject({ touchdownVarSuspectFpmAbove: 600, touchdownVarSuspectRatioAbove: 3, touchdownVarSuspectGBelow: 1.2 });
    const off = new FlightTracker({ crash: balance.crash, tracker: { ...SHORT_HOPS.tracker, touchdownVarSuspectGBelow: 0 } });
    expect(td(settle(4178, 0.84, -70), off)).toMatchObject({ vsFpm: 4178, vsSource: 'touchdownVar' });
  });
});

describe('hard-landing crash: VS > 800 fpm AND G > 2.5 (both strict)', () => {
  const crashes = (vs: number, g: number) => only(run(landing(vs, g)), 'CrashDetected');

  it('exactly 800 fpm with exactly 2.5 G is not a crash', () => {
    expect(crashes(800, 2.5)).toEqual([]);
  });

  it('801 fpm with 2.51 G is a crash, at the touchdown point', () => {
    expect(crashes(801, 2.51)).toEqual([
      { type: 'CrashDetected', kind: 'hardLanding', atMs: 9000, latDeg: 35, lonDeg: -100 },
    ]);
  });

  it('needs both: 801 fpm at 2.5 G and 800 fpm at 2.51 G are not crashes', () => {
    expect(crashes(801, 2.5)).toEqual([]);
    expect(crashes(800, 2.51)).toEqual([]);
  });

  it('reads the thresholds from balance', () => {
    expect(balance.crash.hardLandingVsFpmAbove).toBe(800);
    const strict = new FlightTracker({ crash: { ...balance.crash, hardLandingVsFpmAbove: 100 }, tracker: SHORT_HOPS.tracker });
    expect(types(run(landing(150, 2.6), strict))).toContain('CrashDetected');
  });

  it('the crash follows the TouchdownDetected event and is on the flight record', () => {
    const events = run(landing(900, 2.7));
    expect(types(events)).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'CrashDetected', 'Stopped']);
    expect(only(events, 'Stopped')[0]?.flight.crash).toEqual({ kind: 'hardLanding', atMs: 9000, latDeg: 35, lonDeg: -100 });
  });
});

describe('bounces: each on-ground edge is captured and crash-checked until Stopped ([D] graded on the worst)', () => {
  /** A light touchdown at 9 s, a 1 s bounce, then a second edge at 10.5 s with the given values. */
  function bounce(vsFpm: number, g: number): TelemetrySample[] {
    return [
      ...departure(8000),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 100, gForce: 1.2 }),
      sample(9200, { groundSpeedKt: 54, touchdownNormalVelocityFpm: 100 }),
      air(9600, { groundSpeedKt: 54, verticalSpeedFpm: 300, altAglFt: 3, touchdownNormalVelocityFpm: 100 }),
      air(10000, { groundSpeedKt: 53, verticalSpeedFpm: -vsFpm, altAglFt: 1, touchdownNormalVelocityFpm: 100 }),
      sample(10500, { groundSpeedKt: 52, touchdownNormalVelocityFpm: vsFpm, gForce: g }),
      sample(11100, { groundSpeedKt: 30, touchdownNormalVelocityFpm: vsFpm }),
      sample(12000, { groundSpeedKt: 2, touchdownNormalVelocityFpm: vsFpm }),
    ];
  }

  it('801 fpm with 2.51 G on the bounce is a crash at the bounce point; 800 / 2.5 is not', () => {
    const events = run(bounce(801, 2.51));
    expect(types(events)).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'TouchdownDetected', 'CrashDetected', 'Stopped']);
    expect(only(events, 'CrashDetected')[0]).toMatchObject({ kind: 'hardLanding', atMs: 10500 });
    expect(types(run(bounce(800, 2.5)))).not.toContain('CrashDetected');
    expect(types(run(bounce(801, 2.5)))).not.toContain('CrashDetected');
  });

  it('the flight keeps the worst touchdown; a softer bounce does not replace a harder first touchdown', () => {
    const [worse] = only(run(bounce(400, 1.5)), 'Stopped');
    expect(worse?.flight.touchdown).toMatchObject({ atMs: 10500, vsFpm: 400 });
    expect(worse?.flight.landingAtMs).toBe(9000);
    const [softer] = only(run(bounce(40, 1.1)), 'Stopped');
    expect(softer?.flight.touchdown).toMatchObject({ atMs: 9000, vsFpm: 100 });
  });

  it('a bounce inside the first window closes that capture and opens a new one', () => {
    const s = [
      ...departure(8000),
      sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 100, gForce: 1.2 }),
      air(9200, { groundSpeedKt: 54, verticalSpeedFpm: -850, touchdownNormalVelocityFpm: 100 }),
      sample(9400, { groundSpeedKt: 53, touchdownNormalVelocityFpm: 850, gForce: 2.6 }),
      sample(10400, { groundSpeedKt: 2, touchdownNormalVelocityFpm: 850 }),
    ];
    const events = run(s);
    expect(only(events, 'TouchdownDetected').map((e) => e.atMs)).toEqual([9000, 9400]);
    expect(only(events, 'CrashDetected')).toMatchObject([{ kind: 'hardLanding', atMs: 9400 }]);
  });
});

describe('mid-air crash: G > 5 while airborne, > 10 s after takeoff', () => {
  const withG = (atMs: number, g: number) =>
    only(
      run(departure(20_000, (t) => ({ gForce: t === atMs ? g : 1 }))),
      'CrashDetected',
    );

  it('exactly 10 s after liftoff is inside the grace; just after is not', () => {
    expect(withG(13_000, 5.5)).toEqual([]); // liftoff 3000 + 10 s
    const tr = hopTracker();
    const s = [...departure(13_000), air(13_001, { gForce: 5.5, lonDeg: -100.01 })];
    expect(only(run(s, tr), 'CrashDetected')).toEqual([
      { type: 'CrashDetected', kind: 'midAir', atMs: 13_001, latDeg: 35, lonDeg: -100.01 },
    ]);
  });

  it('5.0 G is not a crash, 5.01 G is', () => {
    expect(withG(15_000, 5)).toEqual([]);
    expect(withG(15_000, 5.01)).toHaveLength(1);
  });

  it('only one crash per flight', () => {
    const events = run(departure(20_000, (t) => ({ gForce: t > 15_000 ? 6 : 1 })));
    expect(only(events, 'CrashDetected')).toHaveLength(1);
  });

  it('the grace counts sim time, not paused time', () => {
    // Liftoff at 3 s, paused from 4 s to 60 s, the spike 5 sim-seconds after liftoff.
    const s = [
      ...departure(4000),
      air(4000, { paused: true }),
      air(60_000, { paused: true }),
      air(60_000),
      air(64_000, { gForce: 5.5 }),
    ];
    expect(types(run(s))).not.toContain('CrashDetected');
  });
});

describe('go-around: climb > 300 fpm sustained for 10 s', () => {
  const touchAndGo = (climbFpm: number, climbUntilMs: number) => [
    ...departure(8000),
    sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 150, gForce: 1.3 }),
    sample(10_000, { groundSpeedKt: 60, touchdownNormalVelocityFpm: 150 }),
    ...Array.from({ length: (climbUntilMs - 11_000) / 1000 + 1 }, (_, i) =>
      air(11_000 + i * 1000, { verticalSpeedFpm: climbFpm, touchdownNormalVelocityFpm: 150 }),
    ),
  ];

  it('a touch-and-go climb of 10 s cancels the landing and emits GoAround', () => {
    const tr = hopTracker();
    const events = run(touchAndGo(301, 21_000), tr);
    expect(types(events)).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'GoAround']);
    expect(only(events, 'GoAround')[0]).toMatchObject({ kind: 'touchAndGo', atMs: 21_000 });
    expect(tr.getState()).toBe('GO_AROUND');
    expect(tr.getFlight()).toMatchObject({ landingAtMs: null, touchdown: null, fuelAtLandingKg: null, goArounds: 1 });
  });

  it('9 s of climb, or a climb of exactly 300 fpm, is not a go-around', () => {
    expect(types(run(touchAndGo(301, 20_000)))).not.toContain('GoAround');
    expect(types(run(touchAndGo(300, 25_000)))).not.toContain('GoAround');
  });

  it('a low pass (below 200 ft AGL after being above) and a sustained climb is a go-around', () => {
    const s = [
      ...departure(8000), // at 300 ft AGL: armed
      air(9000, { altAglFt: 150, verticalSpeedFpm: -500 }),
      ...Array.from({ length: 11 }, (_, i) => air(10_000 + i * 1000, { altAglFt: 150 + i * 60, verticalSpeedFpm: 800 })),
    ];
    const events = run(s);
    expect(only(events, 'GoAround')).toMatchObject([{ kind: 'lowPass', atMs: 20_000 }]);
  });

  it('the initial climb after takeoff is not a low pass', () => {
    const events = run(departure(30_000, (t) => ({ altAglFt: (t - 3000) / 100, verticalSpeedFpm: 800 })));
    expect(types(events)).not.toContain('GoAround');
  });
});

describe('stopped: GS < 5 kt after landing', () => {
  const stopAt = (gs: number) => [
    ...departure(8000),
    sample(9000, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 100 }),
    sample(10_000, { groundSpeedKt: gs, latDeg: 35.01 }),
  ];

  it('exactly 5 kt is not stopped, 4.99 kt is', () => {
    expect(types(run(stopAt(5)))).not.toContain('Stopped');
    expect(only(run(stopAt(4.99)), 'Stopped')).toMatchObject([{ atMs: 10_000, latDeg: 35.01, lonDeg: -100 }]);
  });

  it('closes the touchdown window first if the stop comes inside it', () => {
    const s = [...departure(8000), sample(9000, { groundSpeedKt: 6, touchdownNormalVelocityFpm: 60 }), sample(9200, { groundSpeedKt: 1 })];
    expect(types(run(s))).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'Stopped']);
  });

  it('moving again after Stopped starts a new flight (off-block)', () => {
    const s = [...stopAt(1), sample(11_000, { groundSpeedKt: 8 })];
    expect(types(run(s))).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'Stopped', 'OffBlock']);
  });
});

describe('rejected takeoff: a stop within 3 nm of the liftoff point after < 60 s airborne ([D], user decision 2026-12-02)', () => {
  /** Liftoff at 3 s (35° N), airborne to the touchdown edge at `edgeMs`, stop at `stopLatDeg` (default: the liftoff point). */
  function shortHop(edgeMs: number, stopLatDeg = 35, extra: Partial<TelemetrySample> = {}): TelemetrySample[] {
    const out = departure(Math.min(8000, edgeMs - 500));
    for (let t = 9000; t < edgeMs; t += 1000) out.push(air(t));
    out.push(sample(edgeMs, { groundSpeedKt: 55, touchdownNormalVelocityFpm: 80, latDeg: stopLatDeg, ...extra }));
    out.push(sample(edgeMs + 1000, { groundSpeedKt: 2, touchdownNormalVelocityFpm: 80, latDeg: stopLatDeg }));
    return out;
  }
  const LIFTOFF = { latDeg: 35, lonDeg: -100 };
  /** The real balance, rule on. */
  const runReal = (samples: readonly TelemetrySample[]) => run(samples, new FlightTracker());

  it('59.999 s airborne is a rejected takeoff; exactly 60 s is an ordinary stop', () => {
    const rejected = runReal(shortHop(3000 + 59_999));
    expect(types(rejected)).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'RejectedTakeoff']);
    const [r] = only(rejected, 'RejectedTakeoff');
    expect(r).toMatchObject({ atMs: 3000 + 60_999, distanceNm: 0 });
    expect(r?.flight.simAirborneSec).toBeCloseTo(59.999, 6);
    expect(r?.flight).toMatchObject({ takeoffAtMs: 3000, crash: null });
    expect(types(runReal(shortHop(3000 + 60_000)))).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'Stopped']);
  });

  it('the radius is inclusive: exactly the radius away is rejected, just beyond it is a stop', () => {
    const stopLat = 35 + 2.9 / 60;
    const nm = haversineNm(LIFTOFF, { latDeg: stopLat, lonDeg: -100 });
    const at = (radiusNm: number) =>
      types(run(shortHop(20_000, stopLat), new FlightTracker({ crash: balance.crash, tracker: { ...balance.tracker, rejectedTakeoffRadiusNm: radiusNm } })));
    expect(at(nm)).toContain('RejectedTakeoff');
    expect(at(nm - 1e-9)).not.toContain('RejectedTakeoff');
    expect(at(nm - 1e-9)).toContain('Stopped');
  });

  it('with balance (3 nm): 2.9 nm away is rejected, 3.1 nm is a stop', () => {
    expect(balance.tracker).toMatchObject({ rejectedTakeoffRadiusNm: 3, rejectedTakeoffAirborneSecBelow: 60 });
    const near = only(runReal(shortHop(20_000, 35 + 2.9 / 60)), 'RejectedTakeoff')[0];
    expect(near?.distanceNm).toBeGreaterThan(2.8);
    expect(near?.distanceNm).toBeLessThanOrEqual(3);
    expect(types(runReal(shortHop(20_000, 35 + 3.1 / 60)))).toContain('Stopped');
  });

  it('a crash is never a rejected takeoff', () => {
    const events = runReal(shortHop(20_000, 35, { touchdownNormalVelocityFpm: 900, gForce: 2.8 }));
    expect(types(events)).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'CrashDetected', 'Stopped']);
  });

  it('a flight joined in the air has no liftoff point: its stop is an ordinary Stopped', () => {
    const s = [air(0), air(1000), sample(2000, { groundSpeedKt: 50, touchdownNormalVelocityFpm: 80 }), sample(3000, { groundSpeedKt: 1 })];
    expect(types(runReal(s))).toEqual(['NotTracked', 'TouchdownDetected', 'Stopped']);
  });

  it('moving again after a rejected takeoff starts a new flight', () => {
    const s = [...shortHop(20_000), sample(22_000, { groundSpeedKt: 8 }), sample(23_000, { groundSpeedKt: 50 }), air(24_000)];
    expect(types(runReal(s)).slice(3)).toEqual(['RejectedTakeoff', 'OffBlock']);
  });
});

describe('simAirborneSec', () => {
  it('sums airborne intervals × sim rate and skips paused intervals', () => {
    const s = [
      ...departure(5000), // 3000→5000: 2 s
      air(6000, { simRate: 4 }), // 5000→6000 at rate 1: 1 s
      air(7000, { simRate: 4 }), // 6000→7000 at ×4: 4 s
      air(7000, { paused: true }), // 0 s
      air(30_000, { paused: true }), // paused: 0 s
      air(30_000), // unpause re-send: 0 s (previous sample paused)
      air(31_000), // 1 s
      sample(32_000, { groundSpeedKt: 50, touchdownNormalVelocityFpm: 100 }), // 1 s
      sample(33_000, { groundSpeedKt: 1 }),
    ];
    const [stopped] = only(run(s), 'Stopped');
    expect(stopped?.flight.simAirborneSec).toBe(2 + 1 + 4 + 1 + 1);
  });
});

describe('slew/teleport guard: jump > GS × dt + 2 nm', () => {
  // 0.1° of latitude ≈ 6.0 nm.
  it('flags the flight not tracked but keeps its events', () => {
    const s = [
      ...departure(7000),
      air(8000, { latDeg: 35.1 }),
      sample(9000, { latDeg: 35.1, groundSpeedKt: 50, touchdownNormalVelocityFpm: 90 }),
      sample(10_000, { latDeg: 35.1, groundSpeedKt: 1 }),
    ];
    const events = run(s);
    expect(types(events)).toEqual(['OffBlock', 'TakeoffDetected', 'NotTracked', 'TouchdownDetected', 'Stopped']);
    const [nt] = only(events, 'NotTracked');
    expect(nt).toMatchObject({ reason: 'slew', atMs: 8000 });
    expect(nt?.jumpNm).toBeGreaterThan(5.9);
    expect(only(events, 'Stopped')[0]?.flight).toMatchObject({ notTracked: true, notTrackedReasons: ['slew'] });
  });

  it('a move within GS × dt + 2 nm is fine; just beyond it is a jump', () => {
    // 360 kt for 10 s = 1 nm, + 2 nm pad = 3 nm allowed. 1 nm = 1/60° latitude.
    const fast = (dLatNm: number) => [
      ...departure(5000, () => ({ groundSpeedKt: 360 })),
      air(15_000, { groundSpeedKt: 360, latDeg: 35 + dLatNm / 60 }),
    ];
    expect(types(run(fast(2.99)))).not.toContain('NotTracked');
    expect(types(run(fast(3.01)))).toContain('NotTracked');
  });

  it('allows for the sim rate (×4 covers 4× the distance)', () => {
    const s = [...departure(5000, () => ({ groundSpeedKt: 360, simRate: 4 })), air(15_000, { groundSpeedKt: 360, simRate: 4, latDeg: 35 + 5.5 / 60 })];
    expect(types(run(s))).not.toContain('NotTracked'); // 360 kt × 40 sim-s = 4 nm + 2 nm
  });
});

describe('disconnects and joining mid-flight', () => {
  it('joining in the air marks the flight not tracked, and the mid-air grace starts at the join', () => {
    const tr = hopTracker();
    const events = run([air(0), air(5000, { gForce: 6 }), air(11_000, { gForce: 6 })], tr);
    expect(types(events)).toEqual(['NotTracked', 'CrashDetected']);
    expect(only(events, 'NotTracked')[0]?.reason).toBe('joinedAirborne');
    expect(tr.getFlight()).toMatchObject({ offBlockAtMs: null, takeoffAtMs: null, takeoffPosition: null, notTracked: true });
  });

  it('a disconnect mid-flight marks it not tracked; landing while away gives LANDED without touchdown values', () => {
    const tr = hopTracker();
    const before = departure(8000).flatMap((s) => tr.update(s));
    expect(types(before)).toEqual(['OffBlock', 'TakeoffDetected']);
    expect(tr.disconnect(8500)).toMatchObject([{ type: 'NotTracked', reason: 'disconnected', atMs: 8500 }]);
    expect(tr.getState()).toBe('DISCONNECTED');
    const after = [sample(60_000, { groundSpeedKt: 20 }), sample(61_000, { groundSpeedKt: 2 })].flatMap((s) =>
      tr.update(s),
    );
    expect(types(after)).toEqual(['Stopped']);
    expect(only(after, 'Stopped')[0]?.flight).toMatchObject({
      landingAtMs: 60_000,
      touchdown: null,
      notTrackedReasons: ['disconnected'],
    });
  });

  it('a disconnect with no flight just waits for the next sample', () => {
    const tr = hopTracker();
    tr.update(sample(0));
    expect(tr.disconnect(100)).toEqual([]);
    tr.update(sample(5000));
    expect(tr.getState()).toBe('PARKED');
  });
});

describe('isWithinArrival (balance.arrival.radiusNm = 3 nm)', () => {
  const dest = { latDeg: 35, lonDeg: -100 };
  it('is inclusive at 3 nm and false just beyond', () => {
    expect(isWithinArrival({ latDeg: 35 + 2.99 / 60, lonDeg: -100 }, dest)).toBe(true);
    expect(isWithinArrival({ latDeg: 35 + 3.01 / 60, lonDeg: -100 }, dest)).toBe(false);
  });
  it('accepts a Stopped event directly', () => {
    const [stopped] = only(run(landing(100, 1.1)), 'Stopped');
    expect(stopped && isWithinArrival(stopped, dest)).toBe(true);
  });
});
