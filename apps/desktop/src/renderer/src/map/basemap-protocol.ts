import { MAP_AIRSPACE_TEXT, MAP_CHART_TEXT, TERRAIN_TEXT } from '@smuggler/content';
import type { AirspaceTilesStatus, ChartLayerId, ChartLayerStatus, SmugglerApi, TerrainTilesStatus } from '@smuggler/shared';
import type { AddProtocolAction } from 'maplibre-gl';
import { PMTiles, Protocol, type RangeResponse, type Source } from 'pmtiles';
import { CHART_LAYER_ORDER, type AirspaceSourceInput, type ChartSourceInput, type TerrainSourceInput } from './map-style';

/**
 * Feeds MapLibre the bundled offline map data through custom protocols, with
 * the bytes read by the main process over IPC. No fetch() is involved, so this
 * works in the packaged app (file://) and under the unchanged CSP
 * (connect-src 'self').
 *
 * - `pmtiles://smuggler-basemap`: the pmtiles library's MapLibre protocol
 *   (https://docs.protomaps.com/pmtiles/maplibre) over an IPC-backed Source.
 * - `smuggler-glyphs://{fontstack}/{range}`: glyph PBFs. MapLibre routes custom
 *   protocol requests through `addProtocol` handlers on the main thread
 *   (https://maplibre.org/maplibre-gl-js/docs/API/functions/addProtocol/).
 */

export type MapDataApi = Pick<SmugglerApi, 'getBasemapStatus' | 'readBasemap' | 'readGlyphs'>;

/** The key the IPC source is registered under; the style's vector source URL is `pmtiles://<key>`. */
export const BASEMAP_KEY = 'smuggler-basemap';
export const BASEMAP_URL = `pmtiles://${BASEMAP_KEY}`;
export const GLYPHS_PROTOCOL = 'smuggler-glyphs';
export const GLYPHS_URL = `${GLYPHS_PROTOCOL}://{fontstack}/{range}`;

/** A pmtiles Source whose byte ranges come from the main process. */
export class IpcBasemapSource implements Source {
  constructor(private readonly api: Pick<MapDataApi, 'readBasemap'>) {}

  getKey(): string {
    return BASEMAP_KEY;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const bytes = await this.api.readBasemap(offset, length);
    if (!bytes) throw new Error('the bundled basemap is not available');
    // Copy into a fresh ArrayBuffer: the IPC result may be a view on a larger buffer.
    return { data: bytes.slice().buffer };
  }
}

/** `smuggler-glyphs://Noto%20Sans%20Regular/0-255` → its font stack and range; null when it isn't one. */
export function parseGlyphUrl(url: string): { fontstack: string; range: string } | null {
  const m = new RegExp(`^${GLYPHS_PROTOCOL}://([^/]+)/(\\d+-\\d+)(?:\\.pbf)?$`).exec(url);
  if (!m?.[1] || !m[2]) return null;
  try {
    return { fontstack: decodeURIComponent(m[1]), range: m[2] };
  } catch {
    return null;
  }
}

/** The glyph protocol handler: empty data for an unknown or missing range (MapLibre then draws no glyphs for it). */
export function glyphProtocol(api: Pick<MapDataApi, 'readGlyphs'>): AddProtocolAction {
  return async (params) => {
    const parsed = parseGlyphUrl(params.url);
    const bytes = parsed ? await api.readGlyphs(parsed.fontstack, parsed.range) : null;
    return { data: bytes ? bytes.slice().buffer : new ArrayBuffer(0) };
  };
}

interface ProtocolHost {
  addProtocol(name: string, action: AddProtocolAction): void;
  removeProtocol(name: string): void;
}

/** Registers both protocols on MapLibre (idempotent: re-registering replaces the handlers). */
export function registerMapProtocols(maplibre: ProtocolHost, api: MapDataApi): void {
  const protocol = new Protocol();
  protocol.add(new PMTiles(new IpcBasemapSource(api)));
  maplibre.removeProtocol('pmtiles');
  maplibre.addProtocol('pmtiles', protocol.tile as AddProtocolAction);
  maplibre.removeProtocol(GLYPHS_PROTOCOL);
  maplibre.addProtocol(GLYPHS_PROTOCOL, glyphProtocol(api));
}

// ---- terrain tiles (M4 item 4: hypsometric tint and hillshade) ----

/** The bridge calls the terrain protocol needs. */
export type TerrainDataApi = Pick<SmugglerApi, 'getTerrainStatus' | 'readTerrainTile'>;

/**
 * `smuggler-terrain://{z}/{x}/{y}`: one Terrarium PNG tile of the bundled
 * ETOPO archive, read tile by tile by the main process (main/map/map-data.ts
 * TerrainTiles). The raster-dem source's tile URL template.
 */
export const TERRAIN_PROTOCOL = 'smuggler-terrain';
export const TERRAIN_TILES_URL = `${TERRAIN_PROTOCOL}://{z}/{x}/{y}`;

/** `smuggler-terrain://6/12/24` → its tile numbers; null when it isn't one. */
export function parseTerrainUrl(url: string): { z: number; x: number; y: number } | null {
  const m = new RegExp(`^${TERRAIN_PROTOCOL}://(\\d{1,2})/(\\d{1,8})/(\\d{1,8})(?:\\.png)?$`).exec(url);
  if (!m?.[1] || !m[2] || !m[3]) return null;
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

/**
 * The terrain protocol handler. A missing tile, an unavailable archive or a
 * failed read all answer with empty data: MapLibre then treats the DEM tile as
 * loaded with no elevation (raster_dem_tile_source.ts), so the map carries on
 * without terrain there instead of logging tile errors.
 */
export function terrainProtocol(api: Pick<TerrainDataApi, 'readTerrainTile'>): AddProtocolAction {
  return async (params) => {
    const tile = parseTerrainUrl(params.url);
    let bytes: Uint8Array | null = null;
    if (tile) {
      try {
        bytes = await api.readTerrainTile(tile.z, tile.x, tile.y);
      } catch {
        bytes = null;
      }
    }
    return { data: bytes && bytes.byteLength > 0 ? bytes.slice().buffer : new ArrayBuffer(0) };
  };
}

const NO_TERRAIN: TerrainTilesStatus = { available: false, maxZoom: null, tileSize: null };

/** The terrain tiles' status; unavailable without the bridge calls or when the call fails (the map then has no terrain layers). */
export async function loadTerrainStatus(api: Partial<Pick<TerrainDataApi, 'getTerrainStatus'>> | undefined): Promise<TerrainTilesStatus> {
  if (!api?.getTerrainStatus) return NO_TERRAIN;
  try {
    return await api.getTerrainStatus();
  } catch (err) {
    console.warn('map:terrainStatus failed', err);
    return NO_TERRAIN;
  }
}

/** The style's terrain input for a status: null unless the tiles are available (no terrain layers then). */
export function terrainSourceOf(status: TerrainTilesStatus): TerrainSourceInput | null {
  if (!status.available || status.maxZoom === null || status.tileSize === null) return null;
  return { tiles: TERRAIN_TILES_URL, maxZoom: status.maxZoom, tileSize: status.tileSize, attribution: TERRAIN_TEXT.attribution };
}

/** Registers the terrain protocol on MapLibre (idempotent: re-registering replaces the handler). */
export function registerTerrainProtocol(maplibre: ProtocolHost, api: Pick<TerrainDataApi, 'readTerrainTile'>): void {
  maplibre.removeProtocol(TERRAIN_PROTOCOL);
  maplibre.addProtocol(TERRAIN_PROTOCOL, terrainProtocol(api));
}

// ---- optional real-chart layers (M4 Map phase 2) ----

export type ChartDataApi = Pick<SmugglerApi, 'getChartLayers' | 'readChartTile'>;

/** `smuggler-chart://<layer>/{z}/{x}/{y}`: one raster tile of a user-built chart archive, read by main over IPC. */
export const CHART_PROTOCOL = 'smuggler-chart';

export function chartTilesUrl(id: ChartLayerId): string {
  return `${CHART_PROTOCOL}://${id}/{z}/{x}/{y}`;
}

/** Layer and z/x/y from a chart tile URL; null for anything else (only the known layer ids). */
export function parseChartUrl(url: string): { layer: ChartLayerId; z: number; x: number; y: number } | null {
  const m = new RegExp(`^${CHART_PROTOCOL}://([a-z-]{1,24})/(\\d{1,2})/(\\d{1,8})/(\\d{1,8})$`).exec(url);
  if (!m) return null;
  const layer = CHART_LAYER_ORDER.find((id) => id === m[1]);
  if (!layer) return null;
  return { layer, z: Number(m[2]), x: Number(m[3]), y: Number(m[4]) };
}

/** MapLibre handler: the tile's bytes, or empty data (MapLibre: a transparent tile) when missing, failing or invalid. */
export function chartProtocol(api: Pick<ChartDataApi, 'readChartTile'>): AddProtocolAction {
  return async (params) => {
    const tile = parseChartUrl(params.url);
    let bytes: Uint8Array | null = null;
    if (tile) {
      try {
        bytes = await api.readChartTile(tile.layer, tile.z, tile.x, tile.y);
      } catch {
        bytes = null;
      }
    }
    return { data: bytes && bytes.byteLength > 0 ? bytes.slice().buffer : new ArrayBuffer(0) };
  };
}

/** The chart layers main reports; none without the bridge calls or when the call fails (the map then has no chart layers). */
export async function loadChartLayers(api: Partial<Pick<ChartDataApi, 'getChartLayers'>> | undefined): Promise<ChartLayerStatus[]> {
  if (!api?.getChartLayers) return [];
  try {
    return await api.getChartLayers();
  } catch (err) {
    console.warn('map:chartLayers failed', err);
    return [];
  }
}

/** The attribution of a chart layer: FAA with its edition and "not for navigation"; open flightmaps exactly as its licence requires. */
export function chartAttribution(status: ChartLayerStatus): string {
  return status.id === 'faa-sectional' ? MAP_CHART_TEXT.faa.attribution(status.cycle ?? '') : MAP_CHART_TEXT.ofm.attribution;
}

/** The style's chart inputs: only the available layers. */
export function chartSourcesOf(statuses: readonly ChartLayerStatus[]): ChartSourceInput[] {
  const out: ChartSourceInput[] = [];
  for (const s of statuses) {
    if (!s.available || s.minZoom === null || s.maxZoom === null || s.tileSize === null) continue;
    out.push({ id: s.id, tiles: chartTilesUrl(s.id), minZoom: s.minZoom, maxZoom: s.maxZoom, tileSize: s.tileSize, attribution: chartAttribution(s) });
  }
  return out;
}

/** Registers the chart protocol on MapLibre (idempotent: re-registering replaces the handler). */
export function registerChartProtocol(maplibre: ProtocolHost, api: Pick<ChartDataApi, 'readChartTile'>): void {
  maplibre.removeProtocol(CHART_PROTOCOL);
  maplibre.addProtocol(CHART_PROTOCOL, chartProtocol(api));
}

// ---- the openAIP airspace overlay (M4 item 4) ----

export type AirspaceDataApi = Pick<SmugglerApi, 'getAirspaceStatus' | 'readAirspaceTile'>;

/** `smuggler-airspace://{z}/{x}/{y}`: one vector tile of the bundled airspace.pmtiles, read by main over IPC. */
export const AIRSPACE_PROTOCOL = 'smuggler-airspace';
export const AIRSPACE_TILES_URL = `${AIRSPACE_PROTOCOL}://{z}/{x}/{y}`;

/** `smuggler-airspace://8/134/86` → its tile numbers; null when it isn't one. */
export function parseAirspaceUrl(url: string): { z: number; x: number; y: number } | null {
  const m = new RegExp(`^${AIRSPACE_PROTOCOL}://(\\d{1,2})/(\\d{1,8})/(\\d{1,8})$`).exec(url);
  if (!m?.[1] || !m[2] || !m[3]) return null;
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

/**
 * MapLibre handler: the tile's MVT bytes, or empty data when missing, failing
 * or invalid (MapLibre parses an empty buffer as a tile with no features).
 */
export function airspaceProtocol(api: Pick<AirspaceDataApi, 'readAirspaceTile'>): AddProtocolAction {
  return async (params) => {
    const tile = parseAirspaceUrl(params.url);
    let bytes: Uint8Array | null = null;
    if (tile) {
      try {
        bytes = await api.readAirspaceTile(tile.z, tile.x, tile.y);
      } catch {
        bytes = null;
      }
    }
    return { data: bytes && bytes.byteLength > 0 ? bytes.slice().buffer : new ArrayBuffer(0) };
  };
}

const NO_AIRSPACE: AirspaceTilesStatus = { available: false, minZoom: null, maxZoom: null, dataDate: null };

/** The airspace archive's status; unavailable without the bridge calls or when the call fails (no AIRSPACE layer then). */
export async function loadAirspaceStatus(api: Partial<Pick<AirspaceDataApi, 'getAirspaceStatus'>> | undefined): Promise<AirspaceTilesStatus> {
  if (!api?.getAirspaceStatus) return NO_AIRSPACE;
  try {
    return await api.getAirspaceStatus();
  } catch (err) {
    console.warn('map:airspaceStatus failed', err);
    return NO_AIRSPACE;
  }
}

/** The style's airspace input: null unless the archive is available. */
export function airspaceSourceOf(status: AirspaceTilesStatus): AirspaceSourceInput | null {
  if (!status.available || status.minZoom === null || status.maxZoom === null) return null;
  return { tiles: AIRSPACE_TILES_URL, minZoom: status.minZoom, maxZoom: status.maxZoom, attribution: MAP_AIRSPACE_TEXT.attribution };
}

/** Registers the airspace protocol on MapLibre (idempotent: re-registering replaces the handler). */
export function registerAirspaceProtocol(maplibre: ProtocolHost, api: Pick<AirspaceDataApi, 'readAirspaceTile'>): void {
  maplibre.removeProtocol(AIRSPACE_PROTOCOL);
  maplibre.addProtocol(AIRSPACE_PROTOCOL, airspaceProtocol(api));
}
