import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, HEAT_CALL_TEXT, RADAR_TEXT, RADAR_UNLOCK_ID, unlockById } from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

// M3 task 4b (watched jobs): balance, ladder and the strings. Deep dive §10.

/** Every string a text block holds, functions called with placeholder arguments. */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'function') return [String((v as (...a: string[]) => unknown)('ZZAA', 'ZZBB', 'ZZCC', 'ZZDD'))];
  if (v && typeof v === 'object') return Object.values(v).flatMap(strings);
  return [];
}

describe('radar content', () => {
  it('balance: the [C] and [D] numbers, each marked in balance.ts', () => {
    expect(balance.radar).toEqual({
      watchChance: 0.25,
      acrossShare: 0.5,
      ringRadiusNm: 12,
      siteSearchNm: 30,
      siteSizes: ['large', 'medium'],
      maxWatchedClass: 4,
      destinationOnlyClasses: [4],
      minAglFt: 500,
      fullHeatNm: 3,
      coolFactor: 0.5,
      spottedMultiplier: 0.75,
      heatCallAt: 0.5,
      heatCallChance: 1,
      heatCallRingMarginNm: 2,
      heatCallMaxNm: 50,
    });
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    for (const marked of [
      /watchChance: 0\.25, \/\/ \[D\]/,
      /acrossShare: 0\.5, \/\/ \[D\]/,
      /ringRadiusNm: 12, \/\/ \[D\]/,
      /siteSearchNm: 30, \/\/ \[D\]/,
      /siteSizes: \['large', 'medium'\], \/\/ \[D\]/,
      /maxWatchedClass: 4, \/\/ \[C\]/,
      /destinationOnlyClasses: \[4\], \/\/ \[C\]/,
      /minAglFt: 500, \/\/ \[C\]/,
      /fullHeatNm: 3, \/\/ \[C\]/,
      /coolFactor: 0\.5, \/\/ \[D\]/,
      /spottedMultiplier: 0\.75, \/\/ \[C\]/,
      /heatCallAt: 0\.5, \/\/ \[C\]/,
      /heatCallChance: 1, \/\/ \[D\]/,
      /heatCallRingMarginNm: 2, \/\/ \[D\]/,
      /heatCallMaxNm: 50, \/\/ \[D\]/,
    ]) {
      expect(src).toMatch(marked);
    }
  });

  it('opens at L6 on the ladder', () => {
    expect(unlockById(RADAR_UNLOCK_ID)?.level).toBe(6);
  });

  it('strings: the badge, both ring types, the tooltip and the requirement name the site; no reference names', () => {
    expect(RADAR_TEXT.badge).toBe('RADAR');
    expect(Object.keys(RADAR_TEXT.ringType).sort()).toEqual(['across', 'destination']);
    expect(RADAR_TEXT.badgeTitle('ZBIG', 'Big Field', RADAR_TEXT.ringType.across)).toContain('ZBIG Big Field');
    expect(RADAR_TEXT.badgeTitle('ZBIG', 'Big Field', RADAR_TEXT.ringType.across)).toContain('across the route');
    expect(RADAR_TEXT.requirement('ZBIG', 'Big Field', '12 nm', RADAR_TEXT.ringType.destination, '500 ft')).toContain('12 nm');
    expect(RADAR_TEXT.requirement('ZBIG', 'Big Field', '12 nm', RADAR_TEXT.ringType.destination, '500 ft')).toContain('at or below 500 ft AGL');
    // M3 task 4c: the pill, the debrief row and the logbook tag.
    expect(RADAR_TEXT.pill.seen('ZBIG', '40%')).toContain('ZBIG');
    expect(RADAR_TEXT.pill.spotted('25%')).toContain('25%');
    expect(RADAR_TEXT.debrief.spotted('25%')).toBe('Spotted −25%');
    expect(RADAR_TEXT.debrief.clean).toBe('Clean run');
    expect(Object.keys(RADAR_TEXT.logbook).sort()).toEqual(['clean', 'notTracked', 'spotted']);
    const all = strings(RADAR_TEXT).join('\n').toLowerCase();
    for (const banned of BANNED_NAMES) expect(all).not.toContain(banned.toLowerCase());
  });

  it('heat call strings (M3 task 4d): the debrief row reads "Heat call: XXXX → YYYY, same pay"; no bonus wording; no reference names', () => {
    expect(`${HEAT_CALL_TEXT.debriefRow}: ${HEAT_CALL_TEXT.debriefDetail('ZZAA', 'ZZBB')}`).toBe('Heat call: ZZAA → ZZBB, same pay');
    expect(HEAT_CALL_TEXT.bannerTag('ZZAA')).toContain('ZZAA');
    expect(HEAT_CALL_TEXT.logbookTag('ZZAA')).toContain('ZZAA');
    const all = strings(HEAT_CALL_TEXT).join('\n').toLowerCase();
    expect(all).not.toMatch(/bonus|\+\d/);
    for (const banned of BANNED_NAMES) expect(all).not.toContain(banned.toLowerCase());
  });
});
