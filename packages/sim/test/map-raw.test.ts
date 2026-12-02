import { describe, expect, it } from 'vitest';
import {
  engineKindFromEnum,
  KG_PER_LB,
  mapRawToSample,
  precipFromMask,
  radiansToHeadingDeg,
  zuluToEpochMs,
  type RawTelemetry,
  type SampleContext,
} from '../src/index.js';

const CTX: SampleContext = { receivedAtMs: 1_700_000_000_000, paused: false, pauseEx1Flags: null };

const FULL: RawTelemetry = {
  lat: 47.4502,
  lon: -122.3088,
  altMsl: 4500,
  altAgl: 4067.5,
  headingTrueRad: Math.PI / 2,
  groundSpeedKt: 142.5,
  verticalSpeedFps: -10,
  gForce: 1.02,
  onGround: 0,
  touchdownNormalFps: 13.35,
  simRate: 4,
  fuelTotalLb: 300,
  windSpeedKt: 22,
  visibilityM: 4828,
  precipMask: 4,
  zuluTimeS: 45_296.5,
  zuluDay: 29,
  zuluMonth: 11,
  zuluYear: 2026,
  engineType: 5,
  title: 'Generic Trainer 172 Asobo  ',
  liveryName: 'Blue Stripe',
  atcModel: 'TT:ATCCOM.AC_MODEL_C172.0.text',
};

describe('mapRawToSample', () => {
  it('converts a full packet to project units', () => {
    const s = mapRawToSample(FULL, CTX);
    expect(s.receivedAtMs).toBe(CTX.receivedAtMs);
    expect(s.latDeg).toBe(47.4502);
    expect(s.lonDeg).toBe(-122.3088);
    expect(s.altMslFt).toBe(4500);
    expect(s.altAglFt).toBe(4067.5);
    expect(s.headingTrueDeg).toBeCloseTo(90, 10);
    expect(s.groundSpeedKt).toBe(142.5);
    expect(s.verticalSpeedFpm).toBe(-600); // -10 ft/s × 60
    expect(s.gForce).toBe(1.02);
    expect(s.onGround).toBe(false);
    expect(s.touchdownNormalVelocityFpm).toBeCloseTo(801, 10); // 13.35 ft/s × 60
    expect(s.simRate).toBe(4);
    expect(s.fuelTotalKg).toBeCloseTo(136.077711, 6); // 300 lb × 0.45359237
    expect(s.windSpeedKt).toBe(22);
    expect(s.visibilityM).toBe(4828);
    expect(s.precip).toBe('rain');
    expect(s.simZuluMs).toBe(Date.UTC(2026, 10, 29, 12, 34, 56, 500));
    expect(s.engineType).toBe('turboprop');
    expect(s.title).toBe('Generic Trainer 172 Asobo');
    expect(s.liveryName).toBe('Blue Stripe');
    expect(s.atcModel).toBe('TT:ATCCOM.AC_MODEL_C172.0.text');
    expect(s.paused).toBe(false);
    expect(s.pauseEx1Flags).toBeNull();
  });

  it('converts touchdown normal velocity ft/s → fpm at the 800 fpm crash edge', () => {
    expect(mapRawToSample({ touchdownNormalFps: 800 / 60 }, CTX).touchdownNormalVelocityFpm).toBeCloseTo(800, 9);
    expect(mapRawToSample({ touchdownNormalFps: 0 }, CTX).touchdownNormalVelocityFpm).toBe(0);
    // Sign is kept as reported; the sign convention is an MSFS manual check.
    expect(mapRawToSample({ touchdownNormalFps: -2.5 }, CTX).touchdownNormalVelocityFpm).toBe(-150);
  });

  it('maps SIM ON GROUND to a boolean (any non-zero is true)', () => {
    expect(mapRawToSample({ onGround: 1 }, CTX).onGround).toBe(true);
    expect(mapRawToSample({ onGround: 0 }, CTX).onGround).toBe(false);
    expect(mapRawToSample({ onGround: 1.0000001 }, CTX).onGround).toBe(true);
    expect(mapRawToSample({}, CTX).onGround).toBeNull();
  });

  it('turns missing, NaN and infinite values into null and blank strings into null', () => {
    const s = mapRawToSample(
      { lat: Number.NaN, lon: Number.POSITIVE_INFINITY, gForce: Number.NEGATIVE_INFINITY, title: '   ', liveryName: '' },
      CTX,
    );
    expect(s.latDeg).toBeNull();
    expect(s.lonDeg).toBeNull();
    expect(s.gForce).toBeNull();
    expect(s.title).toBeNull();
    expect(s.liveryName).toBeNull();
    expect(s.atcModel).toBeNull();
    expect(s.verticalSpeedFpm).toBeNull();
    expect(s.fuelTotalKg).toBeNull();
    expect(s.precip).toBeNull();
    expect(s.simZuluMs).toBeNull();
    expect(s.engineType).toBeNull();
  });

  it('passes the pause context through', () => {
    const s = mapRawToSample({}, { receivedAtMs: 5, paused: true, pauseEx1Flags: 4 });
    expect(s.paused).toBe(true);
    expect(s.pauseEx1Flags).toBe(4);
    expect(s.receivedAtMs).toBe(5);
  });
});

describe('unit helpers', () => {
  it('KG_PER_LB is the exact international pound', () => {
    expect(KG_PER_LB).toBe(0.45359237);
  });

  it('radiansToHeadingDeg normalises to [0, 360)', () => {
    expect(radiansToHeadingDeg(0)).toBe(0);
    expect(radiansToHeadingDeg(Math.PI)).toBeCloseTo(180, 10);
    expect(radiansToHeadingDeg(2 * Math.PI)).toBeCloseTo(0, 10);
    expect(radiansToHeadingDeg(-Math.PI / 2)).toBeCloseTo(270, 10);
    expect(radiansToHeadingDeg((359.5 * Math.PI) / 180)).toBeCloseTo(359.5, 10);
  });

  it('engineKindFromEnum reads the MSFS 2024 ENGINE TYPE enum; anything else is unknown', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(engineKindFromEnum)).toEqual(['piston', 'jet', 'none', 'heloTurbine', 'unsupported', 'turboprop', 'electric']);
    expect(engineKindFromEnum(7)).toBe('unknown');
    expect(engineKindFromEnum(-1)).toBe('unknown');
    expect(engineKindFromEnum(1.5)).toBe('unknown');
  });

  it('precipFromMask reads the 2/4/8 mask', () => {
    expect(precipFromMask(2)).toBe('none');
    expect(precipFromMask(4)).toBe('rain');
    expect(precipFromMask(8)).toBe('snow');
    expect(precipFromMask(0)).toBe('unknown');
  });

  it('zuluToEpochMs builds UTC ms and rejects out-of-range parts', () => {
    expect(zuluToEpochMs({ zuluYear: 2026, zuluMonth: 1, zuluDay: 1, zuluTimeS: 0 })).toBe(Date.UTC(2026, 0, 1));
    expect(zuluToEpochMs({ zuluYear: 2026, zuluMonth: 13, zuluDay: 1, zuluTimeS: 0 })).toBeNull();
    expect(zuluToEpochMs({ zuluYear: 2026, zuluMonth: 1, zuluDay: 1, zuluTimeS: 86_400 })).toBeNull();
    expect(zuluToEpochMs({ zuluYear: 2026, zuluMonth: 1, zuluTimeS: 10 })).toBeNull();
  });
});
