/**
 * @smuggler/terrain (M3 item 3c): the ETOPO 2022 terrain archive (pipeline in
 * scripts/, format in dem-format.ts) and the route sampler the desktop main
 * process feeds to the engine. Node / Electron main only (file reads).
 */
export { airportElevationProxy, type ElevatedAirport, type NearbyAirports } from './airport-proxy.ts';
export { openDem, type Dem } from './dem.ts';
export {
  DEM_ATTRIBUTION,
  DEM_FLOOR_M,
  DEM_MAX_ZOOM,
  DEM_TILE_SIZE,
  parseDemMetadata,
  type DemMetadata,
} from './dem-format.ts';
export { createTerrainLookup, routeSamplePoints, type AirportElevationProxy, type RouteTerrainLookup, type TerrainLookupOptions } from './route.ts';
// The archive reader, for serving the raw Terrarium tiles to the M4 map (apps/desktop main/map/map-data.ts).
export { PmtilesFileReader, TileType } from './pmtiles.ts';
