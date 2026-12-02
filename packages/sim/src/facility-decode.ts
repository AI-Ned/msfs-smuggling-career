import type { FacilityRunway, RunwaySurfaceCategory } from '@smuggler/shared';

/**
 * Facility data definition and pure decoders for SimConnect facility packets
 * (SimConnect_AddToFacilityDefinition / SIMCONNECT_RECV_FACILITY_DATA).
 *
 * Facility data is *not* tagged: each packet holds the requested members of
 * one object (the airport, or one runway) in definition order, packed with no
 * padding. Each runway arrives as its own packet, so a decoding problem in one
 * runway never shifts another.
 *
 * Field names, types and enums: MSFS 2024 SDK, SimConnect_AddToFacilityDefinition
 * https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/api-reference/facilities/simconnect_addtofacilitydefinition/
 */

/** The subset of node-simconnect's RawBuffer the decoders need (easy to fake in tests). */
export interface FacilityReader {
  readInt32(): number;
  readFloat32(): number;
  readFloat64(): number;
  /** RawBuffer has no readInt8; INT8 members are read as one byte. */
  readBytes(length: number): Uint8Array;
  remaining(): number;
}

type FieldKind = 'f64' | 'f32' | 'i32' | 'i8';

const FIELD_SIZE: Record<FieldKind, number> = { f64: 8, f32: 4, i32: 4, i8: 1 };

interface FieldDef<K extends string> {
  /** SimConnect member name. */
  name: string;
  kind: FieldKind;
  key: K;
}

/** AIRPORT members, in definition (and packet) order. */
export const AIRPORT_FIELDS = [
  { name: 'LATITUDE', kind: 'f64', key: 'latDeg' },
  { name: 'LONGITUDE', kind: 'f64', key: 'lonDeg' },
  { name: 'ALTITUDE', kind: 'f64', key: 'elevationM' },
  { name: 'N_RUNWAYS', kind: 'i32', key: 'runwayCount' },
] as const satisfies readonly FieldDef<string>[];

/**
 * RUNWAY members, in definition (and packet) order. EDGE_LIGHTS and
 * CENTER_LIGHTS (INT8, 0 none / 1 low / 2 medium / 3 high) are documented for
 * MSFS 2024 only, so they come last: if their size were ever different, only
 * the lighting value would be affected.
 */
export const RUNWAY_FIELDS = [
  { name: 'HEADING', kind: 'f32', key: 'headingDeg' },
  { name: 'LENGTH', kind: 'f32', key: 'lengthM' },
  { name: 'WIDTH', kind: 'f32', key: 'widthM' },
  { name: 'SURFACE', kind: 'i32', key: 'surface' },
  { name: 'PRIMARY_NUMBER', kind: 'i32', key: 'primaryNumber' },
  { name: 'PRIMARY_DESIGNATOR', kind: 'i32', key: 'primaryDesignator' },
  { name: 'SECONDARY_NUMBER', kind: 'i32', key: 'secondaryNumber' },
  { name: 'SECONDARY_DESIGNATOR', kind: 'i32', key: 'secondaryDesignator' },
  { name: 'EDGE_LIGHTS', kind: 'i8', key: 'edgeLights' },
  { name: 'CENTER_LIGHTS', kind: 'i8', key: 'centerLights' },
] as const satisfies readonly FieldDef<string>[];

/** The full AddToFacilityDefinition sequence: every OPEN has its CLOSE. */
export const AIRPORT_FACILITY_DEFINITION: readonly string[] = [
  'OPEN AIRPORT',
  ...AIRPORT_FIELDS.map((f) => f.name),
  'OPEN RUNWAY',
  ...RUNWAY_FIELDS.map((f) => f.name),
  'CLOSE RUNWAY',
  'CLOSE AIRPORT',
];

type Decoded<F extends readonly FieldDef<string>[]> = Partial<Record<F[number]['key'], number>>;

/**
 * Reads fields in order. A field whose bytes are not in the packet is left out
 * (and so is everything after it), instead of reading past the end.
 */
function readFields<F extends readonly FieldDef<string>[]>(reader: FacilityReader, fields: F): Decoded<F> {
  const out: Partial<Record<string, number>> = {};
  for (const f of fields) {
    if (reader.remaining() < FIELD_SIZE[f.kind]) break;
    switch (f.kind) {
      case 'f64':
        out[f.key] = reader.readFloat64();
        break;
      case 'f32':
        out[f.key] = reader.readFloat32();
        break;
      case 'i32':
        out[f.key] = reader.readInt32();
        break;
      case 'i8': {
        const b = reader.readBytes(1)[0] ?? 0;
        out[f.key] = b > 127 ? b - 256 : b;
        break;
      }
    }
  }
  return out as Decoded<F>;
}

export interface AirportRecord {
  latDeg: number | null;
  lonDeg: number | null;
  elevationM: number | null;
  runwayCount: number | null;
}

/** Decodes the AIRPORT packet (FacilityDataType.AIRPORT). */
export function decodeAirportRecord(reader: FacilityReader): AirportRecord {
  const d = readFields(reader, AIRPORT_FIELDS);
  return {
    latDeg: d.latDeg ?? null,
    lonDeg: d.lonDeg ?? null,
    elevationM: d.elevationM ?? null,
    runwayCount: d.runwayCount ?? null,
  };
}

/** Decodes one RUNWAY packet (FacilityDataType.RUNWAY). */
export function decodeRunwayRecord(reader: FacilityReader): FacilityRunway {
  const d = readFields(reader, RUNWAY_FIELDS);
  const surfaceRaw = d.surface ?? null;
  return {
    designation: runwayDesignation(d.primaryNumber, d.primaryDesignator, d.secondaryNumber, d.secondaryDesignator),
    headingDeg: d.headingDeg ?? null,
    lengthM: d.lengthM ?? null,
    widthM: d.widthM ?? null,
    surface: surfaceRaw === null ? 'unknown' : surfaceCategory(surfaceRaw),
    surfaceRaw,
    lighted: runwayLighted(d.edgeLights, d.centerLights),
  };
}

/** Edge or centre-line lights of any intensity count as lighted. */
function runwayLighted(edge: number | undefined, center: number | undefined): boolean | null {
  if (edge === undefined && center === undefined) return null;
  return (edge ?? 0) > 0 || (center ?? 0) > 0;
}

/**
 * SimConnect runway SURFACE enum → game category. The MSFS 2024 page lists no
 * values; these are from the MSFS 2020 SDK page for the same member
 * (https://docs.flightsimulator.com/html/Programming_Tools/SimConnect/API_Reference/Facilities/SimConnect_AddToFacilityDefinition.htm).
 * Judgement calls: URBAN and PAINT count as paved (hard sealed surfaces);
 * STEEL MATS, PLANKS and CORAL count as unpaved (semi-prepared strips). The raw
 * value is kept so the M1 pipeline can revise this.
 */
const SURFACE_CATEGORY: ReadonlyMap<number, RunwaySurfaceCategory> = new Map<number, RunwaySurfaceCategory>([
  [0, 'paved'], // CONCRETE
  [1, 'unpaved'], // GRASS
  [2, 'water'], // WATER FSX
  [3, 'unpaved'], // GRASS BUMPY
  [4, 'paved'], // ASPHALT
  [5, 'unpaved'], // SHORT GRASS
  [6, 'unpaved'], // LONG GRASS
  [7, 'unpaved'], // HARD TURF
  [8, 'unpaved'], // SNOW
  [9, 'unpaved'], // ICE
  [10, 'paved'], // URBAN
  [11, 'unpaved'], // FOREST
  [12, 'unpaved'], // DIRT
  [13, 'unpaved'], // CORAL
  [14, 'unpaved'], // GRAVEL
  [15, 'paved'], // OIL TREATED
  [16, 'unpaved'], // STEEL MATS
  [17, 'paved'], // BITUMINUS
  [18, 'paved'], // BRICK
  [19, 'paved'], // MACADAM
  [20, 'unpaved'], // PLANKS
  [21, 'unpaved'], // SAND
  [22, 'unpaved'], // SHALE
  [23, 'paved'], // TARMAC
  [24, 'unpaved'], // WRIGHT FLYER TRACK
  [26, 'water'], // OCEAN
  [27, 'water'], // WATER
  [28, 'water'], // POND
  [29, 'water'], // LAKE
  [30, 'water'], // RIVER
  [31, 'water'], // WASTE WATER
  [32, 'paved'], // PAINT
  // 254 UNKNOWN, 255 UNDEFINED, and anything unlisted → 'unknown'
]);

export function surfaceCategory(raw: number): RunwaySurfaceCategory {
  return SURFACE_CATEGORY.get(raw) ?? 'unknown';
}

/** PRIMARY/SECONDARY_DESIGNATOR: 0 NONE, 1 LEFT, 2 RIGHT, 3 CENTER, 4 WATER, 5 A, 6 B. */
const DESIGNATOR_SUFFIX = ['', 'L', 'R', 'C', 'W', 'A', 'B'];
/** PRIMARY/SECONDARY_NUMBER 37–44: NORTH … NORTHWEST (unnumbered water/grass runways). */
const COMPASS_NAMES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function runwayEnd(num: number | undefined, desig: number | undefined): string | null {
  if (num === undefined || num <= 0) return null;
  let base: string;
  if (num <= 36) base = String(num).padStart(2, '0');
  else {
    const compass = COMPASS_NAMES[num - 37];
    if (compass === undefined) return null;
    base = compass;
  }
  return base + (DESIGNATOR_SUFFIX[desig ?? 0] ?? '');
}

/** "09L/27R" from the runway end numbers and designators; null if neither end is known. */
export function runwayDesignation(
  primaryNumber: number | undefined,
  primaryDesignator: number | undefined,
  secondaryNumber: number | undefined,
  secondaryDesignator: number | undefined,
): string | null {
  const ends = [runwayEnd(primaryNumber, primaryDesignator), runwayEnd(secondaryNumber, secondaryDesignator)].filter(
    (e): e is string => e !== null,
  );
  return ends.length > 0 ? ends.join('/') : null;
}
