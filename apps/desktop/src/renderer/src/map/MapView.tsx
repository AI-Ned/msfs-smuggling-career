import { balance, MAP_AIRSPACE_STYLE, MAP_AIRSPACE_TEXT, MAP_CHART_TEXT, MAP_TERRAIN_TEXT, MAP_TEXT, RADAR_TEXT } from '@smuggler/content';
import type {
  AirspaceTilesStatus,
  ChartLayerId,
  ChartLayerStatus,
  MapAirportPanel,
  MapLayersState,
  MissionDetails,
  SmugglerApi,
  TelemetrySample,
  TravelFailure,
} from '@smuggler/shared';
import type { GeoJSONSource, Map as MlMap, Marker } from 'maplibre-gl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { aircraftMarkerState } from './aircraft-marker';
import { AirportPanel } from './AirportPanel';
import type { AirspaceDataApi, ChartDataApi, MapDataApi, TerrainDataApi } from './basemap-protocol';
import { fmtDistanceNm, fmtFeet } from '../format';
import { FpsMeter } from './FpsMeter';
import { LiveLayerControls } from './LiveLayerControls';
import { EMPTY_LIVE_PLAYERS, ensureLivePlayersLayer, LIVE_PLAYERS_LAYER_IDS, livePlayersGeoJson, setLivePlayersData } from './live-players-layer';
import { jobDropZoneGeoJson, jobOverlayGeoJson, jobStepsGeoJson } from './job-overlay-geo';
import { canvasContext, drawChartIcon, ICON_PIXEL_RATIO } from './map-icons';
import {
  AIRPORT_CLICK_LAYER_IDS,
  AIRPORT_DOTS_LAYER_ID,
  AIRPORT_MIN_ZOOM,
  airportDotStyle,
  AIRSPACE_LAYER_IDS,
  chartLayerId,
  JOB_DROP_ZONE_SOURCE_ID,
  JOB_POINTS_SOURCE_ID,
  JOB_ROUTE_SOURCE_ID,
  JOB_STEP_POINT_SOURCE_ID,
  JOB_STEP_RING_SOURCE_ID,
  MAP_VIEW_OPTIONS,
  NAVAID_LAYER_IDS,
  RADAR_RING_SOURCE_ID,
  RADAR_SITE_SOURCE_ID,
  setLayersVisible,
  TERRAIN_LAYER_IDS,
  TURF_WAR_POINT_SOURCE_ID,
  TURF_WAR_RING_SOURCE_ID,
} from './map-style';
import { useLivePlayers } from './use-live-players';
import { useMapLayers } from './use-map-layers';
import { turfWarGeoJson } from './turf-war-geo';
import { useTerritoryState } from '../territory/use-territory-state';
import { useOnlineSettings } from '../online/use-online-settings';
import { crewGeoJson, fleetGeoJson, labsGeoJson, territoryGeoJson } from './player-layers-geo';
import { ensurePlayerLayers, PLAYER_LAYER_GROUPS, PLAYER_LAYER_IDS, PLAYER_SOURCE_IDS, setPlayerSourceData } from './player-layers';
import { PLAYER_LAYERS_ALL_ON, PlayerLayerToggles, type PlayerLayersOn } from './PlayerLayerToggles';
import { TerritoryFactionList } from './TerritoryFactionList';
import { usePlayerLayers, type PlayerLayersApi } from './use-player-layers';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; airportCount: number; navaidCount: number; basemap: boolean; terrain: boolean; charts: ChartLayerStatus[]; airspace: AirspaceTilesStatus | null }
  | { kind: 'error'; message: string };

type MapLib = typeof import('maplibre-gl');

/**
 * What the Map tab uses of the preload bridge: the bundled map data (Map 1),
 * the player layers, panel and charter (Map 2), and the terrain tiles
 * (M4 item 4; optional: no tint or hillshade without them), and the online
 * live layer (M9 2b: other players, only while online is on).
 */
export type MapViewApi = MapDataApi &
  Pick<
    SmugglerApi,
    | 'getMapLayers'
    | 'getMapAirport'
    | 'onMapUpdated'
    | 'charterTravel'
    | 'onTravelUpdated'
    | 'onMarketUpdated'
    | 'getTerritory'
    | 'onTerritoryUpdated'
    | 'getOnlineSettings'
    | 'onOnlineUpdated'
    | 'getLivePlayers'
  > &
  Partial<TerrainDataApi> &
  // M9 3c: REPORT next to the live players listed (optional: the button is disabled without it).
  Partial<Pick<SmugglerApi, 'reportMp'>> &
  // M4 Map phase 2: the optional chart layers (no chart toggles without them).
  Partial<ChartDataApi> &
  // M4 item 4: the bundled openAIP airspace overlay (no AIRSPACE toggle without it).
  Partial<AirspaceDataApi> &
  // §12 player layers: crew, runs, labs, fleet and map:places (each optional: that layer stays empty without it).
  PlayerLayersApi;

export interface MapViewProps {
  /** Latest telemetry sample, or null when the sim is not connected. */
  sample: TelemetrySample | null;
  /** The preload bridge (window.smuggler); undefined outside Electron (Natural Earth fallback, no labels, no player layers, no terrain). */
  api?: MapViewApi | undefined;
  /**
   * The active run's public Mission Details (run:get/run:updated, the same
   * one the Mission Details screen shows), or null. Only a Special Op's
   * overfly and hold points are drawn from it (jobStepsGeoJson).
   */
  mission?: MissionDetails | null | undefined;
  /** Seeds the map layers state (render tests); main's map:layers replaces it. */
  initialLayers?: MapLayersState | null | undefined;
}

/** Initial view: the whole world. */
const INITIAL_CENTER: [number, number] = [0, 20];
const INITIAL_ZOOM = 1.5;
/** Clicks within this many pixels of a dot open its panel (the dots are small at low zoom). */
const CLICK_SLOP_PX = 6;

/** Arrow pointing up (north) at rotation 0; the Marker rotates the whole element. */
const ARROW_SVG =
  '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">' +
  '<path d="M12 2 L20 21 L12 16.5 L4 21 Z" /></svg>';

/**
 * World map with the airports (clustered when zoomed out, then green
 * discovered / grey undiscovered dots), the active job's route and radar
 * ring, the airport panel and the live aircraft arrow (M0 spike, M4 Map 1 and
 * Map 2; deep dive §12), a Special Op's overfly and hold points (from the
 * public Mission Details, matching the EFB map), the red dashed turf-war rings (M5 item 3c, from
 * territory:get / territory:updated), and the §12 player layers (crew, fleet,
 * labs and territory, each with its own toggle; player-layers.ts). MapLibre and the data load lazily on mount, so a
 * render without a DOM or WebGL (the smoke test) only produces the empty
 * container.
 */
export function MapView({ sample, api, mission = null, initialLayers = null }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const libRef = useRef<MapLib | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });
  const [follow, setFollow] = useState(false);
  const [navaidsOn, setNavaidsOn] = useState(true);
  const [terrainOn, setTerrainOn] = useState(true);
  // Chart layers are optional and off by default.
  const [chartsOn, setChartsOn] = useState<Partial<Record<ChartLayerId, boolean>>>({});
  // The openAIP airspace overlay (M4 item 4): optional and off by default.
  const [airspaceOn, setAirspaceOn] = useState(false);
  const [airspaceLowZoom, setAirspaceLowZoom] = useState(INITIAL_ZOOM < MAP_AIRSPACE_STYLE.minZoom);
  const [lowZoom, setLowZoom] = useState(INITIAL_ZOOM < AIRPORT_MIN_ZOOM);
  const layers = useMapLayers(api, initialLayers);
  const territory = useTerritoryState(api);
  const [selectedIdent, setSelectedIdent] = useState<string | null>(null);
  const [panel, setPanel] = useState<MapAirportPanel | null>(null);
  const [panelLoading, setPanelLoading] = useState(false);
  /** Bumped by the pushes that can change an open panel (discovery, location, cash, level, market day). */
  const [panelTick, setPanelTick] = useState(0);
  const [travelFailure, setTravelFailure] = useState<{ reason: TravelFailure; message: string } | null>(null);
  // Online live layer (M9 2b): only while online is on, and never for a sandbox career (offline); the LIVE toggle starts on.
  const [onlineView] = useOnlineSettings(api);
  const sandboxOffline = onlineView?.sandboxOffline === true;
  const online = onlineView?.enabled === true && !sandboxOffline;
  const [liveOn, setLiveOn] = useState(true);
  /** The style finished loading: run-time sources and layers can be added (the live layer). */
  const [styleReady, setStyleReady] = useState(false);
  // M9 3c: REPORT next to the live players listed (absent without the bridge).
  const reportMp = api?.reportMp;
  const live = useLivePlayers(api, load.kind === 'ready' && styleReady ? mapRef.current : null, online && liveOn);
  // The §12 player layers (crew, fleet, labs, territory), each with its own toggle.
  const player = usePlayerLayers(api);
  const [playerOn, setPlayerOn] = useState<PlayerLayersOn>(PLAYER_LAYERS_ALL_ON);
  // The TERRITORY faction list (§12): [D] closed at first.
  const [territoryListOpen, setTerritoryListOpen] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    let map: MlMap | null = null;
    import('./load-map')
      .then(({ loadMap }) => loadMap(api))
      .then(({ maplibregl, style, airportCount, navaidCount, basemap, terrain, charts, airspace }) => {
        if (cancelled) return;
        try {
          map = new maplibregl.Map({
            container,
            style,
            center: INITIAL_CENTER,
            zoom: INITIAL_ZOOM,
            attributionControl: { compact: true },
            // One world, no wrap (deep dive §12).
            ...MAP_VIEW_OPTIONS,
          });
        } catch (err) {
          // MapLibre v6 throws GPUInitializationError when WebGL2 is unavailable.
          const noGpu = err instanceof maplibregl.GPUInitializationError;
          setLoad({ kind: 'error', message: noGpu ? MAP_TEXT.noWebgl : MAP_TEXT.loadFailed });
          return;
        }
        map.on('error', (e) => console.error('map error', e.error));
        // Chart symbols are drawn on demand the first time a layer asks for them (no sprite sheet).
        // MapLibre v6 resolves missing images through this resolver (the event is only a notification).
        const created = map;
        created.setMissingStyleImageResolver((id) => {
          const image = drawChartIcon(id, canvasContext);
          if (image && !created.hasImage(id)) created.addImage(id, image, { pixelRatio: ICON_PIXEL_RATIO });
        });
        // dragstart fires only for user drags, not for the camera moves FOLLOW makes.
        map.on('dragstart', () => setFollow(false));
        map.once('load', () => setStyleReady(true));
        // "Zoom in to see airports" below the zoom where single airports are drawn.
        map.on('zoom', () => {
          setLowZoom(created.getZoom() < AIRPORT_MIN_ZOOM);
          setAirspaceLowZoom(created.getZoom() < MAP_AIRSPACE_STYLE.minZoom);
        });
        // A click on (or next to) an airport dot or chart symbol opens its panel.
        map.on('click', (e) => {
          const ids = AIRPORT_CLICK_LAYER_IDS.filter((id) => created.getLayer(id));
          const { x, y } = e.point;
          const hit = created.queryRenderedFeatures(
            [
              [x - CLICK_SLOP_PX, y - CLICK_SLOP_PX],
              [x + CLICK_SLOP_PX, y + CLICK_SLOP_PX],
            ],
            { layers: ids },
          );
          const ident: unknown = hit[0]?.properties['ident'];
          if (typeof ident === 'string') setSelectedIdent(ident);
        });
        map.on('mouseenter', AIRPORT_DOTS_LAYER_ID, () => (created.getCanvas().style.cursor = 'pointer'));
        map.on('mouseleave', AIRPORT_DOTS_LAYER_ID, () => (created.getCanvas().style.cursor = ''));
        mapRef.current = map;
        libRef.current = maplibregl;
        setLoad({ kind: 'ready', airportCount, navaidCount, basemap: basemap.available, terrain, charts, airspace });
      })
      .catch((err: unknown) => {
        console.error('map load failed', err);
        if (!cancelled) setLoad({ kind: 'error', message: MAP_TEXT.loadFailed });
      });
    return () => {
      cancelled = true;
      markerRef.current?.remove();
      markerRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // `api` is the preload bridge, fixed for the window's lifetime: the map is built once.
  }, []);

  // Navaids layer toggle: hide/show its layers without rebuilding the style.
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map) return;
    for (const id of NAVAID_LAYER_IDS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', navaidsOn ? 'visible' : 'none');
    }
  }, [load.kind, navaidsOn]);

  // TERRAIN toggle (M4 item 4): hide/show the tint and hillshade together.
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map) return;
    setLayersVisible(map, TERRAIN_LAYER_IDS, terrainOn);
  }, [load.kind, terrainOn]);

  // Chart layer toggles (M4 Map phase 2): each shows or hides its one raster layer.
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map) return;
    for (const c of load.charts) setLayersVisible(map, [chartLayerId(c.id)], chartsOn[c.id] === true);
  }, [load, chartsOn]);

  // AIRSPACE toggle (M4 item 4): hide/show the overlay's fill, outlines and labels together.
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map || !load.airspace) return;
    setLayersVisible(map, AIRSPACE_LAYER_IDS, airspaceOn);
  }, [load, airspaceOn]);

  // The live layer: added once online is on (on top), shown per the LIVE toggle, markers from the latest reply (none when stopped).
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !styleReady || !map) return;
    if (online) ensureLivePlayersLayer(map, map.getStyle().glyphs !== undefined);
    setLayersVisible(map, LIVE_PLAYERS_LAYER_IDS, online && liveOn);
    setLivePlayersData(map, live?.status === 'ok' ? livePlayersGeoJson(live.players) : EMPTY_LIVE_PLAYERS);
  }, [load.kind, styleReady, online, liveOn, live]);

  // The §12 player layers: added once the style has loaded (below the job overlay), each group shown per its toggle.
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !styleReady || !map) return;
    ensurePlayerLayers(map, map.getStyle().glyphs !== undefined);
    for (const g of PLAYER_LAYER_GROUPS) setLayersVisible(map, PLAYER_LAYER_IDS[g], playerOn[g]);
  }, [load.kind, styleReady, playerOn]);

  // Their data, one effect per source: from crew:updated, crewRuns:updated, labs:updated, aircraft:updated and
  // territory:updated (empty without a career). The effects above run first, so the sources exist.
  const { members, crewRuns, labs, aircraft: fleet, places } = player;
  const sideId = territory?.sideId ?? null;
  const territoryAirports = territory?.airports ?? null;
  const ready = load.kind === 'ready' && styleReady;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const crew = crewGeoJson(members, crewRuns?.inFlight ?? [], places);
    setPlayerSourceData(map, PLAYER_SOURCE_IDS.crewPoints, crew.points);
    setPlayerSourceData(map, PLAYER_SOURCE_IDS.crewRoutes, crew.routes);
  }, [ready, members, crewRuns, places]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    // Aircraft a crew member is flying are not parked.
    const crewFlown = new Set((crewRuns?.inFlight ?? []).map((r) => r.ownedAircraftId));
    setPlayerSourceData(map, PLAYER_SOURCE_IDS.fleet, fleetGeoJson(fleet?.owned ?? [], crewFlown, places));
  }, [ready, fleet, crewRuns, places]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    setPlayerSourceData(map, PLAYER_SOURCE_IDS.labs, labsGeoJson(labs?.labs ?? [], places));
  }, [ready, labs, places]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const terr = territoryGeoJson(territoryAirports, sideId);
    setPlayerSourceData(map, PLAYER_SOURCE_IDS.territoryAreas, terr.areas);
    setPlayerSourceData(map, PLAYER_SOURCE_IDS.territoryDots, terr.dots);
  }, [ready, territoryAirports, sideId]);

  // Discovered (green) and undiscovered (grey) dots: a new expression over the existing source, never a rebuilt source.
  const discoveredIdents = layers?.markers.discoveredIdents ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map || discoveredIdents === null || !map.getLayer(AIRPORT_DOTS_LAYER_ID)) return;
    const dots = airportDotStyle(discoveredIdents);
    map.setPaintProperty(AIRPORT_DOTS_LAYER_ID, 'circle-color', dots['circle-color']);
    map.setPaintProperty(AIRPORT_DOTS_LAYER_ID, 'circle-stroke-color', dots['circle-stroke-color']);
    map.setLayoutProperty(AIRPORT_DOTS_LAYER_ID, 'circle-sort-key', dots['circle-sort-key']);
  }, [load.kind, discoveredIdents]);

  // The active job overlay: route, job airports and radar ring (follows diverts, heat calls and reveals).
  const job = layers?.job ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map) return;
    const geo = jobOverlayGeoJson(job);
    const set = (id: string, data: Parameters<GeoJSONSource['setData']>[0]) => map.getSource<GeoJSONSource>(id)?.setData(data);
    set(JOB_ROUTE_SOURCE_ID, geo.route);
    set(JOB_POINTS_SOURCE_ID, geo.points);
    set(RADAR_RING_SOURCE_ID, geo.radarRing);
    set(RADAR_SITE_SOURCE_ID, geo.radarSite);
  }, [load.kind, job]);

  // A Special Op's overfly and hold points, from the public Mission Details (none behind a pending reveal; none for other jobs).
  const steps = useMemo(() => jobStepsGeoJson(job, mission), [job, mission]);
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map) return;
    map.getSource<GeoJSONSource>(JOB_STEP_RING_SOURCE_ID)?.setData(steps.rings);
    map.getSource<GeoJSONSource>(JOB_STEP_POINT_SOURCE_ID)?.setData(steps.points);
  }, [load.kind, steps]);

  // An off-field drop's ring around the destination, from the public Mission Details (none on other jobs).
  const dropZone = useMemo(() => jobDropZoneGeoJson(job, mission), [job, mission]);
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map) return;
    map.getSource<GeoJSONSource>(JOB_DROP_ZONE_SOURCE_ID)?.setData(dropZone);
  }, [load.kind, dropZone]);

  // The turf-war rings (M5 item 3c): red dashed, one per war in progress; follow territory:updated.
  const wars = territory?.wars ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (load.kind !== 'ready' || !map) return;
    const geo = turfWarGeoJson(wars);
    map.getSource<GeoJSONSource>(TURF_WAR_RING_SOURCE_ID)?.setData(geo.rings);
    map.getSource<GeoJSONSource>(TURF_WAR_POINT_SOURCE_ID)?.setData(geo.points);
  }, [load.kind, wars]);

  // Pushes that can change an open panel: refetch it.
  useEffect(() => {
    if (!api) return;
    const bump = () => setPanelTick((n) => n + 1);
    // territory:updated: a turf war started or ended (the panel's TURF WAR row, M5 item 3b).
    const offs = [api.onMapUpdated(bump), api.onTravelUpdated(bump), api.onMarketUpdated(bump), api.onTerritoryUpdated(bump)];
    return () => offs.forEach((off) => off());
  }, [api]);

  // The open panel, from main (Market Intel gated there).
  useEffect(() => {
    if (!api || selectedIdent === null) {
      setPanel(null);
      return;
    }
    let cancelled = false;
    setPanelLoading(true);
    api.getMapAirport(selectedIdent).then(
      (p) => {
        if (cancelled) return;
        setPanel(p);
        setPanelLoading(false);
      },
      (err: unknown) => {
        console.error('map:airport failed', err);
        if (!cancelled) setPanelLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, selectedIdent, panelTick]);

  const aircraft = aircraftMarkerState(sample);
  const lon = aircraft?.lngLat[0] ?? null;
  const lat = aircraft?.lngLat[1] ?? null;
  const rotation = aircraft?.rotationDeg ?? null;

  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (load.kind !== 'ready' || !map || !lib) return;
    if (lon === null || lat === null) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    let marker = markerRef.current;
    if (!marker) {
      const el = document.createElement('div');
      el.className = 'aircraft-marker';
      el.innerHTML = ARROW_SVG;
      marker = new lib.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat([lon, lat])
        .addTo(map);
      markerRef.current = marker;
    } else {
      marker.setLngLat([lon, lat]);
    }
    marker.setRotation(rotation ?? 0);
    marker.getElement().classList.toggle('no-heading', rotation === null);
    if (follow) map.jumpTo({ center: [lon, lat] });
  }, [load.kind, lon, lat, rotation, follow]);

  const radar = job?.radar ?? null;
  return (
    <div
      className="map-view"
      role="region"
      aria-label={MAP_TEXT.regionLabel}
      data-airport-count={load.kind === 'ready' ? load.airportCount : undefined}
      data-navaid-count={load.kind === 'ready' ? load.navaidCount : undefined}
      data-discovered-count={discoveredIdents?.length}
      data-job={job ? job.jobId : undefined}
      data-job-steps={steps.points.features.length > 0 ? steps.points.features.map((f) => f.properties.status).join(' ') : undefined}
      data-job-drop-zone={dropZone.features[0]?.properties.code}
    >
      <div ref={containerRef} className="map-canvas" />
      <div className="map-controls">
        <button
          type="button"
          className={follow ? 'map-toggle active' : 'map-toggle'}
          aria-pressed={follow}
          title={follow ? MAP_TEXT.followOnTitle : MAP_TEXT.followOffTitle}
          onClick={() => setFollow((f) => !f)}
        >
          {MAP_TEXT.follow}
        </button>
        <button
          type="button"
          className={navaidsOn ? 'map-toggle active' : 'map-toggle'}
          aria-pressed={navaidsOn}
          title={navaidsOn ? MAP_TEXT.navaidsOnTitle : MAP_TEXT.navaidsOffTitle}
          onClick={() => setNavaidsOn((on) => !on)}
        >
          {MAP_TEXT.navaids}
        </button>
        {load.kind === 'ready' && load.terrain && (
          // Only when the terrain tiles loaded: without them there is nothing to toggle.
          <button
            type="button"
            className={terrainOn ? 'map-toggle active' : 'map-toggle'}
            aria-pressed={terrainOn}
            title={terrainOn ? MAP_TERRAIN_TEXT.onTitle : MAP_TERRAIN_TEXT.offTitle}
            onClick={() => setTerrainOn((on) => !on)}
          >
            {MAP_TERRAIN_TEXT.toggle}
          </button>
        )}
        {load.kind === 'ready' && <ChartToggles charts={load.charts} on={chartsOn} onToggle={(id) => setChartsOn((prev) => ({ ...prev, [id]: prev[id] !== true }))} />}
        {load.kind === 'ready' && load.airspace && <AirspaceToggle status={load.airspace} on={airspaceOn} onToggle={() => setAirspaceOn((on) => !on)} />}
        <PlayerLayerToggles on={playerOn} onToggle={(g) => setPlayerOn((prev) => ({ ...prev, [g]: !prev[g] }))} />
        {playerOn.territory && (
          // Beside TERRITORY (the last player toggle); hidden with the layer.
          <TerritoryFactionList regions={territory?.regions ?? null} sideId={sideId} open={territoryListOpen} onToggleOpen={() => setTerritoryListOpen((o) => !o)} />
        )}
        <LiveLayerControls
          online={onlineView?.enabled === true}
          sandboxOffline={sandboxOffline}
          on={liveOn}
          state={live}
          onToggle={() => setLiveOn((on) => !on)}
          report={reportMp}
        />
        {radar && (
          <span
            className="chip map-radar-chip"
            // The Mission Details requirement row's own wording (one source of truth for the radar rule).
            title={RADAR_TEXT.requirement(radar.siteCode, radar.siteName, fmtDistanceNm(radar.radiusNm), RADAR_TEXT.ringType[radar.type], fmtFeet(balance.radar.minAglFt))}
          >
            {MAP_TEXT.radarChip(radar.siteCode, radar.radiusNm)}
          </span>
        )}
      </div>
      {load.kind === 'loading' && <p className="map-message">{MAP_TEXT.loading}</p>}
      {load.kind === 'error' && <p className="map-message error">{load.message}</p>}
      {load.kind === 'ready' && lowZoom && <p className="map-hint">{MAP_TEXT.zoomHint}</p>}
      {load.kind === 'ready' && !load.basemap && <p className="map-note">{MAP_TEXT.basemapMissing}</p>}
      {load.kind === 'ready' && (
        <ChartNote
          charts={load.charts.filter((c) => chartsOn[c.id] === true)}
          airspace={airspaceOn ? load.airspace : null}
          airspaceLowZoom={airspaceLowZoom}
        />
      )}
      {selectedIdent !== null && (
        <AirportPanel
          panel={panel}
          loading={panelLoading}
          onClose={() => {
            setSelectedIdent(null);
            setTravelFailure(null);
          }}
          travelFailure={travelFailure}
          onTravel={
            api
              ? (code, anyway) =>
                  api.charterTravel(code, { confirmOutsideRegions: anyway }).then(
                    (result) => {
                      // TravelResult carries no message text: main's `error` means player.db refused the write, so say that.
                      setTravelFailure(result.ok ? null : { reason: result.reason, message: result.reason === 'error' ? MAP_TEXT.panel.travelErrorDetail : '' });
                      setPanelTick((n) => n + 1);
                    },
                    (err: unknown) => setTravelFailure({ reason: 'error', message: String(err) }),
                  )
              : undefined
          }
        />
      )}
      {import.meta.env.DEV && load.kind === 'ready' && <FpsMeter />}
    </div>
  );
}

/** A chart layer's toggle label and titles (its cycle in each). */
function chartText(c: ChartLayerStatus): { toggle: string; onTitle: string; offTitle: string; note: string } {
  const cycle = c.cycle ?? '';
  const t = c.id === 'faa-sectional' ? MAP_CHART_TEXT.faa : MAP_CHART_TEXT.ofm;
  return { toggle: t.toggle, onTitle: t.onTitle(cycle), offTitle: t.offTitle(cycle), note: t.note(cycle) };
}

/** One toggle per available chart layer (none without chart files), off unless switched on. */
export function ChartToggles({
  charts,
  on,
  onToggle,
}: {
  charts: readonly ChartLayerStatus[];
  on: Partial<Record<ChartLayerId, boolean>>;
  onToggle: (id: ChartLayerId) => void;
}) {
  return (
    <>
      {charts
        .filter((c) => c.available)
        .map((c) => {
          const active = on[c.id] === true;
          const text = chartText(c);
          return (
            <button
              key={c.id}
              type="button"
              className={active ? 'map-toggle active' : 'map-toggle'}
              aria-pressed={active}
              title={active ? text.onTitle : text.offTitle}
              onClick={() => onToggle(c.id)}
            >
              {text.toggle}
            </button>
          );
        })}
    </>
  );
}

/**
 * While a real chart or the airspace overlay is on: which chart and cycle (or
 * the airspace data's date, with a zoom-in hint below the zoom it is drawn
 * from), NOT FOR NAVIGATION, and (open flightmaps) where to report errors.
 */
export function ChartNote({
  charts,
  airspace = null,
  airspaceLowZoom = false,
}: {
  charts: readonly ChartLayerStatus[];
  /** The airspace overlay's status while it is switched on; null when off or missing. */
  airspace?: AirspaceTilesStatus | null;
  airspaceLowZoom?: boolean;
}) {
  const notes = charts.map((c) => chartText(c).note);
  if (airspace?.available) notes.push(MAP_AIRSPACE_TEXT.note(airspace.dataDate ?? '') + (airspaceLowZoom ? ` (${MAP_AIRSPACE_TEXT.zoomHint})` : ''));
  if (notes.length === 0) return null;
  return (
    <p className="map-chart-note" role="note">
      <strong>{MAP_CHART_TEXT.notForNavigation}</strong> · {notes.join(' · ')}
      {charts.some((c) => c.id === 'ofm') && <span className="map-chart-report"> {MAP_CHART_TEXT.ofm.reportErrors}</span>}
    </p>
  );
}

/** The AIRSPACE toggle (only when the bundled overlay is available), off unless switched on. */
export function AirspaceToggle({ status, on, onToggle }: { status: AirspaceTilesStatus; on: boolean; onToggle: () => void }) {
  if (!status.available) return null;
  const date = status.dataDate ?? '';
  return (
    <button
      type="button"
      className={on ? 'map-toggle active' : 'map-toggle'}
      aria-pressed={on}
      title={on ? MAP_AIRSPACE_TEXT.onTitle(date) : MAP_AIRSPACE_TEXT.offTitle(date)}
      onClick={onToggle}
    >
      {MAP_AIRSPACE_TEXT.toggle}
    </button>
  );
}
