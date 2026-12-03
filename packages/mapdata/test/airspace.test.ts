import { describe, expect, it } from 'vitest';
import {
  AIRSPACE_GENERATOR_VERSION,
  AIRSPACE_NAME_MAX,
  AIRSPACE_TILING,
  AIRSPACE_TYPES,
  airspaceGeometry,
  exportFileUrl,
  exportListingUrl,
  formatAirspaceLimit,
  icaoClassLetter,
  isAirspaceArchiveCurrent,
  isAirspaceExportKey,
  isDrawnAirspaceType,
  OPENAIP_EXPORT_BASE_URL,
  parseAirspaceMetadata,
  parseExportListing,
  toAirspaceFeature,
} from '../src/airspace.ts';
import { SYNTHETIC_AIRSPACE_RECORDS, syntheticAirspaceMetadata } from './fixtures/synthetic-airspace.ts';

// The openAIP airspace overlay's pure helpers (M4 item 4). Records and listings are SYNTHETIC,
// in the shape of the openAIP export / Core API (https://docs.openaip.net).

const ft = (value: number, referenceDatum: number) => ({ value, unit: 1, referenceDatum });
const m = (value: number, referenceDatum: number) => ({ value, unit: 0, referenceDatum });
const fl = (value: number, referenceDatum = 2) => ({ value, unit: 6, referenceDatum });

describe('formatAirspaceLimit', () => {
  it('ground: SFC at 0, else feet AGL', () => {
    expect(formatAirspaceLimit(ft(0, 0))).toBe('SFC');
    expect(formatAirspaceLimit(ft(1500, 0))).toBe('1500 AGL');
  });

  it('MSL feet as a bare number (the chart convention); STD feet as a flight level', () => {
    expect(formatAirspaceLimit(ft(2500, 1))).toBe('2500');
    expect(formatAirspaceLimit(ft(0, 1))).toBe('0');
    expect(formatAirspaceLimit(ft(9500, 2))).toBe('FL95');
  });

  it('flight levels whatever the datum; metres converted to feet', () => {
    expect(formatAirspaceLimit(fl(95))).toBe('FL95');
    expect(formatAirspaceLimit(fl(65, 1))).toBe('FL65');
    expect(formatAirspaceLimit(m(300, 1))).toBe('984');
    expect(formatAirspaceLimit(m(150, 0))).toBe('492 AGL');
  });

  it('UNL from 99,000 ft: FL999, FL9999 and 99,999 ft; FL600 and 60,000 ft stay numbers', () => {
    expect(formatAirspaceLimit(fl(999))).toBe('UNL');
    expect(formatAirspaceLimit(fl(9999))).toBe('UNL');
    expect(formatAirspaceLimit(ft(99_999, 1))).toBe('UNL');
    expect(formatAirspaceLimit(ft(99_000, 1))).toBe('UNL');
    expect(formatAirspaceLimit(ft(98_999, 1))).toBe('98999');
    expect(formatAirspaceLimit(fl(989))).toBe('FL989');
    expect(formatAirspaceLimit(fl(990))).toBe('UNL');
    expect(formatAirspaceLimit(fl(600))).toBe('FL600');
    expect(formatAirspaceLimit(ft(60_000, 1))).toBe('60000');
  });

  it('malformed limits: null', () => {
    for (const bad of [null, undefined, 5, 'FL95', {}, ft(-1, 1), ft(Number.NaN, 1), { value: 10, unit: 2, referenceDatum: 1 }, { value: 10, unit: 1, referenceDatum: 3 }, { value: '10', unit: 1, referenceDatum: 1 }]) {
      expect(formatAirspaceLimit(bad)).toBeNull();
    }
  });
});

describe('types and classes', () => {
  it('draws exactly the [D] types', () => {
    expect(Object.values(AIRSPACE_TYPES).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 13, 14, 17, 18, 20, 25, 26, 34, 36]);
    for (const left of [0, 10, 11, 12, 15, 16, 19, 21, 22, 23, 24, 27, 28, 29, 30, 31, 32, 33, 35, 37, -1, 4.5, '4', null]) expect(isDrawnAirspaceType(left)).toBe(false);
  });

  it('icaoClass codes to letters; 8 (unclassified) and anything else: none', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(icaoClassLetter)).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    for (const none of [7, 8, -1, '3', null]) expect(icaoClassLetter(none)).toBeNull();
  });
});

describe('airspaceGeometry', () => {
  const ring = [
    [4, 50],
    [5, 50],
    [5, 51],
    [4, 50],
  ];

  it('keeps Polygons and MultiPolygons in lon/lat', () => {
    expect(airspaceGeometry({ type: 'Polygon', coordinates: [ring] })).toEqual({ type: 'Polygon', coordinates: [ring] });
    expect(airspaceGeometry({ type: 'MultiPolygon', coordinates: [[ring], [ring]] })?.type).toBe('MultiPolygon');
    // Extra ordinates (altitude) are dropped.
    expect(airspaceGeometry({ type: 'Polygon', coordinates: [ring.map(([x, y]) => [x, y, 100])] })).toEqual({ type: 'Polygon', coordinates: [ring] });
  });

  it('rejects other types, short rings and out-of-range or non-numeric points', () => {
    for (const bad of [
      null,
      { type: 'Point', coordinates: [4, 50] },
      { type: 'Polygon', coordinates: [] },
      { type: 'Polygon', coordinates: [ring.slice(0, 3)] },
      { type: 'Polygon', coordinates: [[...ring.slice(0, 3), [181, 50]]] },
      { type: 'Polygon', coordinates: [[...ring.slice(0, 3), [4, -91]]] },
      { type: 'Polygon', coordinates: [[...ring.slice(0, 3), ['4', 50]]] },
      { type: 'MultiPolygon', coordinates: [] },
      { type: 'MultiPolygon', coordinates: [[ring], []] },
    ]) {
      expect(airspaceGeometry(bad)).toBeNull();
    }
  });
});

describe('toAirspaceFeature', () => {
  const [ctr, tma, restricted, fir, ctaE] = SYNTHETIC_AIRSPACE_RECORDS;

  it('a drawn type: short properties, class letter, chart limits', () => {
    expect(toAirspaceFeature(ctr)?.properties).toEqual({ ty: 4, c: 'D', lo: 'SFC', hi: '2500', n: 'TEST CTR' });
    expect(toAirspaceFeature(tma)?.properties).toEqual({ ty: 7, c: 'C', lo: '1500', hi: 'FL95', n: 'TEST TMA' });
    // Unclassified: no class key at all.
    expect(toAirspaceFeature(restricted)?.properties).toEqual({ ty: 1, lo: 'SFC', hi: 'FL50', n: 'TEST R' });
  });

  it('types left out, and CTAs outside classes A–D, give null', () => {
    expect(toAirspaceFeature(fir)).toBeNull();
    expect(toAirspaceFeature(ctaE)).toBeNull();
    for (const [cls, drawn] of [
      [0, true],
      [1, true],
      [2, true],
      [3, true],
      [4, false],
      [5, false],
      [6, false],
      [8, false],
    ] as const) {
      expect(toAirspaceFeature({ ...ctaE, icaoClass: cls }) !== null).toBe(drawn);
    }
  });

  it('names: whitespace collapsed, cut at AIRSPACE_NAME_MAX with an ellipsis; a blank name is malformed', () => {
    expect(toAirspaceFeature({ ...ctr, name: '  ANTWERP \n CTR ' })?.properties.n).toBe('ANTWERP CTR');
    const long = toAirspaceFeature({ ...ctr, name: 'X'.repeat(AIRSPACE_NAME_MAX + 5) })?.properties.n ?? '';
    expect(long).toHaveLength(AIRSPACE_NAME_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(toAirspaceFeature({ ...ctr, name: 'X'.repeat(AIRSPACE_NAME_MAX) })?.properties.n).toHaveLength(AIRSPACE_NAME_MAX);
    expect(toAirspaceFeature({ ...ctr, name: '   ' })).toBeNull();
    expect(toAirspaceFeature({ ...ctr, name: 7 })).toBeNull();
  });

  it('malformed geometry or limits: null', () => {
    expect(toAirspaceFeature({ ...ctr, geometry: null })).toBeNull();
    expect(toAirspaceFeature({ ...ctr, lowerLimit: undefined })).toBeNull();
    expect(toAirspaceFeature({ ...ctr, upperLimit: { value: 1, unit: 9, referenceDatum: 1 } })).toBeNull();
    for (const bad of [null, 'x', 4, []]) expect(toAirspaceFeature(bad)).toBeNull();
  });
});

describe('the export listing', () => {
  const page = (keys: [string, string][], next: string | null) =>
    '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>openaip-system-exports</Name>' +
    `<IsTruncated>${next ? 'true' : 'false'}</IsTruncated>` +
    keys.map(([k, modified]) => `<Contents><Key>${k}</Key><LastModified>${modified}T01:14:48.000Z</LastModified><ETag>&quot;etag-${k}&quot;</ETag><Size>1234</Size></Contents>`).join('') +
    (next ? `<NextContinuationToken>${next}</NextContinuationToken>` : '') +
    '</ListBucketResult>';

  it('reads keys, ETags (unquoted), sizes, dates and the continuation token', () => {
    const got = parseExportListing(
      page(
        [
          ['be_asp.json', '2026-12-03'],
          ['be_apt.json', '2026-12-02'],
        ],
        'tok+/=&amp;1',
      ),
    );
    expect(got.objects).toEqual([
      { key: 'be_asp.json', etag: 'etag-be_asp.json', size: 1234, modified: '2026-12-03' },
      { key: 'be_apt.json', etag: 'etag-be_apt.json', size: 1234, modified: '2026-12-02' },
    ]);
    expect(got.next).toBe('tok+/=&1');
    expect(parseExportListing(page([['de_asp.json', '2026-12-03']], null)).next).toBeNull();
    expect(parseExportListing('not xml').objects).toEqual([]);
  });

  it('only the per-country airspace JSON exports are used', () => {
    for (const key of ['be_asp.json', 'us_asp.json']) expect(isAirspaceExportKey(key)).toBe(true);
    for (const key of ['be_asp.geojson', 'be_asp_v2.txt', 'be_apt.json', 'bel_asp.json', '../be_asp.json', 'BE_asp.json', 'be_asp.json?x']) expect(isAirspaceExportKey(key)).toBe(false);
  });

  it('URLs: the public bucket only, the token encoded', () => {
    expect(OPENAIP_EXPORT_BASE_URL).toBe('https://storage.openaip.net/openaip-system-exports/');
    expect(exportListingUrl(null)).toBe('https://storage.openaip.net/openaip-system-exports/?list-type=2');
    expect(exportListingUrl('a+b/c=')).toBe('https://storage.openaip.net/openaip-system-exports/?list-type=2&continuation-token=a%2Bb%2Fc%3D');
    expect(exportFileUrl('de_asp.json')).toBe('https://storage.openaip.net/openaip-system-exports/de_asp.json');
    expect(() => exportFileUrl('../secret')).toThrow(RangeError);
  });
});

describe('archive metadata', () => {
  const meta = syntheticAirspaceMetadata(3);

  it('round-trips and rejects anything else', () => {
    expect(parseAirspaceMetadata(JSON.parse(JSON.stringify(meta)))).toEqual(meta);
    for (const bad of [null, 'x', { ...meta, layer: 'ofm' }, { ...meta, dataDate: '3 Dec 2026' }, { ...meta, built: undefined }, { ...meta, features: -1 }, { ...meta, vectorLayer: '' }, { ...meta, generatorVersion: 1.5 }]) {
      expect(parseAirspaceMetadata(bad)).toBeNull();
    }
  });

  it('current for one AIRAC cycle (28 days, [D]) from the build day, for this generator version only', () => {
    const built = { ...meta, built: '2026-12-03' };
    expect(isAirspaceArchiveCurrent(built, '2026-12-03')).toBe(true);
    expect(isAirspaceArchiveCurrent(built, '2026-12-30')).toBe(true); // 27 days
    expect(isAirspaceArchiveCurrent(built, '2026-12-31')).toBe(false); // 28 days
    expect(isAirspaceArchiveCurrent(built, '2026-12-02')).toBe(false); // built "in the future": rebuild
    expect(isAirspaceArchiveCurrent({ ...built, generatorVersion: AIRSPACE_GENERATOR_VERSION + 1 }, '2026-12-03')).toBe(false);
    expect(isAirspaceArchiveCurrent(null, '2026-12-03')).toBe(false);
    expect(AIRSPACE_TILING.maxAgeDays).toBe(28);
  });
});
