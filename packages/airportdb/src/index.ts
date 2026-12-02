/**
 * @smuggler/airportdb: OurAirports CSV pipeline (BUILD_PLAN §5).
 * Renderer-safe root: map points (points.ts) and the pure CSV → rows
 * transform (ourairports.ts, surface.ts). The SQLite schema, writer and read
 * API live under `@smuggler/airportdb/db` (Node / Electron main only).
 */
export {
  AIRPORT_SIZE_CLASSES,
  airportPointsFromCsv,
  airportPointsToGeoJson,
  packAirportPoints,
  parseCsv,
  rowToAirportPoint,
  sizeClassForType,
  sizeCodeOf,
  type AirportFeature,
  type AirportFeatureCollection,
  type AirportPoint,
  type AirportPointsData,
  type AirportSizeClass,
  type AirportSizeCode,
} from './points.ts';
export {
  buildAirportDataset,
  csvHeader,
  isSyntheticIdent,
  missingColumns,
  OURAIRPORTS_FILES,
  REQUIRED_COLUMNS,
  type AirportDataset,
  type AirportRow,
  type CountryRow,
  type DatasetStats,
  type OurAirportsCsvTexts,
  type OurAirportsFile,
  type RegionRow,
  type RunwayRow,
} from './ourairports.ts';
export { surfaceCategoryOf } from './surface.ts';
export {
  NAVAID_KINDS,
  NAVAID_REQUIRED_COLUMNS,
  navaidFrequencyLabel,
  navaidKindOf,
  navaidPointsFromCsv,
  navaidPointsToGeoJson,
  packNavaidPoints,
  rowToNavaidPoint,
  type NavaidFeature,
  type NavaidFeatureCollection,
  type NavaidKind,
  type NavaidKindCode,
  type NavaidPoint,
  type NavaidPointsData,
} from './navaids.ts';
