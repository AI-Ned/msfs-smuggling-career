/**
 * Lazily loaded map assets: MapLibre itself, its worker, the fallback land
 * polygons, the airport and navaid points, and the bundled basemap/glyph
 * protocols. MapView imports this with a dynamic import(), so none of it is in
 * the initial bundle and the render smoke test (no DOM, no WebGL) never loads
 * MapLibre.
 */
import { airportPointsToGeoJson, navaidPointsToGeoJson } from '@smuggler/airportdb';
import { MAP_TEXT } from '@smuggler/content';
import type { BasemapStatus } from '@smuggler/shared';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre v6 ships an ES module worker; with Vite it must be given a URL to
// the bundled worker file. https://maplibre.org/maplibre-gl-js/docs/#installation
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  BASEMAP_URL,
  chartSourcesOf,
  GLYPHS_URL,
  loadChartLayers,
  loadTerrainStatus,
  registerChartProtocol,
  registerMapProtocols,
  registerTerrainProtocol,
  terrainSourceOf,
  type ChartDataApi,
  type MapDataApi,
  type TerrainDataApi,
} from './basemap-protocol';
import landGeoJsonText from './data/ne_110m_land.json?raw';
import { buildMapStyle } from './map-style';

maplibregl.setWorkerUrl(workerUrl);

const NO_BASEMAP: BasemapStatus = { available: false, maxZoom: null, build: null, glyphs: false };

/**
 * `api` is undefined outside Electron (e.g. a plain browser): the map then
 * uses the Natural Earth fallback without labels. Without the terrain calls
 * (or the tiles), the map has no tint or hillshade.
 */
export async function loadMap(api: (MapDataApi & Partial<TerrainDataApi> & Partial<ChartDataApi>) | undefined) {
  // Generated from OurAirports by packages/airportdb (pnpm --filter @smuggler/airportdb gen).
  const [{ default: airportPoints }, { default: navaidPoints }, status, terrainStatus, chartStatuses] = await Promise.all([
    import('@smuggler/airportdb/airport-points'),
    import('@smuggler/airportdb/navaid-points'),
    api ? api.getBasemapStatus().catch((err: unknown) => (console.error('map:basemapStatus failed', err), NO_BASEMAP)) : NO_BASEMAP,
    loadTerrainStatus(api),
    loadChartLayers(api),
  ]);
  if (api) registerMapProtocols(maplibregl, api);
  const terrain = terrainSourceOf(terrainStatus);
  if (terrain && api?.readTerrainTile) registerTerrainProtocol(maplibregl, { readTerrainTile: api.readTerrainTile });
  // M4 Map phase 2: the optional chart layers whose local files are present (none by default).
  // Without the tile call there is nothing to serve them, so no chart sources either.
  const charts = api?.readChartTile ? chartSourcesOf(chartStatuses) : [];
  if (charts.length > 0 && api?.readChartTile) registerChartProtocol(maplibregl, { readChartTile: api.readChartTile });
  const airports = airportPointsToGeoJson(airportPoints);
  const navaids = navaidPointsToGeoJson(navaidPoints);
  const style = buildMapStyle({
    airports,
    // Main's discovered markers arrive over map:layers; MapView applies them (and every update) with airportDotStyle.
    discoveredIdents: [],
    navaids,
    basemap: status.available ? { url: BASEMAP_URL, attribution: MAP_TEXT.attributionBasemap } : null,
    fallbackLand: JSON.parse(landGeoJsonText) as maplibregl.GeoJSONSourceSpecification['data'],
    glyphs: status.glyphs ? GLYPHS_URL : null,
    // M4 item 4: the ETOPO Terrarium tiles (tint and hillshade); null when they are missing or unreadable.
    terrain,
    charts,
    attribution: { land: MAP_TEXT.attributionLand, airports: MAP_TEXT.attributionAirports },
  });
  return { maplibregl, style, airportCount: airports.features.length, navaidCount: navaids.features.length, basemap: status, terrain: terrain !== null, charts: chartStatuses.filter((c) => charts.some((s) => s.id === c.id)) };
}
