import { describe, expect, it } from 'vitest';
import { IMAGE_RULES, IMAGE_TEXT } from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

// Pilot photo and aircraft image text and limits (M8 polish): original wording, and the
// hints and refusal lines quote the same size cap the code applies.

function allImageText(): string[] {
  const t = IMAGE_TEXT;
  return [
    ...Object.values(t.dialog),
    t.pilot.heading,
    t.pilot.label,
    t.pilot.photoAlt('Sample'),
    t.pilot.nameLine('Sample', 'CALL'),
    t.pilot.set,
    t.pilot.change,
    t.pilot.remove,
    t.pilot.hint,
    t.aircraft.imageAlt('Sample'),
    t.aircraft.set,
    t.aircraft.change,
    t.aircraft.remove,
    t.aircraft.hint,
    t.busy,
    t.failure.tooLarge,
    t.failure.badType,
    t.failure.tooManyPixels,
    t.failure.undecodable,
    t.failure.noCareer,
    t.failure.unknownAircraft,
    t.failure.error('x'),
  ];
}

describe('IMAGE_TEXT and IMAGE_RULES', () => {
  it('uses no reference-product or real-organisation names', () => {
    for (const s of allImageText()) for (const banned of BANNED_NAMES) expect(s.toLowerCase(), s).not.toContain(banned);
  });

  it('quotes the input cap the code applies', () => {
    const mb = `${IMAGE_RULES.maxInputBytes / (1024 * 1024)} MB`;
    expect(IMAGE_TEXT.pilot.hint).toContain(mb);
    expect(IMAGE_TEXT.aircraft.hint).toContain(mb);
    expect(IMAGE_TEXT.failure.tooLarge).toContain(mb);
  });

  it('has sane limits', () => {
    const r = IMAGE_RULES;
    expect(r.pilotMaxPx).toBeGreaterThanOrEqual(96 * 2);
    expect(r.aircraftMaxPx).toBeGreaterThanOrEqual(r.pilotMaxPx);
    expect(r.maxSourceSidePx).toBeGreaterThan(r.aircraftMaxPx);
    expect(r.maxSourcePixels).toBeLessThanOrEqual(r.maxSourceSidePx * r.maxSourceSidePx);
    expect(r.jpegQuality).toBeGreaterThan(0);
    expect(r.jpegQuality).toBeLessThanOrEqual(100);
  });
});
