/**
 * The offline map's bundled data (M4 Map tab): the Protomaps basemap extract
 * and the label glyphs, served by the main process over IPC so the renderer
 * needs no file:// or network fetch (the CSP stays connect-src 'self').
 */
import type { RadarRingType } from './board.js';
import type { MapLabsAtField } from './labs.js';
import type { MarketAirportView, MarketIntelView } from './market.js';
import type { TurfWarView } from './rivals.js';
import type { TravelDestinationView } from './travel.js';

export interface BasemapStatus {
  /** basemap.pmtiles is present and readable; otherwise the map falls back to the Natural Earth outline. */
  available: boolean;
  /** Highest bundled zoom (MapLibre overzooms above it); null when unavailable. */
  maxZoom: number | null;
  /** The Protomaps build the extract came from, e.g. "20261202.pmtiles"; null when unknown. */
  build: string | null;
  /** The bundled label glyphs are present (map text labels need them). */
  glyphs: boolean;
}

/** Largest byte range the renderer may read from basemap.pmtiles in one call (directories and tiles are far smaller). */
export const BASEMAP_MAX_READ_BYTES = 16 * 1024 * 1024;

/**
 * The bundled terrain tiles on the Map tab (M4 item 4: hypsometric tint and
 * hillshade): the M3 3c ETOPO 2022 archive (`terrain.pmtiles`, Terrarium PNG
 * tiles), served by the main process tile by tile over IPC.
 */
export interface TerrainTilesStatus {
  /** terrain.pmtiles is present, readable and a Terrarium archive; otherwise the map draws no terrain layers. */
  available: boolean;
  /** Highest bundled zoom (MapLibre overzooms above it); null when unavailable. */
  maxZoom: number | null;
  /** Tile width and height, px; null when unavailable. */
  tileSize: number | null;
}
/*
 * The Map tab's player layers (M4 Map 2; deep dive §12 [C]): discovered and
 * undiscovered airport markers, the airport panel, and the active job's route
 * and radar ring. Everything is computed in main; the renderer only draws it.
 * Distances nm, elevations ft (aviation convention), money whole USD.
 *
 * Hidden destinations: the job overlay is built from the same public view as
 * Mission Details and the EFB `mission` (the job's current destination), so a
 * scripted operation's destination is never in it before its reveal.
 */

/** The airport classes the map draws (OurAirports types; heliports are never shown). */
export type MapAirportType = 'small' | 'medium' | 'large' | 'seaplane';

/** Which map airports are discovered (airports.db idents, the map points' key). */
export interface MapMarkersView {
  /** Idents of the discovered fields (the current location included), sorted. */
  discoveredIdents: string[];
  /** The current location's ident; null when it is unknown. */
  locationIdent: string | null;
}

/** A public job airport on the map. */
export interface MapJobPoint {
  code: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

/** The leg flown now: `first` = origin → pickup, `second` = pickup → destination, `only` = a job without a pickup. */
export type MapJobLeg = 'first' | 'second' | 'only';

/** The radar ring of a watched job, as Mission Details shows it (Challenging runs only). */
export interface MapRadarRing {
  siteCode: string;
  siteName: string;
  /** Across the route or over the destination (Mission Details' wording names it). */
  type: RadarRingType;
  centreLatDeg: number;
  centreLonDeg: number;
  radiusNm: number;
}

/** The active job's overlay: route, destination marker and radar ring. */
export interface MapJobOverlay {
  jobId: string;
  origin: MapJobPoint;
  /** A Pickup Run's pickup; null otherwise. */
  pickup: MapJobPoint | null;
  /** The current destination (after a divert, heat call or reveal: the new one). */
  destination: MapJobPoint;
  currentLeg: MapJobLeg;
  /** Null unless the job is watched on a Challenging run (the Mission Details rule). */
  radar: MapRadarRing | null;
}

/** What `map:layers` returns and `map:updated` pushes. */
export interface MapLayersState {
  markers: MapMarkersView;
  /** Null without an active run. */
  job: MapJobOverlay | null;
}

/** An owned aircraft parked at the panel's field. */
export interface MapParkedAircraft {
  ownedId: string;
  name: string;
  /** It flies the active run. */
  onActiveRun: boolean;
}

/**
 * The panel's Travel here control (the M2 charter; deep dive §12 [C]):
 * - `here`: you are at this field;
 * - `undiscovered`: travel goes only to discovered fields;
 * - `noQuote`: a discovered field without a fare now (your location is unknown);
 * - `charter`: the fare and the refusal exactly as the Travel list has them
 *   (`debtBlocked` reads "Pay down debt to travel").
 */
export type MapTravelView =
  | { kind: 'here' }
  | { kind: 'undiscovered' }
  | { kind: 'noQuote' }
  | { kind: 'charter'; destination: TravelDestinationView };

/** The airport panel (click a field on the map). */
export interface MapAirportPanel {
  ident: string;
  code: string;
  name: string;
  /** OurAirports municipality; null when it has none. */
  town: string | null;
  isoCountry: string;
  type: MapAirportType;
  elevationFt: number | null;
  /** Great-circle from your location; null when it is unknown. */
  distanceNm: number | null;
  discovered: boolean;
  /** You are at this field. */
  here: boolean;
  /** This field's Market Intel, gated in main exactly as the Economy tab; null without market data. */
  market: MarketAirportView | null;
  /** Which parts of Market Intel are open at your level. */
  intel: MarketIntelView;
  aircraftHere: MapParkedAircraft[];
  travel: MapTravelView;
  /** Your labs and safehouse at this field (M7 item 1); absent when the host has none to report. */
  labs?: MapLabsAtField;
  /** The field's turf war (M5 item 3b: the rival, the deadline, the lead still needed); null when it isn't contested. */
  turfWar: TurfWarView | null;
}

/** Longest airport ident the renderer may send to `map:airport` (airports.db idents are ≤ 10 characters). */
export const MAP_MAX_IDENT_LENGTH = 16;

/*
 * Optional real-chart layers on the Map tab (M4 Map phase 2): FAA VFR
 * sectionals and open flightmaps VFR charts, built by user-run scripts
 * (packages/mapdata charts:faa / charts:ofm) into local raster PMTiles files
 * and served read-only by the main process. Off by default; hidden when the
 * file is missing.
 */

/** The chart layers (the same ids as @smuggler/mapdata CHART_LAYER_IDS). */
export type ChartLayerId = 'faa-sectional' | 'ofm';

export interface ChartLayerStatus {
  id: ChartLayerId;
  /** The archive is present, readable and ours; otherwise the map has no such layer. */
  available: boolean;
  minZoom: number | null;
  maxZoom: number | null;
  /** Tile width and height, px; null when unavailable. */
  tileSize: number | null;
  /** FAA: the edition date (YYYY-MM-DD). open flightmaps: the AIRAC cycle, e.g. "2612". */
  cycle: string | null;
  /** The cycle's effective date (YYYY-MM-DD); null when unavailable. */
  effective: string | null;
}

/**
 * Where an airport code is (map:places; the Map tab's crew, fleet and lab
 * layers, deep dive §12): the first airports.db match, as the rest of the app
 * resolves codes.
 */
export interface MapPlace {
  code: string;
  latDeg: number;
  lonDeg: number;
}

/** Most codes one map:places call may ask for. */
export const MAP_MAX_PLACE_CODES = 512;

/*
 * The openAIP airspace overlay on the Map tab (M4 item 4): the bundled
 * `airspace.pmtiles` (Mapbox Vector Tiles built by packages/mapdata
 * gen:airspace from openAIP's public exports, CC BY-NC 4.0), served by the
 * main process tile by tile. Off by default; no toggle when the file is missing.
 */
export interface AirspaceTilesStatus {
  /** airspace.pmtiles is present, readable and ours; otherwise the map has no airspace layer. */
  available: boolean;
  /** Lowest and highest zoom with tiles (MapLibre overzooms above maxZoom); null when unavailable. */
  minZoom: number | null;
  maxZoom: number | null;
  /** The openAIP data's date (YYYY-MM-DD); null when unavailable. */
  dataDate: string | null;
}
