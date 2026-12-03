import {
  IPC_CHANNELS,
  MAP_MAX_IDENT_LENGTH,
  MAP_MAX_PLACE_CODES,
  type AirspaceTilesStatus,
  type BasemapStatus,
  type ChartLayerStatus,
  type MapAirportPanel,
  type MapLayersState,
  type MapPlace,
  type TerrainTilesStatus,
} from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { AirspaceTiles, ChartTiles, MapData, TerrainTiles } from './map-data';
import type { MapLayersService } from './map-layers';

/** Registers the Map tab's read-only data channels (M4 basemap). MapData validates every argument. */
export function registerMapIpc(
  ipc: IpcHandleRegistry,
  mapData: Pick<MapData, 'status' | 'readBasemap' | 'readGlyphs'>,
  // M4 item 4: the terrain tiles for the tint and hillshade; absent → reported unavailable (no terrain layers).
  terrain?: Pick<TerrainTiles, 'status' | 'readTile'>,
): void {
  ipc.handle(IPC_CHANNELS.mapBasemapStatus, (): BasemapStatus => mapData.status());
  ipc.handle(IPC_CHANNELS.mapReadBasemap, (_event, offset, length) => mapData.readBasemap(offset, length));
  ipc.handle(IPC_CHANNELS.mapReadGlyphs, (_event, fontstack, range) => mapData.readGlyphs(fontstack, range));
  ipc.handle(IPC_CHANNELS.mapTerrainStatus, (): TerrainTilesStatus => terrain?.status() ?? { available: false, maxZoom: null, tileSize: null });
  ipc.handle(IPC_CHANNELS.mapReadTerrainTile, (_event, z, x, y) => terrain?.readTile(z, x, y) ?? null);
}

/** map:places' argument: an array of at most MAP_MAX_PLACE_CODES airport codes (non-empty strings, ident-sized); anything else throws. */
export function mapPlacesArg(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MAP_MAX_PLACE_CODES) throw new TypeError(`map:places needs an array of at most ${MAP_MAX_PLACE_CODES} codes`);
  return v.map((c: unknown) => {
    if (typeof c !== 'string' || c.trim().length === 0 || c.length > MAP_MAX_IDENT_LENGTH) throw new TypeError('map:places needs airport codes');
    return c;
  });
}

/**
 * Registers map:layers, map:airport (M4 Map 2) and map:places (the §12
 * player layers). Read-only: only airport idents or codes cross the bridge
 * (a wrong type throws); markers, the panel and its Market Intel are
 * computed in main.
 */
export function registerMapLayersIpc(ipc: IpcHandleRegistry, layers: Pick<MapLayersService, 'getState' | 'airportPanel' | 'places'>): void {
  ipc.handle(IPC_CHANNELS.mapLayers, (): MapLayersState => layers.getState());
  ipc.handle(IPC_CHANNELS.mapAirport, (_event, ident): MapAirportPanel | null => {
    if (typeof ident !== 'string' || ident.trim().length === 0 || ident.length > MAP_MAX_IDENT_LENGTH) throw new TypeError('map:airport needs an airport ident');
    return layers.airportPanel(ident);
  });
  ipc.handle(IPC_CHANNELS.mapPlaces, (_event, codes): MapPlace[] => layers.places(mapPlacesArg(codes)));
}

/**
 * Registers the optional chart layers' read-only channels (M4 Map phase 2).
 * ChartTiles validates the layer id and tile numbers.
 */
export function registerMapChartsIpc(ipc: IpcHandleRegistry, charts: Pick<ChartTiles, 'status' | 'readTile'>): void {
  ipc.handle(IPC_CHANNELS.mapChartLayers, (): ChartLayerStatus[] => charts.status());
  ipc.handle(IPC_CHANNELS.mapReadChartTile, (_event, layer, z, x, y) => charts.readTile(layer, z, x, y));
}

/** Registers the openAIP airspace overlay's read-only channels (M4 item 4). AirspaceTiles validates the tile numbers. */
export function registerMapAirspaceIpc(ipc: IpcHandleRegistry, airspace: Pick<AirspaceTiles, 'status' | 'readTile'>): void {
  ipc.handle(IPC_CHANNELS.mapAirspaceStatus, (): AirspaceTilesStatus => airspace.status());
  ipc.handle(IPC_CHANNELS.mapReadAirspaceTile, (_event, z, x, y) => airspace.readTile(z, x, y));
}
