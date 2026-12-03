/**
 * Typed IPC contracts between the Electron main process and the renderer.
 * The preload script exposes `SmugglerApi` on `window.smuggler`; the renderer
 * never touches ipcRenderer directly.
 */

import type {
  AircraftAssignResult,
  AircraftState,
  BuyResult,
  CustomAircraftInput,
  CustomAircraftResult,
  DetectedTitle,
  HangarResult,
  RepairScope,
  ShowroomState,
} from './aircraft.js';
import type { BoardState, FleetOrder } from './board.js';
import type { AppSettings, FailuresState } from './failures.js';
import type { CareerCreateInput, CareerCreateResult, CareerIdentity, CareerMode, CareerModeResult, DbStartNewResult } from './career.js';
import type { LoanPayment, LoanResult, LoanState } from './loan.js';
import type { AirspaceTilesStatus, BasemapStatus, ChartLayerId, ChartLayerStatus, MapAirportPanel, MapLayersState, MapPlace, TerrainTilesStatus } from './map.js';
import type { PagerReadTarget, PagerState } from './pager.js';
import type { JourneyState } from './journey.js';
import type { SpecialOpsState } from './ops.js';
import type { CrewRank, CrewResult, CrewState } from './crew.js';
import type { ModifierId } from './modifiers.js';
import type { RewardCardResult, RewardCardsState } from './cards.js';
import type { LogbookRow, RunAcceptOptions } from './run.js';
import type { PublicDivertResult, PublicRunAcceptResult, PublicRunState, PublicTutorialStartResult } from './public-run.js';
import type { TravelOptions, TravelResult, TravelState } from './travel.js';
import type { SimStatus, TelemetrySample } from './telemetry.js';
import type { UserPreferences } from './preferences.js';
import type { OpenLogsResult, RendererErrorReport, UpdateState, WhatsNewState } from './support.js';
import type { TerritoryState } from './territory.js';
import type { MarketAirportView, MarketState } from './market.js';
import type { BBox, ImportRouteState, LiveViewState, MyRoutesState, RouteLookupState, ShareRouteResult, OnlineSettingsPatch, OnlineSettingsResult, OnlineSettingsView, RanksState, RemoveMeResult } from './online.js';
import type { CargoResult, CargoView, TradeRunOptions, TradeRunResult } from './cargo.js';
import type { FinancesState } from './finances.js';
import type { RivalsState } from './rivals.js';
import type { LabLine, LabResult, LabsView, SafehouseResult } from './labs.js';
import type { CrewDispatchRequest, CrewDispatchResult, CrewRecallResult, CrewRunQuoteResult, CrewRunsState } from './crewRuns.js';
import type { CrewTradeExecuteRequest, CrewTradeQuoteResult, CrewTradeRequest, CrewTradeResult, CrewTradeState } from './crewTrade.js';
import type {
  MpActionResult,
  MpBaseSearchState,
  MpCrewCreateRequest,
  MpCrewRankBoard,
  MpCrewRanksState,
  MpDropOptionsState,
  MpInviteResult,
  MpLaneId,
  MpSetDropRequest,
  MpState,
  MpTakeLoadRequest,
  MpTerritoryState,
} from './mpCrews.js';
import type { ReportInput, ReportResult } from './report.js';
import type { SandboxFlags, SandboxGrantResult, SandboxSetResult, SandboxState } from './sandbox.js';
import type { EfbPortResult, EfbPortView } from './efb-port.js';
import type { ImageResult, ImagesState, ImageTarget } from './images.js';

export const IPC_CHANNELS = {
  appGetInfo: 'app:getInfo',
  /** invoke: current sim connection status. */
  simGetStatus: 'sim:getStatus',
  /** main → renderer push: SimStatus on every change. */
  simStatus: 'sim:status',
  /** main → renderer push: one TelemetrySample per sample. */
  simTelemetry: 'sim:telemetry',
  /** invoke: BasemapStatus (is the bundled offline basemap / glyph set present; M4 Map tab). */
  mapBasemapStatus: 'map:basemapStatus',
  /**
   * invoke(offset, length): bytes of the bundled basemap.pmtiles (null when it
   * is missing). Main checks both are non-negative integers and the length is
   * at most BASEMAP_MAX_READ_BYTES; a read past the end returns what exists.
   */
  mapReadBasemap: 'map:readBasemap',
  /** invoke(fontstack, range): one bundled glyph PBF; main serves only known font stacks and range names (null otherwise). */
  mapReadGlyphs: 'map:readGlyphs',
  /** invoke: the current mission board (generated on first call; never waits for MSFS validation). */
  boardGet: 'board:get',
  /** invoke: free refresh, a new board from the same origin. */
  boardRefresh: 'board:refresh',
  /** main → renderer push: BoardState whenever the board or its validation changes. */
  boardUpdated: 'board:updated',
  /**
   * invoke(FleetOrder): set the Fleet Orders ('any' or a selectable class);
   * saved, and the board is rebuilt for free (an active run is not affected).
   * A value that isn't selectable is refused (the order stays).
   */
  boardSetFleetOrders: 'board:setFleetOrders',
  /** invoke(jobId, RunAcceptOptions): accept a board job as the active run. */
  runAccept: 'run:accept',
  /** invoke: abandon the active run (forfeits the reward, no other penalty). */
  runAbandon: 'run:abandon',
  /** invoke: the current RunState, as the renderer sees it (PublicRunState: no template runner). */
  runGet: 'run:get',
  /** invoke: start the scripted first flight (the aircraft must be on the ground at its origin). */
  tutorialStart: 'tutorial:start',
  /** invoke: the modifier ids whose explainer this profile has seen (M3). */
  modifierExplainersSeen: 'modifiers:explainersSeen',
  /** invoke(ModifierId): record that the explainer was seen (nothing else changes); returns the RunState without it. */
  modifierMarkExplainerSeen: 'modifiers:markExplainerSeen',
  /** invoke(offerId): answer the INCOMING CALL (M3 divert calls): the offer shows with ACCEPT and DECLINE. */
  divertAnswer: 'divert:answer',
  /** invoke(offerId): accept the divert: the destination changes and the cash multiplier applies. */
  divertAccept: 'divert:accept',
  /** invoke(offerId): decline the divert (no penalty). */
  divertDecline: 'divert:decline',
  /** main → renderer push: PublicRunState on every status, distance or debrief change. */
  runUpdated: 'run:updated',
  /** invoke: the logbook, newest first. */
  logbookList: 'logbook:list',
  /** main → renderer push: the logbook (newest first) after a row was added. */
  logbookUpdated: 'logbook:updated',
  /**
   * invoke: restore player.db from the newest healthy backup after the startup
   * integrity check failed. Only ever called from the user's choice in the
   * recovery dialog; the app relaunches on success.
   */
  dbRestoreBackup: 'db:restoreBackup',
  /**
   * invoke: move the damaged player.db (and its -wal/-shm) into backups/ and
   * relaunch into onboarding. Only valid while the recovery dialog is showing
   * and there is no healthy backup; only ever called from the user's choice.
   */
  dbStartNewCareer: 'db:startNewCareer',
  /** invoke: the career identity, or null before onboarding. */
  careerGetIdentity: 'career:getIdentity',
  /** invoke(CareerCreateInput): create the career once (onboarding). A second create is rejected. */
  careerCreate: 'career:create',
  /**
   * invoke(CareerMode): switch the career mode (Settings → Career, M3). Applies
   * from the next accepted job; the active run keeps its mode. Returns CareerModeResult.
   */
  careerSetMode: 'career:setMode',
  /** invoke: the AircraftState (recognition of the sim's aircraft, owned aircraft). */
  aircraftGet: 'aircraft:get',
  /** invoke(catalogId): assign the sim's current title + livery to a catalogue aircraft. */
  aircraftAssign: 'aircraft:assign',
  /** invoke: remove the assignment of the sim's current title + livery. */
  aircraftUnassign: 'aircraft:unassign',
  /** invoke(ownedId, RepairScope): repair one part of an owned aircraft, or all of them ('all'), for cash. */
  aircraftRepair: 'aircraft:repair',
  /** invoke(ownedId): sell an owned aircraft (proceeds pay crash debt first). */
  aircraftSell: 'aircraft:sell',
  /** main → renderer push: AircraftState whenever recognition, assignments or owned aircraft change. */
  aircraftUpdated: 'aircraft:updated',
  /** invoke: the player's settings. */
  settingsGet: 'settings:get',
  /** invoke(Partial<AppSettings>): change settings (validated in main); returns the new settings. */
  settingsSet: 'settings:set',
  /** invoke: the in-sim failures state (setting, enabled events, failures still set in the sim). */
  failuresGet: 'failures:get',
  /** invoke: clear every failure the app set (engines by read-back; the others by the same-connection parity clear). */
  failuresClear: 'failures:clear',
  /** main → renderer push: FailuresState on every change. */
  failuresUpdated: 'failures:updated',
  /** invoke: the player has seen the "possibly still active" failures (e.g. reloaded the flight); hide that notice. */
  failuresDismissPossiblyActive: 'failures:dismissPossiblyActive',
  /** invoke: the ShowroomState (catalogue and custom aircraft by class, prices, the current location). */
  showroomGet: 'showroom:get',
  /** invoke(catalogId): buy one at the current location for its price (main computes it). */
  showroomBuy: 'showroom:buy',
  /** main → renderer push: ShowroomState whenever cash, level, location, the fleet or the custom entries change. */
  showroomUpdated: 'showroom:updated',
  /** invoke: the sim's current TITLE and livery from the latest telemetry ("Detect from MSFS"; no new SimConnect request). */
  customAircraftDetect: 'customAircraft:detect',
  /** invoke(CustomAircraftInput): create a custom aircraft (validated in main; the price is the class average). */
  customAircraftCreate: 'customAircraft:create',
  /** invoke(id): delete a custom aircraft no copy of which is owned. */
  customAircraftDelete: 'customAircraft:delete',
  /** invoke: the TravelState (discovered destinations with fares, ferry fees per owned aircraft, the rescue). */
  travelGet: 'travel:get',
  /** invoke(destCode, TravelOptions): charter yourself to a discovered airport for the fare (main computes it). */
  travelCharter: 'travel:charter',
  /** invoke(ownedId, destCode, TravelOptions): ferry an owned parked aircraft for the fee (main computes it). */
  travelFerry: 'travel:ferry',
  /** invoke: "set up at home turf": move you (and your current aircraft) home for free, when offered. */
  travelRescue: 'travel:rescue',
  /** main → renderer push: TravelState whenever the location, cash, fleet or discovered airports change. */
  travelUpdated: 'travel:updated',
  /** invoke: the LoanState (lock, offer, open loan, cash and crash debt). */
  loanGet: 'loan:get',
  /** invoke(principalUsd): take a loan (validated in main: level, one loan at a time, the tier's min and max). */
  loanTake: 'loan:take',
  /** invoke(LoanPayment): an extra payment from cash, or 'all' (PAY OFF ALL). */
  loanPay: 'loan:pay',
  /** main → renderer push: LoanState whenever cash, crash debt, the level or the loan change. */
  loanUpdated: 'loan:updated',
  /** invoke: the RewardCardsState (the offer waiting for a pick, the held cards). */
  cardsGet: 'cards:get',
  /** invoke(offerId, cardId): pick one card of the open offer with that id (final; main applies it). */
  cardsPick: 'cards:pick',
  /** invoke(heldId, catalogId | null): use a saved card (the free aircraft card needs the catalogue id). */
  cardsUse: 'cards:use',
  /** main → renderer push: RewardCardsState whenever the offer, the held cards or what they can do change. */
  cardsUpdated: 'cards:updated',
  /** invoke: the PagerState (the handler's messages, newest first, and the unread count). */
  pagerGet: 'pager:get',
  /** invoke(ids: number[] | 'all'): mark messages read; returns the new PagerState. */
  pagerMarkRead: 'pager:markRead',
  /** main → renderer push: PagerState whenever a message arrives or is marked read. */
  pagerUpdated: 'pager:updated',
  /** invoke: the JourneyState (the career's Journey entries, oldest first, and every achievement, locked or not). */
  journeyGet: 'journey:get',
  /** main → renderer push: JourneyState whenever an entry is added or an achievement unlocks. */
  journeyUpdated: 'journey:updated',
  /** invoke: the SpecialOpsState (the patron special operations on offer, M3). */
  opsList: 'ops:list',
  /**
   * invoke(templateId, RunAcceptOptions): ACCEPT NOW. Main checks the id is on
   * offer, then accepts it like a board job (origin, aircraft, rent checks).
   */
  opsAccept: 'ops:accept',
  /** main → renderer push: SpecialOpsState whenever an offer appears, is taken, completed or offered again. */
  opsUpdated: 'ops:updated',
  /** invoke: the TerritoryState (M5: influence per airport and faction, holds, the break-away, the territory bonus). */
  territoryGet: 'territory:get',
  /** main → renderer push: TerritoryState after a run moved influence, or when the career crossed the break-away. */
  territoryUpdated: 'territory:updated',
  /** invoke: the CrewState (M6: the crew tree, the open ranks' candidates, wages and effects). */
  crewGet: 'crew:get',
  /** invoke(candidateId): hire a candidate of the current draw (main checks the draw, the slots and cash). */
  crewHire: 'crew:hire',
  /** invoke(memberId): let a member go (free, no refund). */
  crewFire: 'crew:fire',
  /** invoke(rank): FIND NEW CANDIDATES for an open rank (free). */
  crewReroll: 'crew:reroll',
  /** main → renderer push: CrewState whenever the roster, a draw, cash or the level change. */
  crewUpdated: 'crew:updated',
  /** invoke: the player's UserPreferences (M8 Settings: display scale, worn look, audio, units, update checks). */
  prefsGet: 'prefs:get',
  /** invoke(Partial<UserPreferences>): change preferences (validated in main); returns the new preferences. */
  prefsSet: 'prefs:set',
  /** main → renderer push: UserPreferences whenever they change. */
  prefsUpdated: 'prefs:updated',
  /** invoke: open the logs folder in the file manager (M8 error logging); returns OpenLogsResult. */
  logsOpenFolder: 'logs:openFolder',
  /** invoke(RendererErrorReport): write a renderer error to the log file (validated, shortened and masked in main). */
  logsReportError: 'logs:reportError',
  /** invoke: the What's New notes to show (M8): versions not seen yet, newest first. */
  whatsNewGet: 'whatsNew:get',
  /** invoke: GOT IT on the What's New modal; records this app version as seen (main reads the version itself). */
  whatsNewDismiss: 'whatsNew:dismiss',
  /** invoke: the UpdateState (M8 auto-update). */
  updaterGet: 'updater:get',
  /** invoke: check for an update now (does nothing while checks are disabled); returns the UpdateState. */
  updaterCheck: 'updater:check',
  /** main → renderer push: UpdateState on every change. */
  updaterUpdated: 'updater:updated',
  /** invoke: the MarketState (today's market here and the discovered fields, as Market Intel allows; M4). */
  marketGet: 'market:get',
  /** invoke(code): one field's MarketAirportView as Market Intel allows (undiscovered fields show nothing). */
  marketAirport: 'market:airport',
  /** main → renderer push: MarketState whenever the location, level, discovered fields or market day change. */
  marketUpdated: 'market:updated',
  /** invoke: the Online settings (M9; off by default; the player key never crosses). */
  onlineGetSettings: 'online:getSettings',
  /** invoke(OnlineSettingsPatch): change them (validated in main); returns OnlineSettingsResult. */
  onlineSetSettings: 'online:setSettings',
  /** main → renderer push: OnlineSettingsView whenever the settings or the last server error change. */
  onlineUpdated: 'online:updated',
  /** invoke: the Tablet's Ranks app (M9 2a); returns RanksState ('off' with nothing sent while online is off). */
  onlineGetRanks: 'online:getRanks',
  /** invoke: "Remove me from online services" (M9 2a): DELETE /v1/me, then online off; returns RemoveMeResult. */
  onlineRemoveMe: 'online:removeMe',
  /** invoke(BBox): the other live players in this map area (M9 2b; read-only, no player key); returns LiveViewState. */
  onlineLivePlayers: 'online:livePlayers',
  /** invoke(jobId): share the completed flight's origin → destination as a route code (M9 2c-i); ShareRouteResult. */
  onlineShareRoute: 'online:shareRoute',
  /** invoke(code): a shared route and its standings (keyless read); RouteLookupState. */
  onlineLookupRoute: 'online:lookupRoute',
  /** invoke: My Routes (only when a key already exists for this server); MyRoutesState. */
  onlineMyRoutes: 'online:myRoutes',
  /** invoke(code): FLY THIS ROUTE (M9 2c-ii): main re-reads the route by its code and pins it on the board; ImportRouteState. */
  onlineImportRoute: 'online:importRoute',
  /** invoke: takes the pinned shared route off the board (M9 2c-ii); BoardState. */
  boardDismissImported: 'board:dismissImported',
  /** invoke: the CargoView (holds, stashes, buying here, the dispatch lists; M4 item 3). */
  cargoGet: 'cargo:get',
  /** invoke(ownedAircraftId, commodityId, units): buy here into that owned aircraft; CargoResult. */
  cargoBuy: 'cargo:buy',
  /** invoke(ownedAircraftId, commodityId, units): stash here → hold; CargoResult. */
  cargoLoad: 'cargo:load',
  /** invoke(ownedAircraftId, commodityId, units): hold → stash here; CargoResult. */
  cargoUnload: 'cargo:unload',
  /** invoke(ownedAircraftId, destCode, TradeRunOptions): fly it yourself (the M6 smuggler seam refuses); TradeRunResult. */
  cargoDispatch: 'cargo:dispatch',
  /** main → renderer push: CargoView whenever the cargo, cash, location, fleet, level or market day change. */
  cargoUpdated: 'cargo:updated',
  /** invoke: MapLayersState (discovered markers and the active job's route/radar overlay; M4 Map 2). */
  mapLayers: 'map:layers',
  /** invoke(ident): the MapAirportPanel of one map airport (null when airports.db doesn't know it). */
  mapAirport: 'map:airport',
  /** main → renderer push: MapLayersState when the discovered fields, the location or the job overlay change. */
  mapUpdated: 'map:updated',
  /** invoke: the FinancesState (M7 Finances app: net worth, cash flow per window, history, records, latest ledger rows). */
  financesGet: 'finances:get',
  /** invoke: TerrainTilesStatus (are the bundled ETOPO terrain tiles present; M4 Map tab tint and hillshade). */
  mapTerrainStatus: 'map:terrainStatus',
  /**
   * invoke(z, x, y): one Terrarium PNG tile of the bundled terrain.pmtiles.
   * Main checks z/x/y are integers inside the archive's zooms; an empty array
   * for a tile the archive doesn't hold; null when the tiles are unavailable
   * or the arguments are invalid.
   */
  mapReadTerrainTile: 'map:readTerrainTile',
  /** invoke: the RivalsState (M5: the rivals the career faces, their attitude and the airports they hold). */
  rivalsGet: 'rivals:get',
  /** main → renderer push: RivalsState after a rival tick or a run changed what the Rivals tab shows. */
  rivalsUpdated: 'rivals:updated',
  /** invoke: the LabsView (M7 item 1: lines, labs, build options here, safehouses; all computed in main). */
  labsGet: 'labs:get',
  /** invoke(line 1-4): build that line where you stand; LabResult. */
  labsBuild: 'labs:build',
  /** invoke(labId): upgrade to the next tier; LabResult. */
  labsUpgrade: 'labs:upgrade',
  /** invoke(labId): pause (the batch in progress is thrown away); LabResult. */
  labsPause: 'labs:pause',
  /** invoke(labId): resume (a fresh batch starts); LabResult. */
  labsResume: 'labs:resume',
  /** invoke(labId, destCode): move to a discovered airport for the flat fee; LabResult. */
  labsRelocate: 'labs:relocate',
  /** invoke(labId): tear down for the refund (debt first); LabResult. */
  labsDemolish: 'labs:demolish',
  /** invoke: buy the safehouse where you stand; SafehouseResult. */
  labsSafehouseBuy: 'labs:safehouse-buy',
  /** invoke(safehouseId): sell a safehouse (a smelter there goes with it); SafehouseResult. */
  labsSafehouseSell: 'labs:safehouse-sell',
  /** main → renderer push: LabsView after a tick, a command, or a change in cash, level, location, crew or territory. */
  labsUpdated: 'labs:updated',
  /** invoke: the CrewRunsState (M6 item 3: crew runs in flight, the latest settled runs, the dispatch picker's roster). */
  crewRunsGet: 'crewRuns:get',
  /** invoke(CrewDispatchRequest): the estimate before you commit; CrewRunQuoteResult. */
  crewRunsQuote: 'crewRuns:quote',
  /** invoke(CrewDispatchRequest): send the crew member; CrewDispatchResult. */
  crewRunsDispatch: 'crewRuns:dispatch',
  /** invoke(runId): Recall Pilot (no payout); CrewRecallResult. */
  crewRunsRecall: 'crewRuns:recall',
  /** main → renderer push: CrewRunsState when a run starts, lands, is recalled, or the roster changed. */
  crewRunsUpdated: 'crewRuns:updated',
  /** invoke: ChartLayerStatus[] (the optional user-built chart layers: FAA sectionals, open flightmaps; M4 Map phase 2). */
  mapChartLayers: 'map:chartLayers',
  /**
   * invoke(layer, z, x, y): one raster tile of a chart layer's local archive.
   * Main checks the layer id and that z/x/y are integers inside its zooms;
   * an empty array for a tile the archive doesn't hold; null when the layer is
   * unavailable or the arguments are invalid.
   */
  mapReadChartTile: 'map:readChartTile',
  /** invoke: the CrewTradeState (M6 item 4: the Economy tab's crew trading section). */
  crewTradeGet: 'crewTrade:get',
  /** invoke(CrewTradeRequest): the quote before you confirm; CrewTradeQuoteResult. */
  crewTradeQuote: 'crewTrade:quote',
  /** invoke(CrewTradeExecuteRequest): do the remote buy or sell confirmed at the quoted net; CrewTradeResult (quoteChanged carries the fresh quote). */
  crewTradeExecute: 'crewTrade:execute',
  /** main → renderer push: CrewTradeState when what the section shows changed. */
  crewTradeUpdated: 'crewTrade:updated',
  /** invoke: the SandboxState (M8 item 2: Settings → Sandbox, per career). */
  sandboxGet: 'sandbox:get',
  /** invoke(Partial<SandboxFlags>): turn sandbox options on or off (validated in main); returns SandboxSetResult (refused while a Crews load is active). */
  sandboxSet: 'sandbox:set',
  /** invoke: take one cash grant (the renderer confirms first); SandboxGrantResult. */
  sandboxGrant: 'sandbox:grant',
  /** main → renderer push: SandboxState whenever it changes. */
  sandboxUpdated: 'sandbox:updated',
  /** invoke(codes: string[]): MapPlace[] (where each known airport code is; unknown codes are left out). Read-only: the Map's crew, fleet and lab layers. */
  mapPlaces: 'map:places',
  /** invoke: the Tablet's Crews app (M9 3b): profile, crew and board; MpState ('off'/'sandbox' with nothing sent). */
  mpGetState: 'mp:getState',
  /** invoke(MpCrewCreateRequest): start a crew (main adds the base's name and position from airports.db); MpActionResult. */
  mpCreateCrew: 'mp:createCrew',
  /** invoke(inviteCode): join a crew; MpActionResult. */
  mpJoinCrew: 'mp:joinCrew',
  /** invoke: reveal the crew's invite code (only on REVEAL); MpInviteResult. */
  mpRevealInvite: 'mp:revealInvite',
  /** invoke: a new invite code (boss); MpInviteResult. */
  mpRotateInvite: 'mp:rotateInvite',
  /** invoke: leave the crew; MpActionResult. */
  mpLeaveCrew: 'mp:leaveCrew',
  /** invoke(playerId): remove a member (boss); MpActionResult. */
  mpKick: 'mp:kick',
  /** invoke(aircraftId): buy a crew-garage plane from the stash (boss); MpActionResult. */
  mpBuyGaragePlane: 'mp:buyGaragePlane',
  /** invoke(aircraftId): buy a personal MP plane from the wallet; MpActionResult. */
  mpBuyPlane: 'mp:buyPlane',
  /** invoke(hangarId): sell a bought MP plane; MpActionResult. */
  mpSellPlane: 'mp:sellPlane',
  /** invoke(lane): reroll an unstarted lane; MpActionResult. */
  mpSwapLane: 'mp:swapLane',
  /** invoke(text): crew-base search in airports.db (M9 3c; paved runway ≥ the class-4 minimum); MpBaseSearchState. Nothing is sent. */
  mpSearchBases: 'mp:searchBases',
  /** invoke(haulId): the airports a haul's drop may be, nearest first, with the seeded suggestion (M9 3c); MpDropOptionsState. */
  mpDropOptions: 'mp:dropOptions',
  /** invoke(MpSetDropRequest): choose a haul's drop (first member, or the boss on an unstarted haul); MpActionResult. */
  mpSetDrop: 'mp:setDrop',
  /** invoke(ReportInput): report a crew or another player to the operator (M9 3c); ReportResult. */
  mpReport: 'mp:report',
  /** invoke(MpTakeLoadRequest): take a load; MpActionResult. */
  mpTakeLoad: 'mp:takeLoad',
  /** invoke: put the player's own load back on the ramp; MpActionResult. */
  mpPutBack: 'mp:putBack',
  /** invoke(board): crew ranks (keyless read); MpCrewRanksState. */
  mpGetRanks: 'mp:getRanks',
  /** invoke(airportCode): who holds an airport in MP territory (keyless read); MpTerritoryState. */
  mpGetTerritory: 'mp:getTerritory',
  /** main → renderer push: MpState after the tracker picked up, delivered or returned the load (or online/remove-me cleared it). */
  mpUpdated: 'mp:updated',
  /** invoke: the EfbPortView (Settings → EFB: the port, whether the server listens, tablets connected). */
  efbPortGet: 'efbPort:get',
  /** invoke(port: number | string): a new port for the EFB server (validated in main; the server restarts on it); EfbPortResult. */
  efbPortSet: 'efbPort:set',
  /** main → renderer push: EfbPortView whenever it changes (listening, failed, a tablet connected). */
  efbPortUpdated: 'efbPort:updated',
  /** invoke: ImagesState (the pilot photo and aircraft images as data: URLs; M8 polish). */
  imagesGet: 'images:get',
  /** invoke(ImageTarget): main opens its file dialog, checks, shrinks and stores the image; ImageResult. No path crosses IPC. */
  imagesChoose: 'images:choose',
  /** invoke(ImageTarget): remove the image (back to the built-in fallback); ImageResult. */
  imagesRemove: 'images:remove',
  /** main → renderer push: ImagesState whenever an image was set or removed. */
  imagesUpdated: 'images:updated',
  /** invoke: AirspaceTilesStatus (is the bundled openAIP airspace overlay present; M4 item 4). */
  mapAirspaceStatus: 'map:airspaceStatus',
  /**
   * invoke(z, x, y): one Mapbox Vector Tile (uncompressed) of the bundled
   * airspace.pmtiles. Main checks that z/x/y are integers inside its zooms; an
   * empty array for a tile the archive doesn't hold; null when unavailable or
   * the arguments are invalid.
   */
  mapReadAirspaceTile: 'map:readAirspaceTile',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

/**
 * Offered when player.db failed its startup integrity check (deep dive §0
 * "Save data": a corrupt save offers a restore and keeps the damaged file).
 */
export interface DbRecoveryOffer {
  /** What the integrity check reported. */
  reason: string;
  /** The newest backup that passes the integrity check, or null when there is none. */
  backup: { fileName: string; takenAtMs: number } | null;
  /** Folder holding the backups (and, after a restore, the damaged file). */
  backupsDir: string;
}

/** Result of opening and migrating player.db at startup. */
export type DbStatus =
  | { ok: true; schemaVersion: number; path: string }
  | {
      ok: false;
      schemaVersion: number | null;
      path: string;
      error: string;
      /** Set when the file failed the integrity check: the restore the user can choose. */
      recovery: DbRecoveryOffer | null;
    };

/** What `db:restoreBackup` returns. On success the app relaunches straight away. */
export type DbRestoreResult =
  | { ok: true; restoredFrom: string; damagedCopy: string | null }
  | { ok: false; error: string };

/** Result of opening the shipped read-only airports.db (OurAirports data) at startup. */
export type AirportDataStatus =
  | {
      ok: true;
      path: string;
      schemaVersion: number;
      /** UTC date (YYYY-MM-DD) the OurAirports data was downloaded. */
      sourceDate: string;
      airportCount: number;
      runwayCount: number;
    }
  | { ok: false; path: string; error: string };

export interface AppInfo {
  /** App version from package.json. */
  version: string;
  /** Electron userData folder (where player.db lives). */
  userDataPath: string;
  db: DbStatus;
  airportData: AirportDataStatus;
}

/** Removes a listener added by one of the `on*` subscriptions. */
export type Unsubscribe = () => void;

/** The API the preload script exposes to the renderer as `window.smuggler`. */
export interface SmugglerApi {
  getAppInfo(): Promise<AppInfo>;
  /** Current sim status (pushes may have happened before the renderer subscribed). */
  getSimStatus(): Promise<SimStatus>;
  onSimStatus(listener: (status: SimStatus) => void): Unsubscribe;
  onTelemetry(listener: (sample: TelemetrySample) => void): Unsubscribe;
  /** Map tab (M4): whether the bundled basemap and glyphs are present. */
  getBasemapStatus(): Promise<BasemapStatus>;
  /** Map tab: a byte range of the bundled basemap.pmtiles (null when it is missing). */
  readBasemap(offset: number, length: number): Promise<Uint8Array | null>;
  /** Map tab: one bundled glyph range PBF (null when unknown or missing). */
  readGlyphs(fontstack: string, range: string): Promise<Uint8Array | null>;
  getBoard(): Promise<BoardState>;
  refreshBoard(): Promise<BoardState>;
  /** Set the Fleet Orders; the board rebuilds (free). Refused values leave the order unchanged. */
  setFleetOrders(order: FleetOrder): Promise<BoardState>;
  onBoardUpdated(listener: (state: BoardState) => void): Unsubscribe;
  getRun(): Promise<PublicRunState>;
  acceptRun(jobId: string, options?: RunAcceptOptions): Promise<PublicRunAcceptResult>;
  abandonRun(): Promise<PublicRunState>;
  onRunUpdated(listener: (state: PublicRunState) => void): Unsubscribe;
  /** Start the scripted first flight (its state comes back in RunState.tutorial). */
  startTutorial(): Promise<PublicTutorialStartResult>;
  /** The modifiers whose explainer this profile has seen (M3). */
  getModifierExplainersSeen(): Promise<ModifierId[]>;
  /** Record that a modifier's explainer was seen (it never shows again for this profile). */
  markModifierExplainerSeen(id: ModifierId): Promise<PublicRunState>;
  /** Answer the INCOMING CALL with this offer id (M3 divert calls). */
  answerDivert(offerId: string): Promise<PublicDivertResult>;
  /** Accept the divert offer with this id: new destination, cash × the multiplier. */
  acceptDivert(offerId: string): Promise<PublicDivertResult>;
  /** Decline the divert offer with this id (no penalty). */
  declineDivert(offerId: string): Promise<PublicDivertResult>;
  /** The logbook, newest first. */
  getLogbook(): Promise<LogbookRow[]>;
  onLogbookUpdated(listener: (rows: LogbookRow[]) => void): Unsubscribe;
  /** Restore player.db from the newest healthy backup (the user's choice in the recovery dialog). */
  restoreBackup(): Promise<DbRestoreResult>;
  /** Set the damaged player.db aside and restart into onboarding (recovery dialog, no healthy backup). */
  startNewCareer(): Promise<DbStartNewResult>;
  /** The career identity, or null when onboarding hasn't been done. */
  getCareerIdentity(): Promise<CareerIdentity | null>;
  /** Create the career (onboarding). */
  createCareer(input: CareerCreateInput): Promise<CareerCreateResult>;
  /** Switch the career mode (Settings → Career); applies from the next accepted job. */
  setCareerMode(mode: CareerMode): Promise<CareerModeResult>;
  /** Recognition of the sim's aircraft and the owned aircraft. */
  getAircraft(): Promise<AircraftState>;
  /** Assign the sim's current aircraft (title + livery, read in main) to a catalogue aircraft. */
  assignAircraft(catalogId: string): Promise<AircraftAssignResult>;
  /** Remove the assignment of the sim's current aircraft. */
  unassignAircraft(): Promise<AircraftAssignResult>;
  onAircraftUpdated(listener: (state: AircraftState) => void): Unsubscribe;
  /** Repair one part (or 'all') of an owned aircraft; cash pays the quoted cost. */
  repairAircraft(ownedId: string, scope: RepairScope): Promise<HangarResult>;
  /** Sell an owned aircraft at its resale value; crash debt is paid first. */
  sellAircraft(ownedId: string): Promise<HangarResult>;
  getSettings(): Promise<AppSettings>;
  /** Change settings; main validates the values. */
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  /** In-sim failures: the setting, the enabled events and any failure still set in the sim. */
  getFailures(): Promise<FailuresState>;
  /** "Clear failures": toggle back every failure the app set that the sim reports active. */
  clearFailures(): Promise<FailuresState>;
  onFailuresUpdated(listener: (state: FailuresState) => void): Unsubscribe;
  /** Hide the "possibly still active" failures notice (the player reloaded the flight or checked the sim). */
  dismissPossiblyActiveFailures(): Promise<FailuresState>;
  /** The Showroom: catalogue and custom aircraft by class, prices and where a purchase is parked. */
  getShowroom(): Promise<ShowroomState>;
  /** Buy a catalogue or custom aircraft at the current location (main computes the price). */
  buyAircraft(catalogId: string): Promise<BuyResult>;
  onShowroomUpdated(listener: (state: ShowroomState) => void): Unsubscribe;
  /** The sim's current TITLE and livery ("Detect from MSFS"). */
  detectAircraftTitle(): Promise<DetectedTitle>;
  /** Create a custom aircraft (no image until M8). */
  createCustomAircraft(input: CustomAircraftInput): Promise<CustomAircraftResult>;
  /** Delete a custom aircraft (only when none are owned). */
  deleteCustomAircraft(id: string): Promise<CustomAircraftResult>;
  /** Travel and Relocate: destinations, fares and fees (all computed in main). */
  getTravel(): Promise<TravelState>;
  /** Charter yourself to a discovered airport (never touches the sim). */
  charterTravel(destCode: string, options?: TravelOptions): Promise<TravelResult>;
  /** Ferry an owned parked aircraft to a discovered airport. */
  ferryAircraft(ownedId: string, destCode: string, options?: TravelOptions): Promise<TravelResult>;
  /** "Set up at home turf" (free; only when offered). */
  rescueHomeTurf(): Promise<TravelResult>;
  onTravelUpdated(listener: (state: TravelState) => void): Unsubscribe;
  /** The Loan app: lock, offer, open loan, cash and crash debt (all computed in main). */
  getLoan(): Promise<LoanState>;
  /** Take a loan of this many whole USD; the interest is charged once up front. */
  takeLoan(principalUsd: number): Promise<LoanResult>;
  /** Pay the open loan from cash: an amount, or 'all'. */
  payLoan(payment: LoanPayment): Promise<LoanResult>;
  onLoanUpdated(listener: (state: LoanState) => void): Unsubscribe;
  /** Reward cards: the offer waiting for a pick and the held cards (all computed in main). */
  getRewardCards(): Promise<RewardCardsState>;
  /** Pick one card of the open offer with that id (final). */
  pickRewardCard(offerId: string, cardId: string): Promise<RewardCardResult>;
  /** Use a saved card; the free aircraft card needs a catalogue id. */
  useRewardCard(heldId: string, catalogId?: string | null): Promise<RewardCardResult>;
  onRewardCardsUpdated(listener: (state: RewardCardsState) => void): Unsubscribe;
  /** The handler pager: messages newest first and the unread count. */
  getPager(): Promise<PagerState>;
  /** Mark these messages (or 'all') read. */
  markPagerRead(target: PagerReadTarget): Promise<PagerState>;
  onPagerUpdated(listener: (state: PagerState) => void): Unsubscribe;
  /** The Career tab's Journey timeline and achievements (all evaluated in main). */
  getJourney(): Promise<JourneyState>;
  onJourneyUpdated(listener: (state: JourneyState) => void): Unsubscribe;
  /** The patron special operations on offer (M3). */
  getSpecialOps(): Promise<SpecialOpsState>;
  /** ACCEPT NOW: take the operation with this id as the active run (same results as a board accept). */
  acceptSpecialOp(templateId: string, options?: RunAcceptOptions): Promise<PublicRunAcceptResult>;
  onSpecialOpsUpdated(listener: (state: SpecialOpsState) => void): Unsubscribe;
  /** Territory (M5): influence per airport and faction, holds, the break-away and the bonus (all computed in main). */
  getTerritory(): Promise<TerritoryState>;
  onTerritoryUpdated(listener: (state: TerritoryState) => void): Unsubscribe;
  /** The Crew tab (M6): the crew tree, candidates, wages and effects (all computed in main). */
  getCrew(): Promise<CrewState>;
  /** Hire a candidate of the current draw. */
  hireCrew(candidateId: string): Promise<CrewResult>;
  /** Let a crew member go (free, no refund). */
  fireCrew(memberId: string): Promise<CrewResult>;
  /** FIND NEW CANDIDATES for a rank. */
  rerollCrew(rank: CrewRank): Promise<CrewResult>;
  onCrewUpdated(listener: (state: CrewState) => void): Unsubscribe;
  /** The player's preferences (M8 Settings). */
  getPreferences(): Promise<UserPreferences>;
  /** Change preferences; main validates the values and returns the saved preferences. */
  setPreferences(patch: Partial<UserPreferences>): Promise<UserPreferences>;
  onPreferencesUpdated(listener: (prefs: UserPreferences) => void): Unsubscribe;
  /** Open the logs folder in the file manager. */
  openLogsFolder(): Promise<OpenLogsResult>;
  /** Write a renderer error to the log file. */
  reportRendererError(report: RendererErrorReport): Promise<void>;
  /** The What's New notes to show (versions not seen yet, newest first). */
  getWhatsNew(): Promise<WhatsNewState>;
  /** GOT IT: this app version's notes were seen. */
  dismissWhatsNew(): Promise<WhatsNewState>;
  /** The auto-updater's state. */
  getUpdateState(): Promise<UpdateState>;
  /** Check for an update now (ignored while checks are disabled). */
  checkForUpdates(): Promise<UpdateState>;
  onUpdateState(listener: (state: UpdateState) => void): Unsubscribe;
  /** Today's market here and the discovered fields (all prices computed in main, gated by Market Intel; M4). */
  getMarket(): Promise<MarketState>;
  /** One field's market as Market Intel allows; null when airports.db doesn't know the code. */
  getMarketAirport(code: string): Promise<MarketAirportView | null>;
  onMarketUpdated(listener: (state: MarketState) => void): Unsubscribe;
  /** The Online settings (M9): off by default; while off nothing leaves the machine. */
  getOnlineSettings(): Promise<OnlineSettingsView>;
  /** Change the Online settings; main validates the display name and server URL. */
  setOnlineSettings(patch: OnlineSettingsPatch): Promise<OnlineSettingsResult>;
  onOnlineUpdated(listener: (view: OnlineSettingsView) => void): Unsubscribe;
  /** The top of each leaderboard and the player's placement (M9 2a); 'off' while online is off. */
  getOnlineRanks(): Promise<RanksState>;
  /** Ask the server to delete everything about the player, then turn online off (M9 2a). */
  removeMeOnline(): Promise<RemoveMeResult>;
  /** The other players live in this map area (M9 2b); 'off' with nothing sent while online is off. */
  getLivePlayers(bbox: BBox): Promise<LiveViewState>;
  /** Share a completed flight's route (by its job id; main reads the logbook); one code per logbook entry. */
  shareRoute(jobId: string): Promise<ShareRouteResult>;
  /** Look a route code up: the route and its standings. */
  lookupRoute(code: string): Promise<RouteLookupState>;
  /** Routes this player shared or flew. */
  getMyRoutes(): Promise<MyRoutesState>;
  /** FLY THIS ROUTE: only the code crosses; main re-reads the route and builds this career's job. */
  importRoute(code: string): Promise<ImportRouteState>;
  /** Takes the pinned shared route off the Missions board. */
  dismissImportedRoute(): Promise<BoardState>;
  /** The Cargo tab: holds, stashes, buying here and the dispatch lists (all computed in main; M4 item 3). */
  getCargo(): Promise<CargoView>;
  /** Buy units of a good here into an owned aircraft parked here. */
  buyCargo(ownedAircraftId: string, commodityId: string, units: number): Promise<CargoResult>;
  /** Move units from the stash here into the aircraft's hold. */
  loadCargo(ownedAircraftId: string, commodityId: string, units: number): Promise<CargoResult>;
  /** Move units from the aircraft's hold into the stash here. */
  unloadCargo(ownedAircraftId: string, commodityId: string, units: number): Promise<CargoResult>;
  /** Fly the hold to a discovered buyer yourself (it becomes your active run). */
  dispatchCargo(ownedAircraftId: string, destCode: string, options?: TradeRunOptions): Promise<TradeRunResult>;
  onCargoUpdated(listener: (view: CargoView) => void): Unsubscribe;
  /** Map tab (M4 Map 2): which airports are discovered and the active job's overlay (computed in main). */
  getMapLayers(): Promise<MapLayersState>;
  /** Map tab: the airport panel of one map airport by ident (Market Intel gated in main); null when unknown. */
  getMapAirport(ident: string): Promise<MapAirportPanel | null>;
  onMapUpdated(listener: (state: MapLayersState) => void): Unsubscribe;
  /** The Finances app (M7): net worth, cash flow, history, records and the latest ledger rows (all computed in main). */
  getFinances(): Promise<FinancesState>;
  /** The Map tab's terrain tiles (M4 item 4): are they bundled and readable. */
  getTerrainStatus(): Promise<TerrainTilesStatus>;
  /** One terrain tile's PNG bytes; empty when the archive has no such tile; null when unavailable or invalid. */
  readTerrainTile(z: number, x: number, y: number): Promise<Uint8Array | null>;
  /** The rivals (M5): who the career faces, their attitude and the airports they hold (all computed in main). */
  getRivals(): Promise<RivalsState>;
  onRivalsUpdated(listener: (state: RivalsState) => void): Unsubscribe;
  /** The Lab tab and the Safehouses app (M7 item 1; all computed and checked in main). */
  getLabs(): Promise<LabsView>;
  buildLab(line: LabLine): Promise<LabResult>;
  upgradeLab(labId: string): Promise<LabResult>;
  pauseLab(labId: string): Promise<LabResult>;
  resumeLab(labId: string): Promise<LabResult>;
  relocateLab(labId: string, destCode: string): Promise<LabResult>;
  demolishLab(labId: string): Promise<LabResult>;
  buySafehouse(): Promise<SafehouseResult>;
  sellSafehouse(safehouseId: string): Promise<SafehouseResult>;
  onLabsUpdated(listener: (view: LabsView) => void): Unsubscribe;
  /** Crew dispatch runs (M6 item 3): in flight, settled, and the roster for the picker (all computed in main). */
  getCrewRuns(): Promise<CrewRunsState>;
  /** The estimate of a crew dispatch (pickup leg, ETA, interception chance, the 75/25 split at today's price). */
  quoteCrewRun(request: CrewDispatchRequest): Promise<CrewRunQuoteResult>;
  /** Send a crew member with an aircraft's hold (or a stash loaded into an aircraft parked there) to a discovered buyer. */
  dispatchCrewRun(request: CrewDispatchRequest): Promise<CrewDispatchResult>;
  /** Recall Pilot: the run ends now with no payout; the goods stay in the hold. */
  recallCrewRun(runId: string): Promise<CrewRecallResult>;
  onCrewRunsUpdated(listener: (state: CrewRunsState) => void): Unsubscribe;
  /** The Map tab's optional chart layers (M4 Map phase 2): which local chart archives are present. */
  getChartLayers(): Promise<ChartLayerStatus[]>;
  /** One chart tile's bytes; empty when the archive has no such tile; null when unavailable or invalid. */
  readChartTile(layer: ChartLayerId, z: number, x: number, y: number): Promise<Uint8Array | null>;
  /** Remote crew trading (M6 item 4): who can trade where, today's goods and holds (all computed in main). */
  getCrewTrade(): Promise<CrewTradeState>;
  /** The numbers of a remote buy or sell (price, commission, net) before you confirm it. */
  quoteCrewTrade(request: CrewTradeRequest): Promise<CrewTradeQuoteResult>;
  /** Do a remote buy or sell (main checks everything again). */
  executeCrewTrade(request: CrewTradeExecuteRequest): Promise<CrewTradeResult>;
  onCrewTradeUpdated(listener: (state: CrewTradeState) => void): Unsubscribe;
  /** Settings → Sandbox (M8 item 2): the career's sandbox options. */
  getSandbox(): Promise<SandboxState>;
  /** Change sandbox options (main validates; only the known flags, as booleans). */
  setSandbox(patch: Partial<SandboxFlags>): Promise<SandboxSetResult>;
  /** Take one sandbox cash grant (confirm in the UI first). */
  takeSandboxGrant(): Promise<SandboxGrantResult>;
  onSandboxUpdated(listener: (state: SandboxState) => void): Unsubscribe;
  /** Map tab player layers (deep dive §12): the positions of airport codes (crew stations, parked aircraft, labs); unknown codes left out. */
  getMapPlaces(codes: string[]): Promise<MapPlace[]>;
  /** The Tablet's Crews app (M9 3b; opt-in, online only): profile, crew and board as main rebuilt them. */
  getMpState(): Promise<MpState>;
  createMpCrew(input: MpCrewCreateRequest): Promise<MpActionResult>;
  joinMpCrew(inviteCode: string): Promise<MpActionResult>;
  revealMpInvite(): Promise<MpInviteResult>;
  rotateMpInvite(): Promise<MpInviteResult>;
  leaveMpCrew(): Promise<MpActionResult>;
  kickMpMember(playerId: string): Promise<MpActionResult>;
  buyMpGaragePlane(aircraftId: string): Promise<MpActionResult>;
  buyMpPlane(aircraftId: string): Promise<MpActionResult>;
  sellMpPlane(hangarId: number): Promise<MpActionResult>;
  swapMpLane(lane: MpLaneId): Promise<MpActionResult>;
  /** Crew-base search (airports.db, main; nothing is sent). */
  searchMpBases(text: string): Promise<MpBaseSearchState>;
  getMpDropOptions(haulId: number): Promise<MpDropOptionsState>;
  setMpDrop(request: MpSetDropRequest): Promise<MpActionResult>;
  /** Report a crew or another player (stored for the operator; no automatic action). */
  reportMp(report: ReportInput): Promise<ReportResult>;
  takeMpLoad(request: MpTakeLoadRequest): Promise<MpActionResult>;
  putBackMpLoad(): Promise<MpActionResult>;
  getMpCrewRanks(board: MpCrewRankBoard): Promise<MpCrewRanksState>;
  getMpTerritory(airportCode: string): Promise<MpTerritoryState>;
  onMpUpdated(listener: (state: MpState) => void): Unsubscribe;
  /** Settings → EFB: the EFB server's port and state. */
  getEfbPort(): Promise<EfbPortView>;
  /** A new EFB port (1024–65535; main validates it and restarts the server on it). */
  setEfbPort(port: number | string): Promise<EfbPortResult>;
  onEfbPortUpdated(listener: (view: EfbPortView) => void): Unsubscribe;
  /** Pilot photo and aircraft images (M8 polish): data: URLs only; they never go online. */
  getImages(): Promise<ImagesState>;
  /** SET PHOTO / SET IMAGE: main's file dialog picks the file; main validates and stores it. */
  chooseImage(target: ImageTarget): Promise<ImageResult>;
  /** REMOVE PHOTO / REMOVE IMAGE. */
  removeImage(target: ImageTarget): Promise<ImageResult>;
  onImagesUpdated(listener: (state: ImagesState) => void): Unsubscribe;
  /** The Map tab's openAIP airspace overlay (M4 item 4): is the bundled archive present. */
  getAirspaceStatus(): Promise<AirspaceTilesStatus>;
  /** One airspace vector tile (MVT bytes); empty when the archive has no such tile; null when unavailable or invalid. */
  readAirspaceTile(z: number, x: number, y: number): Promise<Uint8Array | null>;
}

/** Key under which the preload script exposes the API on `window`. */
export const PRELOAD_API_KEY = 'smuggler';
