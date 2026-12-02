import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AIRPORT_SIZE_CLASSES,
  airportPointsFromCsv,
  airportPointsToGeoJson,
  packAirportPoints,
  parseCsv,
  rowToAirportPoint,
  sizeClassForType,
} from '../src/index.js';

const fixture = readFileSync(join(import.meta.dirname, 'fixtures', 'airports-sample.csv'), 'utf8');

describe('parseCsv', () => {
  it('handles quotes, doubled quotes, commas and newlines inside quotes, CRLF and empty fields', () => {
    expect(parseCsv('a,"b ""q"", c",,d\r\n"x\ny",2\n')).toEqual([
      ['a', 'b "q", c', '', 'd'],
      ['x\ny', '2'],
    ]);
  });

  it('keeps a last row without a trailing newline and skips a BOM', () => {
    expect(parseCsv('﻿h1,h2\n1,2')).toEqual([
      ['h1', 'h2'],
      ['1', '2'],
    ]);
  });
});

describe('sizeClassForType (OurAirports type → map size class)', () => {
  it('maps the four kept types', () => {
    expect(sizeClassForType('small_airport')).toBe('small');
    expect(sizeClassForType('medium_airport')).toBe('medium');
    expect(sizeClassForType('large_airport')).toBe('large');
    expect(sizeClassForType('seaplane_base')).toBe('seaplane');
  });

  it('excludes closed fields, heliports and balloonports (deep dive §3: never helipads)', () => {
    expect(sizeClassForType('closed')).toBeNull();
    expect(sizeClassForType('heliport')).toBeNull();
    expect(sizeClassForType('balloonport')).toBeNull();
    expect(sizeClassForType('')).toBeNull();
    expect(sizeClassForType('spaceport')).toBeNull();
  });
});

describe('rowToAirportPoint', () => {
  const base = { ident: 'EGLL', type: 'large_airport', latitude_deg: '51.470748', longitude_deg: '-0.459909' };

  it('builds a point with coordinates rounded to 4 decimals', () => {
    expect(rowToAirportPoint(base)).toEqual({ ident: 'EGLL', latDeg: 51.4707, lonDeg: -0.4599, size: 'large' });
  });

  it('accepts the coordinate range edges and rejects values beyond them', () => {
    expect(rowToAirportPoint({ ...base, latitude_deg: '90', longitude_deg: '180' })).not.toBeNull();
    expect(rowToAirportPoint({ ...base, latitude_deg: '-90', longitude_deg: '-180' })).not.toBeNull();
    expect(rowToAirportPoint({ ...base, latitude_deg: '90.0001' })).toBeNull();
    expect(rowToAirportPoint({ ...base, longitude_deg: '-180.0001' })).toBeNull();
  });

  it('rejects empty, non-numeric or missing coordinates and empty idents', () => {
    expect(rowToAirportPoint({ ...base, latitude_deg: '' })).toBeNull();
    expect(rowToAirportPoint({ ...base, longitude_deg: 'abc' })).toBeNull();
    expect(rowToAirportPoint({ ident: 'X', type: 'small_airport' })).toBeNull();
    expect(rowToAirportPoint({ ...base, ident: '  ' })).toBeNull();
  });
});

describe('airportPointsFromCsv (fixture: 7 real OurAirports rows + 5 synthetic)', () => {
  const points = airportPointsFromCsv(fixture);

  it('keeps only valid small/medium/large/seaplane rows, in file order', () => {
    expect(points.map((p) => p.ident)).toEqual(['00AA', 'EDDF', 'EGLL', '00NK', 'ZZ01', 'ZZ05']);
  });

  it('drops the heliport, balloonport and closed field', () => {
    const idents = points.map((p) => p.ident);
    expect(idents).not.toContain('00A'); // heliport
    expect(idents).not.toContain('12JY'); // balloonport
    expect(idents).not.toContain('00IS'); // closed
  });

  it('maps sizes and parses quoted and multi-line rows', () => {
    const byIdent = new Map(points.map((p) => [p.ident, p]));
    expect(byIdent.get('00AA')?.size).toBe('small');
    expect(byIdent.get('EDDF')?.size).toBe('large');
    expect(byIdent.get('00NK')).toEqual({ ident: '00NK', latDeg: 44.8119, lonDeg: -73.3698, size: 'seaplane' });
    expect(byIdent.get('ZZ01')).toEqual({ ident: 'ZZ01', latDeg: -33.5, lonDeg: 151.25, size: 'medium' });
    expect(byIdent.get('ZZ05')?.lonDeg).toBe(-180);
  });

  it('throws when a required column is missing', () => {
    expect(() => airportPointsFromCsv('ident,type,latitude_deg\nX,small_airport,1\n')).toThrow(/longitude_deg/);
  });
});

describe('pack / unpack', () => {
  it('round-trips through the compact form into GeoJSON features', () => {
    const points = airportPointsFromCsv(fixture);
    const data = packAirportPoints(points, 'test', '2026-11-29');
    expect(data.idents).toHaveLength(points.length);
    expect(data.coords).toHaveLength(points.length * 2);
    expect(data.sizes.map((c) => AIRPORT_SIZE_CLASSES[c])).toEqual(points.map((p) => p.size));

    const fc = airportPointsToGeoJson(data);
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features).toHaveLength(points.length);
    expect(fc.features[1]).toEqual({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [8.5584, 50.0267] },
      properties: { ident: 'EDDF', size: 'large' },
    });
  });
});
