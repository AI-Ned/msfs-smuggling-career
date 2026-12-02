/**
 * Navaid points for the map (M4 Map tab, navaids layer; BUILD_PLAN §0 M4
 * basemap decision, "aviation overlays, phase 1").
 *
 * Pure transform from OurAirports `navaids.csv` (public domain,
 * https://ourairports.com/data/, columns documented at
 * https://ourairports.com/help/data-dictionary.html) to a compact point list:
 * ident, name, type, frequency and position.
 *
 * Kept types: VOR, VOR-DME, VORTAC, TACAN, DME and NDB, plus NDB-DME (an NDB
 * with a co-located DME, drawn with the NDB symbol). Rows with an empty ident
 * or bad coordinates are dropped.
 *
 * Imports only from points.ts, so the Node generator script can load this
 * file through type stripping.
 */
import { parseCsv } from './points.ts';

/** Navaid kinds shown on the map, in code order (the code is the array index). */
export const NAVAID_KINDS = ['VOR', 'VOR-DME', 'VORTAC', 'TACAN', 'DME', 'NDB', 'NDB-DME'] as const;
export type NavaidKind = (typeof NAVAID_KINDS)[number];
/** Index into NAVAID_KINDS. */
export type NavaidKindCode = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Columns navaids.csv must have; also used to validate a download before it is cached. */
export const NAVAID_REQUIRED_COLUMNS: readonly string[] = [
  'ident',
  'name',
  'type',
  'frequency_khz',
  'latitude_deg',
  'longitude_deg',
  'dme_channel',
];

const COORD_DECIMALS = 4;

export interface NavaidPoint {
  ident: string;
  name: string;
  kind: NavaidKind;
  /**
   * OurAirports `frequency_khz`: the NDB frequency in kHz, or for VOR, DME and
   * TACAN the (paired) VHF frequency in kHz. Null when missing.
   */
  frequencyKhz: number | null;
  /** DME/TACAN channel, e.g. "089X"; null when missing. */
  dmeChannel: string | null;
  latDeg: number;
  lonDeg: number;
}

/** Compact columnar form shipped to the renderer (one entry per navaid, same order in every array). */
export interface NavaidPointsData {
  version: 1;
  source: string;
  /** UTC date the CSV was downloaded (YYYY-MM-DD). */
  fetchedAt: string;
  idents: string[];
  names: string[];
  kinds: NavaidKindCode[];
  /** kHz; 0 when missing. */
  frequenciesKhz: number[];
  /** '' when missing. */
  dmeChannels: string[];
  /** Interleaved [lon0, lat0, lon1, lat1, ...] in degrees (GeoJSON order). */
  coords: number[];
}

export function navaidKindOf(type: string): NavaidKind | null {
  const t = type.trim();
  return (NAVAID_KINDS as readonly string[]).includes(t) ? (t as NavaidKind) : null;
}

function roundCoord(value: number): number {
  const f = 10 ** COORD_DECIMALS;
  return Math.round(value * f) / f;
}

/** One navaids.csv row (keyed by header name) → point, or null when excluded. */
export function rowToNavaidPoint(row: Readonly<Record<string, string | undefined>>): NavaidPoint | null {
  const kind = navaidKindOf(row['type'] ?? '');
  if (kind === null) return null;
  const ident = (row['ident'] ?? '').trim();
  if (ident === '') return null;
  const latText = (row['latitude_deg'] ?? '').trim();
  const lonText = (row['longitude_deg'] ?? '').trim();
  if (latText === '' || lonText === '') return null;
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const freqText = (row['frequency_khz'] ?? '').trim();
  const freq = freqText === '' ? Number.NaN : Number(freqText);
  const channel = (row['dme_channel'] ?? '').trim();
  return {
    ident,
    name: (row['name'] ?? '').trim(),
    kind,
    frequencyKhz: Number.isFinite(freq) && freq > 0 ? freq : null,
    dmeChannel: channel === '' ? null : channel,
    latDeg: roundCoord(lat),
    lonDeg: roundCoord(lon),
  };
}

/** Parses the whole navaids.csv text (header row first) into points. */
export function navaidPointsFromCsv(csvText: string): NavaidPoint[] {
  const [header, ...rows] = parseCsv(csvText);
  if (!header) return [];
  const names = header.map((h) => h.trim());
  for (const required of NAVAID_REQUIRED_COLUMNS) {
    if (!names.includes(required)) throw new Error(`navaids.csv: missing column "${required}"`);
  }
  const points: NavaidPoint[] = [];
  for (const cells of rows) {
    if (cells.length === 1 && cells[0] === '') continue;
    const record: Record<string, string | undefined> = {};
    names.forEach((name, idx) => {
      record[name] = cells[idx];
    });
    const point = rowToNavaidPoint(record);
    if (point) points.push(point);
  }
  return points;
}

export function packNavaidPoints(points: readonly NavaidPoint[], source: string, fetchedAt: string): NavaidPointsData {
  const data: NavaidPointsData = {
    version: 1,
    source,
    fetchedAt,
    idents: [],
    names: [],
    kinds: [],
    frequenciesKhz: [],
    dmeChannels: [],
    coords: [],
  };
  for (const p of points) {
    data.idents.push(p.ident);
    data.names.push(p.name);
    data.kinds.push(NAVAID_KINDS.indexOf(p.kind) as NavaidKindCode);
    data.frequenciesKhz.push(p.frequencyKhz ?? 0);
    data.dmeChannels.push(p.dmeChannel ?? '');
    data.coords.push(p.lonDeg, p.latDeg);
  }
  return data;
}

/**
 * The frequency as printed on a chart: NDBs in kHz ("375"), VOR/VOR-DME/
 * VORTAC/DME in MHz with two decimals ("117.50"), TACANs by channel
 * ("CH 114X", leading zeros dropped). '' when unknown.
 */
export function navaidFrequencyLabel(kind: NavaidKind, frequencyKhz: number | null, dmeChannel: string | null): string {
  if (kind === 'TACAN') {
    const m = /^0*(\d+)([XY])$/i.exec(dmeChannel ?? '');
    if (m) return `CH ${m[1]}${(m[2] ?? '').toUpperCase()}`;
  }
  if (frequencyKhz === null) return '';
  if (kind === 'NDB' || kind === 'NDB-DME') return String(Math.round(frequencyKhz * 10) / 10);
  return (frequencyKhz / 1000).toFixed(2);
}

export interface NavaidFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: { ident: string; name: string; kind: NavaidKind; freq: string };
}

export interface NavaidFeatureCollection {
  type: 'FeatureCollection';
  features: NavaidFeature[];
}

/** Unpacks the compact form into a GeoJSON FeatureCollection for a MapLibre source. */
export function navaidPointsToGeoJson(data: NavaidPointsData): NavaidFeatureCollection {
  const features: NavaidFeature[] = [];
  for (let i = 0; i < data.idents.length; i += 1) {
    const lon = data.coords[2 * i];
    const lat = data.coords[2 * i + 1];
    const code = data.kinds[i];
    const ident = data.idents[i];
    if (lon === undefined || lat === undefined || ident === undefined || code === undefined) break;
    const kind = NAVAID_KINDS[code];
    if (kind === undefined) continue;
    const khz = data.frequenciesKhz[i] ?? 0;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        ident,
        name: data.names[i] ?? '',
        kind,
        freq: navaidFrequencyLabel(kind, khz > 0 ? khz : null, data.dmeChannels[i] || null),
      },
    });
  }
  return { type: 'FeatureCollection', features };
}
