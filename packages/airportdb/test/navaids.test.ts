import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateCsvText } from '../scripts/ourairports-cache.ts';
import {
  NAVAID_KINDS,
  navaidFrequencyLabel,
  navaidKindOf,
  navaidPointsFromCsv,
  navaidPointsToGeoJson,
  packNavaidPoints,
} from '../src/index.js';

const fixture = readFileSync(join(import.meta.dirname, 'fixtures', 'navaids-sample.csv'), 'utf8');

describe('navaidKindOf (OurAirports type → map kind)', () => {
  it('keeps VOR, VOR-DME, VORTAC, TACAN, DME, NDB and NDB-DME', () => {
    for (const kind of NAVAID_KINDS) expect(navaidKindOf(kind)).toBe(kind);
    expect(navaidKindOf(' VORTAC ')).toBe('VORTAC');
  });

  it('drops anything else', () => {
    for (const other of ['', 'LOCALIZER', 'ILS', 'vor', 'NDB DME']) expect(navaidKindOf(other)).toBeNull();
  });
});

describe('navaidPointsFromCsv', () => {
  const points = navaidPointsFromCsv(fixture);

  it('keeps the 6 real rows and the synthetic quoted VOR and no-frequency VOR, dropping bad rows', () => {
    expect(points.map((p) => p.ident)).toEqual(['DSM', 'LON', 'FRD', 'AAL', '1A', '2J', 'SYV', 'SYF']);
  });

  it('reads ident, name, kind, frequency, channel and a rounded position', () => {
    expect(points[0]).toEqual({
      ident: 'DSM',
      name: 'Des Moines',
      kind: 'VORTAC',
      frequencyKhz: 117500,
      dmeChannel: '122X',
      latDeg: 41.437,
      lonDeg: -93.6487,
    });
    expect(points.find((p) => p.ident === '1A')).toMatchObject({ kind: 'NDB', frequencyKhz: 373, dmeChannel: null });
    expect(points.find((p) => p.ident === 'SYV')?.name).toBe('Synthetic, "quoted" VOR');
    expect(points.find((p) => p.ident === 'SYF')).toMatchObject({ frequencyKhz: null, lonDeg: -180 });
  });

  it('refuses a file without the required columns', () => {
    expect(() => navaidPointsFromCsv('"ident","name"\n"X","Y"\n')).toThrow(/missing column "type"/);
  });

  it('is validated like the other cached CSVs before it is cached', () => {
    expect(() => validateCsvText('navaids', fixture)).not.toThrow();
    expect(() => validateCsvText('navaids', '<html>rate limited</html>\n')).toThrow(/missing column/);
  });
});

describe('navaidFrequencyLabel (chart frequency text)', () => {
  it('prints VOR-family and DME frequencies in MHz with two decimals', () => {
    expect(navaidFrequencyLabel('VOR', 108000, null)).toBe('108.00');
    expect(navaidFrequencyLabel('VORTAC', 117500, '122X')).toBe('117.50');
    expect(navaidFrequencyLabel('VOR-DME', 113600, '083X')).toBe('113.60');
    expect(navaidFrequencyLabel('DME', 111450, '051Y')).toBe('111.45');
  });

  it('prints NDBs in kHz', () => {
    expect(navaidFrequencyLabel('NDB', 373, null)).toBe('373');
    expect(navaidFrequencyLabel('NDB-DME', 415.5, '034X')).toBe('415.5');
  });

  it('prints TACANs by channel, falling back to the paired frequency', () => {
    expect(navaidFrequencyLabel('TACAN', 116700, '114X')).toBe('CH 114X');
    expect(navaidFrequencyLabel('TACAN', 108000, '017y')).toBe('CH 17Y');
    expect(navaidFrequencyLabel('TACAN', 116700, null)).toBe('116.70');
  });

  it('is empty when nothing is known', () => {
    expect(navaidFrequencyLabel('VOR', null, null)).toBe('');
    expect(navaidFrequencyLabel('TACAN', null, 'bad')).toBe('');
  });
});

describe('packNavaidPoints / navaidPointsToGeoJson', () => {
  it('round-trips through the compact form into GeoJSON with chart labels', () => {
    const data = packNavaidPoints(navaidPointsFromCsv(fixture), 'test', '2026-12-02');
    expect(data.idents).toHaveLength(8);
    expect(data.coords).toHaveLength(16);
    const fc = navaidPointsToGeoJson(data);
    expect(fc.features).toHaveLength(8);
    expect(fc.features[0]).toEqual({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-93.6487, 41.437] },
      properties: { ident: 'DSM', name: 'Des Moines', kind: 'VORTAC', freq: '117.50' },
    });
    expect(fc.features.find((f) => f.properties.ident === 'AAL')?.properties.freq).toBe('CH 114X');
    expect(fc.features.find((f) => f.properties.ident === 'SYF')?.properties.freq).toBe('');
  });
});
