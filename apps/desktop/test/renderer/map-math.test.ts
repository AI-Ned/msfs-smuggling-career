import { describe, expect, it } from 'vitest';
import { aircraftMarkerState, headingToRotationDeg } from '../../src/renderer/src/map/aircraft-marker';
import { frameStats } from '../../src/renderer/src/map/frame-stats';

describe('headingToRotationDeg (true heading → clockwise marker rotation)', () => {
  it('passes headings in [0, 360) through unchanged', () => {
    expect(headingToRotationDeg(0)).toBe(0);
    expect(headingToRotationDeg(90)).toBe(90);
    expect(headingToRotationDeg(271.5)).toBe(271.5);
    expect(headingToRotationDeg(359.999)).toBeCloseTo(359.999, 9);
  });

  it('wraps 360 and above, and negative headings, into [0, 360)', () => {
    expect(headingToRotationDeg(360)).toBe(0);
    expect(headingToRotationDeg(450)).toBe(90);
    expect(headingToRotationDeg(-90)).toBe(270);
    expect(headingToRotationDeg(-360)).toBe(0);
    expect(Object.is(headingToRotationDeg(-0), 0)).toBe(true);
    expect(headingToRotationDeg(-1e-14)).toBe(0); // -1e-14 + 360 rounds to exactly 360 in floating point → north
  });

  it('returns null for null, undefined, NaN and ±Infinity', () => {
    expect(headingToRotationDeg(null)).toBeNull();
    expect(headingToRotationDeg(undefined)).toBeNull();
    expect(headingToRotationDeg(Number.NaN)).toBeNull();
    expect(headingToRotationDeg(Number.POSITIVE_INFINITY)).toBeNull();
    expect(headingToRotationDeg(Number.NEGATIVE_INFINITY)).toBeNull();
  });
});

describe('aircraftMarkerState (telemetry → arrow position and rotation)', () => {
  it('uses [lon, lat] order and the normalised heading', () => {
    expect(aircraftMarkerState({ latDeg: 47.45, lonDeg: -122.31, headingTrueDeg: 370 })).toEqual({
      lngLat: [-122.31, 47.45],
      rotationDeg: 10,
    });
  });

  it('keeps the position when only the heading is missing', () => {
    expect(aircraftMarkerState({ latDeg: 1, lonDeg: 2, headingTrueDeg: null })).toEqual({
      lngLat: [2, 1],
      rotationDeg: null,
    });
  });

  it('accepts the coordinate range edges', () => {
    expect(aircraftMarkerState({ latDeg: 90, lonDeg: 180, headingTrueDeg: 0 })).not.toBeNull();
    expect(aircraftMarkerState({ latDeg: -90, lonDeg: -180, headingTrueDeg: 0 })).not.toBeNull();
  });

  it('returns null without a usable position', () => {
    expect(aircraftMarkerState(null)).toBeNull();
    expect(aircraftMarkerState({ latDeg: null, lonDeg: 2, headingTrueDeg: 0 })).toBeNull();
    expect(aircraftMarkerState({ latDeg: 1, lonDeg: null, headingTrueDeg: 0 })).toBeNull();
    expect(aircraftMarkerState({ latDeg: Number.NaN, lonDeg: 2, headingTrueDeg: 0 })).toBeNull();
    expect(aircraftMarkerState({ latDeg: 1, lonDeg: Number.POSITIVE_INFINITY, headingTrueDeg: 0 })).toBeNull();
    expect(aircraftMarkerState({ latDeg: 90.0001, lonDeg: 0, headingTrueDeg: 0 })).toBeNull();
    expect(aircraftMarkerState({ latDeg: 0, lonDeg: -180.0001, headingTrueDeg: 0 })).toBeNull();
  });
});

describe('frameStats (dev FPS readout)', () => {
  it('needs two frames over a positive time span', () => {
    expect(frameStats([])).toBeNull();
    expect(frameStats([5])).toBeNull();
    expect(frameStats([5, 5])).toBeNull();
  });

  it('computes fps, average and worst frame time', () => {
    // 61 frames at a steady 16.666 ms → 60 fps.
    const steady = Array.from({ length: 61 }, (_, i) => i * (1000 / 60));
    const s = frameStats(steady);
    expect(s?.fps).toBeCloseTo(60, 6);
    expect(s?.avgFrameMs).toBeCloseTo(16.667, 3);
    expect(s?.maxFrameMs).toBeCloseTo(16.667, 3);

    // One 50 ms hitch shows up as the max frame time.
    const hitch = frameStats([0, 16, 32, 82, 98]);
    expect(hitch).toEqual({ fps: 4000 / 98, avgFrameMs: 24.5, maxFrameMs: 50 });
  });
});
