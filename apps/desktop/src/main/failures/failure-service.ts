/**
 * Hosts the condition-based in-sim failures (BUILD_PLAN §6 M2, user-approved
 * 2026-11-30) in the main process: the "Realistic failures" setting, the
 * per-run plan (engine planFailure), the trigger while airborne (engine
 * failureGate/failureDue) and every clear.
 *
 * The only write path to the sim is @smuggler/sim's FailureController; this
 * service only decides WHEN to call it. It clears every failure the app set:
 * when a run ends (completed, abandoned, crash-failed), on any crash, on the
 * manual "Clear failures" button, when the setting is switched off, before
 * the app quits (also on Ctrl+C / SIGTERM, which go through app.quit()), and
 * (inside the controller) on the next connect after a disconnect or restart.
 *
 * Task 3b (user decision 2026-12-02, "engines + unconfirmed"): every
 * whitelisted event is enabled in balance. Engine failures are read-back
 * gated and planned only up to the sim aircraft's NUMBER OF ENGINES (read once
 * per run, right before its plan); the others are cleared by the controller's
 * same-connection parity clear. When the connection drops, or the sim
 * leaves or reloads the flight, while one of those is set, the controller
 * marks it "possibly still active" and this service flags the run's failure
 * (banner and debrief: reload the flight). After the flight is left nothing
 * triggers until a new flight is proven (the flightLeft latch).
 */
import {
  confirmedFailureEvents,
  DEFAULT_FAILURE_CONFIG,
  failureDue,
  failureGate,
  NO_CONFIRMED_FAILURE_EVENTS,
  planFailure,
  runFailureOf,
  runIdOf,
  withinEngineCount,
  type Catalogue,
  type FailureConfig,
  type FailurePlan,
} from '@smuggler/engine';
import type {
  ActiveRun,
  AppSettings,
  FailureClearReason,
  FailureEventName,
  FailuresState,
  RunFailure,
  RunState,
  SimStatus,
  TelemetrySample,
} from '@smuggler/shared';
import type { FailureController, SimReadHandle } from '@smuggler/sim';
import type { SettingsStore } from '../db/failure-store';

/** The FailureController calls this service makes (tests pass a fake). */
export type FailureControl = Pick<
  FailureController,
  'attach' | 'detach' | 'isConnected' | 'pending' | 'getLastClear' | 'canTrigger' | 'trigger' | 'clearAll' | 'read' | 'possiblyActive' | 'dismissPossiblyActive' | 'endFlight'
>;

/** Tracker states in which the aircraft is flying. */
const AIRBORNE_STATES: readonly string[] = ['AIRBORNE', 'GO_AROUND'];

/** How long app quit waits for the clear (ms). Not a gameplay number. */
export const QUIT_CLEAR_TIMEOUT_MS = 5_000;

export interface FailureServiceOptions {
  controller: FailureControl;
  settings: SettingsStore;
  /** The career's id (seeds the per-run roll); null without a career. */
  getCareerId: () => string | null;
  getActive: () => ActiveRun | null;
  /** The catalogue id the sim's current aircraft is recognised as, or null (AircraftService recognition). */
  getSimAircraftCatalogId: () => string | null;
  /** Record a triggered failure on the active run (RunService.noteMechanicalFailure). */
  noteFailure: (failure: RunFailure) => void;
  /** Flag the active run's failure of this event "possibly still active" (RunService.noteFailurePossiblyActive). */
  notePossiblyActive?: (event: FailureEventName) => void;
  /** The catalogue with the player's custom aircraft (AircraftService); the built-in one when absent. */
  getCatalogue?: () => Catalogue;
  onUpdate?: (state: FailuresState) => void;
  now?: () => number;
  log?: (message: string) => void;
  cfg?: FailureConfig;
}

export class FailureService {
  private readonly controller: FailureControl;
  private readonly settingsStore: SettingsStore;
  private readonly getCareerId: () => string | null;
  private readonly getActive: () => ActiveRun | null;
  private readonly getSimAircraftCatalogId: () => string | null;
  private readonly noteFailure: (failure: RunFailure) => void;
  private readonly notePossiblyActive: (event: FailureEventName) => void;
  private readonly getCatalogue: (() => Catalogue) | null;
  private readonly onUpdate: (state: FailuresState) => void;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly cfg: FailureConfig;
  private settings: AppSettings;
  /** The plan of each run seen (deterministic, so recomputing would give the same). */
  private plans = new Map<string, FailurePlan>();
  /**
   * Runs whose failure was already attempted (one attempt per run), or
   * discarded because the flight was left after it was planned (onFlightLeft):
   * neither is ever sent again.
   */
  private attempted = new Set<string>();
  private triggering = false;
  /** A plan's engine-count read is in flight (one at a time). */
  private planning = false;
  /** The latest tracker step's airborne seconds (re-checked when a plan arrives). */
  private lastAirborneSec = 0;
  /** The latest tracker step said the aircraft is flying. */
  private airborne = false;
  /** App quit started: a trigger still in its pre-send read is cancelled. */
  private quitting = false;
  private lastRunId: string | null = null;
  private lastCrashKey: string | null = null;
  /** The latest SimStatus.inFlight while connected (null when unknown or disconnected). */
  private lastInFlight: boolean | null = null;
  /**
   * Latched when the sim left or reloaded the flight: nothing triggers while
   * it is set. Only proof of a new flight clears it: a FlightLoaded (at or
   * after the leave) and then a `Sim` 1 event (onSimRunning). A status
   * re-send, a Sim 1 before the FlightLoaded or a sample re-emitted by the
   * adapter never clears it.
   */
  private flightLeft = false;
  /** A FlightLoaded arrived since the latch was set (its Sim 1 then clears the latch). */
  private newFlightLoaded = false;

  constructor(opts: FailureServiceOptions) {
    this.controller = opts.controller;
    this.settingsStore = opts.settings;
    this.getCareerId = opts.getCareerId;
    this.getActive = opts.getActive;
    this.getSimAircraftCatalogId = opts.getSimAircraftCatalogId;
    this.noteFailure = opts.noteFailure;
    this.notePossiblyActive = opts.notePossiblyActive ?? (() => {});
    this.getCatalogue = opts.getCatalogue ?? null;
    this.onUpdate = opts.onUpdate ?? (() => {});
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
    this.cfg = opts.cfg ?? DEFAULT_FAILURE_CONFIG;
    this.settings = this.settingsStore.load();
    if (confirmedFailureEvents(this.cfg).length === 0) this.log(`[failures] ${NO_CONFIRMED_FAILURE_EVENTS}: in-sim failures are switched off in this build`);
    // A restored run whose failure the controller closed at start-up as "possibly still active".
    this.syncPossiblyActive();
  }

  getSettings(): AppSettings {
    return { ...this.settings };
  }

  /** Changes settings (already validated by the IPC layer); persisted, then pushed. */
  setSettings(patch: Partial<AppSettings>): AppSettings {
    const wasOn = this.settings.realisticFailures;
    const next = { ...this.settings, ...patch };
    this.settingsStore.save(next, this.now());
    this.settings = next;
    this.log(`[failures] realistic failures ${next.realisticFailures ? 'ON' : 'OFF'}`);
    this.push();
    // Switched off: turn off whatever the app set (an exit path like a run end).
    if (wasOn && !next.realisticFailures) void this.clearAfter('settingOff');
    return this.getSettings();
  }

  /** Events this build may trigger: confirmed in balance AND sendable by the controller (engines need their read-back SimVars). */
  enabledEvents(): FailureEventName[] {
    return confirmedFailureEvents(this.cfg).filter((e) => this.controller.canTrigger(e));
  }

  getState(): FailuresState {
    return {
      settings: this.getSettings(),
      enabledEvents: this.enabledEvents(),
      pending: this.controller.pending(),
      simConnected: this.controller.isConnected(),
      lastClear: this.controller.getLastClear(),
      possiblyActive: this.controller.possiblyActive(),
    };
  }

  /** The player dismissed the "possibly still active" notice. */
  dismissPossiblyActive(): FailuresState {
    this.controller.dismissPossiblyActive();
    return this.push();
  }

  /**
   * Every SimStatus (sim-service onStatus). `inFlight` comes only from the
   * read-only `Sim` system event (adapter); the ESC/pause menu is reported by
   * the Pause events as sample.paused and never changes it. inFlight going
   * true → false while connected means the flight stopped (main menu, a
   * reload): the parity epoch ends (onFlightLeft). Disconnects are handled by
   * onHandle(null).
   */
  noteSimStatus(status: Pick<SimStatus, 'state' | 'inFlight'>): void {
    const now = status.state === 'connected' ? status.inFlight : null;
    const left = this.lastInFlight === true && now === false;
    this.lastInFlight = now;
    if (left) this.onFlightLeft();
  }

  /**
   * The sim left or reloaded the flight (inFlight true → false, or the
   * FlightLoaded system event). No toggle is sent: parity failures of the old
   * flight become "possibly still active" (a reload resets them, so a later
   * toggle could SET one); engines stay read-back gated. The run is flagged.
   *
   * The flightLeft latch then blocks every trigger until a new flight is
   * proven (see flightLeft): the tracker can stay AIRBORNE at the main menu
   * (SIM ON GROUND reads 0 there) and the adapter re-emits the last airborne
   * sample on every Pause event, so the airborne state alone proves nothing.
   * A failure already planned (or being planned or sent) for the active run
   * is discarded: it is never sent, on this flight or the next.
   */
  onFlightLeft(): void {
    if (!this.flightLeft) this.log('[failures] the flight was left: no failure triggers until a new flight is loaded and running');
    this.flightLeft = true;
    this.newFlightLoaded = false;
    this.airborne = false;
    const active = this.getActive();
    if (active) {
      const runId = runIdOf(active);
      const plan = this.plans.get(runId);
      const pending = (plan !== undefined && plan.kind === 'planned') || this.planning || this.triggering;
      if (pending && !this.attempted.has(runId)) this.log(`[failures] run ${runId}: its failure is discarded (the flight was left before it was sent)`);
      if (plan !== undefined || this.planning || this.triggering) this.attempted.add(runId);
    }
    this.controller.endFlight();
    this.syncPossiblyActive();
    this.push();
  }

  /** The FlightLoaded system event: the flight is left (as above), and a new one is loaded. */
  onFlightLoaded(): void {
    this.onFlightLeft();
    this.newFlightLoaded = true;
  }

  /**
   * One read-only `Sim` system event (adapter onSimRunning; never a status
   * re-send). A Sim 1 after a FlightLoaded is the new flight running: the
   * flightLeft latch clears.
   */
  onSimRunning(running: boolean): void {
    if (!running || !this.flightLeft || !this.newFlightLoaded) return;
    this.flightLeft = false;
    this.newFlightLoaded = false;
    this.log('[failures] a new flight is running: failures may trigger again');
  }

  /** The sim connection changed (SimConnectAdapter onHandle). Attaching clears what an earlier connection left. */
  onHandle(handle: SimReadHandle | null): void {
    if (!handle) {
      // A FlightLoaded of the old connection proves nothing about the next one.
      this.newFlightLoaded = false;
      this.controller.detach();
      this.syncPossiblyActive();
      this.push();
      return;
    }
    this.controller.attach(handle).then(
      () => {
        this.syncPossiblyActive();
        this.push();
      },
      (err: unknown) => this.log(`[failures] attach failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  }

  /**
   * The active run's failure that the controller closed as "possibly still
   * active" (its connection ended while it was set) is flagged on the run:
   * the banner and the debrief tell the player to reload the flight.
   */
  private syncPossiblyActive(): void {
    const active = this.getActive();
    if (!active) return;
    const runId = runIdOf(active);
    for (const p of this.controller.possiblyActive()) {
      if (p.runId !== runId) continue;
      if ((active.failures ?? []).some((f) => f.event === p.event && f.possiblyActive !== true)) this.notePossiblyActive(p.event);
    }
  }

  /** The run's plan (computed once per run, logged once), for the sim aircraft's engine count. */
  private planFor(active: ActiveRun, careerId: string, engineCount: number | null): FailurePlan {
    const runId = runIdOf(active);
    const known = this.plans.get(runId);
    if (known) return known;
    const catalogue = this.getCatalogue?.();
    const available = withinEngineCount(this.enabledEvents(), engineCount);
    const plan = planFailure({ careerId, active, available, ...(catalogue ? { catalogue } : {}) }, this.cfg);
    this.plans.set(runId, plan);
    if (plan.kind === 'planned') {
      this.log(`[failures] run ${runId}: ${plan.event} (${plan.part}) after ${Math.round(plan.triggerAfterAirborneSec)} s airborne (risk ${(plan.risk * 100).toFixed(1)}%)`);
    } else {
      const why = plan.reason === 'noConfirmedEvents' ? NO_CONFIRMED_FAILURE_EVENTS : plan.reason;
      this.log(`[failures] run ${runId}: no failure (${why}; risk ${(plan.risk * 100).toFixed(1)}%)`);
    }
    return plan;
  }

  /** Every tracker step: plan the run's failure once the gate opens, and trigger it when it is due. */
  noteTracker(sample: TelemetrySample, trackerState: string, flightAirborneSimSec: number | null): void {
    this.airborne = AIRBORNE_STATES.includes(trackerState) && sample.onGround === false;
    this.lastAirborneSec = flightAirborneSimSec ?? 0;
    this.step();
  }

  /**
   * The first time the gate opens on a run (the run's aircraft, airborne), the
   * sim's NUMBER OF ENGINES is read (read-only) and the run is planned with
   * it; the due check then runs again with the latest airborne time.
   */
  private startPlan(active: ActiveRun, careerId: string): void {
    if (this.planning) return;
    this.planning = true;
    const runId = runIdOf(active);
    this.controller
      .read()
      .then(
        (r) => r.engineCount,
        () => null,
      )
      .then((engineCount) => {
        this.planning = false;
        const now = this.getActive();
        if (!now || runIdOf(now) !== runId || this.getCareerId() !== careerId) return;
        this.planFor(now, careerId, engineCount);
        this.step();
      });
  }

  private step(): void {
    const active = this.getActive();
    const careerId = this.getCareerId();
    if (!active || !careerId || this.triggering || this.planning || this.quitting) return;
    // The flight was left: never trigger until a new flight is proven (flightLeft) and running.
    if (this.flightLeft || this.lastInFlight === false) return;
    const gate = this.gateFor(active);
    if (gate !== null) return;
    const plan = this.plans.get(runIdOf(active));
    if (!plan) {
      this.startPlan(active, careerId);
      return;
    }
    if (!failureDue(plan, gate, this.lastAirborneSec)) return;
    if (this.attempted.has(plan.runId) || this.controller.pending().some((p) => p.runId === plan.runId)) return;
    this.attempted.add(plan.runId);
    this.triggering = true;
    this.controller
      // Re-checked after the controller's pre-send read: same run, gate still open, the flight not left, not quitting.
      .trigger(plan.event, { part: plan.part, runId: plan.runId }, () => {
        const now = this.getActive();
        return !this.quitting && !this.flightLeft && this.lastInFlight !== false && now !== null && runIdOf(now) === plan.runId && this.gateFor(now) === null;
      })
      .then(
        (r) => {
          if (!r.ok) {
            this.log(`[failures] ${plan.event} not triggered: ${r.reason}`);
            return;
          }
          // The run may have ended after the send; the clear it queued runs after this trigger.
          const now = this.getActive();
          if (now && runIdOf(now) === plan.runId) {
            this.noteFailure(runFailureOf(plan, this.now(), r.effective, this.cfg));
            // The flight may have been left (or the connection lost) during the trigger's settle
            // wait: its row was then closed as "possibly still active" before the run had the failure.
            this.syncPossiblyActive();
          }
        },
        (err: unknown) => this.log(`[failures] trigger failed: ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => {
        this.triggering = false;
        this.push();
      });
  }

  /** The engine gate with the current setting, sim aircraft and airborne state. */
  private gateFor(active: ActiveRun) {
    // M9 hook: never in multiplayer. The app is single-player until M9.
    return failureGate({
      settingOn: this.settings.realisticFailures,
      multiplayer: false,
      active,
      simAircraftCatalogId: this.getSimAircraftCatalogId(),
      airborne: this.airborne,
    });
  }

  /**
   * Every run state change: a run that ended (completed, abandoned,
   * crash-failed) or any new crash clears the failures the app set.
   */
  onRunState(state: RunState): void {
    const runId = state.active ? runIdOf(state.active) : null;
    const crash = state.lastCrash;
    const crashKey = crash ? `${crash.jobId}@${crash.crashedAtMs}` : null;
    const ended = this.lastRunId !== null && runId !== this.lastRunId;
    const crashed = crashKey !== null && crashKey !== this.lastCrashKey && this.lastRunId !== null;
    this.lastRunId = runId;
    this.lastCrashKey = crashKey;
    if (crashed) void this.clearAfter('crash');
    else if (ended) void this.clearAfter('runEnded');
  }

  /**
   * App quit started (called first thing in before-quit): from now on no
   * trigger starts, and one still in its pre-send read is cancelled.
   */
  markQuitting(): void {
    this.quitting = true;
  }

  /** "Clear failures" button: always runs (and reports) a clear. */
  async clearNow(): Promise<FailuresState> {
    await this.controller.clearAll('manual');
    return this.push();
  }

  /**
   * True when quitting should wait for a clear: connected, and something is
   * pending or a trigger is in flight (its row may not be written yet).
   */
  needsQuitClear(): boolean {
    return this.controller.isConnected() && (this.triggering || this.controller.pending().length > 0);
  }

  /** App quit: clear what is pending, bounded by `timeoutMs`. Never rejects. */
  async beforeQuit(timeoutMs = QUIT_CLEAR_TIMEOUT_MS): Promise<void> {
    // A trigger still in its pre-send read is cancelled by stillValid; the clear is queued after it.
    this.quitting = true;
    if (!this.needsQuitClear()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.log('[failures] quit: the clear timed out; the pending rows stay and are cleared on the next connect');
        resolve();
      }, timeoutMs);
    });
    try {
      await Promise.race([this.controller.clearAll('quit').then(() => undefined), timeout]);
    } catch (err) {
      this.log(`[failures] quit clear failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  /**
   * Queues a clear in the controller's queue, so it runs after a trigger in
   * flight (whose row is only written after its pre-send read). Skipped only
   * when nothing is pending and no trigger is in flight.
   */
  private async clearAfter(reason: FailureClearReason): Promise<void> {
    if (!this.triggering && this.controller.pending().length === 0) return;
    try {
      await this.controller.clearAll(reason);
    } catch (err) {
      this.log(`[failures] clear (${reason}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.push();
  }

  private push(): FailuresState {
    const state = this.getState();
    this.onUpdate(state);
    return state;
  }
}
