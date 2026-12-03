import {
  IPC_CHANNELS,
  PRELOAD_API_KEY,
  SANDBOX_FLAG_KEYS,
  type AircraftAssignResult,
  type AircraftState,
  type AppInfo,
  type AppSettings,
  type AirspaceTilesStatus,
  type BasemapStatus,
  type TerrainTilesStatus,
  type ChartLayerStatus,
  type BoardState,
  type BuyResult,
  type CargoResult,
  type CargoView,
  type TradeRunResult,
  type CustomAircraftResult,
  type CrewResult,
  type CrewState,
  type CrewDispatchRequest,
  type CrewDispatchResult,
  type CrewRecallResult,
  type CrewRunQuoteResult,
  type CrewRunsState,
  type CrewTradeQuoteResult,
  type CrewTradeRequest,
  type CrewTradeResult,
  type CrewTradeState,
  type SandboxGrantResult,
  type SandboxSetResult,
  type EfbPortResult,
  type EfbPortView,
  type SandboxState,
  type DetectedTitle,
  type ShowroomState,
  type CareerCreateResult,
  type CareerModeResult,
  type CareerIdentity,
  type DbRestoreResult,
  type DbStartNewResult,
  type FailuresState,
  type FinancesState,
  type HangarResult,
  type JourneyState,
  type LoanResult,
  type LoanState,
  type LogbookRow,
  type MarketAirportView,
  type MarketState,
  type OnlineSettingsPatch,
  type OnlineSettingsResult,
  type OnlineSettingsView,
  type RanksState,
  type LiveViewState,
  type ImportRouteState,
  type MyRoutesState,
  type RouteLookupState,
  type ShareRouteResult,
  type RemoveMeResult,
  type MapAirportPanel,
  type MapLayersState,
  type MapPlace,
  type PagerState,
  type RewardCardResult,
  type RewardCardsState,
  type PublicDivertResult,
  type PublicRunAcceptResult,
  type PublicRunState,
  type PublicTutorialStartResult,
  type ModifierId,
  type SimStatus,
  type SmugglerApi,
  type SpecialOpsState,
  type TelemetrySample,
  type RivalsState,
  type LabResult,
  type LabsView,
  type SafehouseResult,
  type TerritoryState,
  type TravelResult,
  type TravelState,
  PREFERENCE_KEYS,
  type OpenLogsResult,
  type UpdateState,
  type UserPreferences,
  type WhatsNewState,
  type MpActionResult,
  type MpBaseSearchState,
  type MpCrewRanksState,
  type MpDropOptionsState,
  type MpInviteResult,
  type MpState,
  type MpTerritoryState,
  type ImageResult,
  type ImagesState,
  type ImageTarget,
  type ReportResult,
} from '@smuggler/shared';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

/** Subscribes to a main → renderer push channel; returns the unsubscribe function. */
function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  // The IpcRendererEvent is dropped so the renderer never gets a handle to ipcRenderer.
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

// The only bridge between renderer and main. Exposes a narrow typed API; the
// renderer never gets ipcRenderer itself (contextIsolation + sandbox are on).
const api: SmugglerApi = {
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.appGetInfo) as Promise<AppInfo>,
  getSimStatus: () => ipcRenderer.invoke(IPC_CHANNELS.simGetStatus) as Promise<SimStatus>,
  onSimStatus: (listener) => subscribe<SimStatus>(IPC_CHANNELS.simStatus, listener),
  onTelemetry: (listener) => subscribe<TelemetrySample>(IPC_CHANNELS.simTelemetry, listener),
  // Map tab (M4): the bundled basemap and glyphs. Only numbers / strings cross the bridge; main validates them.
  getBasemapStatus: () => ipcRenderer.invoke(IPC_CHANNELS.mapBasemapStatus) as Promise<BasemapStatus>,
  readBasemap: (offset, length) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.mapReadBasemap,
      typeof offset === 'number' ? offset : null,
      typeof length === 'number' ? length : null,
    ) as Promise<Uint8Array | null>,
  readGlyphs: (fontstack, range) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.mapReadGlyphs,
      typeof fontstack === 'string' ? fontstack : null,
      typeof range === 'string' ? range : null,
    ) as Promise<Uint8Array | null>,
  getBoard: () => ipcRenderer.invoke(IPC_CHANNELS.boardGet) as Promise<BoardState>,
  refreshBoard: () => ipcRenderer.invoke(IPC_CHANNELS.boardRefresh) as Promise<BoardState>,
  // Only 'any' or a number crosses the bridge; main checks it is a selectable order.
  setFleetOrders: (order) =>
    ipcRenderer.invoke(IPC_CHANNELS.boardSetFleetOrders, order === 'any' || typeof order === 'number' ? order : null) as Promise<BoardState>,
  onBoardUpdated: (listener) => subscribe<BoardState>(IPC_CHANNELS.boardUpdated, listener),
  getRun: () => ipcRenderer.invoke(IPC_CHANNELS.runGet) as Promise<PublicRunState>,
  acceptRun: (jobId, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.runAccept, jobId, { force: options?.force === true, confirmRent: options?.confirmRent === true }) as Promise<PublicRunAcceptResult>,
  abandonRun: () => ipcRenderer.invoke(IPC_CHANNELS.runAbandon) as Promise<PublicRunState>,
  onRunUpdated: (listener) => subscribe<PublicRunState>(IPC_CHANNELS.runUpdated, listener),
  startTutorial: () => ipcRenderer.invoke(IPC_CHANNELS.tutorialStart) as Promise<PublicTutorialStartResult>,
  getModifierExplainersSeen: () => ipcRenderer.invoke(IPC_CHANNELS.modifierExplainersSeen) as Promise<ModifierId[]>,
  // Only a string crosses the bridge; main checks it is a known modifier id.
  markModifierExplainerSeen: (id) =>
    ipcRenderer.invoke(IPC_CHANNELS.modifierMarkExplainerSeen, typeof id === 'string' ? id : null) as Promise<PublicRunState>,
  // Divert calls (M3): only the offer id string crosses the bridge; main checks it names the open call.
  answerDivert: (offerId) => ipcRenderer.invoke(IPC_CHANNELS.divertAnswer, typeof offerId === 'string' ? offerId : null) as Promise<PublicDivertResult>,
  acceptDivert: (offerId) => ipcRenderer.invoke(IPC_CHANNELS.divertAccept, typeof offerId === 'string' ? offerId : null) as Promise<PublicDivertResult>,
  declineDivert: (offerId) => ipcRenderer.invoke(IPC_CHANNELS.divertDecline, typeof offerId === 'string' ? offerId : null) as Promise<PublicDivertResult>,
  getLogbook: () => ipcRenderer.invoke(IPC_CHANNELS.logbookList) as Promise<LogbookRow[]>,
  onLogbookUpdated: (listener) => subscribe<LogbookRow[]>(IPC_CHANNELS.logbookUpdated, listener),
  restoreBackup: () => ipcRenderer.invoke(IPC_CHANNELS.dbRestoreBackup) as Promise<DbRestoreResult>,
  startNewCareer: () => ipcRenderer.invoke(IPC_CHANNELS.dbStartNewCareer) as Promise<DbStartNewResult>,
  getCareerIdentity: () => ipcRenderer.invoke(IPC_CHANNELS.careerGetIdentity) as Promise<CareerIdentity | null>,
  // Only the five input fields cross the bridge; main validates them again.
  createCareer: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.careerCreate, {
      factionId: input.factionId,
      mode: input.mode,
      pilotName: input.pilotName,
      callsign: input.callsign,
      portraitId: input.portraitId,
    }) as Promise<CareerCreateResult>,
  // Only the mode string crosses the bridge; main validates it again.
  setCareerMode: (mode) => ipcRenderer.invoke(IPC_CHANNELS.careerSetMode, typeof mode === 'string' ? mode : null) as Promise<CareerModeResult>,
  getAircraft: () => ipcRenderer.invoke(IPC_CHANNELS.aircraftGet) as Promise<AircraftState>,
  // Only the catalogue id crosses the bridge; main reads the title and livery from the sim.
  assignAircraft: (catalogId) => ipcRenderer.invoke(IPC_CHANNELS.aircraftAssign, catalogId) as Promise<AircraftAssignResult>,
  unassignAircraft: () => ipcRenderer.invoke(IPC_CHANNELS.aircraftUnassign) as Promise<AircraftAssignResult>,
  onAircraftUpdated: (listener) => subscribe<AircraftState>(IPC_CHANNELS.aircraftUpdated, listener),
  // Only the owned id and the part cross the bridge; main validates both and computes every amount.
  repairAircraft: (ownedId, scope) => ipcRenderer.invoke(IPC_CHANNELS.aircraftRepair, ownedId, scope) as Promise<HangarResult>,
  sellAircraft: (ownedId) => ipcRenderer.invoke(IPC_CHANNELS.aircraftSell, ownedId) as Promise<HangarResult>,
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.settingsGet) as Promise<AppSettings>,
  // Only the known setting crosses the bridge, as a boolean; main validates it again.
  setSettings: (patch) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.settingsSet,
      patch.realisticFailures === undefined ? {} : { realisticFailures: patch.realisticFailures === true },
    ) as Promise<AppSettings>,
  getFailures: () => ipcRenderer.invoke(IPC_CHANNELS.failuresGet) as Promise<FailuresState>,
  clearFailures: () => ipcRenderer.invoke(IPC_CHANNELS.failuresClear) as Promise<FailuresState>,
  onFailuresUpdated: (listener) => subscribe<FailuresState>(IPC_CHANNELS.failuresUpdated, listener),
  dismissPossiblyActiveFailures: () => ipcRenderer.invoke(IPC_CHANNELS.failuresDismissPossiblyActive) as Promise<FailuresState>,
  getShowroom: () => ipcRenderer.invoke(IPC_CHANNELS.showroomGet) as Promise<ShowroomState>,
  // Only the catalogue id crosses the bridge; main computes the price and the location.
  buyAircraft: (catalogId) => ipcRenderer.invoke(IPC_CHANNELS.showroomBuy, catalogId) as Promise<BuyResult>,
  onShowroomUpdated: (listener) => subscribe<ShowroomState>(IPC_CHANNELS.showroomUpdated, listener),
  detectAircraftTitle: () => ipcRenderer.invoke(IPC_CHANNELS.customAircraftDetect) as Promise<DetectedTitle>,
  // Only the form fields cross the bridge; main validates them again and computes the price.
  createCustomAircraft: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.customAircraftCreate, {
      name: input.name,
      msfsTitle: input.msfsTitle,
      class: input.class,
      cargoKg: input.cargoKg,
      cruiseKt: input.cruiseKt,
      rangeNm: input.rangeNm,
      minRunwayFt: input.minRunwayFt,
    }) as Promise<CustomAircraftResult>,
  deleteCustomAircraft: (id) => ipcRenderer.invoke(IPC_CHANNELS.customAircraftDelete, id) as Promise<CustomAircraftResult>,
  getTravel: () => ipcRenderer.invoke(IPC_CHANNELS.travelGet) as Promise<TravelState>,
  // Only codes, the owned id and the ANYWAY flag cross the bridge; main computes every fare and fee.
  charterTravel: (destCode, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.travelCharter, destCode, { confirmOutsideRegions: options?.confirmOutsideRegions === true }) as Promise<TravelResult>,
  ferryAircraft: (ownedId, destCode, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.travelFerry, ownedId, destCode, { confirmOutsideRegions: options?.confirmOutsideRegions === true }) as Promise<TravelResult>,
  rescueHomeTurf: () => ipcRenderer.invoke(IPC_CHANNELS.travelRescue) as Promise<TravelResult>,
  onTravelUpdated: (listener) => subscribe<TravelState>(IPC_CHANNELS.travelUpdated, listener),
  getLoan: () => ipcRenderer.invoke(IPC_CHANNELS.loanGet) as Promise<LoanState>,
  // Only a number (or 'all') crosses the bridge; main checks every rule and computes what is owed.
  takeLoan: (principalUsd) => ipcRenderer.invoke(IPC_CHANNELS.loanTake, typeof principalUsd === 'number' ? principalUsd : Number.NaN) as Promise<LoanResult>,
  payLoan: (payment) => ipcRenderer.invoke(IPC_CHANNELS.loanPay, payment === 'all' ? 'all' : typeof payment === 'number' ? payment : Number.NaN) as Promise<LoanResult>,
  onLoanUpdated: (listener) => subscribe<LoanState>(IPC_CHANNELS.loanUpdated, listener),
  getRewardCards: () => ipcRenderer.invoke(IPC_CHANNELS.cardsGet) as Promise<RewardCardsState>,
  // Only ids cross the bridge; main checks the offer, the card and every rule, and computes every amount.
  pickRewardCard: (offerId, cardId) =>
    ipcRenderer.invoke(IPC_CHANNELS.cardsPick, typeof offerId === 'string' ? offerId : '', typeof cardId === 'string' ? cardId : '') as Promise<RewardCardResult>,
  useRewardCard: (heldId, catalogId) =>
    ipcRenderer.invoke(IPC_CHANNELS.cardsUse, typeof heldId === 'string' ? heldId : '', typeof catalogId === 'string' ? catalogId : null) as Promise<RewardCardResult>,
  onRewardCardsUpdated: (listener) => subscribe<RewardCardsState>(IPC_CHANNELS.cardsUpdated, listener),
  getPager: () => ipcRenderer.invoke(IPC_CHANNELS.pagerGet) as Promise<PagerState>,
  // Only 'all' or an array of whole-number ids crosses the bridge; main checks it again.
  markPagerRead: (target) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.pagerMarkRead,
      target === 'all' ? 'all' : Array.isArray(target) ? target.filter((id) => Number.isInteger(id)) : [],
    ) as Promise<PagerState>,
  onPagerUpdated: (listener) => subscribe<PagerState>(IPC_CHANNELS.pagerUpdated, listener),
  getJourney: () => ipcRenderer.invoke(IPC_CHANNELS.journeyGet) as Promise<JourneyState>,
  onJourneyUpdated: (listener) => subscribe<JourneyState>(IPC_CHANNELS.journeyUpdated, listener),
  getSpecialOps: () => ipcRenderer.invoke(IPC_CHANNELS.opsList) as Promise<SpecialOpsState>,
  // Only a string id and literal booleans cross the bridge; main checks the id is on offer.
  acceptSpecialOp: (templateId, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.opsAccept, typeof templateId === 'string' ? templateId : '', {
      force: options?.force === true,
      confirmRent: options?.confirmRent === true,
    }) as Promise<PublicRunAcceptResult>,
  onSpecialOpsUpdated: (listener) => subscribe<SpecialOpsState>(IPC_CHANNELS.opsUpdated, listener),
  getTerritory: () => ipcRenderer.invoke(IPC_CHANNELS.territoryGet) as Promise<TerritoryState>,
  onTerritoryUpdated: (listener) => subscribe<TerritoryState>(IPC_CHANNELS.territoryUpdated, listener),
  getRivals: () => ipcRenderer.invoke(IPC_CHANNELS.rivalsGet) as Promise<RivalsState>,
  onRivalsUpdated: (listener) => subscribe<RivalsState>(IPC_CHANNELS.rivalsUpdated, listener),
  // Labs (M7): only a line number or id/code strings cross the bridge; main checks every rule.
  getLabs: () => ipcRenderer.invoke(IPC_CHANNELS.labsGet) as Promise<LabsView>,
  buildLab: (line) => ipcRenderer.invoke(IPC_CHANNELS.labsBuild, line === 1 || line === 2 || line === 3 || line === 4 ? line : null) as Promise<LabResult>,
  upgradeLab: (labId) => ipcRenderer.invoke(IPC_CHANNELS.labsUpgrade, typeof labId === 'string' ? labId : '') as Promise<LabResult>,
  pauseLab: (labId) => ipcRenderer.invoke(IPC_CHANNELS.labsPause, typeof labId === 'string' ? labId : '') as Promise<LabResult>,
  resumeLab: (labId) => ipcRenderer.invoke(IPC_CHANNELS.labsResume, typeof labId === 'string' ? labId : '') as Promise<LabResult>,
  relocateLab: (labId, destCode) =>
    ipcRenderer.invoke(IPC_CHANNELS.labsRelocate, typeof labId === 'string' ? labId : '', typeof destCode === 'string' ? destCode : '') as Promise<LabResult>,
  demolishLab: (labId) => ipcRenderer.invoke(IPC_CHANNELS.labsDemolish, typeof labId === 'string' ? labId : '') as Promise<LabResult>,
  buySafehouse: () => ipcRenderer.invoke(IPC_CHANNELS.labsSafehouseBuy) as Promise<SafehouseResult>,
  sellSafehouse: (safehouseId) => ipcRenderer.invoke(IPC_CHANNELS.labsSafehouseSell, typeof safehouseId === 'string' ? safehouseId : '') as Promise<SafehouseResult>,
  onLabsUpdated: (listener) => subscribe<LabsView>(IPC_CHANNELS.labsUpdated, listener),
  getCrew: () => ipcRenderer.invoke(IPC_CHANNELS.crewGet) as Promise<CrewState>,
  // Only an id string or a rank number crosses the bridge; main checks the draw, the slots and cash.
  hireCrew: (candidateId) => ipcRenderer.invoke(IPC_CHANNELS.crewHire, typeof candidateId === 'string' ? candidateId : '') as Promise<CrewResult>,
  fireCrew: (memberId) => ipcRenderer.invoke(IPC_CHANNELS.crewFire, typeof memberId === 'string' ? memberId : '') as Promise<CrewResult>,
  rerollCrew: (rank) => ipcRenderer.invoke(IPC_CHANNELS.crewReroll, rank === 1 || rank === 2 || rank === 3 ? rank : null) as Promise<CrewResult>,
  onCrewUpdated: (listener) => subscribe<CrewState>(IPC_CHANNELS.crewUpdated, listener),
  // M8 Settings: only the known keys cross the bridge, as plain values; main validates every one again.
  getPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.prefsGet) as Promise<UserPreferences>,
  setPreferences: (patch) => ipcRenderer.invoke(IPC_CHANNELS.prefsSet, preferencesPatchOf(patch)) as Promise<UserPreferences>,
  onPreferencesUpdated: (listener) => subscribe<UserPreferences>(IPC_CHANNELS.prefsUpdated, listener),
  openLogsFolder: () => ipcRenderer.invoke(IPC_CHANNELS.logsOpenFolder) as Promise<OpenLogsResult>,
  // Only strings cross the bridge; main checks the shape again, cuts long fields and masks personal data.
  reportRendererError: (report) =>
    ipcRenderer.invoke(IPC_CHANNELS.logsReportError, {
      kind: report.kind === 'unhandledrejection' ? 'unhandledrejection' : 'error',
      message: String(report.message),
      stack: typeof report.stack === 'string' ? report.stack : null,
      source: typeof report.source === 'string' ? report.source : null,
    }) as Promise<void>,
  getWhatsNew: () => ipcRenderer.invoke(IPC_CHANNELS.whatsNewGet) as Promise<WhatsNewState>,
  dismissWhatsNew: () => ipcRenderer.invoke(IPC_CHANNELS.whatsNewDismiss) as Promise<WhatsNewState>,
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.updaterGet) as Promise<UpdateState>,
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.updaterCheck) as Promise<UpdateState>,
  onUpdateState: (listener) => subscribe<UpdateState>(IPC_CHANNELS.updaterUpdated, listener),
  getMarket: () => ipcRenderer.invoke(IPC_CHANNELS.marketGet) as Promise<MarketState>,
  // Only a string code crosses the bridge; main resolves it and gates what it shows.
  getMarketAirport: (code) => ipcRenderer.invoke(IPC_CHANNELS.marketAirport, typeof code === 'string' ? code : '') as Promise<MarketAirportView | null>,
  onMarketUpdated: (listener) => subscribe<MarketState>(IPC_CHANNELS.marketUpdated, listener),
  getOnlineSettings: () => ipcRenderer.invoke(IPC_CHANNELS.onlineGetSettings) as Promise<OnlineSettingsView>,
  // Only the four known settings cross the bridge, as booleans or strings; main validates them again.
  setOnlineSettings: (patch) => {
    const clean: OnlineSettingsPatch = {};
    if (typeof patch.enabled === 'boolean') clean.enabled = patch.enabled;
    if (typeof patch.shareLocation === 'boolean') clean.shareLocation = patch.shareLocation;
    if (typeof patch.displayName === 'string') clean.displayName = patch.displayName;
    if (typeof patch.serverUrl === 'string') clean.serverUrl = patch.serverUrl;
    return ipcRenderer.invoke(IPC_CHANNELS.onlineSetSettings, clean) as Promise<OnlineSettingsResult>;
  },
  onOnlineUpdated: (listener) => subscribe<OnlineSettingsView>(IPC_CHANNELS.onlineUpdated, listener),
  getOnlineRanks: () => ipcRenderer.invoke(IPC_CHANNELS.onlineGetRanks) as Promise<RanksState>,
  removeMeOnline: () => ipcRenderer.invoke(IPC_CHANNELS.onlineRemoveMe) as Promise<RemoveMeResult>,
  // Only four numbers cross the bridge; main checks and normalises them (online-ipc.ts).
  getLivePlayers: (bbox) =>
    ipcRenderer.invoke(IPC_CHANNELS.onlineLivePlayers, { west: Number(bbox.west), south: Number(bbox.south), east: Number(bbox.east), north: Number(bbox.north) }) as Promise<LiveViewState>,
  // Only a job id or a code string crosses; main validates both (online-ipc.ts).
  shareRoute: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.onlineShareRoute, typeof jobId === 'string' ? jobId : '') as Promise<ShareRouteResult>,
  lookupRoute: (code) => ipcRenderer.invoke(IPC_CHANNELS.onlineLookupRoute, typeof code === 'string' ? code : '') as Promise<RouteLookupState>,
  getMyRoutes: () => ipcRenderer.invoke(IPC_CHANNELS.onlineMyRoutes) as Promise<MyRoutesState>,
  importRoute: (code) => ipcRenderer.invoke(IPC_CHANNELS.onlineImportRoute, typeof code === 'string' ? code : '') as Promise<ImportRouteState>,
  dismissImportedRoute: () => ipcRenderer.invoke(IPC_CHANNELS.boardDismissImported) as Promise<BoardState>,
  getCargo: () => ipcRenderer.invoke(IPC_CHANNELS.cargoGet) as Promise<CargoView>,
  // Only ids, codes, unit counts and literal booleans cross the bridge; main checks each (cargo-ipc.ts).
  buyCargo: (ownedId, commodityId, units) => ipcRenderer.invoke(IPC_CHANNELS.cargoBuy, ownedId, commodityId, units) as Promise<CargoResult>,
  loadCargo: (ownedId, commodityId, units) => ipcRenderer.invoke(IPC_CHANNELS.cargoLoad, ownedId, commodityId, units) as Promise<CargoResult>,
  unloadCargo: (ownedId, commodityId, units) => ipcRenderer.invoke(IPC_CHANNELS.cargoUnload, ownedId, commodityId, units) as Promise<CargoResult>,
  dispatchCargo: (ownedId, destCode, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.cargoDispatch, ownedId, destCode, {
      flyAnyway: options?.flyAnyway === true,
      force: options?.force === true,
      smuggler: options?.smuggler === true,
    }) as Promise<TradeRunResult>,
  onCargoUpdated: (listener) => subscribe<CargoView>(IPC_CHANNELS.cargoUpdated, listener),
  // Map tab (M4 Map 2): only an airport ident crosses the bridge; main builds every marker, panel and overlay.
  getMapLayers: () => ipcRenderer.invoke(IPC_CHANNELS.mapLayers) as Promise<MapLayersState>,
  getMapAirport: (ident) => ipcRenderer.invoke(IPC_CHANNELS.mapAirport, typeof ident === 'string' ? ident : '') as Promise<MapAirportPanel | null>,
  onMapUpdated: (listener) => subscribe<MapLayersState>(IPC_CHANNELS.mapUpdated, listener),
  getFinances: () => ipcRenderer.invoke(IPC_CHANNELS.financesGet) as Promise<FinancesState>,
  // Map tab terrain (M4 item 4): only numbers cross the bridge; main validates them.
  getTerrainStatus: () => ipcRenderer.invoke(IPC_CHANNELS.mapTerrainStatus) as Promise<TerrainTilesStatus>,
  readTerrainTile: (z, x, y) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.mapReadTerrainTile,
      typeof z === 'number' ? z : null,
      typeof x === 'number' ? x : null,
      typeof y === 'number' ? y : null,
    ) as Promise<Uint8Array | null>,
  // Crew dispatch runs (M6 item 3): only ids and codes cross the bridge; main resolves and checks everything (crew-run-ipc.ts).
  getCrewRuns: () => ipcRenderer.invoke(IPC_CHANNELS.crewRunsGet) as Promise<CrewRunsState>,
  quoteCrewRun: (request) => ipcRenderer.invoke(IPC_CHANNELS.crewRunsQuote, crewRequestOf(request)) as Promise<CrewRunQuoteResult>,
  dispatchCrewRun: (request) => ipcRenderer.invoke(IPC_CHANNELS.crewRunsDispatch, crewRequestOf(request)) as Promise<CrewDispatchResult>,
  recallCrewRun: (runId) => ipcRenderer.invoke(IPC_CHANNELS.crewRunsRecall, typeof runId === 'string' ? runId : '') as Promise<CrewRecallResult>,
  onCrewRunsUpdated: (listener) => subscribe<CrewRunsState>(IPC_CHANNELS.crewRunsUpdated, listener),
  // Map tab chart layers (M4 Map phase 2): a layer id string and numbers only; main validates them.
  getChartLayers: () => ipcRenderer.invoke(IPC_CHANNELS.mapChartLayers) as Promise<ChartLayerStatus[]>,
  readChartTile: (layer, z, x, y) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.mapReadChartTile,
      typeof layer === 'string' ? layer : null,
      typeof z === 'number' ? z : null,
      typeof x === 'number' ? x : null,
      typeof y === 'number' ? y : null,
    ) as Promise<Uint8Array | null>,
  // Remote crew trading (M6 item 4): ids, the side and the units only; main resolves and checks everything (crew-trade-ipc.ts).
  getCrewTrade: () => ipcRenderer.invoke(IPC_CHANNELS.crewTradeGet) as Promise<CrewTradeState>,
  quoteCrewTrade: (request) => ipcRenderer.invoke(IPC_CHANNELS.crewTradeQuote, crewTradeRequestOf(request)) as Promise<CrewTradeQuoteResult>,
  executeCrewTrade: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.crewTradeExecute, {
      ...crewTradeRequestOf(request),
      quotedNetUsd: typeof request.quotedNetUsd === 'number' ? request.quotedNetUsd : Number.NaN,
    }) as Promise<CrewTradeResult>,
  onCrewTradeUpdated: (listener) => subscribe<CrewTradeState>(IPC_CHANNELS.crewTradeUpdated, listener),
  // Settings → Sandbox (M8 item 2): booleans of the known flags only cross; main validates them again (sandbox-ipc.ts).
  getSandbox: () => ipcRenderer.invoke(IPC_CHANNELS.sandboxGet) as Promise<SandboxState>,
  setSandbox: (patch) => ipcRenderer.invoke(IPC_CHANNELS.sandboxSet, sandboxPatchOf(patch)) as Promise<SandboxSetResult>,
  takeSandboxGrant: () => ipcRenderer.invoke(IPC_CHANNELS.sandboxGrant) as Promise<SandboxGrantResult>,
  onSandboxUpdated: (listener) => subscribe<SandboxState>(IPC_CHANNELS.sandboxUpdated, listener),
  // Map player layers (deep dive §12): airport codes only (strings kept, anything else dropped); main validates them (map-ipc.ts).
  getMapPlaces: (codes) =>
    ipcRenderer.invoke(IPC_CHANNELS.mapPlaces, Array.isArray(codes) ? codes.filter((c): c is string => typeof c === 'string') : []) as Promise<MapPlace[]>,
  // The Tablet's Crews app (M9 3b): plain values only; main checks every argument again (mp-ipc.ts).
  getMpState: () => ipcRenderer.invoke(IPC_CHANNELS.mpGetState) as Promise<MpState>,
  createMpCrew: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.mpCreateCrew, {
      name: String(input.name),
      tag: String(input.tag),
      colour: String(input.colour),
      homeBaseCode: String(input.homeBaseCode),
    }) as Promise<MpActionResult>,
  joinMpCrew: (inviteCode) => ipcRenderer.invoke(IPC_CHANNELS.mpJoinCrew, String(inviteCode)) as Promise<MpActionResult>,
  revealMpInvite: () => ipcRenderer.invoke(IPC_CHANNELS.mpRevealInvite) as Promise<MpInviteResult>,
  rotateMpInvite: () => ipcRenderer.invoke(IPC_CHANNELS.mpRotateInvite) as Promise<MpInviteResult>,
  leaveMpCrew: () => ipcRenderer.invoke(IPC_CHANNELS.mpLeaveCrew) as Promise<MpActionResult>,
  kickMpMember: (playerId) => ipcRenderer.invoke(IPC_CHANNELS.mpKick, String(playerId)) as Promise<MpActionResult>,
  buyMpGaragePlane: (aircraftId) => ipcRenderer.invoke(IPC_CHANNELS.mpBuyGaragePlane, String(aircraftId)) as Promise<MpActionResult>,
  buyMpPlane: (aircraftId) => ipcRenderer.invoke(IPC_CHANNELS.mpBuyPlane, String(aircraftId)) as Promise<MpActionResult>,
  sellMpPlane: (hangarId) => ipcRenderer.invoke(IPC_CHANNELS.mpSellPlane, Number(hangarId)) as Promise<MpActionResult>,
  swapMpLane: (lane) => ipcRenderer.invoke(IPC_CHANNELS.mpSwapLane, String(lane)) as Promise<MpActionResult>,
  searchMpBases: (text) => ipcRenderer.invoke(IPC_CHANNELS.mpSearchBases, String(text)) as Promise<MpBaseSearchState>,
  getMpDropOptions: (haulId) => ipcRenderer.invoke(IPC_CHANNELS.mpDropOptions, Number(haulId)) as Promise<MpDropOptionsState>,
  setMpDrop: (request) => ipcRenderer.invoke(IPC_CHANNELS.mpSetDrop, { haulId: Number(request.haulId), code: String(request.code) }) as Promise<MpActionResult>,
  reportMp: (report) =>
    ipcRenderer.invoke(IPC_CHANNELS.mpReport, {
      targetType: String(report.targetType),
      targetId: String(report.targetId),
      reason: String(report.reason),
      ...(report.note === undefined ? {} : { note: String(report.note) }),
    }) as Promise<ReportResult>,
  takeMpLoad: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.mpTakeLoad, {
      haulId: Number(request.haulId),
      crates: Number(request.crates),
      aircraftId: String(request.aircraftId),
    }) as Promise<MpActionResult>,
  putBackMpLoad: () => ipcRenderer.invoke(IPC_CHANNELS.mpPutBack) as Promise<MpActionResult>,
  getMpCrewRanks: (board) => ipcRenderer.invoke(IPC_CHANNELS.mpGetRanks, String(board)) as Promise<MpCrewRanksState>,
  getMpTerritory: (airportCode) => ipcRenderer.invoke(IPC_CHANNELS.mpGetTerritory, String(airportCode)) as Promise<MpTerritoryState>,
  onMpUpdated: (listener) => subscribe<MpState>(IPC_CHANNELS.mpUpdated, listener),
  // Settings → EFB: a number or a digits string only; main checks it again with the shared rule (efb-host.ts).
  getEfbPort: () => ipcRenderer.invoke(IPC_CHANNELS.efbPortGet) as Promise<EfbPortView>,
  setEfbPort: (port) => ipcRenderer.invoke(IPC_CHANNELS.efbPortSet, typeof port === 'number' ? port : String(port)) as Promise<EfbPortResult>,
  onEfbPortUpdated: (listener) => subscribe<EfbPortView>(IPC_CHANNELS.efbPortUpdated, listener),
  // Pilot photo and aircraft images (M8 polish): only the target crosses (never a path); main opens the dialog and validates again (images-ipc.ts).
  getImages: () => ipcRenderer.invoke(IPC_CHANNELS.imagesGet) as Promise<ImagesState>,
  chooseImage: (target) => ipcRenderer.invoke(IPC_CHANNELS.imagesChoose, imageTargetOf(target)) as Promise<ImageResult>,
  removeImage: (target) => ipcRenderer.invoke(IPC_CHANNELS.imagesRemove, imageTargetOf(target)) as Promise<ImageResult>,
  onImagesUpdated: (listener) => subscribe<ImagesState>(IPC_CHANNELS.imagesUpdated, listener),
  // Map tab openAIP airspace overlay (M4 item 4): only numbers cross the bridge; main validates them.
  getAirspaceStatus: () => ipcRenderer.invoke(IPC_CHANNELS.mapAirspaceStatus) as Promise<AirspaceTilesStatus>,
  readAirspaceTile: (z, x, y) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.mapReadAirspaceTile,
      typeof z === 'number' ? z : null,
      typeof x === 'number' ? x : null,
      typeof y === 'number' ? y : null,
    ) as Promise<Uint8Array | null>,
};

/** An image target as plain values (anything else is left out; main validates it again). */
function imageTargetOf(target: ImageTarget): Record<string, string> {
  return target.kind === 'aircraft' ? { kind: 'aircraft', id: String(target.id) } : { kind: 'pilot' };
}

/** A sandbox patch as plain booleans of the known flags (anything else is left out). */
function sandboxPatchOf(patch: Partial<Record<string, unknown>>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of SANDBOX_FLAG_KEYS) {
    const v = patch[key];
    if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

/** A remote trade request as plain values (anything else is left out; main validates it again, including the side). */
function crewTradeRequestOf(request: CrewTradeRequest): Record<string, unknown> {
  return {
    memberId: String(request.memberId),
    ownedAircraftId: String(request.ownedAircraftId),
    side: typeof request.side === 'string' ? request.side : '',
    commodityId: String(request.commodityId),
    units: typeof request.units === 'number' ? request.units : Number.NaN,
  };
}

/** A crew dispatch request as plain strings (anything else is left out; main validates it again). */
function crewRequestOf(request: CrewDispatchRequest): Record<string, unknown> {
  const s = request.source;
  const source = s.kind === 'stash' ? { kind: 'stash', code: String(s.code), ownedAircraftId: String(s.ownedAircraftId) } : { kind: 'hold', ownedAircraftId: String(s.ownedAircraftId) };
  return { source, memberId: String(request.memberId), destCode: String(request.destCode) };
}

/** The preferences patch as plain values of the known keys (anything else is left out). */
function preferencesPatchOf(patch: Partial<UserPreferences>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PREFERENCE_KEYS) {
    const v: unknown = patch[key];
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') out[key] = v;
  }
  return out;
}

contextBridge.exposeInMainWorld(PRELOAD_API_KEY, api);
