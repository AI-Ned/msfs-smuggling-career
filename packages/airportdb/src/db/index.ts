/**
 * @smuggler/airportdb/db: airports.db schema, writer and read API, for Node
 * and the Electron main process only (the handle comes from better-sqlite3).
 * The package root stays renderer-safe.
 */
export {
  AIRPORTS_DB_DDL,
  AIRPORTS_DB_GENERATOR_VERSION,
  AIRPORTS_DB_REGENERATE_HINT,
  AIRPORTS_DB_SCHEMA_VERSION,
  fileMetaKey,
  META_KEYS,
} from './schema.ts';
export { writeAirportsDb } from './write.ts';
export {
  createAirportQueries,
  readAirportsDbInfo,
  type AirportQueries,
  type AirportRecord,
  type AirportsDbInfo,
  type CandidateAirportRecord,
  type CandidateRunwayRecord,
  type NearbyFilter,
  type RunwayRecord,
} from './query.ts';
