/**
 * Hosts the active run in the main process (BUILD_PLAN §6 M1 item 4): feeds
 * the pure run engine with the board's jobs, the aircraft position and the
 * flight tracker's events; records crash penalties and crash debt (Normal
 * mode, deep dive §4); on completion records the payout, regenerates the
 * board from the job's destination (deep dive §3 "the board also regenerates
 * after every completed run", §18.3 "you move to the destination") and pushes
 * the new state. The engine applies the run's XP and any level-up before the
 * board is regenerated, so the new board uses the new level.
 *
 * Owns the career totals (cash, XP, level); the board reads the level through
 * getLevel(). Every engine state change is handed to `commit` together with
 * the ledger rows and logbook row it caused, so the host can write them to
 * player.db in one transaction (M1 item 7). `initialState` is the career
 * restored at launch (db/career-store.ts loadCareer).
 *
 * The scripted first flight (M2; engine tutorial/tutorial.ts) is hosted here
 * too, as an active run with job id TUTORIAL_JOB_ID: START checks the
 * aircraft is on the ground at the tutorial origin; every sample feeds the
 * ceiling check; a crash or a ceiling failure ends the attempt with no
 * penalty and no logbook row; arrival pays a tutorialReward ledger row,
 * records the pending starter aircraft grant and regenerates the board from
 * the home (so the next board starts there). While the career has a pending
 * or active tutorial, normal runs can't be accepted (`tutorialPending`).
 *
 * The aircraft system (M2 task 2a; engine aircraft/aircraft.ts): with a
 * `fleet` (the app always wires AircraftService), accepting a board job also
 * checks the sim's aircraft is recognised, its class unlocked and high enough,
 * and the cargo fits; a non-owned aircraft is a rental whose fee needs the
 * player's confirmation (`confirmRent`) and is written at accept as an
 * aircraftRent ledger row (cash, negative; never refunded). An owned aircraft
 * that flew a completed run moves to the destination in the same commit. The
 * tutorial flight is exempt. Without a fleet (unit tests of the M1 loop) no
 * aircraft checks run.
 *
 * Wear, repairs and sales (M2 task 2b; engine aircraft/wear.ts): when a run
 * flown in an owned aircraft ends (completed, abandoned or failed by a crash)
 * its wear goes into the same commit as the run's result; a crash that fails
 * the job in a rental charges the damage fee (rentalDamage ledger row from
 * cash, crashDebt for the rest). Repairs and sales live here too because they
 * move cash, which this service owns: each is one commit with its ledger rows
 * (aircraftRepair; aircraftSale + crashDebtRepayment) and the owned row change.
 *
 * Purchases (M2 task 2c; engine aircraft/showroom.ts) too: one commit with
 * the aircraftPurchase ledger row and the new owned row, parked at the
 * player's current location (`getLocationCode`). The fleet's catalogue (the
 * built-in one plus the player's custom aircraft) prices every repair, sale,
 * purchase and rental damage fee and gives the time benchmark's cruise.
 *
 * Travel (M2 task 2d; engine travel/travel.ts): a charter is one commit with
 * the travelFare ledger row and the new board origin, then the board
 * regenerates from the destination; a ferry is one commit with the
 * aircraftFerry ledger row and the owned aircraft's move; the "set up at
 * home turf" rescue is one commit (free: no ledger row) with the board origin
 * at home and the current aircraft's move. A failed commit changes nothing.
 * The `travel` host (TravelService + BoardService) supplies the discovered
 * airports and applies the board move after the commit. None of it touches
 * the sim.
 *
 * The Loan app (M2; engine loan/loan.ts) lives here too, because a loan moves
 * the cash this service owns: taking one (loanDrawn ledger row) and an extra
 * payment (loanRepayExtra) are each one commit with the loan row; a payout's
 * auto-repay share (loanRepayAuto) goes into the run's own commit. All three
 * change the same in-memory career, so a loan taken or paid during a run is
 * part of the state the run's payout is applied to, and nothing is lost.
 * Every commit names the loan the career closed since the previous commit
 * (`closedLoanId`), and only that row is closed in player.db.
 *
 * Reward cards (M2 task 5a; engine rewardCards/) live here too, because the
 * cash cards and the debt card move the cash this service owns. A COMPLETED
 * job (never the tutorial, a crash-failed or an abandoned run) gets a seeded
 * offer of 3 cards in the run's own commit, queued behind any unpicked ones
 * (5b). A pick names the offer and is one commit (that offer closes; card
 * cash writes crashDebtRepayment and rewardCard rows, never the loan; other
 * cards are held). Using a saved card is one commit with what it did: Grease
 * Monkey's conditions, Pink Slip's new owned aircraft, or Burned Ledger's
 * debt (crashDebtRepayment) and loan (loanWipedByCard) wipe.
 *
 * Waiting and permanent cards (5b; engine rewardCards/effects.ts): the held
 * cards go into every run event; the waiting cards the engine consumed
 * (Double Down, Blind Eye, Night School on a completion; Guardian Angel and
 * Fixer's Favour on a crash) are marked used, ref the run id, in the SAME
 * commit as the payout or the crash rows. The board cards (Busy Phone, Long
 * Reach) fire for the board built after a completed job, a charter or the
 * rescue. The board is drawn after the commit (a failed board build must not
 * lose the run's result), so the cards are fired BEFORE it, inside that same
 * commit, and bound to the refresh counter the coming build will use
 * ('board@<n>'); the board asks boardCardBoost(n) when it draws. Restarted
 * at that counter, the board reads the boost back from the used rows
 * (db/cards-store.ts loadBoardBoost), so a board card can never fire twice;
 * a crash between the commit and the build leaves the counter one behind,
 * and the boost then lands on the next refresh (never lost).
 *
 * Career events (M2 handler pager; pager/career-events.ts): a change queues
 * the events it causes (run accepted, job completed, the welcome after the
 * first flight, a crash that failed the job or one that left it on, a
 * level-up, a loan taken) and the commit adds the
 * transitions it sees against the last successful commit (crash debt from
 * zero / back to zero, the open loan closed). They go to `onCareerEvent`
 * only after that commit succeeded, in that order; a failed commit drops them.
 *
 * Mission Details (M2, approved 2026-12-01; engine run/mission-details.ts):
 * every RunState carries the active run's details (`mission`), recomputed
 * from the run, the fleet's catalogue (custom aircraft too), the failures
 * setting and the owned aircraft's risk. So accept, a restored run, and a
 * catalogue or fleet change all show current figures; `refreshMission()`
 * pushes when a host-side input (the failures setting, the fleet) changed
 * them. Read-only: nothing is written to MSFS.
 *
 * Mission modifiers (M3; engine modifiers/modifiers.ts): after a sample's
 * events are applied, the sample feeds the active run's modifier watch
 * (engine noteModifierSample; counted while the run is airborne). The watch is
 * part of the active run, so it is saved with every commit of the run; the
 * debrief's modifier row and the logbook's modifier columns come from the
 * engine at completion. Read-only toward the sim.
 *
 * Live status and explainer (M3 task 1b): every RunState carries the active
 * run's `modifierStatus` (engine modifierStatusOf). A sample pushes only when
 * what the banner shows changed: the status, the failure reason, the rough
 * share in whole percent, or the excursion in whole seconds (the banner's own
 * precision, so no separate throttle number). Accepting a job whose modifier
 * this profile hasn't seen sets `modifierExplainer`; markExplainerSeen records
 * the flag (the explainer store; nothing else changes) and clears it.
 *
 * Radar heat (M3 task 4c; engine radar/heat.ts): on a run that kept its
 * ring (Challenging), every sample after the events feeds the watch (engine
 * noteRadarSample); the takeoff, a slew and a restored mid-flight run are
 * engine events. The watch is part of the active run: a change of its status
 * or the SPOTTED latch commits at once (so a restart keeps SPOTTED), the heat
 * itself is saved with the next commit. RunState carries `radarStatus` (the
 * banner pill); a sample pushes only when the pill would show something new
 * (status, site, whole-percent heat). Read-only toward the sim.
 *
 * Divert calls (M3 task 2a; engine run/divert.ts): accepting a board job
 * with a career plans the run's call (its own seeded stream). After each
 * sample the open call's clock advances (it lapses at balance.divert.expirySec
 * or on touchdown) and a planned call rings once it is due: the board host
 * supplies the airports near the original destination from airports.db
 * (`board.divertCandidates`), the engine picks one, and `callLine` renders
 * the handler's line in the faction's voice. ANSWER, ACCEPT and DECLINE come
 * over IPC (answerDivert / acceptDivert / declineDivert). Every status change
 * is one commit (the call is part of the active run, so it is saved with it)
 * and one push; the clock itself is saved with the run's next commit. An
 * accepted divert changes the job's destination, so the Mission Details (and
 * the EFB's mission) are pushed with the new one. Nothing is written to MSFS.
 *
 * Scripted operations (M3 task 2b; engine run/template.ts): acceptOperation
 * starts a job built from a resolved mission template (the patron special
 * operations, offered by ops/ops-service.ts over ops:accept, task 2c). A
 * completed one names its template in the run's own commit
 * (specialOpCompleted), so the op is marked done with its payout and is never
 * offered again. After each sample the runner advances
 * the current step (`templateLine` renders a call's line); a step change
 * (next step, a call ringing, a failure, a reveal) is one commit and one
 * push, while a hold's running count is saved with the run's next commit,
 * like the modifier watch. The banner's checklist (`templateChecklist`) is
 * pushed only when what it shows changes (templateChecklistKey: statuses, the
 * live distance in tenths of a nm, whole held seconds). A template call goes
 * through the same INCOMING CALL IPC as a divert (the offer id says which). A
 * failed operation stopped at its destination ([D] no payout, no XP) writes
 * an `opFailed` logbook row, no ledger rows, no career event and no reward
 * card offer; the owned aircraft still wears and moves.
 *
 * Pickup Runs (M3 task 3a; engine run.ts): the load's state lives on the
 * active run (saved with it). A clean stop at the pickup loads it; arriving
 * without it ends the run with nothing delivered, handled like a failed
 * operation (a `pickupMissing` logbook row; no ledger rows, no career event,
 * no reward card offer; the owned aircraft still wears and moves).
 *
 * Territory (M5; territory/territory-service.ts): every flight event goes to
 * the engine with the territory bonus in force (`territory.bonus`), which
 * scales a completed job's cash and XP and a failed job's cargo penalty. A
 * COMPLETED job (never the tutorial, a failed operation or a pickup run with
 * nothing delivered) moves influence at its origin and destination
 * (`territory.changesForRun`, for the level before the run's XP: the patron's
 * before the break-away, yours from it on), saved in the run's own commit and
 * handed back (`territory.applied`) only after that commit succeeded.
 * [D] A Pickup Run's pickup airport gets no influence: the deep dive §7 gains
 * table names only the mission's origin and destination.
 * The heat call (M3 task 4d; engine radar/heatCall.ts): planned at accept on
 * a watched Challenging run (its own seeded stream). After each sample, once
 * the radar watch took it, the open call's clock advances (it lapses at
 * balance.divert.expirySec, on touchdown, or when the run is SPOTTED or no
 * longer tracked) and a planned call rings when due: the board host supplies
 * the airports within balance.radar.heatCallMaxNm of the aircraft (the same
 * `board.divertCandidates` source), the engine picks one, and
 * `heatCallLine` renders the handler's line. It goes through the same
 * INCOMING CALL IPC as a divert (the offer id says which). Every status
 * change is one commit and one push; an accepted heat call changes the
 * destination (and resets heat), so the Mission Details and the EFB's
 * mission are pushed with the alternate. Nothing is written to MSFS: the
 * player sets the new destination in the sim themselves.
 *
 * Trade cargo (M4 item 3; engine cargo/cargo.ts, market/trade.ts) lives here
 * too, because buying moves the cash this service owns. The CargoState
 * (holds, stashes, today's purchases) is kept in memory like the reward
 * cards; a buy is one commit with its tradePurchase ledger row, the hold and
 * the purchase row; a load or unload is one commit with the hold and the
 * stash. A fly-it-yourself sale is an ordinary run whose job carries
 * `trade` (payout 0; accepted only in the owned aircraft holding the goods,
 * which must be the one loaded in MSFS: no rental, no divert or heat call);
 * at completion the destination's market that day (the `trade` host) buys
 * what it trades, in the run's own commit: crashDebtRepayment and tradeSale
 * rows, the hold left with the rest, the debrief's trade row, and no reward
 * card offer (held waiting cards don't fire on it either). A crash that
 * fails it loses the goods aboard and bills the clean-up (tradeCleanup, then
 * crashDebt). Accept check 6 refuses a board job in an owned aircraft with
 * trade goods aboard, a sale refuses one too, and the home-turf rescue moves
 * the stash at your location home.
 *
 * Crew (M6; engine crew/): the `crew` host (CrewService) gives the roster's
 * effects on the job at the moment a Stopped or CrashDetected event is
 * applied, and its rental discount at accept. A completion's wage cut writes
 * a crewWages ledger row (not cash: the waterfall already ran on what was
 * left). hireCrew pays a recruit from cash (engine hireCrew): one commit with
 * the crewRecruit ledger row, the member row and the rank's next draw counter.
 *
 * Crew dispatch runs (M6 item 3; engine crew/dispatch.ts): the CrewRunService
 * computes a dispatch, the arrivals or a recall from getCareer()/getCargo()
 * and hands the result to commitCrewRuns, which writes the cash, the ledger
 * rows (crashDebtRepayment, crewRunSale, crewRunPilotShare; ref the run id),
 * the cargo, the aircraft's move and wear, the influence and the run rows in
 * one commit. An aircraft a crew member is flying (the `crewRuns` host) is
 * out of reach: no ferry, repair, sale, Load / Unload / Buy, and it is left
 * out of the fleet at accept (a job in that type there is a rental) and of
 * the home-turf rescue.
 *
 * Labs and safehouses (M7 item 1): the LabService computes each change with
 * the pure engine (labs/labs.ts) from this service's career money and cargo,
 * and hands it to commitLabChange: the new money, the stash, the ledger rows
 * and the lab rows go out in one commit (one transaction), so a batch, its
 * upkeep and the lab's clock can't drift apart.
 *
 * Turf wars (M5 item 3b): payTurfWarWins pays a won war's cash (crash debt
 * first, never the loan) and XP in one commit with the rival tick that won it
 * (RunCommit.rivals); the RivalService calls it.
 */
import { balance, commodityById, HIT_TEXT } from '@smuggler/content';
import {
  abandonRun,
  abandonTutorial,
  acceptJob,
  buyAircraft,
  NO_SANDBOX,
  sandboxGrant,
  sandboxGrantRef,
  hireCrew,
  applyCardCash,
  applyXp,
  turfWarLedgerRef,
  type CrewRunEffects,
  catalogEntry,
  charterTravel,
  ferryAircraft,
  homeTurfRescue,
  applyFlightEvent,
  applyTutorialEvent,
  careerProgressOf,
  DEFAULT_CATALOGUE,
  DEFAULT_RUN_CONFIG,
  distanceToDestinationNm,
  DEFAULT_MISSION_DETAILS_CONFIG,
  failureRiskWarning,
  missionDetailsOf,
  type MissionDetailsConfig,
  initialRunState,
  initialTutorialState,
  isTutorialOpen,
  isTutorialRun,
  LEDGER_CATEGORIES,
  loanDrawnRef,
  loanStateOf,
  cardOfferFor,
  freeAircraftChoices,
  pickCard,
  appendOffer,
  boardBoostOf,
  boardCardRef,
  boardCardsToFire,
  runIdOf,
  useBlockedReason,
  useSavedCard,
  cardActsFromNextRun,
  repairFleetTargets,
  waitingCardTrigger,
  wipeDebtsQuote,
  type BoardCardBoost,
  acceptDivertCall,
  answerDivertCall,
  declineDivertCall,
  divertCallOf,
  divertDue,
  noteDivertSample,
  ringDivertCall,
  acceptHeatCallOf,
  answerHeatCallOf,
  declineHeatCallOf,
  heatCallDue,
  heatCallOf,
  isHeatCall,
  noteHeatCallSample,
  ringRunHeatCall,
  acceptTemplateCallOf,
  answerTemplateCallOf,
  declineTemplateCallOf,
  isTemplateCall,
  noteTemplateSample,
  templateCallOf,
  templateJobOf,
  templateView,
  type ResolvedTemplate,
  type TemplateCallOutcome,
  type DestinationCandidate,
  type DivertOutcome,
  type RewardCardState,
  type UseContext,
  logbookEntryOf,
  modifierSampleOf,
  modifierStatusOf,
  noteModifierSample,
  noteRadarSample,
  radarSampleOf,
  radarStatusOf,
  noteRunFailure,
  markFailurePossiblyActive,
  noteTutorialSample,
  ownedMoveOnCompletion,
  payLoan,
  ownedRunWear,
  repairAircraft,
  sellAircraft,
  runStatus,
  savedTutorialOf,
  startTutorial,
  takeLoan,
  tutorialViewOf,
  withCareerStartGrant,
  type CareerTotals,
  type Catalogue,
  type RunConfig,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
  type SavedTutorial,
  type TutorialConfig,
  type TutorialEngineState,
  buyGoods,
  cargoAboardIds,
  cargoChangesBetween,
  EMPTY_CARGO,
  hasTradeCargo,
  holdOf,
  loadCargo,
  marketDateUtc,
  moveStash,
  noTradePerks,
  sellAtMarket,
  settleTradeRun,
  tradeCrashLoss,
  unloadCargo,
  withHold,
  type CargoAccess,
  type DailyMarket,
  type LandingSiteField,
  type TradePerksAt,
  type TradeSale,
} from '@smuggler/engine';
import type { LandingFieldsLookup } from './landing-fields';
import type {
  ActiveRun,
  AircraftRecognition,
  AircraftWear,
  BuyFailure,
  BoardAirport,
  BoardJob,
  CareerMode,
  CrashReport,
  CrewCandidate,
  CrewFailure,
  CrewMember,
  Debrief,
  DivertCallView,
  DivertOffer,
  DivertResult,
  DivertState,
  HangarFailure,
  HeldCard,
  LatLon,
  LoanFailure,
  LoanPayment,
  LoanState,
  LogbookEntry,
  MissionDetails,
  ModifierId,
  ModifierStatusView,
  RadarStatusView,
  OwnedAircraft,
  OwnedWearReport,
  RepairScope,
  RunAcceptOptions,
  RunAcceptResult,
  RunFailure,
  FailureEventName,
  RunState,
  SandboxFlags,
  RewardCardFailure,
  RewardCardsState,
  HeldCardView,
  InfluenceChange,
  InfluenceEntry,
  JobHit,
  LabCardBatchView,
  TurfWarReward,
  TelemetrySample,
  TerritoryBonus,
  TemplateChecklistView,
  TutorialFailure,
  TutorialRoute,
  TutorialStartResult,
  TravelFailure,
  TravelOptions,
  CargoFailure,
  CargoLine,
  CargoPurchase,
  CargoState,
  RunAcceptFailure,
} from '@smuggler/shared';
import type { CardChanges, SavedBoardBoost } from '../db/cards-store';
import type { CargoCommit } from '../db/cargo-store';
import type { CrewHireCommit } from '../db/crew-store';
import type { LabCommit } from '../db/lab-store';
import type { CrewRunCommit } from '../db/crew-run-store';
import type { RivalSave } from '../db/rival-store';
import type { RouteRunFacts, RunCommit, SavedBoardOrigin } from '../db/career-store';
import type { CareerEvent } from '../pager/career-events';
import type { TravelHostContext } from '../travel/travel-service';
import type { LedgerEntry } from '../db/ledger';
import type { PendingGrantKind } from '../db/tutorial-store';
import { memoryModifierExplainerStore, type ModifierExplainerStore } from '../db/modifier-explainer-store';

/**
 * Ledger categories (BUILD_PLAN §3: every cash movement writes a ledger row;
 * defined with the replay rules in @smuggler/engine career/save.ts). The
 * ledger always sums to cash − crash debt. Zero amounts write no row.
 */
export const LEDGER_RUN_PAYOUT = LEDGER_CATEGORIES.runPayout;
export const LEDGER_TUTORIAL_REWARD = LEDGER_CATEGORIES.tutorialReward;
export const LEDGER_AIRCRAFT_RENT = LEDGER_CATEGORIES.aircraftRent;
export const LEDGER_CRASH_DEBT_REPAYMENT = LEDGER_CATEGORIES.crashDebtRepayment;
export const LEDGER_CRASH_PENALTY = LEDGER_CATEGORIES.crashPenalty;
export const LEDGER_CRASH_DEBT = LEDGER_CATEGORIES.crashDebt;
export const LEDGER_RENTAL_DAMAGE = LEDGER_CATEGORIES.rentalDamage;
export const LEDGER_AIRCRAFT_REPAIR = LEDGER_CATEGORIES.aircraftRepair;
export const LEDGER_AIRCRAFT_SALE = LEDGER_CATEGORIES.aircraftSale;
export const LEDGER_AIRCRAFT_PURCHASE = LEDGER_CATEGORIES.aircraftPurchase;
export const LEDGER_TRAVEL_FARE = LEDGER_CATEGORIES.travelFare;
export const LEDGER_AIRCRAFT_FERRY = LEDGER_CATEGORIES.aircraftFerry;
export const LEDGER_LOAN_DRAWN = LEDGER_CATEGORIES.loanDrawn;
export const LEDGER_LOAN_REPAY_AUTO = LEDGER_CATEGORIES.loanRepayAuto;
export const LEDGER_LOAN_REPAY_EXTRA = LEDGER_CATEGORIES.loanRepayExtra;
export const LEDGER_REWARD_CARD = LEDGER_CATEGORIES.rewardCard;
export const LEDGER_LOAN_WIPED_BY_CARD = LEDGER_CATEGORIES.loanWipedByCard;
export const LEDGER_TRADE_PURCHASE = LEDGER_CATEGORIES.tradePurchase;
export const LEDGER_TRADE_SALE = LEDGER_CATEGORIES.tradeSale;
export const LEDGER_TRADE_CLEANUP = LEDGER_CATEGORIES.tradeCleanup;
export const LEDGER_CREW_RECRUIT = LEDGER_CATEGORIES.crewRecruit;
export const LEDGER_CREW_WAGES = LEDGER_CATEGORIES.crewWages;
export const LEDGER_CREW_RUN_SALE = LEDGER_CATEGORIES.crewRunSale;
export const LEDGER_CREW_RUN_PILOT_SHARE = LEDGER_CATEGORIES.crewRunPilotShare;

/** Crew dispatch runs as the run sees them (M6 item 3; the CrewRunService). */
export interface RunCrewRunsHost {
  /** Owned aircraft a crew member is flying now. */
  crewFlownIds(): readonly string[];
}

/**
 * One crew run change (M6 item 3: a dispatch, arrivals or a recall), computed
 * by the engine from getCareer() and getCargo() just before; committed in one
 * transaction by commitCrewRuns.
 */
export interface CrewRunsChange {
  /** Cash and crash debt after it. */
  money: { cashUsd: number; crashDebtUsd: number };
  /** The cargo after it (a stash loaded, goods sold or lost). */
  cargo: CargoState;
  /** Its cash movements (zero amounts write nothing). */
  ledger: { ts: number; category: string; amountUsd: number; ref: string }[];
  aircraftMoves: { ownedAircraftId: string; locationCode: string }[];
  aircraftWear: { ownedAircraftId: string; wear: AircraftWear }[];
  /** Influence entries the arrivals moved (each code and faction once, the latest value). */
  influence: InfluenceEntry[];
  crewRuns: CrewRunCommit;
}
export const LEDGER_TURF_WAR_WON = LEDGER_CATEGORIES.turfWarWon;
export const LEDGER_CREW_TRADE_COMMISSION = LEDGER_CATEGORIES.crewTradeCommission;
export const LEDGER_SANDBOX_GRANT = LEDGER_CATEGORIES.sandboxGrant;

/**
 * One remote crew trade (M6 item 4), computed by the engine (crewTrade) from
 * getCareer() and getCargo() just before; committed in one transaction by
 * commitCrewTrade.
 */
export interface CrewTradeChange {
  /** Cash and crash debt after it. */
  money: { cashUsd: number; crashDebtUsd: number };
  /** The cargo after it (the hold loaded or emptied, a buy's purchase added). */
  cargo: CargoState;
  /** A buy's units against the station's daily cap; null on a sell. */
  purchase: CargoPurchase | null;
  /** Its ledger rows (zero amounts write nothing). */
  ledger: { ts: number; category: string; amountUsd: number; ref: string }[];
}

/** The crew as the run sees it (M6; the CrewService). */
export interface RunCrewHost {
  /** The crew's effects on a flight of this job, from the roster now; null without a crew. */
  effectsFor(job: BoardJob): CrewRunEffects | null;
  /** The crew's rental fee discount now (a share; 0 without a crew). */
  rentDiscount(): number;
}

/** A hire the CrewService asks for: the candidate (checked against the current draw) and where the recruit starts. */
export interface CrewHireRequest {
  careerId: string;
  roster: readonly CrewMember[];
  candidate: CrewCandidate;
  stationCode: string;
  stationContinent: string | null;
  /** The rank's draw counter after the hire. */
  nextDrawCounter: number;
}

export type CrewHireOutcome = { ok: true; member: CrewMember } | { ok: false; reason: CrewFailure };

/** What a card pick or use returns to the IPC layer (which adds the RewardCardsState). */
export type CardOutcomeForIpc = { ok: true } | { ok: false; reason: RewardCardFailure };

/** What a loan take or payment returns to the IPC layer (which adds the LoanState). */
export type LoanOutcomeForIpc = { ok: true } | { ok: false; reason: LoanFailure };

/** What a repair or sale returns to the IPC layer (which adds the AircraftState). */
export type HangarOutcome = { ok: true } | { ok: false; reason: HangarFailure };

/** What a purchase returns to the IPC layer (which adds the states). */
export type BuyOutcomeForIpc = { ok: true; ownedId: string } | { ok: false; reason: BuyFailure };

/** What a charter, ferry or rescue returns to the IPC layer (which adds the TravelState). */
export type TravelOutcomeForIpc = { ok: true } | { ok: false; reason: TravelFailure };

/** One lab or safehouse change for commitLabChange (M7 item 1). */
export interface LabMoneyChange {
  /** Cash and crash debt after the change (engine labs/labs.ts; the loan and the XP are never touched). */
  career: { cashUsd: number; crashDebtUsd: number };
  /** The cargo with the change's batches in the stash; null when no stash moved. */
  cargo: CargoState | null;
  ledger: readonly { category: string; amountUsd: number; ref: string; atMs: number }[];
  labs: LabCommit | null;
  /** The player's entries at fields a lab released ([D] engine labReleaseInfluence), written in the same commit; null: none. */
  influence?: InfluenceChange | null;
  /** The lab reward card (M7) this change used up, written in the same commit; absent: none. */
  cardUsed?: { heldId: string; ref: string | null };
}

/**
 * The labs host for the lab reward card (M7; LabService in the app): how many
 * labs run, what the card would complete now, and the card's effect, which the
 * LabService commits through commitLabChange with `cardUsed`.
 */
export interface RunLabsHost {
  /** Labs running now (not paused). */
  runningLabs(): number;
  /** The Tablet's USE preview (engine labCardPreview). */
  cardPreview(): LabCardBatchView[];
  /** Completes every running lab's batch now with the held card `heldId` used, in one commit. */
  finishBatchesWithCard(heldId: string): 'ok' | 'noRunningLabs' | 'error';
}

/** What a buy, load or unload returns to the IPC layer (which adds the CargoView). */
export type CargoOutcomeForIpc = { ok: true } | { ok: false; reason: CargoFailure };

/** Why a trade run's accept was refused: the accept checks, or the sim's aircraft isn't the one holding the goods. */
export type TradeAcceptFailure = RunAcceptFailure | 'simAircraftMismatch' | 'error';

/** What a trade run's accept returns (the caller adds its view). Main only: if `state` is ever sent to the renderer, project it with toPublicRunState / withPublicRunState first. */
export type TradeAcceptOutcome = { ok: true; state: RunState } | { ok: false; reason: TradeAcceptFailure; distanceNm: number | null; state: RunState };

/**
 * The market host for trade (M4 item 3; MarketService in the app): a field's
 * seeded market on the day of `nowMs` at `level` (its zone and hot flag
 * resolved), and the hold-perk seam.
 */
export interface RunTradeHost {
  marketAt(code: string, nowMs: number, level: number): DailyMarket | null;
  /** Hold perks per field (M5 fills it); absent: none. */
  perksAt?: TradePerksAt;
}

/** The travel host: discovered airports and the board move (TravelService and BoardService in the app). */
export interface RunTravelHost {
  context(): TravelHostContext;
  /** The board origin to save with the move; null when airports.db can't resolve the code. */
  originAfterTravel(code: string): SavedBoardOrigin | null;
  /** Moves the board origin there (after the commit) and regenerates the board. */
  applyTravel(code: string): unknown;
}

/**
 * Push a new live distance only when it moved this far (nm) since the last
 * push: samples arrive at up to ~20 Hz near the ground. Not a gameplay number.
 */
const LIVE_DISTANCE_PUSH_NM = 0.1;

/**
 * Push a new live tutorial height only when it moved this far (ft) since the
 * last push (the above/below flag and each whole second above always push).
 * A display throttle, not a gameplay number.
 */
const LIVE_AGL_PUSH_FT = 25;

export interface RunBoard {
  /** The job with this id on the current board, or null. */
  findJob(jobId: string): BoardJob | null;
  /**
   * Regenerates the board after a completed run, from the job's destination
   * (`stopPos`: where the aircraft stopped, the fallback when the destination
   * isn't in airports.db).
   */
  regenerate(destination: BoardAirport, stopPos: LatLon | null): unknown;
  /**
   * The refresh counter the next regeneration will draw with (board cards are
   * bound to it). Absent: the board cards never fire (unit tests of the loop).
   */
  nextRefreshCounter?(): number;
  /**
   * Airports within `radiusNm` of `around` (the original destination) that a
   * divert call may pick from (M3; airports.db in the app). Absent: no call
   * ever rings (unit tests of the loop).
   */
  divertCandidates?(around: LatLon, radiusNm: number): readonly DestinationCandidate[];
  /** A run was accepted with this job (the board drops a pinned shared route, M9 2c-ii). Absent: nothing to drop. */
  noteAccepted?(jobId: string): void;
}

/** The sim's aircraft, the owned fleet and the catalogue (with custom aircraft), for the accept checks (AircraftService). */
export interface RunFleet {
  acceptContext(): { recognition: AircraftRecognition; owned: readonly OwnedAircraft[]; catalogue?: Catalogue };
}

/** The territory host (TerritoryService in the app; M5). */
export interface RunTerritoryHost {
  /** The territory bonus in force now; null: none. */
  bonus(nowMs: number): TerritoryBonus | null;
  /** The influence a completed run moves; null without a career. */
  changesForRun(run: { originCode: string; destinationCode: string; levelBefore: number; nowMs: number }): InfluenceChange | null;
  /** The run's commit saved these changes. */
  applied(change: InfluenceChange): void;
}

/**
 * What the hits host answers for a completed hit: the rival save to write with
 * the run's commit; `{ noEffect: true }` for a stale contract (that rank was
 * already taken out: the debrief says so, nothing is written); null when there
 * is nothing to write for another reason (no career).
 */
export type RunHitSave = RivalSave | { noEffect: true } | null;

/**
 * One rival save from a won war's (`war`) and a hit's (`hit`), either of
 * which may be absent: the war's world (the later one), its wars and crew
 * changes, and both influence lists (the hit's last, so its value wins on a
 * shared field), and both lists of hit records.
 */
export function mergeRivalSaves(war: RivalSave | null, hit: RivalSave | null): RivalSave | null {
  if (!war || !hit) return war ?? hit;
  return {
    ...war,
    influence: [...war.influence, ...hit.influence],
    hits: [...(war.hits ?? []), ...(hit.hits ?? [])],
  };
}

/** The hits host (RivalService in the app; M5 item 4). */
export interface RunHitHost {
  /** The rival save a completed hit writes with its run's commit (see RunHitSave). */
  hitSave(run: { hit: JobHit; jobId: string; destinationCode: string; atMs: number; runChanges: readonly InfluenceEntry[] }): RunHitSave;
  /** The run's commit saved it. */
  hitApplied(save: RivalSave): void;
}

export interface RunServiceOptions {
  board: RunBoard;
  /** Territory (M5): the bonus on pay and XP and the influence runs move; none when absent. */
  territory?: RunTerritoryHost;
  /** Hits (M5 item 4): a completed hit's effect on its rival, written with the run; none when absent. */
  hits?: RunHitHost;
  /** The aircraft checks at accept; the app always passes AircraftService. */
  fleet?: RunFleet;
  /** Called with the new state after every change (wire to the run:updated push). */
  onUpdate: (state: RunState) => void;
  /**
   * Persists one engine state change with the ledger rows and logbook row it
   * caused (player.db, one transaction). Called once per change, in order.
   */
  commit?: (commit: RunCommit) => void;
  /** The career restored at launch; a fresh career when absent. */
  initialState?: RunEngineState;
  /** The tutorial restored at launch (db/tutorial-store.ts loadTutorial); pending when absent. */
  initialTutorial?: TutorialEngineState;
  /**
   * True once the career identity exists. The tutorial (and its board lock)
   * only applies to a career; without one (before onboarding, or with
   * player.db unavailable) the board works as in M1.
   */
  hasCareer?: () => boolean;
  /** The career's tutorial route resolved against airports.db; null when it can't be. */
  getTutorialRoute?: () => TutorialRoute | null;
  /** The player's current location (airport code) where a purchase is parked; null when unknown. */
  getLocationCode?: () => string | null;
  /** Travel, Relocate and the rescue (M2 task 2d); without it those commands refuse with `error`. */
  travel?: RunTravelHost;
  /** The crew (M6): bonuses and wages on completion, the crash cut, the rental discount. Absent: no crew. */
  crew?: RunCrewHost;
  /** Crew dispatch runs (M6 item 3): which owned aircraft are away with a crew member. Absent: none. */
  crewRuns?: RunCrewRunsHost;
  /** The labs (M7): the lab reward card's preview and effect. Absent: no lab runs, so the card is refused and kept. */
  labs?: RunLabsHost;
  /** The career id (seeds the reward card offers); null/absent: no offers (no career). */
  getCareerId?: () => string | null;
  /** The career's faction (Long Reach is offered only while a region rung is left to open); null/absent: none. */
  getFactionId?: () => string | null;
  /**
   * The career mode now (M3 task 4a), recorded on each board job at accept
   * (engine acceptJob `mode`). Absent: none recorded (the run reads as Normal).
   */
  getCareerMode?: () => CareerMode | null;
  /** A multiplayer crews load is active (M9 3b; MpService): no career run starts meanwhile [D]. Absent: never. */
  isMpLoadActive?: () => boolean;
  /** The reward cards restored at launch (db/cards-store.ts loadCardState + engine parseCardState); none when absent. */
  initialCards?: RewardCardState;
  /** The board cards fired for the latest boosted build (db/cards-store.ts loadBoardBoost); none when absent. */
  initialBoardBoost?: SavedBoardBoost | null;
  /** Career events, after the commit that caused them (the handler pager). */
  onCareerEvent?: (event: CareerEvent) => void;
  /** The player's realistic-failures setting (Mission Details' failure risk); off when absent. */
  getFailuresEnabled?: () => boolean;
  /** The career's sandbox options (M8 item 2; SandboxService): Fly Any Class and Unlock All Aircraft at accept and purchase. All off when absent. */
  getSandbox?: () => SandboxFlags;
  /** Which modifier explainers this profile has seen (migration 14); session memory when absent. */
  explainers?: ModifierExplainerStore;
  /** The handler's line for a divert call (the pager's template system); absent or null: no line. */
  callLine?: (offer: Omit<DivertOffer, 'line'>) => string | null;
  /** The line of a scripted operation's call (the pager's template system); absent or null: no line. */
  templateLine?: (lineKey: string, vars: { dest: string }) => string | null;
  /** The handler's line for the heat call (M3 task 4d; the pager's template system); absent or null: no line. */
  heatCallLine?: (offer: Omit<DivertOffer, 'line'>, siteCode: string) => string | null;
  /** The trade cargo restored at launch (db/cargo-store.ts loadCargoState + engine parseCargoState); none when absent. */
  initialCargo?: CargoState;
  /**
   * The airports near a point with their runways (2026-12-02; landing-fields.ts, airports.db): an off-field
   * drop's stop is judged against them. Absent: not judged (the drop misses as no data).
   */
  landingFields?: LandingFieldsLookup | null;
  /** Markets for buying and fly-it-yourself sales (M4 item 3); without it nothing can be bought and a sale finds no buyer. */
  trade?: RunTradeHost;
  now?: () => number;
  log?: (message: string) => void;
  /** Run balance; balance.tutorial is used when it has no `tutorial` block. */
  cfg?: RunConfig | TutorialConfig;
}

export class RunService {
  private readonly board: RunBoard;
  private readonly fleet: RunFleet | null;
  private readonly onUpdate: (state: RunState) => void;
  private readonly commitFn: (commit: RunCommit) => void;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly cfg: TutorialConfig;
  private readonly hasCareer: () => boolean;
  private readonly getTutorialRoute: () => TutorialRoute | null;
  private readonly getLocationCode: () => string | null;
  private readonly travel: RunTravelHost | null;
  private readonly crew: RunCrewHost | null;
  private readonly crewRuns: RunCrewRunsHost | null;
  private readonly labs: RunLabsHost | null;
  private readonly getCareerId: () => string | null;
  private readonly getFactionId: () => string | null;
  private readonly getCareerMode: () => CareerMode | null;
  private readonly isMpLoadActive: () => boolean;
  private readonly onCareerEvent: (event: CareerEvent) => void;
  private readonly getFailuresEnabled: () => boolean;
  private readonly landingFields: LandingFieldsLookup | null;
  private readonly getSandbox: () => SandboxFlags;
  private readonly missionCfg: MissionDetailsConfig;
  private readonly explainers: ModifierExplainerStore;
  private readonly callLine: ((offer: Omit<DivertOffer, 'line'>) => string | null) | null;
  private readonly templateLine: ((lineKey: string, vars: { dest: string }) => string | null) | null;
  private readonly territory: RunTerritoryHost | null;
  /** The influence the change being applied moved (M5); flushed by commit(). */
  private pendingInfluence: InfluenceChange | null = null;
  private readonly hits: RunHitHost | null;
  /** A completed hit's rival save (M5 item 4); flushed by commit() as RunCommit.rivals. */
  private pendingHit: RivalSave | null = null;
  private readonly heatCallLine: ((offer: Omit<DivertOffer, 'line'>, siteCode: string) => string | null) | null;
  /** What the banner's operation checklist last showed (templateChecklistKey). */
  private pushedChecklistKey = 'none';
  /** What the pager's call item last showed (divertCallKey). */
  private pushedCallKey = 'none';
  /** The modifier whose explainer the last accept should show; null when none (or once seen). */
  private pendingExplainer: ModifierId | null = null;
  /** What the banner last showed of the modifier status (modifierStatusKey). */
  private pushedModifierKey = 'none';
  /** What the banner last showed of the radar pill (radarStatusKey). */
  private pushedRadarKey = 'none';

  private state: RunEngineState;
  /** The reward cards: the open offers and the held cards. */
  private cards: RewardCardState;
  /** The board cards fired for one board build (its refresh counter); null when none. */
  private boardBoost: SavedBoardBoost | null;
  /** The open loan's id as of the last successful commit (so a commit can name the loan the career closed). */
  private committedLoanId: string | null;
  /** Crash debt as of the last successful commit (debtIncurred / debtCleared are its transitions). */
  private committedDebtUsd: number;
  /** Career events of the change being applied; emitted after its commit succeeds. */
  private pendingEvents: CareerEvent[] = [];
  private tutorial: TutorialEngineState;
  /** The tutorial row as last handed to commit (only changes are written). */
  private savedTutorial: SavedTutorial;
  /** Last known aircraft position; null until a sample has one, and after a disconnect. */
  private aircraft: LatLon | null = null;
  /** SIM ON GROUND of the latest sample; null until known, and after a disconnect. */
  private onGround: boolean | null = null;
  private pushedDistanceNm: number | null = null;
  /** The Mission Details last pushed, serialised (refreshMission compares against it). */
  private pushedMissionJson = 'null';
  private pushedCeiling: { airborne: boolean; above: boolean; aboveWholeSec: number; aglFt: number | null } | null = null;
  /** Ledger rows, the logbook row and grants of the change being applied; flushed by commit(). */
  private pendingLedger: LedgerEntry[] = [];
  private pendingLogbook: LogbookEntry | null = null;
  private pendingGrants: PendingGrantKind[] = [];
  private pendingAircraftMoves: { ownedAircraftId: string; locationCode: string }[] = [];
  private pendingAircraftWear: { ownedAircraftId: string; wear: AircraftWear }[] = [];
  private pendingAircraftConditions: NonNullable<RunCommit['aircraftConditions']> = [];
  private pendingAircraftSales: string[] = [];
  private pendingAircraftPurchases: OwnedAircraft[] = [];
  private pendingBoardOrigin: SavedBoardOrigin | null = null;
  private pendingAircraftGrants: OwnedAircraft[] = [];
  private pendingCards: CardChanges = {};
  private pendingSpecialOp: NonNullable<RunCommit['specialOpCompleted']> | null = null;
  /** How the run just completed was flown (shared-route results, M9 2c-ii). */
  private pendingRouteRun: RouteRunFacts | null = null;
  /** The trade cargo (M4 item 3): holds, stashes and today's purchases. */
  private cargo: CargoState;
  private readonly tradeHost: RunTradeHost | null;
  /** Holds and stashes the change rewrote, and the units it bought; flushed by commit(). */
  private pendingHolds = new Map<string, CargoLine[]>();
  private pendingStashes = new Map<string, CargoLine[]>();
  private pendingPurchases: CargoPurchase[] = [];
  private pendingCrewHire: CrewHireCommit | null = null;
  private pendingLabs: LabCommit | null = null;
  private pendingCrewRuns: CrewRunCommit | null = null;
  /** A rival save whose won turf wars this commit pays (M5 item 3b). */
  private pendingRivals: RivalSave | null = null;

  constructor(opts: RunServiceOptions) {
    this.board = opts.board;
    this.fleet = opts.fleet ?? null;
    this.onUpdate = opts.onUpdate;
    this.commitFn = opts.commit ?? (() => {});
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
    const cfg = opts.cfg ?? DEFAULT_RUN_CONFIG;
    this.cfg = { tutorial: balance.tutorial, ...cfg };
    this.hasCareer = opts.hasCareer ?? (() => false);
    this.getTutorialRoute = opts.getTutorialRoute ?? (() => null);
    this.getLocationCode = opts.getLocationCode ?? (() => null);
    this.travel = opts.travel ?? null;
    this.crew = opts.crew ?? null;
    this.crewRuns = opts.crewRuns ?? null;
    this.labs = opts.labs ?? null;
    this.getCareerId = opts.getCareerId ?? (() => null);
    this.getFactionId = opts.getFactionId ?? (() => null);
    this.getCareerMode = opts.getCareerMode ?? (() => null);
    this.isMpLoadActive = opts.isMpLoadActive ?? (() => false);
    this.onCareerEvent = opts.onCareerEvent ?? (() => {});
    this.getFailuresEnabled = opts.getFailuresEnabled ?? (() => false);
    this.landingFields = opts.landingFields ?? null;
    this.getSandbox = opts.getSandbox ?? (() => NO_SANDBOX);
    this.explainers = opts.explainers ?? memoryModifierExplainerStore();
    this.callLine = opts.callLine ?? null;
    this.templateLine = opts.templateLine ?? null;
    this.territory = opts.territory ?? null;
    this.hits = opts.hits ?? null;
    this.heatCallLine = opts.heatCallLine ?? null;
    this.missionCfg = { ...DEFAULT_MISSION_DETAILS_CONFIG, ...pickMissionCfg(this.cfg) };
    this.state = opts.initialState ?? initialRunState(this.cfg);
    this.cards = opts.initialCards ?? { offers: [], held: [] };
    this.cargo = opts.initialCargo ?? EMPTY_CARGO;
    this.tradeHost = opts.trade ?? null;
    this.boardBoost = opts.initialBoardBoost ?? null;
    this.committedLoanId = this.state.career.loan?.id ?? null;
    this.committedDebtUsd = this.state.career.crashDebtUsd;
    this.tutorial = opts.initialTutorial ?? initialTutorialState();
    this.savedTutorial = savedTutorialOf(this.tutorial);
  }

  getState(): RunState {
    return {
      active: this.state.active,
      status: runStatus(this.state),
      liveDistanceNm: distanceToDestinationNm(this.state, this.aircraft),
      lastDebrief: this.state.lastDebrief,
      lastCrash: this.state.lastCrash,
      career: careerProgressOf(this.state.career, this.cfg),
      tutorial: this.hasCareer() ? tutorialViewOf(this.tutorial, this.getTutorialRoute()) : null,
      mission: this.getMissionDetails(),
      modifierStatus: modifierStatusOf(this.state.active, this.cfg),
      modifierExplainer: this.pendingExplainer !== null && this.state.active?.job.modifier?.id === this.pendingExplainer ? this.pendingExplainer : null,
      // At most one INCOMING CALL is open: a divert, or the heat call (M3 task 4d).
      divertCall: divertCallOf(this.state.active, this.cfg) ?? heatCallOf(this.state.active, this.cfg),
      templateCall: templateCallOf(this.state.active),
      templateChecklist: templateView(this.state.active, this.aircraft),
      radarStatus: radarStatusOf(this.state.active, this.cfg),
    };
  }

  /** The modifiers whose explainer this profile has seen. */
  getExplainersSeen(): ModifierId[] {
    return this.explainers.seen();
  }

  /** Records that a modifier's explainer was seen (only that flag) and pushes the state without it. */
  markExplainerSeen(id: ModifierId): RunState {
    this.explainers.markSeen(id, this.now());
    if (this.pendingExplainer === id) this.pendingExplainer = null;
    return this.push();
  }

  /**
   * The active run's Mission Details, or null without one. The failure risk is
   * the pre-accept warning (engine failureRiskWarning) for the owned aircraft
   * flying the run; a rental or the first flight has none.
   */
  getMissionDetails(): MissionDetails | null {
    const active = this.state.active;
    if (!active) return null;
    const fleet = this.fleet?.acceptContext();
    const failuresEnabled = this.getFailuresEnabled();
    const flown = active.aircraft;
    const ownedId = flown?.ownedAircraftId ?? null;
    const warning =
      flown && ownedId
        ? failureRiskWarning({
            settingOn: failuresEnabled,
            recognisedCatalogId: flown.catalogId,
            originCode: active.job.origin.code,
            owned: (fleet?.owned ?? []).filter((o) => o.id === ownedId),
          })
        : null;
    return missionDetailsOf(active, fleet?.catalogue ?? DEFAULT_CATALOGUE, this.missionCfg, {
      failuresEnabled,
      failureRisk: warning ? { worstPart: warning.worstPart } : null,
      tutorial: isTutorialRun(active),
    });
  }

  /** A host-side input of the Mission Details changed (the failures setting, the fleet): push when the details did. */
  refreshMission(): void {
    if (JSON.stringify(this.getMissionDetails()) !== this.pushedMissionJson) this.push();
  }

  /** In-memory career totals (cash, total XP, level). */
  getCareer(): CareerTotals {
    return this.state.career;
  }

  /** The tutorial as hosted (status, attempts, live ceiling). */
  getTutorial(): TutorialEngineState {
    return this.tutorial;
  }

  /** The career level (the board generates for it). */
  getLevel(): number {
    return this.state.career.level;
  }

  /** True while a run (or a tutorial attempt) is active. */
  isRunActive(): boolean {
    return this.state.active !== null;
  }

  /** The active run, or null. */
  getActive(): ActiveRun | null {
    return this.state.active;
  }

  /**
   * An in-sim failure triggered during the active run (M2 condition-based
   * failures; FailureService): recorded on the run (the debrief's "Mechanical
   * failure" row, the part's extra wear at run end), saved and pushed.
   */
  noteMechanicalFailure(failure: RunFailure): void {
    if (!this.state.active) return;
    this.state = noteRunFailure(this.state, failure);
    this.log(`[run] mechanical failure on ${this.state.active?.job.id ?? '?'}: ${failure.event} (${failure.part}, +${failure.extraWear} wear at run end)`);
    this.commit();
    this.push();
  }

  /**
   * The sim connection dropped while the active run's failure of `event` (one
   * without a read-back) was set (M2 failures 3b; FailureService): flagged
   * "possibly still active" for the banner and the debrief, saved and pushed.
   */
  noteFailurePossiblyActive(event: FailureEventName): void {
    if (!this.state.active) return;
    const marked = markFailurePossiblyActive(this.state.active, event);
    if (!marked) return;
    this.state = { ...this.state, active: marked };
    this.log(`[run] ${event} may still be active in the sim (connection lost or flight left while it was set)`);
    this.commit();
    this.push();
  }

  /** The owned aircraft flying the active run, or null (no run, a rental, the tutorial). */
  activeOwnedAircraftId(): string | null {
    return this.state.active?.aircraft?.ownedAircraftId ?? null;
  }

  /** Repair one part (or all) of an owned aircraft for cash (engine repairAircraft). */
  repairAircraft(ownedId: string, scope: RepairScope): HangarOutcome {
    const outcome = repairAircraft(this.hangarContext(), ownedId, scope, this.cfg);
    if (!outcome.ok) return outcome;
    const nowMs = this.now();
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_AIRCRAFT_REPAIR, -outcome.costUsd, ownedId);
    this.pendingAircraftConditions.push({ ownedAircraftId: ownedId, condition: outcome.aircraft.condition });
    if (!this.commit()) {
      this.state = before;
      return { ok: false, reason: 'error' };
    }
    this.log(`[aircraft] repaired ${scope} of ${ownedId} for $${outcome.costUsd}`);
    this.push();
    return { ok: true };
  }

  /** Sell an owned aircraft at its resale value; crash debt is paid first (engine sellAircraft). */
  sellAircraft(ownedId: string): HangarOutcome {
    const outcome = sellAircraft(this.hangarContext(), ownedId, this.cfg);
    if (!outcome.ok) return outcome;
    const nowMs = this.now();
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_CRASH_DEBT_REPAYMENT, outcome.debtRepaidUsd, ownedId);
    this.record(nowMs, LEDGER_AIRCRAFT_SALE, outcome.toCashUsd, ownedId);
    this.pendingAircraftSales.push(ownedId);
    if (!this.commit()) {
      this.state = before;
      return { ok: false, reason: 'error' };
    }
    this.log(`[aircraft] sold ${ownedId} (${outcome.aircraft.catalogId}) for $${outcome.proceedsUsd} (crash debt repaid $${outcome.debtRepaidUsd})`);
    this.push();
    return { ok: true };
  }

  /**
   * Buy a catalogue or custom aircraft at the current location for cash
   * (engine buyAircraft): one commit with the aircraftPurchase ledger row and
   * the new owned row.
   */
  buyAircraft(catalogId: string): BuyOutcomeForIpc {
    const fleet = this.fleet?.acceptContext();
    const nowMs = this.now();
    const outcome = buyAircraft(
      {
        catalogue: this.catalogue(),
        owned: fleet?.owned ?? [],
        career: this.state.career,
        level: this.state.career.level,
        runActive: this.isRunActive(),
        locationCode: this.getLocationCode(),
        nowMs,
        // Unlock All Aircraft (M8 sandbox) lifts the class gate; the price still applies.
        sandbox: this.getSandbox(),
      },
      catalogId,
    );
    if (!outcome.ok) return outcome;
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_AIRCRAFT_PURCHASE, -outcome.priceUsd, outcome.aircraft.id);
    this.pendingAircraftPurchases.push(outcome.aircraft);
    if (!this.commit()) {
      this.state = before;
      return { ok: false, reason: 'error' };
    }
    this.log(`[aircraft] bought ${outcome.aircraft.catalogId} (${outcome.aircraft.id}) at ${outcome.aircraft.locationCode} for $${outcome.priceUsd}`);
    this.push();
    return { ok: true, ownedId: outcome.aircraft.id };
  }

  /**
   * Charter yourself to a discovered airport (engine charterTravel): one
   * commit with the travelFare ledger row and the new board origin, then the
   * board regenerates from there. Never touches the sim.
   */
  charterTravel(destCode: string, options: TravelOptions = {}): TravelOutcomeForIpc {
    const host = this.travel?.context();
    if (!this.travel || !host) return { ok: false, reason: 'error' };
    const outcome = charterTravel(
      {
        career: this.state.career,
        runActive: this.isRunActive(),
        location: host.location,
        discovered: host.discovered,
        regions: host.regions,
        confirmOutsideRegions: options.confirmOutsideRegions === true,
      },
      destCode,
    );
    if (!outcome.ok) return outcome;
    const code = outcome.destination.code;
    const origin = this.travel.originAfterTravel(code);
    if (!origin) return { ok: false, reason: 'unknownDestination' };
    const nowMs = this.now();
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_TRAVEL_FARE, -outcome.costUsd, code);
    this.pendingBoardOrigin = origin;
    const beforeCards = this.cards;
    const beforeBoost = this.boardBoost;
    // The board drawn at the destination (counter origin.refreshCounter) takes the board cards.
    this.fireBoardCards(origin.refreshCounter);
    if (!this.commit()) {
      this.state = before;
      this.cards = beforeCards;
      this.boardBoost = beforeBoost;
      return { ok: false, reason: 'error' };
    }
    this.log(`[travel] chartered ${host.location?.code ?? '?'} to ${code} (${outcome.distanceNm.toFixed(1)} nm) for $${outcome.costUsd}`);
    this.travel.applyTravel(code);
    this.push();
    return { ok: true };
  }

  /**
   * Ferry an owned parked aircraft to a discovered airport (engine
   * ferryAircraft): one commit with the aircraftFerry ledger row and the move.
   */
  ferryAircraft(ownedId: string, destCode: string, options: TravelOptions = {}): TravelOutcomeForIpc {
    const host = this.travel?.context();
    if (!host) return { ok: false, reason: 'error' };
    const catalogue = this.catalogue();
    const outcome = ferryAircraft(
      {
        career: this.state.career,
        runActive: this.isRunActive(),
        location: host.location,
        discovered: host.discovered,
        regions: host.regions,
        confirmOutsideRegions: options.confirmOutsideRegions === true,
        owned: this.fleet?.acceptContext().owned ?? [],
        activeOwnedId: this.activeOwnedAircraftId(),
        cargoAboardIds: cargoAboardIds(this.cargo),
        crewFlownIds: this.crewFlownIds(),
        classOf: (id) => catalogEntry(id, catalogue)?.class ?? null,
        resolve: host.resolve,
      },
      ownedId,
      destCode,
    );
    if (!outcome.ok) return outcome;
    const nowMs = this.now();
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_AIRCRAFT_FERRY, -outcome.costUsd, ownedId);
    this.pendingAircraftMoves.push({ ownedAircraftId: ownedId, locationCode: outcome.destination.code });
    if (!this.commit()) {
      this.state = before;
      return { ok: false, reason: 'error' };
    }
    this.log(`[travel] ferried ${ownedId} ${outcome.from.code} to ${outcome.destination.code} (${outcome.distanceNm.toFixed(1)} nm) for $${outcome.costUsd}`);
    this.push();
    return { ok: true };
  }

  /**
   * "Set up at home turf" (engine homeTurfRescue): free; one commit with the
   * board origin at home and the current aircraft's move (when there is one).
   */
  rescueHomeTurf(): TravelOutcomeForIpc {
    const host = this.travel?.context();
    if (!this.travel || !host) return { ok: false, reason: 'error' };
    const fleet = this.fleet?.acceptContext();
    const outcome = homeTurfRescue({
      homeCode: host.homeCode,
      locationCode: host.location?.code ?? null,
      boardJobCount: host.boardJobCount,
      outOfTerritory: host.outOfTerritory,
      runActive: this.isRunActive(),
      home: host.homeCode !== null ? host.resolve(host.homeCode) : null,
      recognition: fleet?.recognition ?? { state: 'notConnected' },
      // An aircraft away with a crew member (M6 item 3) stays where it is.
      owned: this.notCrewFlown(fleet?.owned ?? []),
    });
    if (!outcome.ok) return outcome;
    const code = outcome.home.code;
    const origin = this.travel.originAfterTravel(code);
    if (!origin) return { ok: false, reason: 'unknownDestination' };
    this.pendingBoardOrigin = origin;
    if (outcome.aircraft) this.pendingAircraftMoves.push({ ownedAircraftId: outcome.aircraft.id, locationCode: code });
    // The stash where you stand goes home too (§2 [C]; M4 item 3), in this commit.
    const beforeCargo = this.cargo;
    const fromCode = host.location?.code ?? null;
    if (fromCode !== null) this.stageCargo(moveStash(this.cargo, fromCode, code));
    const beforeCards = this.cards;
    const beforeBoost = this.boardBoost;
    this.fireBoardCards(origin.refreshCounter);
    if (!this.commit()) {
      this.cards = beforeCards;
      this.boardBoost = beforeBoost;
      this.cargo = beforeCargo;
      return { ok: false, reason: 'error' };
    }
    const withAircraft = outcome.aircraft ? ` with ${outcome.aircraft.id}` : '';
    this.log(`[travel] set up at home turf: ${host.location?.code ?? '?'} to ${code}${withAircraft} (free)`);
    this.travel.applyTravel(code);
    this.push();
    return { ok: true };
  }

  /** The trade cargo (M4 item 3): every hold, every stash, today's purchases. */
  getCargo(): CargoState {
    return this.cargo;
  }

  /** Owned aircraft carrying trade goods (no sale, no board job). */
  cargoAboardIds(): string[] {
    return cargoAboardIds(this.cargo);
  }

  /** What decides whether trade is open (engine CargoAccess). */
  cargoAccess(): CargoAccess {
    return {
      hasCareer: this.hasCareer() && this.getCareerId() !== null,
      level: this.state.career.level,
      runActive: this.isRunActive(),
      locationCode: this.getLocationCode(),
      activeOwnedId: this.activeOwnedAircraftId(),
      crewFlownIds: this.crewFlownIds(),
    };
  }

  /** Owned aircraft a crew member is flying now (M6 item 3); none without the host. */
  crewFlownIds(): string[] {
    try {
      return [...(this.crewRuns?.crewFlownIds() ?? [])];
    } catch (err) {
      this.log(`[crew] could not read the crew runs: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** The fleet without the aircraft away with a crew member. */
  private notCrewFlown(owned: readonly OwnedAircraft[]): OwnedAircraft[] {
    const flown = new Set(this.crewFlownIds());
    return owned.filter((o) => !flown.has(o.id));
  }

  /**
   * Commits a crew run change (see the class notes): cash and crash debt, the
   * ledger rows, the cargo, the aircraft moves and wear, the influence and
   * the run rows, in one transaction. False when the write failed (nothing
   * changed in memory).
   */
  commitCrewRuns(change: CrewRunsChange): boolean {
    const before = this.state;
    const beforeCargo = this.cargo;
    this.state = { ...this.state, career: { ...this.state.career, cashUsd: change.money.cashUsd, crashDebtUsd: change.money.crashDebtUsd } };
    for (const row of change.ledger) this.record(row.ts, row.category, row.amountUsd, row.ref);
    this.stageCargo(change.cargo);
    this.pendingAircraftMoves.push(...change.aircraftMoves);
    for (const w of change.aircraftWear) this.wearAircraft({ ownedAircraftId: w.ownedAircraftId, wear: w.wear, crash: false }, 'crew run');
    if (change.influence.length > 0) this.pendingInfluence = { careerId: change.crewRuns.careerId, entries: change.influence };
    this.pendingCrewRuns = change.crewRuns;
    if (!this.commit()) {
      this.state = before;
      this.cargo = beforeCargo;
      return false;
    }
    this.push();
    return true;
  }

  /**
   * Commits a remote crew trade (M6 item 4; engine crew/remoteTrade.ts): cash
   * and crash debt, its ledger rows, the hold and (on a buy) the units
   * against the station's daily cap, in one transaction. False when the write
   * failed (nothing changed in memory).
   */
  commitCrewTrade(change: CrewTradeChange): boolean {
    const before = this.state;
    const beforeCargo = this.cargo;
    this.state = { ...this.state, career: { ...this.state.career, cashUsd: change.money.cashUsd, crashDebtUsd: change.money.crashDebtUsd } };
    for (const row of change.ledger) this.record(row.ts, row.category, row.amountUsd, row.ref);
    this.stageCargo(change.cargo, change.purchase ?? undefined);
    if (!this.commit()) {
      this.state = before;
      this.cargo = beforeCargo;
      return false;
    }
    this.push();
    return true;
  }

  /** An owned aircraft with its hold capacity (catalogue cargo kg); null when no owned aircraft has the id. */
  private tradeAircraft(ownedId: string): { id: string; locationCode: string; capacityKg: number } | null {
    const owned = this.fleet?.acceptContext().owned.find((o) => o.id === ownedId);
    if (!owned) return null;
    const entry = catalogEntry(owned.catalogId, this.catalogue());
    return { id: owned.id, locationCode: owned.locationCode, capacityKg: entry?.cargoKg ?? 0 };
  }

  /**
   * Buy goods here into an owned aircraft parked here (engine buyGoods): one
   * commit with the tradePurchase ledger row, the hold and the purchase row.
   */
  buyGoods(ownedId: string, commodityId: string, units: number): CargoOutcomeForIpc {
    const access = this.cargoAccess();
    const nowMs = this.now();
    const market = access.locationCode !== null ? (this.tradeHost?.marketAt(access.locationCode, nowMs, access.level) ?? null) : null;
    const perksAt = this.tradeHost?.perksAt ?? noTradePerks;
    const outcome = buyGoods({
      cargo: this.cargo,
      career: this.state.career,
      access,
      market,
      aircraft: this.tradeAircraft(ownedId),
      perks: access.locationCode !== null ? perksAt(access.locationCode) : null,
      commodityId,
      units,
    });
    if (!outcome.ok) return outcome;
    const before = this.state;
    const beforeCargo = this.cargo;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_TRADE_PURCHASE, -outcome.totalUsd, `${outcome.code};${commodityId};${units}`);
    this.stageCargo(outcome.cargo, { dateUtc: outcome.dateUtc, code: outcome.code, tier: outcome.tier, units });
    if (!this.commit()) {
      this.state = before;
      this.cargo = beforeCargo;
      return { ok: false, reason: 'error' };
    }
    this.log(`[trade] bought ${units} ${commodityId} at ${outcome.code} for $${outcome.totalUsd} ($${outcome.unitPriceUsd} each) into ${ownedId}`);
    this.push();
    return { ok: true };
  }

  /** Load from the stash at the aircraft's field into its hold (engine loadCargo): one commit, no cash. */
  loadCargo(ownedId: string, commodityId: string, units: number): CargoOutcomeForIpc {
    return this.moveCargo('load', ownedId, commodityId, units);
  }

  /** Unload from the hold into the stash at the aircraft's field (engine unloadCargo): one commit, no cash. */
  unloadCargo(ownedId: string, commodityId: string, units: number): CargoOutcomeForIpc {
    return this.moveCargo('unload', ownedId, commodityId, units);
  }

  private moveCargo(direction: 'load' | 'unload', ownedId: string, commodityId: string, units: number): CargoOutcomeForIpc {
    const input = { cargo: this.cargo, access: this.cargoAccess(), aircraft: this.tradeAircraft(ownedId), commodityId, units };
    const outcome = direction === 'load' ? loadCargo(input) : unloadCargo(input);
    if (!outcome.ok) return outcome;
    const beforeCargo = this.cargo;
    this.stageCargo(outcome.cargo);
    if (!this.commit()) {
      this.cargo = beforeCargo;
      return { ok: false, reason: 'error' };
    }
    this.log(`[trade] ${direction === 'load' ? 'loaded' : 'unloaded'} ${units} ${commodityId} ${direction === 'load' ? 'into' : 'from'} ${ownedId}`);
    this.push();
    return { ok: true };
  }

  /**
   * Fly it yourself (M4 item 3): accepts the trade run's job (engine
   * tradeJobOf; the caller checked the dispatch rules with tradeRunRefusal).
   * The accept checks run against the owned aircraft holding the goods only:
   * when the aircraft loaded in MSFS isn't that one (a rental would be
   * offered), it is refused with `simAircraftMismatch`. No rent, no divert or
   * heat call; the Normal/Challenging mode is recorded as for any run.
   */
  acceptTrade(job: BoardJob, options: { force?: boolean } = {}): TradeAcceptOutcome {
    const refuse = (reason: TradeAcceptFailure, distanceNm: number | null = null): TradeAcceptOutcome => ({ ok: false, reason, distanceNm, state: this.getState() });
    if (this.boardLocked()) return refuse('tutorialPending');
    if (this.isMpLoadActive()) return refuse('mpLoadActive');
    const ownedId = job.trade?.ownedAircraftId;
    if (!ownedId || !this.fleet) return refuse('error');
    const fleet = this.fleet.acceptContext();
    const nowMs = this.now();
    const mode = this.getCareerMode();
    const outcome = acceptJob(
      this.state,
      job,
      {
        aircraft: this.aircraft,
        nowMs,
        force: options.force === true,
        fleet: { ...fleet, owned: fleet.owned.filter((o) => o.id === ownedId), confirmRent: false },
        ...(mode ? { mode } : {}),
      },
      this.cfg,
    );
    if (!outcome.ok) {
      const rental = outcome.reason === 'rentNotConfirmed' || outcome.reason === 'cannotAffordRent';
      return refuse(rental ? 'simAircraftMismatch' : outcome.reason, outcome.distanceNm);
    }
    if (outcome.state.active?.aircraft?.ownedAircraftId !== ownedId) return refuse('simAircraftMismatch');
    this.state = outcome.state;
    this.pendingExplainer = null;
    this.log(`[trade] fly it yourself: ${job.id} in ${ownedId} to ${job.destination.code}${outcome.state.active?.forced ? ' (away from the origin)' : ''}`);
    const entry = catalogEntry(outcome.state.active.aircraft.catalogId, this.catalogue());
    this.pendingEvents.push({
      kind: 'runAccepted',
      destCode: job.destination.code,
      cargo: commodityById(job.commodityId)?.name ?? null,
      aircraft: entry?.name ?? null,
    });
    this.commit();
    return { ok: true, state: this.push() };
  }

  /**
   * Hire a crew member (M6; engine hireCrew: level, rank slots, cash): one
   * commit with the crewRecruit ledger row, the member row and the rank's next
   * draw counter. The caller (CrewService) checked the candidate is in the
   * current draw. Allowed during a run [D].
   */
  hireCrew(req: CrewHireRequest): CrewHireOutcome {
    const nowMs = this.now();
    const outcome = hireCrew(this.state.career, req.roster, req.candidate, {
      level: this.state.career.level,
      stationCode: req.stationCode,
      stationContinent: req.stationContinent,
      nowMs,
    });
    if (!outcome.ok) return outcome;
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_CREW_RECRUIT, -outcome.costUsd, outcome.member.id);
    this.pendingCrewHire = { careerId: req.careerId, member: outcome.member, nextDrawCounter: req.nextDrawCounter };
    if (!this.commit()) {
      this.state = before;
      return { ok: false, reason: 'error' };
    }
    const m = outcome.member;
    this.log(`[crew] hired ${m.name} (${m.role}, rank ${m.rank}, skill ${m.skill}) for $${outcome.costUsd}`);
    this.push();
    return { ok: true, member: m };
  }

  /**
   * A lab or safehouse change (M7 item 1; LabService): the career money after
   * it, the cargo with its batches (null: the stash didn't move), its ledger
   * rows and its lab rows, in one commit. Returns false (and changes nothing)
   * when the write failed. Allowed during a run (the lab tick never waits).
   * `cardUsed` (the lab reward card, M7): the held card leaves in the same
   * commit; false (nothing written) when no such saved lab card is held.
   */
  commitLabChange(change: LabMoneyChange): boolean {
    const before = this.state;
    const beforeCargo = this.cargo;
    const beforeCards = this.cards;
    if (change.cardUsed) {
      const id = change.cardUsed.heldId;
      if (!this.cards.held.some((h) => h.id === id && h.kind === 'saved' && h.effect === 'finishLabBatches')) return false;
      this.cards = { ...this.cards, held: this.cards.held.filter((h) => h.id !== id) };
      this.pendingCards = { heldUsed: [{ id, ref: change.cardUsed.ref }] };
    }
    this.state = { ...this.state, career: { ...this.state.career, cashUsd: change.career.cashUsd, crashDebtUsd: change.career.crashDebtUsd } };
    for (const row of change.ledger) this.record(row.atMs, row.category, row.amountUsd, row.ref);
    if (change.cargo) this.stageCargo(change.cargo);
    this.pendingLabs = change.labs;
    this.pendingInfluence = change.influence ?? null;
    if (!this.commit()) {
      this.state = before;
      this.cargo = beforeCargo;
      this.cards = beforeCards;
      return false;
    }
    this.push();
    return true;
  }

  /**
   * Pay won turf wars (M5 item 3b; deep dive §7 "$500 × your level + XP"):
   * each reward's cash pays crash debt first, the rest reaches cash, the loan
   * takes nothing (like card cash; engine applyCardCash), with a
   * crashDebtRepayment and a turfWarWon ledger row (ref
   * 'turfwar:<rival>@<airport>@<start>'); its XP is added (engine applyXp; a
   * level-up is a career event). One commit with the rival save that won
   * them (`rivals`), so the tick and its reward are written together. Returns
   * false (and changes nothing) when the commit failed.
   */
  payTurfWarWins(rewards: readonly TurfWarReward[], rivals: RivalSave): boolean {
    const before = this.state;
    let career = this.state.career;
    for (const r of rewards) {
      const ref = turfWarLedgerRef(r.war);
      const paid = applyCardCash(career, r.cashUsd);
      career = paid.career;
      this.record(r.atMs, LEDGER_CRASH_DEBT_REPAYMENT, paid.applied.debtRepaidUsd, ref);
      this.record(r.atMs, LEDGER_TURF_WAR_WON, paid.applied.toCashUsd, ref);
      const xp = applyXp(career, r.xp);
      if (xp.levelUps.length > 0) {
        const last = xp.levelUps[xp.levelUps.length - 1]!;
        this.pendingEvents.push({ kind: 'levelUp', fromLevel: career.level, level: xp.level, title: last.title, unlockIds: xp.levelUps.flatMap((u) => u.unlockIds) });
        this.log(`[run] level up: L${career.level} -> L${xp.level}`);
      }
      career = { ...career, totalXp: xp.totalXp, level: xp.level };
      this.log(`[rivals] turf war won at ${r.war.code}: +$${r.cashUsd} (crash debt repaid $${paid.applied.debtRepaidUsd}), +${r.xp} XP`);
    }
    this.state = { ...this.state, career };
    this.pendingRivals = rivals;
    if (!this.commit()) {
      this.state = before;
      return false;
    }
    this.push();
    return true;
  }

  /** The crew's effects on a flight of the job; null without a crew host, or on the tutorial flight. */
  private crewEffects(job: BoardJob): CrewRunEffects | null {
    if (!this.crew || isTutorialRun(this.state.active)) return null;
    try {
      return this.crew.effectsFor(job);
    } catch (err) {
      this.log(`[crew] could not compute the crew's effects: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The Loan app's view: lock, offer, open loan, cash and crash debt (engine loanStateOf). */
  getLoanState(): LoanState {
    return loanStateOf(this.state.career, this.cfg);
  }

  /**
   * Take a loan (engine takeLoan: level, one loan at a time, the tier's min
   * and max): one commit with the loanDrawn ledger row (its ref records the
   * up-front interest) and the loan row. Allowed during a run.
   */
  takeLoan(principalUsd: number): LoanOutcomeForIpc {
    const nowMs = this.now();
    const outcome = takeLoan(this.state.career, this.state.career.level, principalUsd, nowMs, this.cfg);
    if (!outcome.ok) return outcome;
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_LOAN_DRAWN, outcome.loan.principalUsd, loanDrawnRef(outcome.loan));
    this.pendingEvents.push({ kind: 'loanTaken', loanId: outcome.loan.id, amountUsd: outcome.loan.principalUsd });
    if (!this.commit()) {
      this.state = before;
      return { ok: false, reason: 'error' };
    }
    const l = outcome.loan;
    this.log(`[loan] took ${l.id}: $${l.principalUsd} (class ${l.tierClass} tier), owes $${l.owedUsd} incl. $${l.interestUsd} interest`);
    this.push();
    return { ok: true };
  }

  /**
   * One Settings → Sandbox cash grant (M8 item 2; engine sandboxGrant): one
   * commit with the sandboxGrant ledger row; straight to cash. Allowed during
   * a run. False when the commit failed (nothing changed).
   */
  takeSandboxGrant(): boolean {
    const nowMs = this.now();
    const grant = sandboxGrant(this.state.career);
    const before = this.state;
    this.state = { ...this.state, career: grant.career };
    this.record(nowMs, LEDGER_SANDBOX_GRANT, grant.amountUsd, sandboxGrantRef(nowMs));
    if (!this.commit()) {
      this.state = before;
      return false;
    }
    this.log(`[sandbox] grant: +$${grant.amountUsd}`);
    this.push();
    return true;
  }

  /** An extra loan payment from cash (engine payLoan): one commit with the loanRepayExtra ledger row and the loan row. */
  payLoan(payment: LoanPayment): LoanOutcomeForIpc {
    const outcome = payLoan(this.state.career, payment);
    if (!outcome.ok) return outcome;
    const nowMs = this.now();
    const before = this.state;
    this.state = { ...this.state, career: outcome.career };
    this.record(nowMs, LEDGER_LOAN_REPAY_EXTRA, -outcome.paidUsd, outcome.loanId);
    if (!this.commit()) {
      this.state = before;
      return { ok: false, reason: 'error' };
    }
    this.log(`[loan] paid $${outcome.paidUsd} on ${outcome.loanId}${outcome.closed ? ' (paid off)' : ''}`);
    this.push();
    return { ok: true };
  }

  /** The reward cards as the Tablet and the pick panel show them (engine rules for what USE would do now). */
  getRewardCardsState(): RewardCardsState {
    const ctx = this.cardUseContext();
    const active = this.state.active;
    const held = this.cards.held.map((h): HeldCardView => {
      const view: HeldCardView = {
        ...h,
        useBlocked: h.kind === 'saved' ? useBlockedReason(h, ctx) : null,
        trigger: h.kind === 'waiting' ? waitingCardTrigger(h.effect) : null,
        actsFromNextRun: cardActsFromNextRun(h, active),
      };
      if (h.kind !== 'saved') return view;
      switch (h.effect) {
        case 'freeAircraft':
          return { ...view, choices: freeAircraftChoices(h.maxClass ?? 1, ctx.level), parkAtCode: ctx.locationCode };
        case 'repairFleet': {
          const catalogue = this.catalogue();
          const repairs = repairFleetTargets(ctx.owned).map((o) => ({
            ownedAircraftId: o.id,
            name: catalogEntry(o.catalogId, catalogue)?.name ?? o.catalogId,
            locationCode: o.locationCode,
            condition: { ...o.condition },
          }));
          return { ...view, repairs };
        }
        case 'wipeDebts': {
          const q = wipeDebtsQuote(h, ctx.career);
          return { ...view, wipe: { debtUsd: q.debtUsd, loan: q.loan ? { id: q.loan.id, remainingUsd: q.loan.remainingUsd } : null } };
        }
        case 'finishLabBatches':
          return { ...view, labBatches: this.labCardPreview() };
        default:
          return view;
      }
    });
    return { offers: this.cards.offers, held };
  }

  /** The reward card state as hosted (tests). */
  getCards(): RewardCardState {
    return this.cards;
  }

  /**
   * The board cards' boost for a board drawn with this refresh counter (the
   * board asks while drawing); null unless cards were fired for that build.
   */
  boardCardBoost(refreshCounter: number): BoardCardBoost | null {
    const b = this.boardBoost;
    return b && b.refreshCounter === refreshCounter ? boardBoostOf(b.effects, this.cfg) : null;
  }

  /**
   * Pick one card of an open offer, named by id (engine pickCard): one commit
   * with that offer closed, the held card (if it is kept) and the card cash's
   * ledger rows (crashDebtRepayment first, then rewardCard; never the loan).
   */
  pickRewardCard(offerId: string, cardId: string): CardOutcomeForIpc {
    const nowMs = this.now();
    const outcome = pickCard({ cards: this.cards, career: this.state.career, level: this.state.career.level, nowMs }, offerId, cardId);
    if (!outcome.ok) return outcome;
    const before = this.state;
    const beforeCards = this.cards;
    this.state = { ...this.state, career: outcome.career };
    this.cards = outcome.cards;
    const ref = `${outcome.offerId}#${outcome.picked.cardId}`;
    if (outcome.cash) {
      this.record(nowMs, LEDGER_CRASH_DEBT_REPAYMENT, outcome.cash.debtRepaidUsd, ref);
      this.record(nowMs, LEDGER_REWARD_CARD, outcome.cash.toCashUsd, ref);
    }
    this.pendingCards = {
      offerClosed: { id: outcome.offerId, pickedCardId: outcome.picked.cardId },
      heldAdded: outcome.held ? [outcome.held] : [],
    };
    if (!this.commit()) {
      this.state = before;
      this.cards = beforeCards;
      return { ok: false, reason: 'error' };
    }
    const cash = outcome.cash ? ` (+$${outcome.cash.toCashUsd} cash, crash debt repaid $${outcome.cash.debtRepaidUsd})` : '';
    this.log(`[cards] picked ${outcome.picked.cardId} from ${outcome.offerId}${cash}`);
    this.push();
    return { ok: true };
  }

  /**
   * Use a saved card (engine useSavedCard): one commit with what it did and the
   * card marked used. `catalogId`: the free aircraft card's choice.
   */
  useRewardCard(heldId: string, catalogId: string | null = null): CardOutcomeForIpc {
    const ctx = this.cardUseContext();
    const outcome = useSavedCard({ ...ctx, cards: this.cards }, heldId, catalogId);
    if (!outcome.ok) return outcome;
    if (outcome.effect.kind === 'finishLabBatches') {
      // The lab card (M7): the LabService completes the batches and commits them with the card used (commitLabChange).
      const done = this.labs ? this.labs.finishBatchesWithCard(heldId) : 'noRunningLabs';
      if (done !== 'ok') return { ok: false, reason: done };
      this.log(`[cards] used ${outcome.used.cardId} (${heldId}): lab batches completed`);
      return { ok: true };
    }
    const nowMs = ctx.nowMs;
    const before = this.state;
    const beforeCards = this.cards;
    this.state = { ...this.state, career: outcome.career };
    this.cards = outcome.cards;
    const effect = outcome.effect;
    let usedRef: string | null = null;
    switch (effect.kind) {
      case 'repairFleet':
        this.pendingAircraftConditions.push(...effect.conditions);
        usedRef = effect.conditions.map((c) => c.ownedAircraftId).join(',');
        break;
      case 'freeAircraft':
        this.pendingAircraftGrants.push(effect.aircraft);
        usedRef = effect.aircraft.id;
        break;
      case 'wipeDebts':
        this.record(nowMs, LEDGER_CRASH_DEBT_REPAYMENT, effect.debtWipedUsd, heldId);
        if (effect.loanWiped) this.record(nowMs, LEDGER_LOAN_WIPED_BY_CARD, effect.loanWiped.amountUsd, `${effect.loanWiped.loanId};card=${heldId}`);
        usedRef = effect.loanWiped ? effect.loanWiped.loanId : null;
        break;
    }
    this.pendingCards = { heldUsed: [{ id: heldId, ref: usedRef }] };
    if (!this.commit()) {
      this.state = before;
      this.cards = beforeCards;
      return { ok: false, reason: 'error' };
    }
    this.log(`[cards] used ${outcome.used.cardId} (${heldId})${usedRef ? `: ${usedRef}` : ''}`);
    this.push();
    return { ok: true };
  }

  /** What the saved-card rules read now (the cards themselves are added by the caller). */
  private cardUseContext(): Omit<UseContext<CareerTotals>, 'cards'> {
    return {
      career: this.state.career,
      level: this.state.career.level,
      owned: this.fleet?.acceptContext().owned ?? [],
      runActive: this.isRunActive(),
      locationCode: this.getLocationCode(),
      nowMs: this.now(),
      // The free aircraft comes from the built-in catalogue only [D].
      catalogue: DEFAULT_CATALOGUE,
      runningLabs: this.runningLabs(),
    };
  }

  /** Labs running now (the lab card's host); 0 without one or when it fails. */
  private runningLabs(): number {
    try {
      return this.labs?.runningLabs() ?? 0;
    } catch (err) {
      this.log(`[cards] could not count the running labs: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    }
  }

  /** The lab card's USE preview; empty without a labs host or when it fails. */
  private labCardPreview(): LabCardBatchView[] {
    try {
      return this.labs?.cardPreview() ?? [];
    } catch (err) {
      this.log(`[cards] could not preview the lab card: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** The fleet's catalogue (built-in plus custom aircraft); the built-in one without a fleet. */
  private catalogue(): Catalogue {
    return this.fleet?.acceptContext().catalogue ?? DEFAULT_CATALOGUE;
  }

  private hangarContext() {
    const catalogue = this.catalogue();
    return {
      owned: this.fleet?.acceptContext().owned ?? [],
      activeOwnedId: this.activeOwnedAircraftId(),
      career: this.state.career,
      entryOf: (catalogId: string) => catalogEntry(catalogId, catalogue),
      // Repairs are instant (deep dive §2 [C]), so nothing is ever in the repair shop.
      inRepairIds: [],
      // No sale with trade goods aboard (§2 [C]; M4 item 3).
      cargoAboardIds: cargoAboardIds(this.cargo),
      // No repair or sale while a crew member flies it (M6 item 3).
      crewFlownIds: this.crewFlownIds(),
    };
  }

  /** Queues an owned aircraft's wear for the next commit. */
  private wearAircraft(report: OwnedWearReport | null, why: string): void {
    if (!report) return;
    const w = report.wear;
    this.log(`[aircraft] ${report.ownedAircraftId} wear (${why}): engine -${w.engine.toFixed(2)}, gear -${w.gear.toFixed(2)}, airframe -${w.airframe.toFixed(2)}`);
    this.pendingAircraftWear.push({ ownedAircraftId: report.ownedAircraftId, wear: report.wear });
  }

  /**
   * The career was created (onboarding) and its careerStart grant is already
   * in player.db (written with the identity, db/career-identity.ts): add it
   * to the in-memory cash and push. Writes nothing itself.
   */
  applyCareerStartGrant(grantCents: number): void {
    if (grantCents === 0) {
      // Still push: the tutorial (RunState.tutorial) appears with the new career.
      this.push();
      return;
    }
    this.state = { ...this.state, career: withCareerStartGrant(this.state.career, grantCents) };
    this.push();
  }

  /** True while the career's tutorial is pending or active: the board is locked. */
  private boardLocked(): boolean {
    return this.hasCareer() && isTutorialOpen(this.tutorial.status);
  }

  /** The first flight (tutorial) is still pending or under way: the board, and Crews (M9 3b; deep dive §14), wait for it. */
  isTutorialOpen(): boolean {
    return this.boardLocked();
  }

  /** START the scripted first flight (see the class notes). */
  startTutorial(): TutorialStartResult {
    const route = this.hasCareer() ? this.getTutorialRoute() : null;
    if (!route) return { ok: false, reason: 'notAvailable', distanceNm: null, state: this.getState() };
    // Any aircraft flies the tutorial; a recognised one is recorded as the run aircraft (Mission Details, debrief grades).
    const recognition = this.fleet?.acceptContext().recognition;
    const recognisedCatalogId = recognition?.state === 'recognised' ? recognition.catalogId : null;
    const outcome = startTutorial(
      this.state,
      this.tutorial,
      route,
      { aircraft: this.aircraft, onGround: this.onGround, nowMs: this.now(), recognisedCatalogId },
      this.cfg,
    );
    if (!outcome.ok) return { ok: false, reason: outcome.reason, distanceNm: outcome.distanceNm, state: this.getState() };
    this.state = outcome.run;
    this.tutorial = outcome.tutorial;
    const flying = recognisedCatalogId ? ` flying ${recognisedCatalogId}` : ' (aircraft not recognised)';
    this.log(`[tutorial] attempt ${this.tutorial.attempts} started at ${route.origin.code}${flying}`);
    this.commit();
    return { ok: true, state: this.push() };
  }

  accept(jobId: string, options: RunAcceptOptions = {}): RunAcceptResult {
    if (this.boardLocked()) return { ok: false, reason: 'tutorialPending', distanceNm: null, rent: null, state: this.getState() };
    const job = this.board.findJob(jobId);
    if (!job) return { ok: false, reason: 'jobNotFound', distanceNm: null, rent: null, state: this.getState() };
    return this.acceptBuilt(job, options, null);
  }

  /**
   * Accepts a scripted operation (M3 task 2b): the job built from the resolved
   * template, starting at `origin` (the template's fixed origin, or the home
   * or current field the caller resolved). Same checks as a board job. The
   * renderer reaches it only through ops:accept (ops/ops-ipc.ts), which checks
   * the id is on offer first.
   */
  acceptOperation(template: ResolvedTemplate, origin: BoardAirport, options: RunAcceptOptions = {}): RunAcceptResult {
    if (this.boardLocked()) return { ok: false, reason: 'tutorialPending', distanceNm: null, rent: null, state: this.getState() };
    return this.acceptBuilt(templateJobOf(template, origin, this.cfg), options, template);
  }

  private acceptBuilt(job: BoardJob, options: RunAcceptOptions, template: ResolvedTemplate | null): RunAcceptResult {
    // One run at a time across modes [D] (M9 3b): a multiplayer crews load blocks a career run.
    if (this.isMpLoadActive()) return { ok: false, reason: 'mpLoadActive', distanceNm: null, rent: null, state: this.getState() };
    const nowMs = this.now();
    // The crew's rental discount (M6) is offered, checked and charged with the rental.
    const rentDiscount = this.crew?.rentDiscount() ?? 0;
    // An aircraft away with a crew member (M6 item 3) can't fly this job: it is left out (that type there is a rental).
    const context = this.fleet?.acceptContext();
    const fleet = context
      ? {
          ...context,
          owned: this.notCrewFlown(context.owned),
          confirmRent: options.confirmRent === true,
          ...(rentDiscount > 0 ? { rentDiscount } : {}),
          // Fly Any Class and Unlock All Aircraft (M8 sandbox; engine checkAircraftForJob).
          sandbox: this.getSandbox(),
        }
      : undefined;
    // Divert calls (M3) are seeded by the career; board jobs are 'standard'.
    const careerId = this.getCareerId();
    // The mode now (M3 task 4a): the run keeps it until it ends, whatever Settings says later.
    const mode = this.getCareerMode();
    const outcome = acceptJob(
      this.state,
      job,
      {
        aircraft: this.aircraft,
        nowMs,
        // [D] (M9 2c-ii) A shared route is never accepted away from its origin: it can start anywhere, so "accept
        // anyway" would pay the full route for a short hop. The answer stays WRONG LOCATION.
        force: options.force === true && job.sharedRoute === undefined,
        ...(fleet ? { fleet } : {}),
        ...(careerId ? { divert: { careerId } } : {}),
        ...(template ? { template } : {}),
        ...(mode ? { mode } : {}),
      },
      this.cfg,
    );
    if (!outcome.ok) return { ok: false, reason: outcome.reason, distanceNm: outcome.distanceNm, rent: outcome.rent, state: this.getState() };
    // Check 6 (§3 [C]; M4 item 3): the owned aircraft's hold must carry no trade goods.
    const pickedId = outcome.state.active?.aircraft?.ownedAircraftId ?? null;
    if (pickedId !== null && hasTradeCargo(this.cargo, pickedId)) {
      return { ok: false, reason: 'holdHasTradeCargo', distanceNm: null, rent: null, state: this.getState() };
    }
    this.state = outcome.state;
    this.board.noteAccepted?.(job.id);
    const flown = outcome.state.active?.aircraft;
    const how = flown ? (flown.ownedAircraftId ? `, owned ${flown.ownedAircraftId}` : `, rented ${flown.catalogId} for $${flown.rentUsd}`) : '';
    const op = template ? ` (operation ${template.template.id})` : '';
    this.log(`[run] accepted ${job.id}${op}${outcome.state.active?.forced ? ' (away from the origin)' : ''}${how}`);
    this.record(nowMs, LEDGER_AIRCRAFT_RENT, -outcome.rentUsd, job.id);
    // First time this profile accepts this modifier: the explainer shows before the Mission Details.
    const modifierId = job.modifier?.id ?? null;
    this.pendingExplainer = modifierId !== null && !this.explainers.seen().includes(modifierId) ? modifierId : null;
    const flownId = flown?.catalogId;
    this.pendingEvents.push({
      kind: 'runAccepted',
      destCode: job.destination.code,
      // A hit (M5 item 4) carries one passenger, no goods.
      cargo: job.hit ? HIT_TEXT.cargo : (commodityById(job.commodityId)?.name ?? null),
      aircraft: flownId ? (catalogEntry(flownId, this.catalogue())?.name ?? null) : null,
    });
    this.commit();
    return { ok: true, state: this.push() };
  }

  abandon(): RunState {
    const active = this.state.active;
    if (!active) return this.getState();
    if (isTutorialRun(active)) {
      // [D] Back to pending; no logbook row, nothing charged.
      this.log('[tutorial] attempt abandoned');
      const r = abandonTutorial(this.state, this.tutorial);
      this.state = r.run;
      this.tutorial = r.tutorial;
      this.commit();
      return this.push();
    }
    this.log(`[run] abandoned ${active.job.id}`);
    this.pendingLogbook = logbookEntryOf(active, { kind: 'abandoned', atMs: this.now(), legs: this.state.legs });
    // The flights flown so far still wore an owned aircraft.
    this.wearAircraft(ownedRunWear(active, this.state.legs, false, this.cfg), 'abandoned run');
    this.state = abandonRun(this.state);
    this.commit();
    return this.push();
  }

  /** Feed every tracker step: the sample (position, ceiling) and the events it caused, in order. */
  noteTracker(sample: TelemetrySample, events: readonly RunFlightEvent[]): void {
    if (sample.latDeg !== null && sample.lonDeg !== null) this.aircraft = { latDeg: sample.latDeg, lonDeg: sample.lonDeg };
    this.onGround = sample.onGround;
    let changed = false;
    if (isTutorialRun(this.state.active)) {
      const step = noteTutorialSample(
        this.state,
        this.tutorial,
        { atMs: sample.receivedAtMs, altAglFt: sample.altAglFt, simRate: sample.simRate, paused: sample.paused },
        this.cfg,
      );
      this.state = step.run;
      this.tutorial = step.tutorial;
      if (step.failure) {
        this.tutorialFailed(step.failure);
        this.commit();
        changed = true;
      }
    }
    for (const event of events) {
      const before = this.state;
      const beforeTutorial = this.tutorial;
      let debrief: Debrief | null;
      let crash: CrashReport | null = null;
      if (isTutorialRun(before.active)) {
        const step = applyTutorialEvent(before, beforeTutorial, event, this.cfg, this.catalogue());
        this.state = step.run;
        this.tutorial = step.tutorial;
        debrief = step.debrief;
        if (step.failure) this.tutorialFailed(step.failure);
      } else {
        // [D] A trade run (M4 item 3) fires no waiting reward cards: none of them act on a trade sale.
        const held = before.active?.job.trade ? [] : this.cards.held;
        // The crew's effects (M6) only matter when the event can end the run: a stop or a crash.
        const crew = before.active && (event.type === 'Stopped' || event.type === 'CrashDetected') ? this.crewEffects(before.active.job) : null;
        const outcome = applyFlightEvent(before, this.withLandingFields(before, event), this.cfg, this.catalogue(), held, crew, this.territoryBonus(event.type));
        this.state = outcome.state;
        debrief = outcome.debrief;
        crash = outcome.crash;
        // Waiting cards the run consumed: marked used in this event's commit (ref: the run).
        if (outcome.cardsUsed.length > 0 && before.active) this.useHeldCards(outcome.cardsUsed, runIdOf(before.active));
      }
      if (this.state === before && this.tutorial === beforeTutorial) continue;
      changed = true;
      if (crash) this.crashed(crash, before);
      let destination: BoardAirport | null = null;
      if (debrief && before.active && event.type === 'Stopped') {
        this.completed(debrief, before, event.flight);
        destination = before.active.job.destination;
      }
      // Persist first, so a failure while regenerating the board can't lose the run's result.
      this.commit();
      // The engine already applied the XP and level, so the new board is drawn at the new level.
      if (destination) this.board.regenerate(destination, this.aircraft);
    }
    // After the events: a takeoff in this sample starts the count, a touchdown ends it. Not pushed or
    // committed per sample; the watch travels with the run and is saved with its next commit.
    if (!isTutorialRun(this.state.active)) this.state = noteModifierSample(this.state, modifierSampleOf(sample), this.cfg);
    if (this.noteRadar(sample)) changed = true;
    if (this.noteDivert(sample)) changed = true;
    if (this.noteHeatCall(sample)) changed = true;
    if (this.noteTemplate(sample)) changed = true;
    if (changed || this.distanceMoved() || this.ceilingMoved() || this.modifierMoved() || this.radarMoved() || this.callMoved() || this.checklistMoved()) {
      this.push();
    }
  }

  /**
   * Radar heat after a sample (see the class notes). Commits when the watch's
   * status or the SPOTTED latch changed; returns true then (the caller pushes).
   */
  private noteRadar(sample: TelemetrySample): boolean {
    const before = this.state.active?.radarWatch;
    if (!before) return false;
    this.state = noteRadarSample(this.state, radarSampleOf(sample), this.cfg);
    const after = this.state.active?.radarWatch;
    if (!after || (after.status === before.status && after.spotted === before.spotted)) return false;
    this.log(`[radar] ${this.state.active?.job.id ?? '?'}: ${before.status} -> ${after.status}${after.spotted ? ' SPOTTED' : ''}`);
    this.commit();
    return true;
  }

  /**
   * The scripted operation's runner after a sample (see the class notes).
   * Commits a step change; returns true when it changed (the caller pushes).
   */
  private noteTemplate(sample: TelemetrySample): boolean {
    const before = this.state.active?.template;
    if (!before) return false;
    this.state = noteTemplateSample(
      this.state,
      { atMs: sample.receivedAtMs, paused: sample.paused, simRate: sample.simRate, latDeg: sample.latDeg, lonDeg: sample.lonDeg, altAglFt: sample.altAglFt },
      { line: this.templateLine },
    );
    const after = this.state.active?.template;
    if (!after || templateStepKey(after) === templateStepKey(before)) return false;
    const step = after.steps[after.index];
    const dest = this.state.active?.job.destination.code ?? '?';
    this.log(`[op] ${after.templateId}: step ${after.index + 1}/${after.steps.length} ${after.failed ? `FAILED (${after.failed})` : (step?.kind ?? 'done')}, destination ${dest}`);
    this.commit();
    return true;
  }

  /**
   * Divert calls after a sample (see the class notes): the open call's clock,
   * then a due call rings. Commits a status change; returns true when the
   * status changed (the caller pushes).
   */
  private noteDivert(sample: TelemetrySample): boolean {
    const before = this.state.active?.divert?.status;
    this.state = noteDivertSample(this.state, { atMs: sample.receivedAtMs, paused: sample.paused, simRate: sample.simRate }, this.cfg);
    const active = this.state.active;
    if (active && divertDue(active, this.aircraft) && this.aircraft) {
      const candidates = this.board.divertCandidates?.(active.job.destination, this.cfg.divert.radiusNm) ?? null;
      if (candidates) {
        const pos = this.aircraft;
        this.state = ringDivertCall(
          this.state,
          { candidates, level: this.state.career.level, nowMs: this.now(), pos, line: this.callLine },
          this.cfg,
        );
      }
    }
    const d = this.state.active?.divert;
    if (!d || d.status === before) return false;
    const where = d.offer ? `${d.offer.originalDestination.code} -> ${d.offer.destination.code}` : '';
    this.log(`[divert] ${this.state.active?.job.id ?? '?'}: ${before ?? 'none'} -> ${d.status}${where ? ` (${where})` : ''}`);
    this.commit();
    return true;
  }

  /**
   * The heat call after a sample (see the class notes): the open call's clock
   * (or its lapse once moot), then a due call rings. Commits a status change;
   * returns true when the status changed (the caller pushes).
   */
  private noteHeatCall(sample: TelemetrySample): boolean {
    if (!this.state.active?.heatCall) return false;
    const before = this.state.active.heatCall.status;
    this.state = noteHeatCallSample(this.state, { atMs: sample.receivedAtMs, paused: sample.paused, simRate: sample.simRate }, this.cfg);
    const active = this.state.active;
    const siteCode = active?.job.radar?.siteCode;
    if (active && siteCode && this.aircraft && heatCallDue(active, this.aircraft)) {
      const candidates = this.board.divertCandidates?.(this.aircraft, this.cfg.radar.heatCallMaxNm) ?? null;
      if (candidates) {
        const lineOf = this.heatCallLine;
        this.state = ringRunHeatCall(
          this.state,
          { candidates, level: this.state.career.level, nowMs: this.now(), pos: this.aircraft, line: lineOf ? (offer) => lineOf(offer, siteCode) : null },
          this.cfg,
        );
      }
    }
    const h = this.state.active?.heatCall;
    if (!h || h.status === before) return false;
    const where = h.offer ? `${h.offer.originalDestination.code} -> ${h.offer.destination.code}` : '';
    this.log(`[heat call] ${this.state.active?.job.id ?? '?'}: ${before} -> ${h.status}${where ? ` (${where})` : ''}`);
    this.commit();
    return true;
  }

  /** ANSWER the INCOMING CALL with this offer id: its offer shows (engine answerDivertCall; a template call's line, answerTemplateCallOf; the heat call, answerHeatCallOf). */
  answerDivert(offerId: string): DivertResult {
    if (isTemplateCall(this.state.active, offerId)) return this.applyTemplateCall('answered', answerTemplateCallOf(this.state, offerId));
    if (isHeatCall(this.state.active, offerId)) return this.applyHeatCall('answered', answerHeatCallOf(this.state, offerId));
    return this.applyDivert('answered', answerDivertCall(this.state, offerId));
  }

  /**
   * ACCEPT the divert with this offer id: the job's destination changes and
   * the cash multiplier applies on completion (engine acceptDivertCall). The
   * heat call's ACCEPT moves the destination out of the ring and resets heat
   * at the same pay (engine acceptHeatCallOf).
   */
  acceptDivert(offerId: string): DivertResult {
    if (isTemplateCall(this.state.active, offerId)) return this.applyTemplateCall('accepted', acceptTemplateCallOf(this.state, offerId));
    if (isHeatCall(this.state.active, offerId)) return this.applyHeatCall('accepted', acceptHeatCallOf(this.state, offerId, this.aircraft, this.now()));
    return this.applyDivert('accepted', acceptDivertCall(this.state, offerId, this.aircraft, this.now()));
  }

  /** DECLINE the divert with this offer id (no penalty); a template call's DECLINE fails the operation; the heat call's costs nothing. */
  declineDivert(offerId: string): DivertResult {
    if (isTemplateCall(this.state.active, offerId)) return this.applyTemplateCall('declined', declineTemplateCallOf(this.state, offerId));
    if (isHeatCall(this.state.active, offerId)) return this.applyHeatCall('declined', declineHeatCallOf(this.state, offerId));
    return this.applyDivert('declined', declineDivertCall(this.state, offerId));
  }

  private applyHeatCall(what: string, outcome: DivertOutcome): DivertResult {
    if (!outcome.ok) return { ok: false, reason: outcome.reason, state: this.getState() };
    if (outcome.state === this.state || outcome.state.active?.heatCall?.status === this.state.active?.heatCall?.status) {
      return { ok: true, state: this.getState() };
    }
    this.state = outcome.state;
    const active = this.state.active;
    const offer = active?.heatCall?.offer;
    this.log(`[heat call] ${active?.job.id ?? '?'}: ${what}${offer ? ` (${offer.originalDestination.code} -> ${offer.destination.code}, same pay)` : ''}`);
    this.commit();
    return { ok: true, state: this.push() };
  }

  private applyTemplateCall(what: string, outcome: TemplateCallOutcome): DivertResult {
    if (!outcome.ok) return { ok: false, reason: outcome.reason, state: this.getState() };
    const before = this.state.active?.template;
    const after = outcome.state.active?.template;
    if (!before || !after || templateStepKey(after) === templateStepKey(before)) return { ok: true, state: this.getState() };
    this.state = outcome.state;
    this.log(`[op] ${after.templateId}: call ${what}${after.failed ? ` (operation failed: ${after.failed})` : ''}`);
    this.commit();
    return { ok: true, state: this.push() };
  }

  private applyDivert(what: string, outcome: DivertOutcome): DivertResult {
    if (!outcome.ok) return { ok: false, reason: outcome.reason, state: this.getState() };
    if (outcome.state === this.state || outcome.state.active?.divert?.status === this.state.active?.divert?.status) {
      return { ok: true, state: this.getState() };
    }
    this.state = outcome.state;
    const active = this.state.active;
    const offer = active?.divert?.offer;
    this.log(`[divert] ${active?.job.id ?? '?'}: ${what}${offer ? ` (${offer.originalDestination.code} -> ${offer.destination.code}, x${offer.cashMultiplier})` : ''}`);
    this.commit();
    return { ok: true, state: this.push() };
  }

  /** The sim disconnected: the aircraft position is unknown until the next sample. */
  onSimDisconnected(): void {
    this.onGround = null;
    if (this.aircraft === null) return;
    this.aircraft = null;
    this.push();
  }

  /** A tutorial attempt failed (crash or spotted): no penalty, no logbook row. */
  private tutorialFailed(f: TutorialFailure): void {
    const why = f.cause === 'crash' ? `crash (${f.crashCause})` : `spotted after ${f.aboveSec.toFixed(1)} s above the ceiling`;
    this.log(`[tutorial] attempt ${this.tutorial.attempts} failed: ${why}; no penalty, retry from the origin`);
  }

  private crashed(c: CrashReport, before: RunEngineState): void {
    const where = `${c.distanceToDestinationNm.toFixed(1)} nm from ${c.destinationCode}`;
    this.pendingEvents.push(c.jobFailed ? { kind: 'crash', destCode: c.destinationCode, jobFailed: true } : { kind: 'crashJobOn', destCode: c.destinationCode, jobFailed: false });
    if (!c.jobFailed) {
      this.log(`[run] crash (${c.cause}) on ${c.jobId} ${where}: outside the penalty radius, the job is still on`);
      return;
    }
    this.log(`[run] crash (${c.cause}) on ${c.jobId} ${where}: job failed, penalty $${c.penaltyUsd} (cash $${c.fromCashUsd}, debt +$${c.debtAddedUsd})`);
    this.record(c.crashedAtMs, LEDGER_CRASH_PENALTY, -c.fromCashUsd, c.jobId);
    this.record(c.crashedAtMs, LEDGER_CRASH_DEBT, -c.debtAddedUsd, c.jobId);
    const fee = c.rentalDamage;
    if (fee) {
      this.log(`[run] rental damage fee $${fee.feeUsd} for the ${fee.catalogId} (cash $${fee.fromCashUsd}, debt +$${fee.debtAddedUsd})`);
      this.record(c.crashedAtMs, LEDGER_RENTAL_DAMAGE, -fee.fromCashUsd, c.jobId);
      this.record(c.crashedAtMs, LEDGER_CRASH_DEBT, -fee.debtAddedUsd, c.jobId);
    }
    this.wearAircraft(c.aircraftWear, 'crash');
    const report = before.active?.job.trade ? this.tradeCrashed(c, before.active.job.trade.ownedAircraftId) : c;
    if (before.active) this.pendingLogbook = logbookEntryOf(before.active, { kind: 'crashFailed', crash: report, legs: before.legs });
  }

  /** A crash failed a trade run (M4 item 3): the goods aboard are lost and the clean-up is billed (engine tradeCrashLoss). */
  private tradeCrashed(c: CrashReport, ownedId: string): CrashReport {
    const lost = tradeCrashLoss(this.state.career, holdOf(this.cargo, ownedId));
    const report: CrashReport = { ...c, tradeLoss: lost.loss };
    this.state = { ...this.state, career: lost.career, lastCrash: report };
    this.record(c.crashedAtMs, LEDGER_TRADE_CLEANUP, -lost.loss.fromCashUsd, c.jobId);
    this.record(c.crashedAtMs, LEDGER_CRASH_DEBT, -lost.loss.debtAddedUsd, c.jobId);
    this.stageCargo(withHold(this.cargo, ownedId, []));
    const units = lost.loss.lost.reduce((n, l) => n + l.units, 0);
    this.log(`[trade] ${units} units of trade goods lost with ${ownedId}; clean-up $${lost.loss.cleanupUsd} (cash $${lost.loss.fromCashUsd}, debt +$${lost.loss.debtAddedUsd})`);
    return report;
  }

  private completed(debrief: Debrief, before: RunEngineState, finalFlight: RunFlightRecord): void {
    if (debrief.template && !debrief.template.completed) {
      this.operationFailed(debrief, before, finalFlight);
      return;
    }
    if (debrief.pickup && !debrief.pickup.loaded) {
      this.pickupMissing(debrief, before, finalFlight);
      return;
    }
    // A trade run (M4 item 3): the buyer takes the goods; the engine paid the job's 0 payout (no rows below).
    const trade = before.active?.job.trade ?? null;
    const final = trade && before.active ? this.settleTrade(debrief, before.active, trade.ownedAircraftId, before.career.level) : debrief;
    const { jobId, cashUsd, completedAtMs } = final;
    const tutorial = isTutorialRun(before.active);
    this.log(`[run] completed ${jobId}: +$${cashUsd} (crash debt repaid $${final.debtRepaidUsd}), +${debrief.totalXp} XP`);
    if (debrief.levelUp) this.log(`[run] level up: L${debrief.levelUp.fromLevel} -> L${debrief.levelUp.toLevel}`);
    this.pendingEvents.push(tutorial ? { kind: 'welcome' } : { kind: 'jobCompleted', destCode: debrief.destinationCode, amountUsd: cashUsd });
    const up = debrief.levelUp;
    if (up) this.pendingEvents.push({ kind: 'levelUp', fromLevel: up.fromLevel, level: up.toLevel, title: up.title, unlockIds: up.unlockIds });
    this.record(completedAtMs, LEDGER_CRASH_DEBT_REPAYMENT, debrief.debtRepaidUsd, jobId);
    // The loan's share of the payout (M2 Loan app); ref: the loan it went to.
    const loanId = before.career.loan?.id;
    if (debrief.loanRepaidUsd > 0 && loanId) {
      this.record(completedAtMs, LEDGER_LOAN_REPAY_AUTO, debrief.loanRepaidUsd, loanId);
      this.log(`[loan] $${debrief.loanRepaidUsd} of the payout went to ${loanId}${this.state.career.loan ? '' : ' (paid off)'}`);
    }
    this.record(completedAtMs, tutorial ? LEDGER_TUTORIAL_REWARD : LEDGER_RUN_PAYOUT, debrief.toCashUsd, jobId);
    // The crew's wage cut (M6): recorded, not cash (the payout rows above are what was left after it).
    const wages = debrief.crew?.wageUsd ?? 0;
    if (wages > 0) {
      this.record(completedAtMs, LEDGER_CREW_WAGES, -wages, jobId);
      this.log(`[crew] wages $${wages} (${Math.round((debrief.crew?.wageShare ?? 0) * 100)}%) on ${jobId}`);
    }
    if (tutorial) {
      // The starter aircraft is handed over by the aircraft system (next M2 task).
      this.pendingGrants.push('starterAircraft');
      this.log('[tutorial] completed: starter aircraft grant pending');
    }
    if (before.active) {
      this.pendingLogbook = logbookEntryOf(before.active, { kind: 'completed', debrief: final, legs: [...before.legs, finalFlight] });
      this.pendingRouteRun = { forced: before.active.forced, stopsEnRoute: before.active.stopsEnRoute, legs: before.legs.length + 1 };
      const move = ownedMoveOnCompletion(before.active);
      if (move) {
        this.pendingAircraftMoves.push(move);
        this.log(`[run] owned aircraft ${move.ownedAircraftId} is now at ${move.locationCode}`);
      }
      this.wearAircraft(debrief.aircraftWear, 'completed run');
      if (!tutorial) {
        // A completed scripted operation is done for good (M3 task 2c); a failed one is offered again.
        const op = debrief.template;
        const careerId = this.getCareerId();
        if (op?.completed && careerId) this.pendingSpecialOp = { careerId, templateId: op.templateId, atMs: completedAtMs };
        // No reward cards after a run that sells your own trade goods (§11 [C]).
        if (!trade) this.offerCards(before.active, completedAtMs);
        // Territory (M5): the run's influence at its origin and destination, for the level it was flown at. On the
        // host's clock (the same one its bonus and decay read), not the sample's. [D] Not at a Pickup Run's pickup.
        this.pendingInfluence =
          this.territory?.changesForRun({ originCode: debrief.originCode, destinationCode: debrief.destinationCode, levelBefore: before.career.level, nowMs: this.now() }) ?? null;
        // Hits (M5 item 4): the contract's effect on its rival, on top of the run's own influence, in this commit.
        if (before.active.job.hit) this.stageHit(before.active.job.hit, debrief);
        // The board regenerated after this commit takes the board cards (see the class notes).
        const next = this.board.nextRefreshCounter?.();
        if (next !== undefined) this.fireBoardCards(next);
      }
    }
  }

  /**
   * A trade run's sale on landing (M4 item 3; engine sellAtMarket +
   * settleTradeRun): the destination's market that day buys what it trades;
   * the revenue pays crash debt first, the rest goes to cash; the hold keeps
   * the rest. Without a market (no trade host, or the field unknown to
   * airports.db) nothing is sold and the goods stay aboard. `level`: the
   * level before this run's XP (the market the player dispatched against).
   */
  private settleTrade(debrief: Debrief, active: ActiveRun, ownedId: string, level: number): Debrief {
    const code = active.job.destination.code;
    const atMs = debrief.completedAtMs;
    const lines = holdOf(this.cargo, ownedId);
    const market = this.tradeHost?.marketAt(code, atMs, level) ?? null;
    const perksAt = this.tradeHost?.perksAt ?? noTradePerks;
    const sale: TradeSale = market
      ? sellAtMarket(lines, market, perksAt(code))
      : { sold: [], kept: lines.map((l) => ({ ...l })), revenueUsd: 0, costUsd: 0, profitUsd: 0, partial: false };
    if (!market) this.log(`[trade] no market at ${code}: nothing sold, the goods stay aboard`);
    const settled = settleTradeRun(this.state.career, debrief, sale, market?.dateUtc ?? marketDateUtc(atMs));
    this.state = { ...this.state, career: settled.career, lastDebrief: settled.debrief };
    this.record(atMs, LEDGER_CRASH_DEBT_REPAYMENT, settled.debtRepaidUsd, debrief.jobId);
    this.record(atMs, LEDGER_TRADE_SALE, settled.toCashUsd, debrief.jobId);
    this.stageCargo(withHold(this.cargo, ownedId, sale.kept));
    const units = sale.sold.reduce((n, l) => n + l.units, 0);
    this.log(`[trade] sold ${units} units at ${code} for $${sale.revenueUsd} (profit $${sale.profitUsd})${sale.kept.length > 0 ? `; ${sale.kept.length} good(s) stay aboard` : ''}`);
    return settled.debrief;
  }

  /** A scripted operation failed at its destination (see the class notes): logbook, wear and the aircraft's move only. */
  private operationFailed(debrief: Debrief, before: RunEngineState, finalFlight: RunFlightRecord): void {
    const op = debrief.template;
    this.log(`[op] ${op?.templateId ?? '?'} failed at ${debrief.destinationCode}: ${op?.failReason ?? '?'} (${op?.stepsDone ?? 0}/${op?.stepsTotal ?? 0} steps); no payout, no XP`);
    if (!before.active) return;
    this.pendingLogbook = logbookEntryOf(before.active, { kind: 'opFailed', debrief, legs: [...before.legs, finalFlight] });
    const move = ownedMoveOnCompletion(before.active);
    if (move) {
      this.pendingAircraftMoves.push(move);
      this.log(`[run] owned aircraft ${move.ownedAircraftId} is now at ${move.locationCode}`);
    }
    this.wearAircraft(debrief.aircraftWear, 'failed operation');
  }

  /**
   * A Pickup Run reached its destination without the load (M3 task 3a; engine
   * run.ts): nothing delivered. Like a failed operation: a `pickupMissing`
   * logbook row, the aircraft's wear and move; no ledger rows, no career
   * event and no reward card offer.
   */
  private pickupMissing(debrief: Debrief, before: RunEngineState, finalFlight: RunFlightRecord): void {
    const p = debrief.pickup;
    this.log(`[pickup] ${debrief.jobId} reached ${debrief.destinationCode} without the load from ${p?.pickupCode ?? '?'} (${p?.missing ?? '?'}); no payout, no XP`);
    if (!before.active) return;
    this.pendingLogbook = logbookEntryOf(before.active, { kind: 'pickupMissing', debrief, legs: [...before.legs, finalFlight] });
    const move = ownedMoveOnCompletion(before.active);
    if (move) {
      this.pendingAircraftMoves.push(move);
      this.log(`[run] owned aircraft ${move.ownedAircraftId} is now at ${move.locationCode}`);
    }
    this.wearAircraft(debrief.aircraftWear, 'pickup run with nothing delivered');
  }

  /** A completed job's reward card offer (engine cardOfferFor), into the run's own commit; queued behind unpicked ones. */
  private offerCards(active: ActiveRun, nowMs: number): void {
    const careerId = this.getCareerId();
    if (!careerId) return;
    const offer = cardOfferFor({ careerId, active, level: this.state.career.level, held: this.cards.held, factionId: this.getFactionId(), nowMs });
    if (!offer) return;
    const waiting = this.cards.offers.length;
    this.cards = appendOffer(this.cards, offer);
    this.pendingCards = { ...this.pendingCards, offerOpened: offer };
    this.log(`[cards] offer ${offer.id}: ${offer.cards.map((c) => c.cardId).join(', ')}${waiting > 0 ? ` (queued behind ${waiting})` : ''}`);
  }

  /** Held cards that fired: no longer held, marked used (with `ref`) in the next commit. */
  private useHeldCards(used: readonly HeldCard[], ref: string): void {
    const ids = new Set(used.map((h) => h.id));
    this.cards = { ...this.cards, held: this.cards.held.filter((h) => !ids.has(h.id)) };
    this.pendingCards = { ...this.pendingCards, heldUsed: [...(this.pendingCards.heldUsed ?? []), ...used.map((h) => ({ id: h.id, ref }))] };
    for (const h of used) this.log(`[cards] ${h.cardId} (${h.id}) fired on ${ref}`);
  }

  /** Fires the board cards for the build with this refresh counter (engine boardCardsToFire); none held: no-op. */
  private fireBoardCards(refreshCounter: number): void {
    const fired = boardCardsToFire(this.cards.held);
    if (fired.length === 0) return;
    this.useHeldCards(fired, boardCardRef(refreshCounter));
    this.boardBoost = { refreshCounter, effects: fired.map((h) => h.effect) };
  }

  /**
   * Hands the current state and the pending ledger/logbook/grant rows (and the
   * tutorial row when it changed) to the host. A failing write is logged,
   * never thrown into the sim loop. Returns false when the write failed.
   */
  private commit(): boolean {
    const tutorial = savedTutorialOf(this.tutorial);
    const t = this.savedTutorial;
    const tutorialChanged = t.status !== tutorial.status || t.attempts !== tutorial.attempts || t.completedAtMs !== tutorial.completedAtMs;
    const closedLoanId = this.closedLoanIdSinceCommit();
    const events = this.pendingEvents;
    this.pendingEvents = [];
    const commit: RunCommit = {
      state: this.state,
      ledger: this.pendingLedger,
      logbook: this.pendingLogbook,
      tutorial: tutorialChanged ? tutorial : null,
      grants: this.pendingGrants,
      aircraftMoves: this.pendingAircraftMoves,
      aircraftWear: this.pendingAircraftWear,
      aircraftConditions: this.pendingAircraftConditions,
      aircraftSales: this.pendingAircraftSales,
      aircraftPurchases: this.pendingAircraftPurchases,
      boardOrigin: this.pendingBoardOrigin,
      closedLoanId,
      aircraftGrants: this.pendingAircraftGrants,
      cards: this.pendingCards,
      specialOpCompleted: this.pendingSpecialOp,
      routeRun: this.pendingRouteRun,
      cargo: this.cargoCommit(),
      influence: this.pendingInfluence,
      crewHire: this.pendingCrewHire,
      labs: this.pendingLabs,
      crewRuns: this.pendingCrewRuns,
      // A won war's save (payTurfWarWins) and a hit's: each normally commits on its own; both are merged if not.
      rivals: mergeRivalSaves(this.pendingRivals, this.pendingHit),
    };
    this.pendingLedger = [];
    this.pendingLogbook = null;
    this.pendingGrants = [];
    this.pendingAircraftMoves = [];
    this.pendingAircraftWear = [];
    this.pendingAircraftConditions = [];
    this.pendingAircraftSales = [];
    this.pendingAircraftPurchases = [];
    this.pendingBoardOrigin = null;
    this.pendingAircraftGrants = [];
    this.pendingCards = {};
    this.pendingSpecialOp = null;
    this.pendingRouteRun = null;
    this.pendingHolds = new Map();
    this.pendingStashes = new Map();
    this.pendingPurchases = [];
    const influence = this.pendingInfluence;
    this.pendingInfluence = null;
    this.pendingCrewHire = null;
    this.pendingLabs = null;
    this.pendingCrewRuns = null;
    this.pendingRivals = null;
    // The hit's own save (handed to its host after the commit), when this commit carries one.
    const hit = this.pendingHit;
    this.pendingHit = null;
    this.savedTutorial = tutorial;
    try {
      this.commitFn(commit);
    } catch (err) {
      this.log(`[run] could not save the run state: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    if (influence) this.applyInfluence(influence);
    // After the run's own influence: the hit's loss was measured on top of it.
    if (hit) this.applyHit(hit);
    this.committedLoanId = this.state.career.loan?.id ?? null;
    const debtBefore = this.committedDebtUsd;
    const debtNow = this.state.career.crashDebtUsd;
    this.committedDebtUsd = debtNow;
    if (debtBefore <= 0 && debtNow > 0) events.push({ kind: 'debtIncurred', amountUsd: debtNow });
    if (debtBefore > 0 && debtNow <= 0) events.push({ kind: 'debtCleared' });
    if (closedLoanId !== null) events.push({ kind: 'loanRepaid', loanId: closedLoanId });
    for (const event of events) {
      try {
        this.onCareerEvent(event);
      } catch (err) {
        this.log(`[run] career event ${event.kind} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return true;
  }

  /** The cargo change of the commit being built (M4 item 3); null when nothing moved (or no career to file it under). */
  private cargoCommit(): CargoCommit | null {
    const careerId = this.getCareerId();
    if (!careerId) return null;
    const holds = [...this.pendingHolds].map(([ownedAircraftId, lines]) => ({ ownedAircraftId, lines }));
    const stashes = [...this.pendingStashes].map(([code, lines]) => ({ code, lines }));
    if (holds.length === 0 && stashes.length === 0 && this.pendingPurchases.length === 0) return null;
    return { careerId, holds, stashes, purchases: this.pendingPurchases };
  }

  /** Moves the in-memory cargo to `next` and queues what changed for the next commit (`bought`: units bought, for the caps). */
  private stageCargo(next: CargoState, bought?: CargoPurchase): void {
    const changes = cargoChangesBetween(this.cargo, next);
    for (const h of changes.holds ?? []) this.pendingHolds.set(h.ownedAircraftId, h.lines);
    for (const st of changes.stashes ?? []) this.pendingStashes.set(st.code, st.lines);
    if (bought) this.pendingPurchases.push(bought);
    this.cargo = next;
  }

  /**
   * An off-field drop's stop with the airports near it and near the final
   * landing's touchdown (airports.db), for the engine's landing judgement.
   * Any other event or job, no lookup, or a failed read: the event as it came
   * (the drop then misses as no data).
   */
  private withLandingFields(before: RunEngineState, event: RunFlightEvent): RunFlightEvent {
    if (event.type !== 'Stopped' || before.active?.job.modifier?.id !== 'offField' || !this.landingFields) return event;
    try {
      const searchNm = this.cfg.offField.onAirport.searchNm;
      const touchdown = before.active.offFieldTouchdown;
      const fields = [...(touchdown ? this.landingFields(touchdown, searchNm) : []), ...this.landingFields(event, searchNm)];
      // One entry per airport (the touchdown's and the stop's searches overlap).
      const byCode = new Map<string, LandingSiteField>();
      for (const f of fields) if (!byCode.has(f.code)) byCode.set(f.code, f);
      return { ...event, fields: [...byCode.values()] };
    } catch (err) {
      this.log(`[offField] airports near the stop could not be read (${err instanceof Error ? err.message : String(err)}); the drop is not judged`);
      return event;
    }
  }

  /** The territory bonus for a flight event that can end the run (a stop or a crash); null otherwise or without a host. */
  private territoryBonus(type: RunFlightEvent['type']): TerritoryBonus | null {
    if (!this.territory || (type !== 'Stopped' && type !== 'CrashDetected')) return null;
    return this.territory.bonus(this.now());
  }

  /** Stages a completed hit's rival save for the commit being built (M5 item 4); a failing host is logged. */
  private stageHit(hit: JobHit, debrief: Debrief): void {
    if (!this.hits) return;
    try {
      const result = this.hits.hitSave({
        hit,
        jobId: debrief.jobId,
        destinationCode: debrief.destinationCode,
        atMs: this.now(),
        runChanges: this.pendingInfluence?.entries ?? [],
      });
      if (result && 'noEffect' in result) {
        // A stale contract: paid, but its target was already gone. The debrief says so instead of an effect.
        this.pendingHit = null;
        const last = this.state.lastDebrief;
        if (last && last.jobId === debrief.jobId) this.state = { ...this.state, lastDebrief: { ...last, hitNoEffect: true } };
        // And so does its logbook row, written in the same commit.
        if (this.pendingLogbook?.jobId === debrief.jobId) this.pendingLogbook = { ...this.pendingLogbook, hitNoEffect: true };
      } else {
        this.pendingHit = result;
      }
    } catch (err) {
      this.pendingHit = null;
      this.log(`[rivals] could not work out the hit's effect: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Hands a saved hit to its host; its failure is logged, never thrown into the sim loop. */
  private applyHit(save: RivalSave): void {
    try {
      this.hits?.hitApplied(save);
    } catch (err) {
      this.log(`[rivals] could not apply the hit: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Hands a saved influence change to the territory host; its failure is logged, never thrown into the sim loop. */
  private applyInfluence(change: InfluenceChange): void {
    try {
      this.territory?.applied(change);
    } catch (err) {
      this.log(`[territory] could not apply the influence change: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The loan held at the last successful commit that the career no longer holds, or null. */
  private closedLoanIdSinceCommit(): string | null {
    const held = this.committedLoanId;
    return held !== null && held !== (this.state.career.loan?.id ?? null) ? held : null;
  }

  /** One ledger row in whole cents; zero amounts write nothing. */
  private record(ts: number, category: string, amountUsd: number, ref: string): void {
    if (amountUsd === 0) return;
    this.pendingLedger.push({ ts, category, amountCents: Math.round(amountUsd * 100), ref });
  }

  private distanceMoved(): boolean {
    const d = distanceToDestinationNm(this.state, this.aircraft);
    const last = this.pushedDistanceNm;
    if (d === null || last === null) return d !== last;
    return Math.abs(d - last) >= LIVE_DISTANCE_PUSH_NM;
  }

  /** The live ceiling view changed enough to push (see LIVE_AGL_PUSH_FT). */
  private ceilingMoved(): boolean {
    const c = this.tutorial.status === 'active' ? this.tutorial.ceiling : null;
    const last = this.pushedCeiling;
    if (!c || !last) return (c === null) !== (last === null);
    if (c.airborne !== last.airborne || c.above !== last.above || Math.floor(c.aboveSec) !== last.aboveWholeSec) return true;
    if (c.aglFt === null || last.aglFt === null) return c.aglFt !== last.aglFt;
    return Math.abs(c.aglFt - last.aglFt) >= LIVE_AGL_PUSH_FT;
  }

  /** The pager's call item would show something new (see divertCallKey). */
  private callMoved(): boolean {
    return divertCallKey(this.state, this.cfg) !== this.pushedCallKey;
  }

  /** The banner's operation checklist would show something new (see templateChecklistKey). */
  private checklistMoved(): boolean {
    return templateChecklistKey(templateView(this.state.active, this.aircraft)) !== this.pushedChecklistKey;
  }

  /** The banner's radar pill would show something new (see radarStatusKey). */
  private radarMoved(): boolean {
    return radarStatusKey(radarStatusOf(this.state.active, this.cfg)) !== this.pushedRadarKey;
  }

  /** The banner's modifier chip would show something new (see modifierStatusKey). */
  private modifierMoved(): boolean {
    return modifierStatusKey(modifierStatusOf(this.state.active, this.cfg)) !== this.pushedModifierKey;
  }

  private push(): RunState {
    const state = this.getState();
    this.pushedModifierKey = modifierStatusKey(state.modifierStatus);
    this.pushedRadarKey = radarStatusKey(state.radarStatus);
    this.pushedCallKey = divertCallKey(this.state, this.cfg);
    this.pushedChecklistKey = templateChecklistKey(state.templateChecklist);
    this.pushedDistanceNm = state.liveDistanceNm;
    this.pushedMissionJson = JSON.stringify(state.mission);
    const c = this.tutorial.status === 'active' ? this.tutorial.ceiling : null;
    this.pushedCeiling = c ? { airborne: c.airborne, above: c.above, aboveWholeSec: Math.floor(c.aboveSec), aglFt: c.aglFt } : null;
    this.onUpdate(state);
    return state;
  }
}

/**
 * What the run banner shows of a modifier status, at its precision (whole
 * percent share, whole seconds above the ceiling): a push happens only when
 * this changes.
 */
export function modifierStatusKey(v: ModifierStatusView | null): string {
  if (!v) return 'none';
  const share = v.roughShare === null ? '-' : String(Math.round(v.roughShare * 100));
  const above = v.aboveSec === null ? '-' : String(Math.floor(v.aboveSec));
  return `${v.modifierId}|${v.status}|${v.reason ?? '-'}|${share}|${above}`;
}

/**
 * What the run banner shows of the radar pill, at its precision (whole
 * percent heat): a push happens only when this changes (M3 task 4c).
 */
export function radarStatusKey(v: RadarStatusView | null): string {
  if (!v) return 'none';
  return `${v.status}|${v.siteCode}|${Math.floor(v.heat * 100)}`;
}

/**
 * What the pager's call item shows: the call's offer and status, and its
 * expiry countdown in whole minutes (the item's own precision: fmtMinutes
 * rounds it), so the countdown stays current without a push per sample.
 */
export function divertCallKey(state: RunEngineState, cfg: RunConfig): string {
  const key = (d: DivertState | undefined, view: DivertCallView | null): string =>
    d ? `${d.offer?.id ?? '-'}|${d.status}|${view ? Math.round(view.expiresInSec / 60) : '-'}` : 'none';
  const divert = key(state.active?.divert, divertCallOf(state.active, cfg));
  // The heat call (M3 task 4d) shows in the same item.
  const heat = state.active?.heatCall ? key(state.active.heatCall, heatCallOf(state.active, cfg)) : null;
  return heat === null ? divert : `${divert}#${heat}`;
}

/** A template runner's structure (step, call state, failure, reveal): a change is committed. Not the hold's running count. */
function templateStepKey(t: NonNullable<ActiveRun['template']>): string {
  const step = t.steps[t.index];
  return `${t.index}|${t.failed ?? '-'}|${step?.kind === 'call' ? step.call : '-'}|${t.reveal ? 'r' : '-'}`;
}

/**
 * What the banner's operation checklist shows, at its precision: each step's
 * status and place, the live distance in tenths of a nm and the held time in
 * whole seconds. A push happens only when this changes.
 */
export function templateChecklistKey(v: TemplateChecklistView | null): string {
  if (!v) return 'none';
  const steps = v.steps.map((s) => `${s.status}:${s.place ?? '-'}:${s.distanceNm === null ? '-' : Math.round(s.distanceNm * 10)}:${s.heldSec === null ? '-' : Math.floor(s.heldSec)}`);
  return `${v.templateId}|${v.failed ?? '-'}|${steps.join(',')}`;
}

/** The balance blocks of a run config that Mission Details reads (tests may pass their own). */
function pickMissionCfg(cfg: TutorialConfig): Omit<MissionDetailsConfig, 'tracker'> {
  return {
    debrief: cfg.debrief,
    classes: cfg.classes,
    arrival: cfg.arrival,
    crash: cfg.crash,
    tutorial: cfg.tutorial,
    modifiers: cfg.modifiers,
    pickup: cfg.pickup,
    offField: cfg.offField,
  };
}
