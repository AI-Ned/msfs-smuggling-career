import { describe, expect, it } from 'vitest';
import {
  buildAirportDataset,
  csvHeader,
  isSyntheticIdent,
  missingColumns,
  OURAIRPORTS_FILES,
  type AirportRow,
} from '../src/index.js';
import { loadDbFixture } from './fixtures/load-db-fixture.js';

describe('isSyntheticIdent', () => {
  it('matches OurAirports-assigned "CC-…" local idents only', () => {
    for (const id of ['US-1234', 'AU-0042', 'BR-12345', 'AD-ALV', 'XA-0001']) expect(isSyntheticIdent(id), id).toBe(true);
    for (const id of ['EDDF', '00AA', 'K00A', 'Z-12', 'ZZA1', '1-AB']) expect(isSyntheticIdent(id), id).toBe(false);
  });
});

describe('csvHeader / missingColumns', () => {
  it('reads the header of every fixture file and finds no missing columns', () => {
    const csv = loadDbFixture();
    for (const f of OURAIRPORTS_FILES) expect(missingColumns(f, csvHeader(csv[f])), f).toEqual([]);
  });

  it('reports what an HTML page or a wrong file lacks', () => {
    expect(missingColumns('countries', csvHeader('<!DOCTYPE html><html>…'))).toEqual(['code', 'name', 'continent']);
    expect(missingColumns('regions', csvHeader('"code","name"\n'))).toEqual(['iso_country']);
  });
});

describe('buildAirportDataset (synthetic fixture)', () => {
  const ds = buildAirportDataset(loadDbFixture());
  const byIdent = new Map<string, AirportRow>(ds.airports.map((a) => [a.ident, a]));

  it('keeps the 13 valid fields with usable runways, in file order', () => {
    expect(ds.airports.map((a) => a.ident)).toEqual([
      'ZZA1',
      'ZZA2',
      'ZZA3',
      'ZZA4',
      'ZZA5',
      'ZZA6',
      'XA-0002',
      'ZZW1',
      'ZZE3',
      'ZZP1',
      'ZZP2',
      'ZZP3',
      'ZZP4',
    ]);
  });

  it('drops closed fields, heliports, balloonports, invalid rows, coded-less synthetic idents and runway-less fields', () => {
    const idents = ds.airports.map((a) => a.ident);
    for (const dropped of ['ZZH1', 'ZZB1', 'ZZC1', 'XA-0001', 'ZZN1', 'ZZN2', 'ZZN3', 'ZZE2', '']) {
      expect(idents, dropped).not.toContain(dropped);
    }
    expect(ds.stats).toEqual({
      airportRowsRead: 22,
      runwayRowsRead: 21,
      droppedType: 3, // heliport, balloonport, closed
      droppedInvalid: 2, // empty ident, missing latitude
      droppedSyntheticIdent: 1, // XA-0001 (XA-0002 has a GPS code)
      droppedNoRunway: 3, // no runways, closed runway only, no runway length
      runwaysClosed: 2,
      runwaysNoLength: 1,
    });
  });

  it('picks the code from ICAO, then GPS, then the ident', () => {
    expect(byIdent.get('ZZA1')?.code).toBe('ZZAA'); // ICAO wins over GPS
    expect(byIdent.get('ZZA2')?.code).toBe('ZZG2'); // GPS only
    expect(byIdent.get('XA-0002')?.code).toBe('ZZK2'); // synthetic ident kept for its GPS code
    expect(byIdent.get('ZZE3')?.code).toBe('ZZE3'); // no codes
  });

  it('copies the descriptive columns, with null for empty municipality and elevation', () => {
    expect(byIdent.get('ZZA1')).toMatchObject({
      id: 1001,
      name: 'Alpha International',
      municipality: 'Alphaville',
      isoCountry: 'XA',
      isoRegion: 'XA-01',
      continent: 'EU',
      latDeg: 50,
      lonDeg: 8,
      elevationFt: 364,
      type: 'large',
    });
    expect(byIdent.get('ZZA2')).toMatchObject({ municipality: null, elevationFt: null, type: 'medium' });
    expect(byIdent.get('ZZA3')?.name).toBe('Charlie Strip, "North"');
    expect(byIdent.get('ZZA4')?.type).toBe('seaplane');
  });

  it('derives longest runway and the paved/lighted/water flags from usable runways only', () => {
    const flags = (ident: string) => {
      const a = byIdent.get(ident);
      return a && [a.longestRunwayFt, a.hasPaved, a.hasLighted, a.isWater];
    };
    expect(flags('ZZA1')).toEqual([12000, true, true, false]);
    // The closed 7,000 ft lit asphalt runway is ignored.
    expect(flags('ZZA2')).toEqual([2600, false, false, false]);
    // Paved 3,000 ft unlit + grass 4,000 ft lit.
    expect(flags('ZZA3')).toEqual([4000, true, true, false]);
    expect(flags('ZZA4')).toEqual([5000, false, false, true]);
    // Blank surface at a seaplane base counts as water.
    expect(flags('ZZA5')).toEqual([3000, false, false, true]);
    // Land 1,500 ft dirt + 6,000 ft water lane: a land field, longest = land runway.
    expect(flags('ZZA6')).toEqual([1500, false, false, false]);
    expect(flags('ZZP1')).toEqual([3500, false, false, false]); // ice: unknown surface, not water
  });

  it('emits one runway row per usable runway with its surface category', () => {
    expect(ds.runways).toHaveLength(16);
    const ids = ds.runways.map((r) => r.id);
    expect(ids).not.toContain(5004); // closed
    expect(ids).not.toContain(5011); // heliport's pad
    expect(ids).not.toContain(5015); // no length
    expect(ds.runways.find((r) => r.id === 5003)).toEqual({
      id: 5003,
      airportId: 1002,
      leIdent: '09',
      heIdent: '27',
      lengthFt: 2600,
      widthFt: 60,
      surface: 'TURF-G',
      surfaceCategory: 'unpaved',
      lighted: false,
      leLatDeg: 50.2,
      leLonDeg: 8.2944,
      heLatDeg: 50.2,
      heLonDeg: 8.3056,
    });
    // Blank ends read as null; an out-of-range coordinate too (07R's high end has longitude 200).
    expect(ds.runways.find((r) => r.id === 5001)).toMatchObject({ leLatDeg: null, leLonDeg: null, heLatDeg: null, heLonDeg: null });
    expect(ds.runways.find((r) => r.id === 5002)).toMatchObject({ leLatDeg: 49.995, leLonDeg: 7.98, heLatDeg: 50.005, heLonDeg: null });
    expect(ds.runways.find((r) => r.id === 5008)).toMatchObject({ widthFt: null, surface: '', surfaceCategory: 'water' });
    expect(ds.runways.find((r) => r.id === 5010)?.surfaceCategory).toBe('water');
  });

  it('reads countries and regions', () => {
    expect(ds.countries).toEqual([
      { code: 'XA', name: 'Testland A', continent: 'EU' },
      { code: 'XB', name: 'Testland B', continent: 'OC' },
      { code: 'XC', name: 'Testland C', continent: 'AN' },
    ]);
    expect(ds.regions).toHaveLength(4);
    expect(ds.regions[0]).toEqual({ code: 'XA-01', name: 'Region A1', isoCountry: 'XA' });
  });

  it('throws on a file that lacks required columns', () => {
    expect(() => buildAirportDataset({ ...loadDbFixture(), runways: '"id","airport_ref"\n1,2\n' })).toThrow(
      /runways\.csv: missing column\(s\) length_ft/,
    );
  });
});
