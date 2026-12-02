/**
 * OurAirports CSVs → airport/runway/country/region rows for airports.db
 * (BUILD_PLAN §5 steps 1–3). Pure: text in, rows out.
 *
 * Source: https://ourairports.com/data/ (public domain). Column docs:
 * https://ourairports.com/help/data-dictionary.html
 *
 * Rules (match the M0 map points in points.ts, plus the M1 runway rules):
 * - Keep `small_airport`, `medium_airport`, `large_airport` and `seaplane_base`.
 *   Drop `closed`, `balloonport` and `heliport` (deep dive §3: never helipads).
 * - Drop rows with an empty ident or missing/out-of-range coordinates.
 * - Drop synthetic idents (OurAirports-assigned "CC-NNNN" style local ids) unless
 *   the row has an ICAO or GPS code: without one there is no real code the
 *   sim could know the field by.
 * - Runways: ignore closed runways and runways with no length. An airport
 *   with no usable runway left is dropped (it can never pass a runway check).
 *
 * Type-only imports from outside this package: the Node generator script loads
 * this file through type stripping.
 */
import type { RunwaySurfaceCategory } from '@smuggler/shared';
import { parseCsv, sizeClassForType, type AirportSizeClass } from './points.ts';
import { surfaceCategoryOf } from './surface.ts';

/** The four OurAirports files the pipeline reads. */
export const OURAIRPORTS_FILES = ['airports', 'runways', 'countries', 'regions'] as const;
export type OurAirportsFile = (typeof OURAIRPORTS_FILES)[number];

/** Columns each file must have. Also used to validate a download before it is cached. */
export const REQUIRED_COLUMNS: Readonly<Record<OurAirportsFile, readonly string[]>> = {
  airports: [
    'id',
    'ident',
    'type',
    'name',
    'latitude_deg',
    'longitude_deg',
    'elevation_ft',
    'continent',
    'iso_country',
    'iso_region',
    'municipality',
    'icao_code',
    'gps_code',
  ],
  runways: [
    'id',
    'airport_ref',
    'length_ft',
    'width_ft',
    'surface',
    'lighted',
    'closed',
    'le_ident',
    'he_ident',
    'le_latitude_deg',
    'le_longitude_deg',
    'he_latitude_deg',
    'he_longitude_deg',
  ],
  countries: ['code', 'name', 'continent'],
  regions: ['code', 'name', 'iso_country'],
};

export interface AirportRow {
  /** OurAirports numeric id (stable across dumps); also the R*Tree id. */
  id: number;
  /** OurAirports ident (unique). */
  ident: string;
  /** ICAO code, else GPS code, else the ident. */
  code: string;
  name: string;
  municipality: string | null;
  isoCountry: string;
  isoRegion: string;
  continent: string;
  latDeg: number;
  lonDeg: number;
  elevationFt: number | null;
  type: AirportSizeClass;
  /**
   * Longest usable land runway, ft. For a water-only field (`isWater`), the
   * longest water lane instead.
   */
  longestRunwayFt: number;
  hasPaved: boolean;
  hasLighted: boolean;
  /** Every usable runway is a water lane (seaplane bases). */
  isWater: boolean;
}

export interface RunwayRow {
  /** OurAirports runway id. */
  id: number;
  airportId: number;
  leIdent: string | null;
  heIdent: string | null;
  lengthFt: number;
  widthFt: number | null;
  /** Raw OurAirports surface text (kept so the mapping can be revised). */
  surface: string;
  surfaceCategory: RunwaySurfaceCategory;
  lighted: boolean;
  /**
   * The runway's ends (thresholds) as OurAirports gives them, degrees; null
   * when blank or out of range (many small fields leave them blank). Off-field
   * drops (engine offField) judge "on an airport" from them.
   */
  leLatDeg: number | null;
  leLonDeg: number | null;
  heLatDeg: number | null;
  heLonDeg: number | null;
}

export interface CountryRow {
  code: string;
  name: string;
  continent: string;
}

export interface RegionRow {
  code: string;
  name: string;
  isoCountry: string;
}

export interface DatasetStats {
  airportRowsRead: number;
  runwayRowsRead: number;
  droppedType: number;
  droppedInvalid: number;
  droppedSyntheticIdent: number;
  droppedNoRunway: number;
  runwaysClosed: number;
  runwaysNoLength: number;
}

export interface AirportDataset {
  airports: AirportRow[];
  runways: RunwayRow[];
  countries: CountryRow[];
  regions: RegionRow[];
  stats: DatasetStats;
}

export type OurAirportsCsvTexts = Readonly<Record<OurAirportsFile, string>>;

type CsvRecord = Readonly<Record<string, string>>;

/** OurAirports-assigned local ident ("US-1234", "AU-0042", "AD-ALV"): ISO country prefix + hyphen. */
export function isSyntheticIdent(ident: string): boolean {
  return /^[A-Z]{2}-/.test(ident);
}

/** Header names of a CSV text's first line. */
export function csvHeader(text: string): string[] {
  const end = text.search(/\r?\n/);
  const [header] = parseCsv(end === -1 ? text : text.slice(0, end));
  return (header ?? []).map((h) => h.trim());
}

/** Required columns missing from `header` for `file` (empty when the header is valid). */
export function missingColumns(file: OurAirportsFile, header: readonly string[]): string[] {
  return REQUIRED_COLUMNS[file].filter((c) => !header.includes(c));
}

/** Parses a CSV into header-keyed records, checking the required columns. */
function readRecords(file: OurAirportsFile, text: string): CsvRecord[] {
  const [header, ...rows] = parseCsv(text);
  const names = (header ?? []).map((h) => h.trim());
  const missing = missingColumns(file, names);
  if (missing.length > 0) throw new Error(`${file}.csv: missing column(s) ${missing.join(', ')}`);
  const records: CsvRecord[] = [];
  for (const cells of rows) {
    if (cells.length === 1 && cells[0] === '') continue; // blank line
    const record: Record<string, string> = {};
    names.forEach((name, idx) => {
      record[name] = (cells[idx] ?? '').trim();
    });
    records.push(record);
  }
  return records;
}

function field(r: CsvRecord, key: string): string {
  return r[key] ?? '';
}

function optionalText(value: string): string | null {
  return value === '' ? null : value;
}

/** Finite number, or null for an empty or non-numeric cell. */
function optionalNumber(value: string): number | null {
  if (value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A latitude cell (−90…90), or null when empty, non-numeric or out of range. */
function latitudeOf(value: string): number | null {
  const n = optionalNumber(value);
  return n !== null && Math.abs(n) <= 90 ? n : null;
}

/** A longitude cell (−180…180), or null when empty, non-numeric or out of range. */
function longitudeOf(value: string): number | null {
  const n = optionalNumber(value);
  return n !== null && Math.abs(n) <= 180 ? n : null;
}

type AirportCandidate = Omit<AirportRow, 'longestRunwayFt' | 'hasPaved' | 'hasLighted' | 'isWater'>;

/** Builds the airports.db rows from the four CSV texts. Output keeps the airports.csv order. */
export function buildAirportDataset(csv: OurAirportsCsvTexts): AirportDataset {
  const stats: DatasetStats = {
    airportRowsRead: 0,
    runwayRowsRead: 0,
    droppedType: 0,
    droppedInvalid: 0,
    droppedSyntheticIdent: 0,
    droppedNoRunway: 0,
    runwaysClosed: 0,
    runwaysNoLength: 0,
  };

  const candidates = new Map<number, AirportCandidate>();
  for (const r of readRecords('airports', csv.airports)) {
    stats.airportRowsRead += 1;
    const type = sizeClassForType(field(r, 'type'));
    if (type === null) {
      stats.droppedType += 1;
      continue;
    }
    const id = optionalNumber(field(r, 'id'));
    const ident = field(r, 'ident');
    const lat = optionalNumber(field(r, 'latitude_deg'));
    const lon = optionalNumber(field(r, 'longitude_deg'));
    if (
      id === null ||
      !Number.isInteger(id) ||
      ident === '' ||
      lat === null ||
      lon === null ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      stats.droppedInvalid += 1;
      continue;
    }
    const officialCode = field(r, 'icao_code') || field(r, 'gps_code');
    if (isSyntheticIdent(ident) && officialCode === '') {
      stats.droppedSyntheticIdent += 1;
      continue;
    }
    const elevation = optionalNumber(field(r, 'elevation_ft'));
    candidates.set(id, {
      id,
      ident,
      code: officialCode || ident,
      name: field(r, 'name') || ident,
      municipality: optionalText(field(r, 'municipality')),
      isoCountry: field(r, 'iso_country'),
      isoRegion: field(r, 'iso_region'),
      continent: field(r, 'continent'),
      latDeg: lat,
      lonDeg: lon,
      elevationFt: elevation === null ? null : Math.round(elevation),
      type,
    });
  }

  const runwaysByAirport = new Map<number, RunwayRow[]>();
  for (const r of readRecords('runways', csv.runways)) {
    stats.runwayRowsRead += 1;
    const airportId = optionalNumber(field(r, 'airport_ref'));
    const id = optionalNumber(field(r, 'id'));
    if (airportId === null || id === null) continue;
    const airport = candidates.get(airportId);
    if (!airport) continue; // runway of a dropped airport
    if (field(r, 'closed') === '1') {
      stats.runwaysClosed += 1;
      continue;
    }
    const length = optionalNumber(field(r, 'length_ft'));
    if (length === null || length <= 0) {
      stats.runwaysNoLength += 1;
      continue;
    }
    const width = optionalNumber(field(r, 'width_ft'));
    const surface = field(r, 'surface');
    let surfaceCategory = surfaceCategoryOf(surface);
    // Seaplane bases often leave the surface blank or use local codes; their lanes are water.
    if (airport.type === 'seaplane' && surfaceCategory === 'unknown') surfaceCategory = 'water';
    const list = runwaysByAirport.get(airportId) ?? [];
    list.push({
      id,
      airportId,
      leIdent: optionalText(field(r, 'le_ident')),
      heIdent: optionalText(field(r, 'he_ident')),
      lengthFt: Math.round(length),
      widthFt: width === null || width <= 0 ? null : Math.round(width),
      surface,
      surfaceCategory,
      lighted: field(r, 'lighted') === '1',
      leLatDeg: latitudeOf(field(r, 'le_latitude_deg')),
      leLonDeg: longitudeOf(field(r, 'le_longitude_deg')),
      heLatDeg: latitudeOf(field(r, 'he_latitude_deg')),
      heLonDeg: longitudeOf(field(r, 'he_longitude_deg')),
    });
    runwaysByAirport.set(airportId, list);
  }

  const airports: AirportRow[] = [];
  const runways: RunwayRow[] = [];
  for (const candidate of candidates.values()) {
    const list = runwaysByAirport.get(candidate.id);
    if (!list || list.length === 0) {
      stats.droppedNoRunway += 1;
      continue;
    }
    const land = list.filter((rw) => rw.surfaceCategory !== 'water');
    const isWater = land.length === 0;
    airports.push({
      ...candidate,
      longestRunwayFt: Math.max(...(isWater ? list : land).map((rw) => rw.lengthFt)),
      hasPaved: list.some((rw) => rw.surfaceCategory === 'paved'),
      hasLighted: list.some((rw) => rw.lighted),
      isWater,
    });
    runways.push(...list);
  }

  const countries = readRecords('countries', csv.countries)
    .filter((r) => field(r, 'code') !== '')
    .map((r) => ({ code: field(r, 'code'), name: field(r, 'name'), continent: field(r, 'continent') }));
  const regions = readRecords('regions', csv.regions)
    .filter((r) => field(r, 'code') !== '')
    .map((r) => ({ code: field(r, 'code'), name: field(r, 'name'), isoCountry: field(r, 'iso_country') }));

  return { airports, runways, countries, regions, stats };
}
