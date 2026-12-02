/**
 * The SimVars the adapter reads (BUILD_PLAN §4; the reference game's
 * mechanics notes, "SimConnect data you need"). Units are the ones SimConnect is asked for; `mapRawToSample`
 * converts them to the TelemetrySample units. Names and units follow the
 * MSFS 2024 SimVar reference:
 * https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simvars/simulation-variables/
 *
 * The data is requested in tagged format (each value is prefixed by its datum
 * ID, here the index in this table), so a variable the sim rejects is simply
 * absent instead of shifting every value after it.
 */

/** Wire type of a datum. `f64` = SIMCONNECT_DATATYPE_FLOAT64; the strings are fixed-length. */
export type SimVarKind = 'f64' | 'string64' | 'string128';

export interface SimVarDef {
  readonly key: string;
  readonly name: string;
  /** SimConnect unit string; null for strings. */
  readonly unit: string | null;
  readonly kind: SimVarKind;
}

export const SIM_VARS = [
  { key: 'lat', name: 'PLANE LATITUDE', unit: 'degrees', kind: 'f64' },
  { key: 'lon', name: 'PLANE LONGITUDE', unit: 'degrees', kind: 'f64' },
  { key: 'altMsl', name: 'PLANE ALTITUDE', unit: 'feet', kind: 'f64' },
  { key: 'altAgl', name: 'PLANE ALT ABOVE GROUND', unit: 'feet', kind: 'f64' },
  { key: 'headingTrueRad', name: 'PLANE HEADING DEGREES TRUE', unit: 'radians', kind: 'f64' },
  { key: 'groundSpeedKt', name: 'GROUND VELOCITY', unit: 'knots', kind: 'f64' },
  { key: 'verticalSpeedFps', name: 'VERTICAL SPEED', unit: 'feet per second', kind: 'f64' },
  { key: 'gForce', name: 'G FORCE', unit: 'gforce', kind: 'f64' },
  { key: 'onGround', name: 'SIM ON GROUND', unit: 'bool', kind: 'f64' },
  { key: 'touchdownNormalFps', name: 'PLANE TOUCHDOWN NORMAL VELOCITY', unit: 'feet per second', kind: 'f64' },
  { key: 'simRate', name: 'SIMULATION RATE', unit: 'number', kind: 'f64' },
  { key: 'fuelTotalLb', name: 'FUEL TOTAL QUANTITY WEIGHT', unit: 'pounds', kind: 'f64' },
  { key: 'windSpeedKt', name: 'AMBIENT WIND VELOCITY', unit: 'knots', kind: 'f64' },
  { key: 'visibilityM', name: 'AMBIENT VISIBILITY', unit: 'meters', kind: 'f64' },
  { key: 'precipMask', name: 'AMBIENT PRECIP STATE', unit: 'mask', kind: 'f64' },
  { key: 'zuluTimeS', name: 'ZULU TIME', unit: 'seconds', kind: 'f64' },
  { key: 'zuluDay', name: 'ZULU DAY OF MONTH', unit: 'number', kind: 'f64' },
  { key: 'zuluMonth', name: 'ZULU MONTH OF YEAR', unit: 'number', kind: 'f64' },
  { key: 'zuluYear', name: 'ZULU YEAR', unit: 'number', kind: 'f64' },
  // M3 props-only modifiers. Enum 0 piston, 1 jet, 2 none, 3 helo turbine, 4 unsupported, 5 turboprop, 6 electric (MSFS 2024):
  // https://docs.flightsimulator.com/msfs2024/flighting/programming-apis/simvars/aircraft-simvars/aircraft-engine-variables/
  // (the SDK avionics framework's EngineType enum mirrors 0–5). Read-only.
  { key: 'engineType', name: 'ENGINE TYPE', unit: 'enum', kind: 'f64' },
  { key: 'title', name: 'TITLE', unit: null, kind: 'string128' },
  // MSFS 2024 only (added in SDK 1.1.1); MSFS 2020 rejects it, which the adapter reports.
  { key: 'liveryName', name: 'LIVERY NAME', unit: null, kind: 'string128' },
  // ATC MODEL can be a localisation key such as "TT:ATCCOM.AC_MODEL_C172.0.text", longer than 32 chars.
  { key: 'atcModel', name: 'ATC MODEL', unit: null, kind: 'string64' },
] as const satisfies readonly SimVarDef[];

type SimVarEntry = (typeof SIM_VARS)[number];
export type SimVarKey = SimVarEntry['key'];
export type NumericSimVarKey = Extract<SimVarEntry, { kind: 'f64' }>['key'];
export type StringSimVarKey = Exclude<SimVarKey, NumericSimVarKey>;

/** One decoded data packet, in the units listed in SIM_VARS. Missing keys were not delivered. */
export type RawTelemetry = { [K in NumericSimVarKey]?: number } & { [K in StringSimVarKey]?: string };
