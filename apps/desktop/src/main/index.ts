import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { APP_TITLE, factionById, IMAGE_RULES, IMAGE_TEXT, missionTemplateById } from '@smuggler/content';
import { anySandboxOn, boughtUnitsByTier, careerStartGrantCents, catalogEntry, marketDateUtc, NO_SANDBOX, parseCardState, parseCargoState, withCrewSellBonus, type RewardCardState } from '@smuggler/engine';
import type { CargoState } from '@smuggler/shared';
import {
  EFB_PORT_ENV,
  IPC_CHANNELS,
  type AppInfo,
  type CareerIdentity,
  type DbRestoreResult,
  type DbStartNewResult,
  type ImageKind,
  type SimStatus,
  type TutorialRoute,
} from '@smuggler/shared';
import { FacilitiesClient, FailureController, memoryPendingFailureStore } from '@smuggler/sim';
import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron';
import { registerAircraftIpc } from './aircraft/aircraft-ipc';
import { AircraftService } from './aircraft/aircraft-service';
import { registerShowroomIpc } from './aircraft/showroom-ipc';
import { boardOriginCodeOf, handOverStarterAircraft } from './aircraft/starter';
import { registerBoardIpc } from './board/board-ipc';
import { BoardService } from './board/board-service';
import { toBoardAirport } from './board/candidates';
import { DestinationValidator } from './board/destination-validator';
import { broadcast } from './broadcast';
import { registerCardsIpc } from './cards/cards-ipc';
import { loadBoardBoost, loadCardState, type SavedBoardBoost } from './db/cards-store';
import { dbAircraftStore, memoryAircraftStore } from './db/aircraft-store';
import { airportsDbPath, openAirportsDb, type AirportsDb } from './db/airports-db';
import { restoreNewestBackup, setDamagedAsideForNewCareer } from './db/backup';
import { boardCareerOf, changeCareerMode, createCareer, loadCareerIdentity } from './db/career-identity';
import { LOGBOOK_LIST_LIMIT, registerCareerIpc } from './db/career-ipc';
import { commitRun, listLogbook, listLogbookVisits, loadBoardOrigin, loadCareer, saveBoardOrigin } from './db/career-store';
import { openPlayerDb, type PlayerDb } from './db/player-db';
import { loadTutorial } from './db/tutorial-store';
import { dbModifierExplainerStore, memoryModifierExplainerStore } from './db/modifier-explainer-store';
import { dbPendingFailureStore, dbSettingsStore, memorySettingsStore } from './db/failure-store';
import { dbFleetOrdersStore, memoryFleetOrdersStore } from './db/fleet-orders-store';
import { dbSpecialOpStore, memorySpecialOpStore } from './db/special-op-store';
import { efbCareerOf, efbMissionOf } from './efb/efb-cards';
import { dbCrewStore, memoryCrewStore } from './db/crew-store';
import { registerCrewIpc } from './crew/crew-ipc';
import { CrewRunService } from './crew/crew-run-service';
import { registerCrewRunIpc } from './crew/crew-run-ipc';
import { registerCrewTradeIpc } from './crew/crew-trade-ipc';
import { dbKeyValueSettings, memoryKeyValueSettings, type KeyValueSettings } from './preferences/preferences';
import { registerSandboxIpc } from './sandbox/sandbox-ipc';
import { SandboxService, sandboxStore } from './sandbox/sandbox-service';
import { CrewTradeService } from './crew/crew-trade-service';
import { dbCrewRunStore, memoryCrewRunStore } from './db/crew-run-store';
import { CrewService } from './crew/crew-service';
import { EfbHost } from './efb/efb-host';
import { registerEfbPortIpc } from './efb/efb-port-ipc';
import { createEfbServer } from './efb/efb-server';
import { registerLoanIpc } from './loan/loan-ipc';
import { airspaceFile, AirspaceTiles, ChartTiles, chartsDir, MapData, mapDataDir, TerrainTiles } from './map/map-data';
import { registerMapAirspaceIpc, registerMapChartsIpc, registerMapIpc, registerMapLayersIpc } from './map/map-ipc';
import { MapLayersService } from './map/map-layers';
import { dbPagerStore, memoryPagerStore } from './db/pager-store';
import { dbJourneySource, dbJourneyStore, emptyJourneySource, memoryJourneyStore } from './db/journey-store';
import { registerJourneyIpc } from './journey/journey-ipc';
import { registerOpsIpc } from './ops/ops-ipc';
import { OpsService } from './ops/ops-service';
import { JourneyService } from './journey/journey-service';
import { fanOutCareerEvents } from './pager/career-events';
import { registerPagerIpc } from './pager/pager-ipc';
import { PagerService } from './pager/pager-service';
import { FailureService } from './failures/failure-service';
import { registerFailuresIpc } from './failures/failures-ipc';
import { installQuitOnSignals } from './failures/quit-signals';
import { registerDivertIpc, registerModifierExplainerIpc, registerRunIpc, sendRunUpdated } from './run/run-ipc';
import { RunService } from './run/run-service';
import { createTrackerHook, mpOwnsLandings, withMpTracker } from './run/tracker-hook';
import { resolveTutorialRoute } from './run/tutorial-route';
import { startSimService } from './sim/sim-service';
import { registerTravelIpc } from './travel/travel-ipc';
import { TravelService } from './travel/travel-service';
import { recordingEnabled } from './sim/telemetry-recorder';
import { landingFieldsLookup } from './run/landing-fields';
import { groundSamplerOf, openTerrainSource, terrainPath, type TerrainSource } from './terrain/terrain-source';
import type { AppLogger } from './logging/app-logger';
import { attachWindowLogging, installAppLogging } from './logging/electron-logging';
import { startSupportServices, type SupportServices } from './support-services';
import { dbInfluenceStore, memoryInfluenceStore } from './db/influence-store';
import { registerTerritoryIpc } from './territory/territory-ipc';
import { TerritoryService } from './territory/territory-service';
import { dbRivalStore, memoryRivalStore } from './db/rival-store';
import { rivalCandidatesFrom } from './rivals/rival-candidates';
import { registerRivalIpc } from './rivals/rival-ipc';
import { RivalService } from './rivals/rival-service';
import { dbDiscoveryStore, memoryDiscoveryStore } from './db/discovery-store';
import { LandingDiscovery } from './market/landing-discovery';
import { registerMarketIpc } from './market/market-ipc';
import { MarketService } from './market/market-service';
import { dbOnlineSettingsStore, memoryOnlineSettingsStore } from './db/online-settings-store';
import { registerOnlineIpc } from './online/online-ipc';
import { OnlineService } from './online/online-service';
import { registerMpIpc } from './mp/mp-ipc';
import { mpAirports } from './mp/mp-airports';
import { MpService } from './mp/mp-service';
import { onlineTotals } from './online/online-summary';
import { shareableFlight } from './online/route-share';
import { loadCargoState } from './db/cargo-store';
import { registerCargoIpc } from './market/cargo-ipc';
import { CargoService } from './market/cargo-service';
import { dbFinancesSource, emptyFinancesSource } from './db/finances-store';
import { registerFinancesIpc } from './finances/finances-ipc';
import { loadLabsState } from './db/lab-store';
import { registerLabIpc } from './labs/lab-ipc';
import { LabService, memoryLabStore } from './labs/lab-service';
import { guardIpc } from './ipc-guard';
import { appWindowsOf, isInternalWebContents } from './window-registry';
import { electronImageCodec } from './images/electron-image-codec';
import { ImageService } from './images/image-service';
import { ImageStore, imagesRoot } from './images/image-store';
import { registerImagesIpc } from './images/images-ipc';
import { pinUserDataPath } from './user-data';

// Saves stay where every earlier install put them (%APPDATA%\Smuggler (working title)),
// whatever the product name is. First, before the single-instance lock, the log
// file or anything else reads userData (user-data.ts).
pinUserDataPath(app);

/** Online requests give up after this long (the next sample or job tries again). */
const ONLINE_TIMEOUT_MS = 10_000;

let playerDb: PlayerDb | null = null;
let airportsDb: AirportsDb | null = null;
/** Terrain along routes (M3 item 3c): the bundled ETOPO tiles plus the airports.db fallback. */
let terrain: TerrainSource | null = null;
/** The Map tab's terrain tiles (M4 item 4): the same file, served tile by tile. */
let mapTerrainTiles: TerrainTiles | null = null;
/** The Map tab's optional chart layers (M4 Map phase 2): user-built local archives. */
let mapChartTiles: ChartTiles | null = null;
/** The Map tab's openAIP airspace overlay (M4 item 4): the bundled airspace.pmtiles. */
let mapAirspaceTiles: AirspaceTiles | null = null;
let stopSim: (() => void) | null = null;
/** The EFB server on the chosen port (Settings → EFB); restarted on a port change. */
let efbServer: EfbHost | null = null;
/** The bundled basemap reader (M4); its open file handle is closed on quit. */
let mapData: MapData | null = null;
let mainWindow: BrowserWindow | null = null;

/**
 * Every IPC handler is registered through this guard (ipc-guard.ts): it answers
 * the app's own window only, never another renderer such as the image-decode
 * window. Register new handlers with `ipc`, never with ipcMain directly.
 */
const ipc = guardIpc(
  ipcMain,
  (sender) => mainWindow !== null && !mainWindow.isDestroyed() && sender === mainWindow.webContents && !isInternalWebContents(sender),
  (message) => console.warn(message),
);
/** The career identity; null until onboarding creates it (or while player.db is unavailable). */
let identity: CareerIdentity | null = null;
/** In-sim failures (M2); cleared before quit. */
let failures: FailureService | null = null;
/** The before-quit clear already ran (the second quit goes through). */
let quitClearDone = false;
/** The log file (M8); installed by the single-instance winner before anything else runs. */
let logger: AppLogger | null = null;
/** Preferences, What's New, the updater and the logs IPC (M8). */
let support: SupportServices | null = null;
/** The rival AI's 1-minute tick (M5); stopped when the app quits. */
let rivalTicker: RivalService | null = null;
// The lab ticker (M7 item 1): stopped on quit like the rivals'.
let labTicker: LabService | null = null;
/** The crew dispatch runs' 1-minute tick (M6 item 3); stopped on quit. */
let crewRunTicker: CrewRunService | null = null;

/**
 * Starts the loopback server for the in-sim EFB tablet app on the port from
 * Settings → EFB (SMUGGLER_EFB_PORT wins when set). A failure (e.g. port in
 * use) is logged and shown in Settings, not fatal.
 */
function startEfbServer(store: KeyValueSettings): EfbHost {
  const host = new EfbHost({
    store,
    envPort: process.env[EFB_PORT_ENV],
    createServer: (port, onClientCount) =>
      createEfbServer({
        port,
        appVersion: app.getVersion(),
        onClientCount: (count) => {
          console.info(`[efb] ${count} client(s) connected`);
          onClientCount(count);
        },
        log: (message) => console.warn(message),
      }),
    onUpdate: (view) => broadcast(IPC_CHANNELS.efbPortUpdated, view),
    now: () => Date.now(),
    log: (message) => console.info(message),
  });
  void host.start();
  return host;
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: APP_TITLE,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;
  // M8: the renderer's console errors into the log file; the Display Scale on every (re)load.
  if (logger) attachWindowLogging(logger, win);
  win.webContents.on('did-finish-load', () => support?.applyDisplayScale(win));
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.once('ready-to-show', () => win.show());
  // The shell never opens other windows or navigates away from the app.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

/**
 * The user chose "restore" in the recovery dialog (never called otherwise):
 * swap in the newest healthy backup, keep the damaged file in backups/, and
 * relaunch so every service starts from the restored career.
 */
function restoreBackupAndRelaunch(): DbRestoreResult {
  const status = playerDb?.status;
  if (!status || status.ok || !status.recovery) return { ok: false, error: 'player.db does not need a restore' };
  const result = restoreNewestBackup(status.path, Date.now());
  if (!result.ok) {
    console.error('[db] restore failed:', result.error);
    return result;
  }
  console.info(`[db] restored player.db from ${result.restoredFrom}; damaged file kept as ${result.damagedCopy ?? '(none)'}`);
  relaunchSoon();
  return { ok: true, restoredFrom: result.restoredFrom, damagedCopy: result.damagedCopy };
}

/** Replies first, then relaunches (https://www.electronjs.org/docs/latest/api/app#apprelaunchoptions). */
function relaunchSoon(): void {
  setTimeout(() => {
    app.relaunch();
    app.quit();
  }, 250);
}

/**
 * The user chose START NEW CAREER in the recovery dialog (offered only when no
 * healthy backup exists): move the damaged player.db and its -wal/-shm into
 * backups/ (never deleted) and relaunch, which creates a fresh save and shows
 * onboarding.
 */
function startNewCareerAndRelaunch(): DbStartNewResult {
  const status = playerDb?.status;
  if (!status || status.ok || !status.recovery) return { ok: false, error: 'player.db does not need recovery' };
  if (status.recovery.backup) return { ok: false, error: 'a healthy backup exists; restore it instead' };
  const result = setDamagedAsideForNewCareer(status.path, Date.now());
  if (!result.ok) {
    console.error('[db] could not set the damaged player.db aside:', result.error);
    return result;
  }
  console.info(`[db] damaged player.db kept as ${result.damagedCopy ?? '(none)'}; starting a new career`);
  relaunchSoon();
  return result;
}

/**
 * main's file dialog for SET PHOTO / SET IMAGE (M8 polish); the chosen path stays in main.
 * https://www.electronjs.org/docs/latest/api/dialog#dialogshowopendialogwindow-options
 */
async function pickImageFile(kind: ImageKind): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: kind === 'pilot' ? IMAGE_TEXT.dialog.pilotTitle : IMAGE_TEXT.dialog.aircraftTitle,
    properties: ['openFile'],
    filters: [{ name: IMAGE_TEXT.dialog.filterName, extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  };
  const win = mainWindow;
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

/** Bring the existing window forward (a second instance was started). */
function focusMainWindow(): void {
  const win = mainWindow;
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// One instance at a time: two would share player.db and the EFB port. A second
// launch quits and focuses the first window.
// https://www.electronjs.org/docs/latest/api/app#apprequestsingleinstancelockadditionaldata
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  logger = installAppLogging();
  app.on('second-instance', () => focusMainWindow());
  void app.whenReady().then(startApp);
}

function startApp(): void {
  playerDb = openPlayerDb(join(app.getPath('userData'), 'player.db'), { log: (message) => console.info(message) });
  if (!playerDb.status.ok) console.error('player.db failed to open:', playerDb.status.error);
  // Without a healthy player.db the career runs in memory only (nothing is written to a damaged file).
  const db = playerDb.db;
  const restored = db ? loadCareer(db) : null;
  identity = db ? loadCareerIdentity(db) : null;
  // M8: Settings, What's New, the updater and the logs IPC; the pilot's names are masked in the log from here on.
  // The EFB server (created below) follows Settings → MSFS: the tablet map mode (deep dive §13).
  const supportServices = startSupportServices(ipc, db, logger ?? installAppLogging(), (prefs) => efbServer?.updateMapMode(prefs.efbMapMode));
  support = supportServices;
  supportServices.noteIdentity(identity);
  // Only the faction: the pilot name and callsign never go to the log (M8 logging rule; they are masked there too).
  console.info(identity ? `[career] identity loaded (${identity.factionId})` : '[career] no career yet: onboarding');
  if (restored) {
    console.info(`[career] loaded: L${restored.state.career.level}, ${restored.state.career.totalXp} XP, active run: ${restored.run}`);
    for (const issue of restored.issues) console.warn(`[career] ${issue}`);
  }
  // Reward cards (M2): the open offers (queued) and the held cards; a malformed row is left out (and left as stored).
  let cardsLoaded: RewardCardState | null = null;
  let boardBoostLoaded: SavedBoardBoost | null = null;
  if (db) {
    try {
      const parsed = parseCardState(loadCardState(db));
      cardsLoaded = parsed.state;
      boardBoostLoaded = loadBoardBoost(db);
      console.info(`[cards] ${parsed.state.held.length} held, ${parsed.state.offers.length} offer(s) to pick`);
      for (const issue of parsed.issues) console.warn(`[cards] ${issue}`);
    } catch (err) {
      console.error('[cards] could not load the reward cards:', err);
    }
  }
  // Trade cargo (M4 item 3): the career's holds, stashes and today's purchases; a malformed row is left out (and left as stored).
  let cargoLoaded: CargoState | null = null;
  if (db && identity) {
    try {
      const parsed = parseCargoState(loadCargoState(db, identity.careerId, marketDateUtc(Date.now())));
      cargoLoaded = parsed.cargo;
      console.info(`[cargo] ${parsed.cargo.holds.length} loaded hold(s), ${parsed.cargo.stashes.length} stash(es)`);
      for (const issue of parsed.issues) console.warn(`[cargo] ${issue}`);
    } catch (err) {
      console.error('[cargo] could not load the trade cargo:', err);
    }
  }
  // The tutorial row (written on the first launch on schema v4) reconciled with the restored run.
  let tutorialLoaded: ReturnType<typeof loadTutorial> | null = null;
  if (db && restored) {
    try {
      tutorialLoaded = loadTutorial(db, restored.state, Date.now());
      console.info(`[tutorial] ${tutorialLoaded.tutorial.status} (${tutorialLoaded.tutorial.attempts} attempt(s))`);
      for (const issue of tutorialLoaded.issues) console.warn(`[tutorial] ${issue}`);
    } catch (err) {
      console.error('[tutorial] could not load the tutorial state:', err);
    }
  }
  airportsDb = openAirportsDb(
    airportsDbPath({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
  );
  if (!airportsDb.status.ok) console.error('airports.db failed to open:', airportsDb.status.error);
  // The bundled ETOPO terrain tiles: one path for the board's terrain lookup and the Map tab's tint and hillshade (M4 item 4).
  const terrainFile = terrainPath({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });
  mapTerrainTiles = new TerrainTiles(terrainFile);
  // Map tab (M4): the bundled offline basemap and glyphs, read-only over IPC.
  const mapDir = mapDataDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });
  mapData = new MapData(mapDir);
  registerMapIpc(ipc, mapData, mapTerrainTiles);
  // The openAIP airspace overlay (M4 item 4): bundled next to the basemap, read-only over IPC.
  mapAirspaceTiles = new AirspaceTiles(airspaceFile(mapDir));
  registerMapAirspaceIpc(ipc, mapAirspaceTiles);
  // Optional chart layers (M4 Map phase 2): local files the user built with the charts scripts; never bundled.
  mapChartTiles = new ChartTiles(chartsDir({ isPackaged: app.isPackaged, userDataPath: app.getPath('userData'), appPath: app.getAppPath() }));
  registerMapChartsIpc(ipc, mapChartTiles);
  terrain = openTerrainSource(terrainFile, airportsDb.queries);
  if (terrain.demError) console.warn(`[terrain] elevation tiles not used (${terrain.demError}); falling back to airport elevations`);

  // Starter aircraft owed by a completed (or skipped) tutorial: handed over at launch (idempotent).
  const starterWhere = () => ({
    homeCode: identity ? (factionById(identity.factionId)?.homeCode ?? null) : null,
    boardOriginCode: db ? boardOriginCodeOf(loadBoardOrigin(db), airportsDb?.queries ?? null) : null,
  });
  if (db) handOverStarterAircraft(db, starterWhere(), Date.now(), (m) => console.info(m));

  ipc.handle(IPC_CHANNELS.appGetInfo, (): AppInfo => {
    if (!playerDb || !airportsDb) throw new Error('databases not initialised');
    return {
      version: app.getVersion(),
      userDataPath: app.getPath('userData'),
      db: playerDb.status,
      airportData: airportsDb.status,
    };
  });

  efbServer = startEfbServer(db ? dbKeyValueSettings(db) : memoryKeyValueSettings());
  efbServer.updateMapMode(supportServices.prefs.get().efbMapMode);
  registerEfbPortIpc(ipc, efbServer);

  // Travel, Relocate and the home-turf rescue (M2 task 2d); created below, refreshed by the other services' pushes.
  let travel: TravelService | null = null;
  // The Market view (M4); created below, refreshed when the level, location or discovered fields change.
  let market: MarketService | null = null;
  // The Cargo tab (M4 item 3); created below, refreshed with the run, the fleet, the location and the market.
  let cargoTab: CargoService | null = null;
  // The Map tab's markers, airport panel and job overlay (M4 Map 2); created below, refreshed with travel and the run.
  let mapLayers: MapLayersService | null = null;

  // Settings → Sandbox (M8 item 2); created after the run (which pays its grant), read lazily before that: all off.
  let sandbox: SandboxService | null = null;
  const sandboxFlags = () => sandbox?.flags() ?? NO_SANDBOX;

  // Read-only facility reads share the sim connection; the board uses them to check destinations.
  const facilities = new FacilitiesClient();
  // The board is generated for the career level, which the run service owns.
  // `run` is created just below; the board only asks for the level once a
  // board is requested, after both exist.
  const board: BoardService = new BoardService({
    queries: airportsDb.queries,
    validator: new DestinationValidator(facilities),
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.boardUpdated, state);
      // The current location (where a purchase is parked) may have moved.
      aircraft.refresh();
      travel?.refresh();
    },
    getLevel: () => run.getLevel(),
    career: identity ? boardCareerOf(identity) : null,
    initialOrigin: db ? loadBoardOrigin(db) : null,
    onOriginChange: (origin) => {
      if (!db) return;
      try {
        saveBoardOrigin(db, origin, Date.now());
      } catch (err) {
        console.error('[board] could not save the board origin:', err);
      }
    },
    // Fleet Orders (M2 2e-2) live in the settings table.
    fleetOrders: db ? dbFleetOrdersStore(db) : memoryFleetOrdersStore(),
    // Busy Phone / Long Reach fired for a build (M2 5b); RunService owns the cards.
    getCardBoost: (refreshCounter) => run.boardCardBoost(refreshCounter),
    log: (message) => console.info(message),
    // HIGH TERRAIN / OVER CEILING (M3 item 3c).
    terrain: terrain.lookup,
    // Off-field drops (2026-12-02): the ETOPO tiles' ground near a destination (none without the tiles).
    ground: groundSamplerOf(terrain.dem),
    // Contested jobs (M5 item 3c): the wars in progress (the RivalService, created below; none until it exists).
    getTurfWars: () => rivalTicker?.activeWars() ?? [],
    // Hits (M5 item 4): each rival's next target and the fields it holds (the RivalService; none until it exists).
    getHitTargets: () => rivalTicker?.hitTargets() ?? [],
    // Settings → Sandbox (M8 item 2): the region and board gates, unlit fields for night jobs.
    getSandbox: sandboxFlags,
  });
  registerBoardIpc(ipc, board);

  // The tutorial route for the current career, resolved once per faction.
  let routeCache: { factionId: string; route: TutorialRoute | null } | null = null;
  const tutorialRoute = (): TutorialRoute | null => {
    if (!identity) return null;
    if (routeCache?.factionId !== identity.factionId) {
      const route = resolveTutorialRoute(identity.factionId, airportsDb?.queries ?? null);
      if (!route) console.error(`[tutorial] the route of ${identity.factionId} is not in airports.db`);
      routeCache = { factionId: identity.factionId, route };
    }
    return routeCache.route;
  };

  // The crew (M6); created after the run, which pays its hires. The run asks it for bonuses, wages and the
  // rental discount; the Showroom asks it for the discount too.
  let crew: CrewService | null = null;
  // Labs and safehouses (M7 item 1); created after the run, the crew and travel, read lazily before that.
  let labs: LabService | null = null;
  // Crew dispatch runs (M6 item 3); created after the Cargo tab, read lazily: which aircraft and members are away.
  let crewRuns: CrewRunService | null = null;
  // Remote crew trading (M6 item 4); created after the crew runs, refreshed when the cargo, the roster or the runs change.
  let crewTrade: CrewTradeService | null = null;
  // Recognition of the sim's aircraft (read-only telemetry), the player's assignments and the owned aircraft.
  const aircraft: AircraftService = new AircraftService({
    store: db ? dbAircraftStore(db) : memoryAircraftStore(),
    getLevel: () => run.getLevel(),
    isRunActive: () => run.isRunActive(),
    getActiveOwnedId: () => run.activeOwnedAircraftId(),
    getActiveCatalogId: () => run.getActive()?.aircraft?.catalogId ?? null,
    getMoney: () => run.getCareer(),
    getLocationCode: () => board.locationCode(),
    // No sale with trade goods aboard (M4 item 3); `run` is declared below and only read after it exists.
    getCargoAboardIds: () => run.cargoAboardIds(),
    // No repair or sale while a crew member flies it (M6 item 3).
    getCrewFlownIds: () => crewRuns?.flownIds() ?? [],
    getRentDiscount: () => crew?.rentDiscount() ?? 0,
    // Unlock All Aircraft (M8 sandbox).
    getSandbox: sandboxFlags,
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.aircraftUpdated, state);
      // The fleet or the recognised aircraft changed: the Cargo tab's holds and banner may have too.
      cargoTab?.refresh();
      // The fleet or its catalogue changed: the active run's Mission Details may have too.
      run.refreshMission();
      // The fleet or the recognised aircraft changed: ferry options and the rescue aircraft may have too.
      travel?.refresh();
      // A plane ferried to (or bought at) a member's field: who can trade where (M6 item 4).
      crewTrade?.refresh();
    },
    onShowroomUpdate: (state) => broadcast(IPC_CHANNELS.showroomUpdated, state),
    log: (message) => console.info(message),
    // M8 images: a deleted custom aircraft's image goes with it (`images` is created just below).
    onCustomDeleted: (id) => images.aircraftDeleted(id),
  });

  // Pilot photo and aircraft images (M8 polish): local files under userData/images, never sent online.
  const images = new ImageService({
    store: new ImageStore(imagesRoot(app.getPath('userData'))),
    codec: electronImageCodec({ jpegQuality: IMAGE_RULES.jpegQuality, timeoutMs: IMAGE_RULES.decodeTimeoutMs, log: (message) => console.warn(message) }),
    pickFile: (kind) => pickImageFile(kind),
    getCareerId: () => identity?.careerId ?? null,
    isAircraftId: (id) => catalogEntry(id, aircraft.catalogue()) !== undefined,
    onUpdate: (state) => broadcast(IPC_CHANNELS.imagesUpdated, state),
    log: (message) => console.info(message),
  });
  // Only with a healthy player.db: a damaged one may still be restored, with its career's photo.
  if (db) images.pruneOrphans();
  registerImagesIpc(ipc, images);

  // The handler pager (M2): one message per career event, in the faction's voice; the RunService reports the events.
  const pager = new PagerService({
    store: db ? dbPagerStore(db) : memoryPagerStore(),
    getIdentity: () => identity,
    getLevel: () => run.getLevel(),
    onUpdate: (state) => broadcast(IPC_CHANNELS.pagerUpdated, state),
    log: (message) => console.info(message),
  });

  // The Career tab's Journey and achievements (M2): the same career events as the pager, plus the aircraft hooks below.
  // getLevel (here and in the pager) reads `run`, declared below. Safe: neither constructor calls it, and the
  // RunService constructor emits no career events, so it is first called once `run` exists (journey.sync() below,
  // or a career event); never inside the temporal dead zone.
  const journey = new JourneyService({
    store: db ? dbJourneyStore(db) : memoryJourneyStore(),
    source: db ? dbJourneySource(db) : emptyJourneySource(),
    getIdentity: () => identity,
    getLevel: () => run.getLevel(),
    aircraftName: (catalogId) => catalogEntry(catalogId, aircraft.catalogue())?.name ?? null,
    onUpdate: (state) => broadcast(IPC_CHANNELS.journeyUpdated, state),
    log: (message) => console.info(message),
  });

  // Territory (M5): influence, holds, the break-away and the territory bonus. getLevel reads `run`, declared below;
  // safe for the same reason as the pager's: nothing calls it before `run` exists.
  const territoryQueries = airportsDb.queries;
  const territory = new TerritoryService({
    store: db ? dbInfluenceStore(db) : memoryInfluenceStore(),
    getIdentity: () => identity,
    getLevel: () => run.getLevel(),
    place: (code) => {
      const a = territoryQueries?.getByCode(code)[0];
      return a ? { name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg } : null;
    },
    // The Map's faction list (§12): regions are the airports.db continents ([D], as the crew's continent roles).
    regionOf: (code) => territoryQueries?.getByCode(code)[0]?.continent ?? null,
    // Lab pinning (M7 item 1): an airport with your lab never loses control (`labs` is created below).
    getLabCodes: () => labs?.labCodes() ?? [],
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.territoryUpdated, state);
      // Control and the lab bonus decide what the Lab tab may build and yield (M7).
      labs?.refresh();
    },
    // Landing grace (M5): the field a full-stop landing came to rest at, as discovery by landing finds it.
    nearestCode: (latDeg, lonDeg, radiusNm) => territoryQueries?.nearby(latDeg, lonDeg, radiusNm)[0]?.item.code ?? null,
    // A completed run's influence was saved: the rivals' attitude moves (`rivals` is declared just below).
    onRunApplied: (done, before) => rivals.noteRun(done, before),
    // Turf wars (M5 3b): runs into or out of a war airport build the push, plus the crew's Guards stationed there.
    // `rivals` and `crew` are read only when a run completes or the view is built, after both exist.
    getWars: () => rivals.activeWars(),
    getCrew: () => crew?.getRoster() ?? [],
    log: (message) => console.info(message),
  });
  // Trade perks (M4 item 3): your Strong / Fortified hold's buy discount and sell bonus at a field (M5), plus the
  // crew haggler's sell bonus (M6; `crew` is created below and read lazily). Buying, the landing sale and the
  // Cargo tab's prices all read this one seam.
  const tradePerksAt = (code: string) => withCrewSellBonus(territory.holdPerksAt(code), crew?.sellPriceBonus() ?? 0);

  // The rival AI (M5 item 3a): a 1-minute tick with catch-up on launch; rival influence goes into the territory.
  const rivals = new RivalService({
    store: db ? dbRivalStore(db) : memoryRivalStore(),
    territory,
    getIdentity: () => identity,
    getLevel: () => run.getLevel(),
    candidatesFor: (homes) => rivalCandidatesFrom(territoryQueries, homes),
    onUpdate: (state) => broadcast(IPC_CHANNELS.rivalsUpdated, state),
    // Turf wars (M5 3b): the crew (muscle repels attacks; members at a lost airport lose loyalty), the airport
    // positions (200 nm spacing, nearest targets), the reward paid with the tick's save (RunService, declared
    // below; only called from a tick, after it exists), the pager and the crew view.
    getCrew: () => crew?.getRoster() ?? [],
    positionOf: (code) => {
      const a = territoryQueries?.getByCode(code)[0];
      return a ? { latDeg: a.latDeg, lonDeg: a.lonDeg } : null;
    },
    rewards: { payTurfWarWins: (rewards, save) => run.payTurfWarWins(rewards, save) },
    onWarEvents: (events) => {
      for (const event of events) pager.turfWar(event);
      // A war started or ended: the board's contested jobs follow (M5 item 3c). A repelled attack changes nothing.
      if (events.some((e) => e.kind !== 'repelled')) board.warsChanged();
    },
    onCrewLoyalty: (changes) => crew?.noteLoyalty(changes),
    log: (message) => console.info(message),
  });
  rivalTicker = rivals;

  // Patron special operations (M3); created after the run, which its sync follows.
  let ops: OpsService | null = null;
  // Optional online services (M9; off by default); created after the run, told about each logged job.
  let online: OnlineService | null = null;
  // Multiplayer crews (M9 3b; opt-in on top of online): created after online; a load blocks career runs.
  let mp: MpService | null = null;
  const memoryOps = memorySpecialOpStore();

  // The active run (and the tutorial flight); completing it regenerates the board from the destination.
  const run: RunService = new RunService({
    board,
    fleet: aircraft,
    // Off-field drops (2026-12-02): the airports near the stop, from airports.db.
    landingFields: airportsDb.queries ? landingFieldsLookup(airportsDb.queries) : null,
    onUpdate: (state) => {
      // The renderer's projection (PublicRunState): a scripted operation's unrevealed destination stays in main.
      sendRunUpdated(broadcast, state);
      // The active job's Mission Details to the EFB tablet (pushed only when they changed; null when the run ended).
      // With the modifier's live status (M3), the radar pill (M3 task 4c) and the route block (M8 cards and map);
      // each absent without one.
      efbServer?.updateMission(efbMissionOf(state));
      // The tablet's career card (M8): pushed only when it changed.
      efbServer?.updateCareer(efbCareerOf(identity, state, run.getLoanState()));
      // A run started or ended, or the level rose: remapping and the assignable list may have changed.
      aircraft.refresh();
      // A run that ended or crashed clears any in-sim failure the app set.
      failures?.onRunState(state);
      // Cash, debt or the active run changed: fares and refusals may have too.
      travel?.refresh();
      // The Map tab's job overlay follows the run (accept, divert, heat call, reveal, pickup, end; M4 Map 2).
      mapLayers?.noteRun(state);
      // Cash, debt, the level or the loan may have changed (a payout's auto-repay, a loan taken or paid).
      broadcast(IPC_CHANNELS.loanUpdated, run.getLoanState());
      // A completed job's offer, a pick or a use; or what USE may do now (a run, the fleet, the location).
      broadcast(IPC_CHANNELS.cardsUpdated, run.getRewardCardsState());
      // A level-up offers the patron's special ops; a run that started or ended hides or shows one (M3).
      ops?.sync();
      // A level-up across the break-away (M5) changes whose influence the runs build.
      territory.refresh();
      // A level-up may bring more rivals (M5).
      rivals.refresh();
      // A level-up may open Market Intel or new goods (M4).
      market?.refresh();
      // Cash, cargo, a run that started or ended (M4 item 3).
      cargoTab?.refresh();
      // Cash or the level changed: affordability, slots and ranks on the Crew tab may have too (M6).
      crew?.refresh();
      // Cash, the level, the location or a run that started or ended: what the Lab tab may build (M7).
      labs?.refresh();
      // The level may open crew dispatch; a run started or ended (M6 item 3).
      crewRuns?.refresh();
    },
    // Territory (M5): the bonus on pay and XP, and the influence a completed run moves (saved with its commit).
    territory,
    // Hits (M5 item 4): a completed hit's record and its rival's influence loss, saved with the run's commit.
    hits: rivals,
    ...(tutorialLoaded ? { initialState: tutorialLoaded.run, initialTutorial: tutorialLoaded.tutorial } : restored ? { initialState: restored.state } : {}),
    hasCareer: () => identity !== null,
    getCareerId: () => identity?.careerId ?? null,
    getFactionId: () => identity?.factionId ?? null,
    // The career mode (M3 task 4a): recorded on each run at accept.
    getCareerMode: () => identity?.mode ?? null,
    // One run at a time across modes (M9 3b [D]): a Crews load blocks a career run.
    isMpLoadActive: () => mp?.hasActiveLoad() === true,
    ...(cardsLoaded ? { initialCards: cardsLoaded } : {}),
    initialBoardBoost: boardBoostLoaded,
    // The realistic-failures setting (Mission Details' failure risk); FailureService is created below.
    getFailuresEnabled: () => failures?.getState().settings.realisticFailures === true,
    // Fly Any Class and Unlock All Aircraft at accept and purchase (M8 sandbox).
    getSandbox: sandboxFlags,
    // Modifier explainers seen by this profile (M3, migration 14).
    explainers: db ? dbModifierExplainerStore(db) : memoryModifierExplainerStore(),
    // Divert calls (M3): the handler's line on the INCOMING CALL, in the faction's voice.
    callLine: (offer) => pager.callLine(offer),
    // The heat call (M3 task 4d): the same kind of line, naming the radar site.
    heatCallLine: (offer, siteCode) => pager.heatCallLine(offer, siteCode),
    templateLine: (lineKey, vars) => pager.templateLine(lineKey, vars),
    onCareerEvent: fanOutCareerEvents([(event) => pager.notify(event), (event) => journey.notify(event)], (m) => console.error(m)),
    getTutorialRoute: tutorialRoute,
    getLocationCode: () => board.locationCode(),
    // Trade cargo (M4 item 3): restored at launch; markets for buying and fly-it-yourself sales.
    ...(cargoLoaded ? { initialCargo: cargoLoaded } : {}),
    trade: { marketAt: (code, nowMs, level) => market?.marketAt(code, nowMs, level) ?? null, perksAt: tradePerksAt },
    commit: (change) => {
      const opDone = change.specialOpCompleted ?? null;
      if (!db) {
        if (change.ledger.length > 0 || change.logbook) console.error('[run] player.db unavailable; not saved:', change.ledger, change.logbook);
        if (opDone) memoryOps.complete(opDone.careerId, opDone.templateId, opDone.atMs);
        return;
      }
      commitRun(db, change, Date.now());
      // A completed patron special operation (M3): its Journey entry.
      if (opDone) journey.noteSpecialOpCompleted(opDone.templateId, missionTemplateById(opDone.templateId)?.name ?? '');
      if (change.logbook) {
        broadcast(IPC_CHANNELS.logbookUpdated, listLogbook(db, LOGBOOK_LIST_LIMIT));
        // A logged takeoff or completion may discover airports.
        travel?.noteLogbookChanged();
        // Opt-in leaderboards (M9): the new totals; a completed shared-route flight (M9 2c-ii): its result to that
        // route's standings. Nothing while online is off. A throw here must not read as a failed save (or skip the
        // starter handover below): logged only. Separate blocks, so a throw in one can't skip the other.
        try {
          online?.noteCareerChanged();
        } catch (err) {
          console.error('[online] leaderboards after the commit:', err);
        }
        try {
          online?.noteLoggedRun(change.logbook, change.state.lastDebrief, change.routeRun);
        } catch (err) {
          console.error('[online] route result after the commit:', err);
        }
      }
      // Right after the commit that completed the tutorial: hand over the starter aircraft.
      const starterOwed = (change.grants ?? []).includes('starterAircraft');
      const starters = starterOwed ? handOverStarterAircraft(db, starterWhere(), Date.now(), (m) => console.info(m)) : [];
      const ownedChanged =
        (change.aircraftMoves ?? []).length > 0 ||
        (change.aircraftWear ?? []).length > 0 ||
        (change.aircraftConditions ?? []).length > 0 ||
        (change.aircraftSales ?? []).length > 0 ||
        (change.aircraftPurchases ?? []).length > 0 ||
        (change.aircraftGrants ?? []).length > 0;
      if (starterOwed || ownedChanged) aircraft.reloadOwned();
      // Aircraft that became owned (bought, a card's, the starter): the Journey's first aircraft and fleet achievements.
      journey.noteAircraftAcquired([...(change.aircraftPurchases ?? []), ...(change.aircraftGrants ?? []), ...starters]);
    },
    crew: {
      effectsFor: (job) => crew?.effectsFor(job) ?? null,
      rentDiscount: () => crew?.rentDiscount() ?? 0,
    },
    // Crew dispatch runs (M6 item 3): an aircraft a crew member flies is out of reach.
    crewRuns: { crewFlownIds: () => crewRuns?.flownIds() ?? [] },
    // The lab reward card (M7): the LabService completes the batches and commits them with the card (read lazily).
    labs: {
      runningLabs: () => labs?.runningLabCount() ?? 0,
      cardPreview: () => labs?.cardPreview() ?? [],
      finishBatchesWithCard: (heldId) => labs?.finishBatchesWithCard(heldId) ?? 'noRunningLabs',
    },
    travel: {
      context: () => travelService.context(),
      originAfterTravel: (code) => board.originAfterTravel(code),
      applyTravel: (code) => board.applyTravel(code),
    },
    log: (message) => console.info(message),
  });
  // Patron special operations (M3 task 2c): offers at L3/L6/L11, the pager's pitch, ACCEPT NOW.
  const airportQueries = airportsDb.queries;
  ops = new OpsService({
    store: db ? dbSpecialOpStore(db) : memoryOps,
    getIdentity: () => identity,
    getLevel: () => run.getLevel(),
    getActiveTemplateId: () => run.getActive()?.template?.templateId ?? null,
    lookup: airportQueries
      ? (code) => {
          const a = airportQueries.getByCode(code)[0];
          return a ? toBoardAirport(a) : null;
        }
      : null,
    run,
    page: (pitch) => pager.specialOpOffer(pitch),
    renderPitch: (pitch) => pager.renderPitch(pitch),
    onUpdate: (state) => broadcast(IPC_CHANNELS.opsUpdated, state),
    log: (message) => console.info(message),
  });
  const opsService = ops;
  // Discovery by landing (M4): a full-stop landing discovers the field; stored per career.
  const landings = new LandingDiscovery({
    queries: airportsDb.queries,
    store: db ? dbDiscoveryStore(db) : memoryDiscoveryStore(),
    getCareerId: () => identity?.careerId ?? null,
    onDiscovered: () => travel?.refresh(),
    log: (message) => console.info(message),
  });
  // The Crew tab (M6): roster and draws in player.db; continents from airports.db for the station scoping.
  crew = new CrewService({
    store: db ? dbCrewStore(db) : memoryCrewStore(),
    getIdentity: () => identity,
    run,
    continentOfCode: (code) => airportQueries?.getByCode(code)[0]?.continent ?? null,
    continentOfIdent: (ident) => airportQueries?.getAirport(ident)?.continent ?? null,
    // No letting a member go while they fly a crew run (M6 item 3).
    getBusyMemberIds: () => crewRuns?.busyMemberIds() ?? [],
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.crewUpdated, state);
      // A hire or a let-go may change the haggler's rent discount the Showroom shows.
      aircraft.refresh();
      // Who can trade where (M6 item 4).
      crewTrade?.refresh();
      // A Foreman hired, moved or let go changes a lab's yield (M7).
      labs?.refresh();
    },
    log: (message) => console.info(message),
  });
  const crewService = crew;
  const travelService = new TravelService({
    queries: airportsDb.queries,
    getHomeCode: () => (identity ? (factionById(identity.factionId)?.homeCode ?? null) : null),
    getTutorialRoute: () => (identity ? (factionById(identity.factionId)?.tutorialRoute ?? null) : null),
    getLocation: () => board.locationAirport(),
    getBoardJobCount: () => board.jobCount(),
    getBoardShortBecause: () => board.shortBecause(),
    listVisits: () => (db ? listLogbookVisits(db) : []),
    listLandings: () => landings.landings(),
    getMoney: () => run.getCareer(),
    isRunActive: () => run.isRunActive(),
    getActiveOwnedId: () => run.activeOwnedAircraftId(),
    // No ferry with trade goods aboard (M4 item 3).
    getCargoAboardIds: () => run.cargoAboardIds(),
    // No ferry while a crew member flies it (M6 item 3).
    getCrewFlownIds: () => crewRuns?.flownIds() ?? [],
    getFleet: () => aircraft.acceptContext(),
    // The career's region ladder at its level (M2 2e-1): TRAVEL/FERRY ANYWAY and the rescue's "out of territory".
    getRegions: () => board.regionContext(),
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.travelUpdated, state);
      // The location or the discovered fields may have changed (M4).
      market?.refresh();
      cargoTab?.refresh();
      // The Map tab's green/grey markers (M4 Map 2): after a run ends, a discovery landing or a Travel.
      mapLayers?.refreshMarkers();
      // The location or the discovered fields (where a lab may be built or moved to; M7).
      labs?.refresh();
    },
    log: (message) => console.info(message),
  });
  travel = travelService;
  // The Market view (M4 items 1–2): today's seeded market here and at the discovered fields, gated by Market Intel.
  const marketService = new MarketService({
    queries: airportsDb.queries,
    getLevel: () => run.getLevel(),
    getLocation: () => board.locationAirport(),
    getDiscovered: () => travelService.context().discovered,
    getStoredDiscoveredCodes: () => travelService.storedDiscoveredCodes(),
    // Today's purchases count against the caps shown (M4 item 3).
    getBoughtUnitsByTier: (code, dateUtc) => boughtUnitsByTier(run.getCargo().purchases, code, dateUtc),
    // Lab goods are always sellable (M7; §9): every lab's field and product (read lazily; `labs` is created later).
    getLabProducts: () => labs?.sellGuaranteeLabs() ?? [],
    now: () => Date.now(),
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.marketUpdated, state);
      // A new market day, level or hot set: the buyers and prices may have changed too.
      cargoTab?.refresh();
    },
  });
  market = marketService;
  // The Cargo tab (M4 item 3): holds, stashes, buying here and the dispatch lists; RunService moves the cash.
  const cargoService = new CargoService({
    queries: airportsDb.queries,
    run,
    marketAt: (code, nowMs, level) => marketService.marketAt(code, nowMs, level),
    getLocation: () => board.locationAirport(),
    getDiscovered: () => travelService.context().discovered,
    getFleet: () => aircraft.acceptContext(),
    perksAt: tradePerksAt,
    // SEND A SMUGGLER (M6 item 3): `crewRuns` is created just below and read lazily.
    crewRuns: {
      isOpen: () => crewRuns?.isOpen() ?? false,
      runs: () => crewRuns?.runs() ?? [],
      inFlightViews: () => crewRuns?.inFlightViews() ?? [],
      members: () => crewRuns?.members() ?? [],
    },
    now: () => Date.now(),
    onUpdate: (view) => {
      broadcast(IPC_CHANNELS.cargoUpdated, view);
      // Cash, holds, the day, the level or the fleet changed: the Economy tab's crew trading too (M6 item 4).
      crewTrade?.refresh();
    },
    // The EFB tablet's cargo card (M8): the current hold, the stash here and the trade run; pushed only when it changed.
    getActive: () => run.getActive(),
    onEfbUpdate: (card) => efbServer?.updateCargo(card),
    log: (message) => console.info(message),
  });
  cargoTab = cargoService;
  // Crew dispatch runs (M6 item 3): a crew member flies an owned aircraft's goods to a buyer in real time.
  const crewRunService = new CrewRunService({
    store: db ? dbCrewRunStore(db) : memoryCrewRunStore(),
    run,
    crew: crewService,
    territory,
    getIdentity: () => identity,
    getFleet: () => aircraft.acceptContext(),
    place: (code) => {
      const a = airportQueries?.getByCode(code)[0];
      return a ? { airport: toBoardAirport(a), continent: a.continent ?? null } : null;
    },
    marketAt: (code, nowMs, level) => marketService.marketAt(code, nowMs, level),
    perksAt: tradePerksAt,
    buyersFor: (fromCode, catalogId, lines) => cargoService.crewDispatchFor(fromCode, catalogId, lines),
    page: (text) => pager.crewRunNote(text),
    // M7: a Foreman at a lab field is noted in the picker (`labs` is created later; read lazily).
    labCodes: () => labs?.labCodes() ?? [],
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.crewRunsUpdated, state);
      // A member left on or came back from a run (M6 item 4).
      crewTrade?.refresh();
    },
    onChanged: () => {
      cargoTab?.refresh();
      crewService.refresh();
      travelService.refresh();
      aircraft.refresh();
    },
    log: (message) => console.info(message),
  });
  crewRuns = crewRunService;
  crewRunTicker = crewRunService;
  // Remote crew trading (M6 item 4): an idle member buys or sells at their field for a commission.
  const crewTradeService = new CrewTradeService({
    run,
    crew: crewService,
    crewRuns: { runs: () => crewRunService.runs() },
    getFleet: () => aircraft.acceptContext(),
    marketAt: (code, nowMs, level) => marketService.marketAt(code, nowMs, level),
    perksAt: tradePerksAt,
    nameOf: (code) => airportQueries?.getByCode(code)[0]?.name ?? null,
    onUpdate: (state) => broadcast(IPC_CHANNELS.crewTradeUpdated, state),
    log: (message) => console.info(message),
  });
  crewTrade = crewTradeService;
  // The cargo card from the start (a restored trade run, or goods already aboard / stashed here).
  efbServer.updateCargo(cargoService.efbCard(cargoService.getView(), run.getActive()));
  // The Map tab's player layers (M4 Map 2): discovered markers, the airport panel and the job overlay.
  const mapLayersService = new MapLayersService({
    queries: airportsDb.queries,
    getLocation: () => board.locationAirport(),
    getDiscoveredCodes: () => travelService.context().discovered.map((p) => p.code),
    getTravel: () => travelService.getState(),
    marketView: (code, name, discovered) => marketService.fieldView(code, name, discovered),
    getOwned: () => aircraft.getState().owned,
    getTurfWar: (code) => territory.turfWarAt(code),
    onUpdate: (state) => broadcast(IPC_CHANNELS.mapUpdated, state),
    // Your labs and safehouse in the airport panel (M7 item 1; `labs` is created just below).
    labsAt: (code) => labs?.atField(code) ?? { labs: [], safehouse: false },
  });
  mapLayers = mapLayersService;
  mapLayersService.noteRun(run.getState());
  // Labs and safehouses (M7 item 1): 3 h batches into the stash, upkeep, the territory lock; RunService moves the cash.
  const labService = new LabService({
    store: db ? { load: (careerId) => loadLabsState(db, careerId) } : memoryLabStore(),
    run,
    territory,
    getIdentity: () => identity,
    getLocation: () => board.locationAirport(),
    countryOf: (code) => airportQueries?.getByCode(code)[0]?.isoCountry ?? null,
    nameOf: (code) => airportQueries?.getByCode(code)[0]?.name ?? null,
    getDiscovered: () => travelService.context().discovered,
    getRoster: () => crewService.getRoster(),
    notice: (text, options) => pager.labNotice(text, options),
    onUpdate: (view) => {
      broadcast(IPC_CHANNELS.labsUpdated, view);
      // A batch or a lab's money moved the stash and the cash (the Cargo tab and the run's cash already push via commit).
      cargoTab?.refresh();
      mapLayers?.refreshMarkers();
    },
    log: (message) => console.info(message),
  });
  labs = labService;
  labTicker = labService;
  // Condition-based in-sim failures (M2). The FailureController is the only
  // write path to the sim (engines read-back gated, the rest same-connection parity; task 3b).
  const failureController = new FailureController({
    store: db ? dbPendingFailureStore(db) : memoryPendingFailureStore(),
    now: () => Date.now(),
    log: (message) => console.info(message),
    onChange: () => failures && broadcast(IPC_CHANNELS.failuresUpdated, failures.getState()),
  });
  failures = new FailureService({
    controller: failureController,
    settings: db ? dbSettingsStore(db) : memorySettingsStore(),
    getCareerId: () => identity?.careerId ?? null,
    getActive: () => run.getActive(),
    getSimAircraftCatalogId: () => {
      const r = aircraft.recognition();
      return r.state === 'recognised' ? r.catalogId : null;
    },
    noteFailure: (failure) => run.noteMechanicalFailure(failure),
    notePossiblyActive: (event) => run.noteFailurePossiblyActive(event),
    getCatalogue: () => aircraft.catalogue(),
    onUpdate: (state) => {
      broadcast(IPC_CHANNELS.failuresUpdated, state);
      // The realistic-failures setting may have changed the Mission Details' failure risk.
      run.refreshMission();
    },
    log: (message) => console.info(message),
  });
  const failureService = failures;
  failureService.onRunState(run.getState());
  // Optional online services (M9 phase 1). OFF by default: nothing is sent until the player opts in.
  online = new OnlineService({
    store: db ? dbOnlineSettingsStore(db) : memoryOnlineSettingsStore(),
    // Node's fetch with a timeout (https://nodejs.org/api/globals.html#fetch, AbortSignal.timeout).
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(ONLINE_TIMEOUT_MS) }),
    now: () => Date.now(),
    randomKey: () => randomBytes(32).toString('hex'),
    getCareerId: () => identity?.careerId ?? null,
    getLevel: () => run.getLevel(),
    getFactionId: () => identity?.factionId ?? null,
    getAircraftClass: () => {
      const r = aircraft.recognition();
      return r.state === 'recognised' ? (catalogEntry(r.catalogId, aircraft.catalogue())?.class ?? null) : null;
    },
    getTotals: () => (db ? onlineTotals(db) : null),
    // SHARE ROUTE (M9 2c-i): the job's completed logbook entry, its direct distance from airports.db; the Network app's region warning.
    getShareableFlight: (jobId) =>
      db && airportQueries
        ? shareableFlight(db, jobId, (code) => {
            const a = airportQueries.getByCode(code)[0];
            return a ? { latDeg: a.latDeg, lonDeg: a.lonDeg } : null;
          })
        : null,
    getRegions: () => board.regionContext(),
    // FLY THIS ROUTE (M9 2c-ii): the route main read from the server, pinned on the board as this career's job.
    importRoute: (route) => board.importSharedRoute(route),
    // A sandbox career (M8 item 2, sticky) is offline (user 2026-12-02): the gate in OnlineService (MP included).
    isSandboxCareer: () => sandbox?.isUsed() ?? false,
    onUpdate: (view) => broadcast(IPC_CHANNELS.onlineUpdated, view),
    // Off, another server or "Remove me": the Crews load and view kept here go too (M9 3b).
    onLeft: () => mp?.clearLocal(),
    log: (message) => console.info(message),
  });
  const onlineService = online;
  registerOnlineIpc(ipc, onlineService);
  // Multiplayer crews (M9 3b): the Tablet's Crews app; the crew base and each haul's drop come from airports.db (M9 3c).
  mp = new MpService({
    online: onlineService,
    // The active load survives a restart (settings table; no migration).
    store: db ? dbKeyValueSettings(db) : memoryKeyValueSettings(),
    airports: airportQueries ? mpAirports(airportQueries) : null,
    now: () => Date.now(),
    // A career run, or the first flight still to fly (deep dive §14 [C]: Crews opens after it).
    hasCareerRun: () => run.isRunActive() || run.isTutorialOpen(),
    isTutorialOpen: () => run.isTutorialOpen(),
    onUpdate: (state) => broadcast(IPC_CHANNELS.mpUpdated, state),
    log: (message) => console.info(message),
  });
  const mpService = mp;
  registerMpIpc(ipc, mpService);
  // Settings → Sandbox (M8 item 2): per career in the settings table; the run pays the grant.
  // Regions, tiers and unlit runways: the board; the class gates: the Showroom and assignment. (Mission
  // Details reads Fly Any Class from the run, as it was at accept.)
  const applySandbox = (): void => {
    board.sandboxChanged();
    aircraft.refresh();
  };
  sandbox = new SandboxService({
    store: sandboxStore(db ? dbKeyValueSettings(db) : memoryKeyValueSettings()),
    getCareerId: () => identity?.careerId ?? null,
    grantHost: run,
    onUpdate: (state) => broadcast(IPC_CHANNELS.sandboxUpdated, state),
    onFlagsChange: applySandbox,
    // Marked as a sandbox career: it is offline from now on (Settings → Online shows it).
    onUsed: () => onlineService.sandboxChanged(),
    // No option goes on while a Crews load is active: offline, it could not be handed back.
    hasActiveCrewLoad: () => mpService.hasActiveLoad(),
    log: (message) => console.info(message),
  });
  // A board or Showroom built before the service existed read every option as off: redo them once if any is on.
  if (anySandboxOn(sandbox.flags())) applySandbox();
  registerSandboxIpc(ipc, sandbox);
  // A run restored from the save: its Mission Details to the EFB from the start, and the career card (M8).
  efbServer.updateMission(efbMissionOf(run.getState()));
  efbServer.updateCareer(efbCareerOf(identity, run.getState(), run.getLoanState()));
  registerFailuresIpc(ipc, failureService);
  registerRunIpc(ipc, run);
  registerModifierExplainerIpc(ipc, run);
  registerDivertIpc(ipc, run);
  registerAircraftIpc(ipc, aircraft, run);
  registerShowroomIpc(ipc, aircraft, run);
  registerTravelIpc(ipc, travelService, run);
  registerLoanIpc(ipc, run);
  registerCardsIpc(ipc, run);
  registerPagerIpc(ipc, pager);
  registerJourneyIpc(ipc, journey);
  registerOpsIpc(ipc, opsService);
  registerTerritoryIpc(ipc, territory);
  registerRivalIpc(ipc, rivals);
  registerMarketIpc(ipc, marketService);
  registerCargoIpc(ipc, cargoService);
  registerMapLayersIpc(ipc, mapLayersService);
  registerCrewIpc(ipc, crewService);
  registerLabIpc(ipc, labService);
  registerCrewRunIpc(ipc, crewRunService);
  registerCrewTradeIpc(ipc, crewTradeService);
  // The Finances app (M7): net worth, cash flow and records from the ledger, the logbook and the owned aircraft.
  registerFinancesIpc(ipc, {
    source: db ? dbFinancesSource(db) : emptyFinancesSource(),
    getMoney: () => {
      const loan = run.getLoanState();
      return { cashUsd: loan.cashUsd, crashDebtUsd: loan.crashDebtUsd, loan: loan.loan };
    },
    getAircraft: () => aircraft.getState().owned.map((o) => ({ entry: catalogEntry(o.catalogId, aircraft.catalogue()), condition: o.condition })),
    // Trade goods in every hold and stash (M4 item 3), at cost.
    getCargo: () => run.getCargo(),
    // Labs at their tear-down refund and safehouses at resale (M7 item 1).
    getLabs: () => labService.getState(),
  });
  // Offers a save that is already past L3/L6/L11 is owed (idempotent).
  opsService.sync();
  // Backfill an upgraded save's Journey and re-check the achievements (idempotent).
  journey.sync();
  // The rivals catch up on the ticks missed while the app was closed (capped at 24 h), then tick every minute (M5).
  rivals.start();
  // The labs catch up on the batches and upkeep missed while the app was closed (capped at 24 h), then tick every minute (M7).
  labService.start();
  // Crew dispatch runs (M6 item 3): land what arrived while the app was closed (capped at 24 h), then every minute.
  crewRunService.start();
  registerCareerIpc(ipc, {
    listLogbook: () => (db ? listLogbook(db, LOGBOOK_LIST_LIMIT) : []),
    restoreBackup: restoreBackupAndRelaunch,
    startNewCareer: startNewCareerAndRelaunch,
    getIdentity: () => identity,
    createCareer: (input) =>
      createCareer(db, input, { careerId: randomUUID(), nowMs: Date.now(), startingCashCents: careerStartGrantCents() }, (created, grantCents) => {
        identity = created;
        supportServices.onCareerCreated(created);
        console.info(`[career] created (${created.factionId})`);
        run.applyCareerStartGrant(grantCents);
        board.setCareer(boardCareerOf(created));
        sandbox?.refresh();
        online?.sandboxChanged();
        journey.sync();
        opsService.sync();
        territory.refresh();
        crewService.refresh();
        rivals.tick();
        rivals.refresh();
        labService.tick();
        labService.refresh();
        crewRunService.refresh();
      }),
    // Settings → Career (M3 task 4a): applies from the next accepted job; the active run keeps its mode.
    setCareerMode: (raw) =>
      changeCareerMode(db, raw, (changed) => {
        identity = changed;
        console.info(`[career] mode: ${changed.mode} (from the next accepted job)`);
        // Radar's "Challenging only" note follows the mode.
        journey.refresh();
      }),
  });

  let simState: SimStatus['state'] = 'disconnected';
  // Connects to MSFS when it is running and keeps retrying when it is not.
  stopSim = startSimService(
    {
      onStatus: (status) => {
        efbServer?.updateStatus(status);
        // inFlight true → false (the Sim system event): the flight stopped; ends the failure parity epoch (M2 3b).
        failureService.noteSimStatus(status);
        if (status.state !== simState) {
          simState = status.state;
          if (status.state === 'connected') board.onSimConnected();
          else {
            board.onSimDisconnected();
            run.onSimDisconnected();
            aircraft.onSimDisconnected();
          }
        }
      },
      onSample: (sample) => {
        efbServer?.updateSample(sample);
        aircraft.noteSample(sample);
        onlineService.noteSample(sample);
      },
      // A full-stop landing may discover the field (M4) and restarts your side's grace there (M5).
      onTracker: withMpTracker(
        createTrackerHook(board, run, failureService, {
          noteStopped: (e) => {
            // A Crews load's landings belong to the MP profile only (M9 3b): no career discovery or territory grace.
            // (Only without a career run: should both be active, the landing is the career's.)
            if (mpOwnsLandings(mpService, run)) return;
            landings.noteStopped(e);
            // Guarded: an airports.db error here must not stop the rest of the hook (the failures' tracker step).
            try {
              territory.noteLanding(e);
            } catch (err) {
              console.info(`[territory] landing grace failed: ${err instanceof Error ? err.message : String(err)}`);
            }
          },
        }),
        mpService,
      ),
      onHandle: (handle) => failureService.onHandle(handle),
      // A loaded flight (new, reload, restart) ends the failure parity epoch; no toggle is sent (M2 3b).
      onFlightLoaded: () => failureService.onFlightLoaded(),
      // A Sim 1 after a FlightLoaded proves a new flight: failures may trigger again (M2 3b).
      onSimRunning: (running) => failureService.onSimRunning(running),
    },
    { userDataPath: app.getPath('userData'), recordTelemetry: recordingEnabled(process.env), facilities, ipc },
  );

  createWindow();
  // The launch update check (inert in dev, without a release feed, or when the player opted out).
  supportServices.updates.start();
  app.on('activate', () => {
    if (appWindowsOf(BrowserWindow.getAllWindows()).length === 0) createWindow();
  });
}

// Clear any in-sim failure the app set before quitting (bounded wait), then quit for real.
// https://www.electronjs.org/docs/latest/api/app#event-before-quit
app.on('before-quit', (event) => {
  const f = failures;
  // First: no failure may start from here on (a trigger in its pre-send read is cancelled).
  f?.markQuitting();
  if (quitClearDone || !f || !f.needsQuitClear()) return;
  event.preventDefault();
  quitClearDone = true;
  void f.beforeQuit().finally(() => app.quit());
});

// Ctrl+C / SIGTERM / console close: quit through before-quit, so the failure clear runs (M2 failures 3b).
installQuitOnSignals(process, { quit: () => app.quit(), exit: (code) => app.exit(code), log: (m) => console.info(m) });

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', (event) => {
  if (efbServer) {
    // Hold the quit until every EFB client got its 1001 close frame (bounded by
    // the server's 1 s grace), so the tablet shows "offline" straight away.
    // https://www.electronjs.org/docs/latest/api/app#event-will-quit
    event.preventDefault();
    const server = efbServer;
    efbServer = null;
    stopSim?.();
    stopSim = null;
    void server.close().finally(() => app.quit());
    return;
  }
  stopSim?.();
  rivalTicker?.stop();
  rivalTicker = null;
  labTicker?.stop();
  labTicker = null;
  crewRunTicker?.stop();
  crewRunTicker = null;
  // The basemap's read handle (M4); closing it can't fail the quit.
  void mapData?.close().catch((err: unknown) => console.warn('[map] could not close the basemap file:', err));
  mapData = null;
  playerDb?.db?.close();
  airportsDb?.db?.close();
  terrain?.dem?.close();
  mapTerrainTiles?.close();
  mapChartTiles?.close();
  mapAirspaceTiles?.close();
});
