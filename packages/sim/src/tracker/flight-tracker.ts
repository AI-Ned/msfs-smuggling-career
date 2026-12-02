import { balance, type Balance } from '@smuggler/content';
import { haversineNm, type TelemetrySample } from '@smuggler/shared';
import type {
  CrashKind,
  FlightEvent,
  FlightRecord,
  NotTrackedReason,
  Position,
  TouchdownCapture,
  TouchdownVsSource,
  TrackerState,
} from './types.js';

/** The balance blocks the tracker reads (BUILD_PLAN §3: no inline thresholds). */
export type TrackerConfig = Pick<Balance, 'tracker' | 'crash'>;

export const DEFAULT_TRACKER_CONFIG: TrackerConfig = { tracker: balance.tracker, crash: balance.crash };

const MS_PER_HOUR = 3_600_000;

/** A sample the tracker can use: position and on-ground state are known. */
interface ValidSample extends TelemetrySample {
  latDeg: number;
  lonDeg: number;
  onGround: boolean;
}

function isValid(s: TelemetrySample): s is ValidSample {
  return s.latDeg !== null && s.lonDeg !== null && s.onGround !== null;
}

function rateOf(s: TelemetrySample): number {
  return s.simRate !== null && s.simRate > 0 ? s.simRate : 1;
}

function pos(s: ValidSample): Position {
  return { latDeg: s.latDeg, lonDeg: s.lonDeg };
}

function maxOrNull(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/**
 * True when `next` is a worse touchdown than `current` (higher descent rate;
 * a capture without a VS never replaces one that has it). Ties keep the earlier one.
 */
function isWorseTouchdown(next: TouchdownCapture, current: TouchdownCapture | null): boolean {
  if (!current) return true;
  if (next.vsFpm === null) return false;
  return current.vsFpm === null || next.vsFpm > current.vsFpm;
}

interface PendingTouchdown extends Position {
  atMs: number;
  fuelKg: number | null;
  peakG: number | null;
  /** PLANE TOUCHDOWN NORMAL VELOCITY of the last airborne sample (possibly the previous landing's value). */
  preEdgeTdv: number | null;
  /** First value at or after the edge that differs from preEdgeTdv. */
  freshTdv: number | null;
  /** Vertical speed of the last airborne sample (fpm, positive = climbing). */
  preEdgeVs: number | null;
}

interface Liftoff extends Position {
  wallMs: number;
  simMs: number;
  fuelKg: number | null;
}

function emptyFlight(): FlightRecord {
  return {
    offBlockAtMs: null,
    takeoffAtMs: null,
    takeoffPosition: null,
    landingAtMs: null,
    onBlockAtMs: null,
    simAirborneSec: 0,
    fuelAtTakeoffKg: null,
    fuelAtLandingKg: null,
    touchdown: null,
    crash: null,
    goArounds: 0,
    notTracked: false,
    notTrackedReasons: [],
  };
}

function copyFlight(f: FlightRecord): FlightRecord {
  return {
    ...f,
    touchdown: f.touchdown ? { ...f.touchdown } : null,
    crash: f.crash ? { ...f.crash } : null,
    notTrackedReasons: [...f.notTrackedReasons],
  };
}

/**
 * The flight-tracker state machine (BUILD_PLAN §4; deep dive §3 flight phases,
 * §4 own crash detection). Pure and deterministic: feed it TelemetrySamples in
 * order and it returns the FlightEvents each sample caused. It never reads a
 * clock; all timing comes from `receivedAtMs`, so the sampling rate does not
 * change the outcome.
 *
 * Two clocks are derived from the samples:
 * - wall ms (`receivedAtMs`): used only for the ±0.5 s touchdown capture
 *   window, which is about when the SimVars arrive;
 * - sim ms: the sum of sample intervals × SIMULATION RATE, skipping intervals
 *   that start on a paused sample. Every rule duration (takeoff 3 s, mid-air
 *   grace 10 s, go-around 10 s) and `simAirborneSec` use it, so ×4 sim rate and
 *   pauses don't change the rules.
 *
 * Samples without a position or SIM ON GROUND are ignored.
 */
export class FlightTracker {
  private readonly cfg: TrackerConfig;
  private state: TrackerState = 'DISCONNECTED';
  /** State to resume after a reconnect while a flight was in progress. */
  private resumeState: TrackerState | null = null;
  private prev: ValidSample | null = null;
  private simMs = 0;
  private flight: FlightRecord | null = null;
  /** Recent (wall ms, G) pairs, for the G peak before the touchdown edge. */
  private recentG: { atMs: number; g: number | null }[] = [];
  private liftoff: Liftoff | null = null;
  /** Sim-ms anchor of the mid-air grace window (liftoff, or join time if joined airborne). Null until takeoff. */
  private graceFromSimMs: number | null = null;
  private pendingTd: PendingTouchdown | null = null;
  private climbFromSimMs: number | null = null;
  private lowPassArmed = false;
  private lowPassCandidate = false;

  constructor(cfg: TrackerConfig = DEFAULT_TRACKER_CONFIG) {
    this.cfg = cfg;
  }

  getState(): TrackerState {
    return this.state;
  }

  /** A copy of the flight in progress (off-block until Stopped), or null. */
  getFlight(): FlightRecord | null {
    return this.flight ? copyFlight(this.flight) : null;
  }

  /** Processes one sample and returns the events it caused, in order. */
  update(s: TelemetrySample): FlightEvent[] {
    if (!isValid(s)) return [];
    const t = this.cfg.tracker;
    const events: FlightEvent[] = [];
    const prev = this.prev;

    // Clocks. The interval belongs to the previous sample: its pause flag and sim rate applied during it.
    let dtSimMs = 0;
    if (prev) {
      const dtWall = Math.max(0, s.receivedAtMs - prev.receivedAtMs);
      dtSimMs = prev.paused ? 0 : dtWall * rateOf(prev);
    }
    this.simMs += dtSimMs;
    if (prev && this.flight && !prev.onGround) this.flight.simAirborneSec += dtSimMs / 1000;

    // Slew/teleport guard: jump > GS × dt + pad (sim dt, so ×4 rate is allowed for and a slew while paused is caught).
    if (prev && this.flight) {
      const jumpNm = haversineNm(prev, s);
      const gs = Math.max(prev.groundSpeedKt ?? 0, s.groundSpeedKt ?? 0);
      const allowedNm = (gs * dtSimMs) / MS_PER_HOUR + t.slewPadNm;
      if (jumpNm > allowedNm) this.markNotTracked('slew', s, jumpNm, events);
    }

    this.recentG.push({ atMs: s.receivedAtMs, g: s.gForce });
    this.recentG = this.recentG.filter((r) => r.atMs >= s.receivedAtMs - t.touchdownWindowMs);

    // Touchdown capture: close the window once a sample lies beyond it, otherwise collect this sample.
    if (this.pendingTd) {
      if (s.receivedAtMs > this.pendingTd.atMs + t.touchdownWindowMs) this.finishTouchdown(events);
      else this.collectTouchdown(s);
    }

    this.step(s, events);
    this.prev = s;
    return events;
  }

  /**
   * The sim connection dropped. Closes any open touchdown window and marks a
   * flight in progress as not tracked. The next sample resumes the flight.
   */
  disconnect(atMs: number): FlightEvent[] {
    const events: FlightEvent[] = [];
    if (this.state === 'DISCONNECTED') return events;
    if (this.pendingTd) this.finishTouchdown(events);
    if (this.flight && this.prev) {
      this.markNotTracked('disconnected', { ...pos(this.prev), receivedAtMs: atMs }, null, events);
    }
    this.resumeState = this.flight ? this.state : null;
    this.state = 'DISCONNECTED';
    this.prev = null;
    this.recentG = [];
    this.climbFromSimMs = null;
    return events;
  }

  /** End of input (e.g. end of a replayed fixture): closes an open touchdown window. */
  flush(): FlightEvent[] {
    const events: FlightEvent[] = [];
    if (this.pendingTd) this.finishTouchdown(events);
    return events;
  }

  private step(s: ValidSample, events: FlightEvent[]): void {
    const t = this.cfg.tracker;
    const gs = s.groundSpeedKt;
    switch (this.state) {
      case 'DISCONNECTED':
        this.resume(s, events);
        return;

      case 'PARKED':
      case 'STOPPED':
        if (!s.onGround) {
          this.startFlight(s, events);
          this.beginLiftoff(s);
          this.state = 'TAKEOFF_ROLL';
        } else if (gs !== null && gs >= t.taxiGsKtAtLeast) {
          this.startFlight(s, events);
          this.state = 'TAXI';
        }
        return;

      case 'TAXI':
        if (!s.onGround) {
          this.beginLiftoff(s);
          this.state = 'TAKEOFF_ROLL';
        } else if (gs !== null && gs > t.takeoffGsKtAbove) {
          this.state = 'TAKEOFF_ROLL';
        }
        return;

      case 'TAKEOFF_ROLL':
        if (s.onGround) {
          this.liftoff = null; // bounced back onto the runway: the takeoff clock restarts
          if (gs === null || gs <= t.takeoffGsKtAbove) this.state = 'TAXI'; // rejected takeoff
          return;
        }
        if (!this.liftoff) this.beginLiftoff(s);
        this.checkTakeoff(s, events);
        return;

      case 'AIRBORNE':
      case 'GO_AROUND':
        if (s.onGround) {
          this.beginTouchdown(s);
          return;
        }
        this.checkMidAir(s, events);
        this.trackLowPass(s);
        if (this.lowPassCandidate && this.sustainedClimb(s)) {
          this.lowPassCandidate = false;
          this.goAround('lowPass', s, events);
        }
        return;

      case 'LANDED':
        if (s.onGround) {
          this.climbFromSimMs = null;
          // A bounce coming back down: a new on-ground edge re-arms the touchdown capture
          // (and the hard-landing crash check) until Stopped or a go-around.
          if (this.prev && !this.prev.onGround) {
            if (this.pendingTd) this.finishTouchdown(events);
            this.beginTouchdown(s, true);
          }
          if (gs !== null && gs < t.stoppedGsKtBelow) {
            if (this.pendingTd) this.finishTouchdown(events);
            this.stop(s, events);
          }
          return;
        }
        // Airborne again after the touchdown: a bounce, or a touch-and-go once the climb is sustained.
        this.checkMidAir(s, events);
        if (this.sustainedClimb(s)) {
          if (this.pendingTd) this.finishTouchdown(events);
          if (this.flight) {
            this.flight.landingAtMs = null;
            this.flight.fuelAtLandingKg = null;
            this.flight.touchdown = null;
          }
          this.goAround('touchAndGo', s, events);
        }
        return;
    }
  }

  /** First sample after start-up or a reconnect. */
  private resume(s: ValidSample, events: FlightEvent[]): void {
    const resumeState = this.resumeState;
    this.resumeState = null;
    if (!this.flight || resumeState === null) {
      // No flight in progress: start from what the sample shows.
      if (s.onGround) {
        const gs = s.groundSpeedKt;
        if (gs !== null && gs >= this.cfg.tracker.taxiGsKtAtLeast) {
          this.startFlight(s, events);
          this.state = 'TAXI';
        } else {
          this.state = 'PARKED';
        }
      } else {
        this.flight = emptyFlight();
        this.markNotTracked('joinedAirborne', s, null, events);
        this.graceFromSimMs = this.simMs;
        this.state = 'AIRBORNE';
      }
      return;
    }
    const wasAirborne = resumeState === 'AIRBORNE' || resumeState === 'GO_AROUND';
    if (wasAirborne && s.onGround) {
      // Landed while disconnected: no touchdown values to capture.
      this.flight.landingAtMs = s.receivedAtMs;
      this.flight.fuelAtLandingKg = s.fuelTotalKg;
      this.state = 'LANDED';
    } else if ((resumeState === 'TAXI' || (resumeState === 'TAKEOFF_ROLL' && !this.liftoff)) && !s.onGround) {
      // Took off while disconnected: the takeoff itself was not seen.
      this.graceFromSimMs = this.simMs;
      this.state = 'AIRBORNE';
    } else {
      this.state = resumeState;
    }
  }

  private startFlight(s: ValidSample, events: FlightEvent[]): void {
    this.flight = emptyFlight();
    this.flight.offBlockAtMs = s.receivedAtMs;
    this.liftoff = null;
    this.graceFromSimMs = null;
    this.pendingTd = null;
    this.climbFromSimMs = null;
    this.lowPassArmed = false;
    this.lowPassCandidate = false;
    events.push({ type: 'OffBlock', atMs: s.receivedAtMs, ...pos(s), fuelKg: s.fuelTotalKg });
  }

  private beginLiftoff(s: ValidSample): void {
    this.liftoff = { wallMs: s.receivedAtMs, simMs: this.simMs, ...pos(s), fuelKg: s.fuelTotalKg };
  }

  /** Takeoff: continuously airborne for more than takeoffAirborneSecAbove with GS above takeoffGsKtAbove. */
  private checkTakeoff(s: ValidSample, events: FlightEvent[]): void {
    const t = this.cfg.tracker;
    const lo = this.liftoff;
    const gs = s.groundSpeedKt;
    if (!lo || gs === null || gs <= t.takeoffGsKtAbove) return;
    if (this.simMs - lo.simMs <= t.takeoffAirborneSecAbove * 1000) return;
    if (this.flight) {
      this.flight.takeoffAtMs = lo.wallMs;
      this.flight.takeoffPosition = { latDeg: lo.latDeg, lonDeg: lo.lonDeg };
      this.flight.fuelAtTakeoffKg = lo.fuelKg;
    }
    this.graceFromSimMs = lo.simMs;
    this.state = 'AIRBORNE';
    events.push({
      type: 'TakeoffDetected',
      atMs: lo.wallMs,
      detectedAtMs: s.receivedAtMs,
      latDeg: lo.latDeg,
      lonDeg: lo.lonDeg,
      fuelKg: lo.fuelKg,
    });
  }

  /** Mid-air crash: G above midAirGAbove while airborne, more than midAirGraceSecAbove after takeoff. */
  private checkMidAir(s: ValidSample, events: FlightEvent[]): void {
    const f = this.flight;
    if (!f || f.crash || this.graceFromSimMs === null || s.onGround || s.gForce === null) return;
    if (this.simMs - this.graceFromSimMs <= this.cfg.tracker.midAirGraceSecAbove * 1000) return;
    if (s.gForce > this.cfg.crash.midAirGAbove) this.crash('midAir', s.receivedAtMs, pos(s), events);
  }

  /** Arms on reaching lowPassAglFtBelow; a later descent below it makes a low-pass candidate. */
  private trackLowPass(s: ValidSample): void {
    const agl = s.altAglFt;
    if (agl === null) return;
    if (agl >= this.cfg.tracker.lowPassAglFtBelow) {
      this.lowPassArmed = true;
    } else if (this.lowPassArmed) {
      this.lowPassArmed = false;
      this.lowPassCandidate = true;
    }
  }

  /** True once VS has stayed above goAroundClimbFpmAbove, airborne, for goAroundSustainSec (sim time). */
  private sustainedClimb(s: ValidSample): boolean {
    const t = this.cfg.tracker;
    const vs = s.verticalSpeedFpm;
    if (s.onGround || vs === null || vs <= t.goAroundClimbFpmAbove) {
      this.climbFromSimMs = null;
      return false;
    }
    if (this.climbFromSimMs === null) this.climbFromSimMs = this.simMs;
    return this.simMs - this.climbFromSimMs >= t.goAroundSustainSec * 1000;
  }

  private goAround(kind: 'touchAndGo' | 'lowPass', s: ValidSample, events: FlightEvent[]): void {
    this.climbFromSimMs = null;
    this.lowPassArmed = false;
    if (this.flight) this.flight.goArounds++;
    this.state = 'GO_AROUND';
    events.push({ type: 'GoAround', kind, atMs: s.receivedAtMs, ...pos(s) });
  }

  /**
   * Opens a touchdown capture window at an on-ground edge. `bounce` marks a
   * re-touch after a bounce in the same landing: the landing time and fuel
   * keep the first edge's values.
   */
  private beginTouchdown(s: ValidSample, bounce = false): void {
    const prev = this.prev;
    let peakG: number | null = null;
    for (const r of this.recentG) peakG = maxOrNull(peakG, r.g);
    this.pendingTd = {
      atMs: s.receivedAtMs,
      ...pos(s),
      fuelKg: s.fuelTotalKg,
      peakG,
      preEdgeTdv: prev ? prev.touchdownNormalVelocityFpm : null,
      freshTdv: null,
      preEdgeVs: prev ? prev.verticalSpeedFpm : null,
    };
    // The edge sample itself may already carry the new value.
    if (s.touchdownNormalVelocityFpm !== null && s.touchdownNormalVelocityFpm !== this.pendingTd.preEdgeTdv) {
      this.pendingTd.freshTdv = s.touchdownNormalVelocityFpm;
    }
    if (this.flight && !bounce) {
      this.flight.landingAtMs = s.receivedAtMs;
      this.flight.fuelAtLandingKg = s.fuelTotalKg;
    }
    this.climbFromSimMs = null;
    this.lowPassArmed = false;
    this.lowPassCandidate = false;
    this.state = 'LANDED';
  }

  /** A sample inside the window after the edge: track the G peak and the first refreshed touchdown VS. */
  private collectTouchdown(s: ValidSample): void {
    const td = this.pendingTd;
    if (!td) return;
    td.peakG = maxOrNull(td.peakG, s.gForce);
    const v = s.touchdownNormalVelocityFpm;
    if (td.freshTdv === null && v !== null && v !== td.preEdgeTdv) td.freshTdv = v;
  }

  private finishTouchdown(events: FlightEvent[]): void {
    const td = this.pendingTd;
    if (!td) return;
    this.pendingTd = null;
    let vsFpm: number | null = null;
    let vsSource: TouchdownVsSource = 'none';
    let rejectedTouchdownVarFpm: number | null = null;
    if (td.freshTdv !== null && this.implausibleTouchdownVar(td.freshTdv, td)) {
      // A refreshed value that neither the last airborne VS nor the G peak supports (see the balance notes).
      // The guard needs preEdgeVs, so it is set here; a climb counts as 0 descent, as in the guard.
      rejectedTouchdownVarFpm = td.freshTdv;
      vsFpm = Math.max(0, -(td.preEdgeVs ?? 0));
      vsSource = 'verticalSpeed';
    } else if (td.freshTdv !== null) {
      // Positive = descent rate (user-confirmed 2026-11-30), compared directly with the threshold.
      vsFpm = td.freshTdv;
      vsSource = 'touchdownVar';
    } else if (td.preEdgeVs !== null) {
      vsFpm = -td.preEdgeVs;
      vsSource = 'verticalSpeed';
    }
    if (this.flight) {
      const capture: TouchdownCapture = { atMs: td.atMs, latDeg: td.latDeg, lonDeg: td.lonDeg, vsFpm, vsSource, peakG: td.peakG };
      // [D] With bounces, the landing is graded on its worst touchdown (highest descent rate).
      if (isWorseTouchdown(capture, this.flight.touchdown)) this.flight.touchdown = capture;
    }
    events.push({
      type: 'TouchdownDetected',
      atMs: td.atMs,
      latDeg: td.latDeg,
      lonDeg: td.lonDeg,
      vsFpm,
      vsSource,
      g: td.peakG,
      fuelKg: td.fuelKg,
      rejectedTouchdownVarFpm,
    });
    // Hard-landing crash: VS above AND G above, both strict (spec §4 [C]). Checked on every touchdown, bounces included.
    const c = this.cfg.crash;
    if (vsFpm !== null && td.peakG !== null && vsFpm > c.hardLandingVsFpmAbove && td.peakG > c.hardLandingGAbove) {
      this.crash('hardLanding', td.atMs, td, events);
    }
  }

  /**
   * Touchdown plausibility guard (balance.tracker.touchdownVarSuspect*, all [D]): true when the
   * refreshed PLANE TOUCHDOWN NORMAL VELOCITY is strictly above the HARD-band floor, strictly more
   * than ratio × the last airborne descent rate (a climb counts as 0), and the peak G is strictly
   * below the limit. Needs both the last airborne VS and a G peak; without either the value stands.
   * Seen live 2026-12-02 (King Air settling back onto the runway after liftoff): 4,178 fpm at 0.84 G.
   */
  private implausibleTouchdownVar(tdvFpm: number, td: PendingTouchdown): boolean {
    const t = this.cfg.tracker;
    if (td.preEdgeVs === null || td.peakG === null) return false;
    const descentFpm = Math.max(0, -td.preEdgeVs);
    return (
      tdvFpm > t.touchdownVarSuspectFpmAbove &&
      tdvFpm > t.touchdownVarSuspectRatioAbove * descentFpm &&
      td.peakG < t.touchdownVarSuspectGBelow
    );
  }

  private crash(kind: CrashKind, atMs: number, p: Position, events: FlightEvent[]): void {
    if (!this.flight || this.flight.crash) return;
    this.flight.crash = { kind, atMs, latDeg: p.latDeg, lonDeg: p.lonDeg };
    events.push({ type: 'CrashDetected', kind, atMs, latDeg: p.latDeg, lonDeg: p.lonDeg });
  }

  private stop(s: ValidSample, events: FlightEvent[]): void {
    const f = this.flight;
    this.state = 'STOPPED';
    this.flight = null;
    this.liftoff = null;
    this.graceFromSimMs = null;
    if (!f) return;
    f.onBlockAtMs = s.receivedAtMs;
    const rejectedNm = this.rejectedTakeoffNm(f, s);
    if (rejectedNm !== null) {
      events.push({ type: 'RejectedTakeoff', atMs: s.receivedAtMs, ...pos(s), distanceNm: rejectedNm, flight: copyFlight(f) });
      return;
    }
    events.push({ type: 'Stopped', atMs: s.receivedAtMs, ...pos(s), flight: copyFlight(f) });
  }

  /**
   * Rejected takeoff (user decision 2026-12-02, option c; balance.tracker.rejectedTakeoff*, [D]):
   * the stop is at or within the radius of the flight's liftoff point after strictly less than
   * the airborne limit (sim seconds), with no crash. Returns the distance from the liftoff point
   * (nm), or null when it is an ordinary stop. A flight joined in the air has no liftoff point.
   */
  private rejectedTakeoffNm(f: FlightRecord, s: ValidSample): number | null {
    const t = this.cfg.tracker;
    if (f.crash || !f.takeoffPosition || f.simAirborneSec >= t.rejectedTakeoffAirborneSecBelow) return null;
    const nm = haversineNm(f.takeoffPosition, s);
    return nm <= t.rejectedTakeoffRadiusNm ? nm : null;
  }

  /** Flags the flight (once per reason) and emits NotTracked. */
  private markNotTracked(
    reason: NotTrackedReason,
    at: Position & { receivedAtMs: number },
    jumpNm: number | null,
    events: FlightEvent[],
  ): void {
    const f = this.flight;
    if (!f || f.notTrackedReasons.includes(reason)) return;
    f.notTracked = true;
    f.notTrackedReasons.push(reason);
    events.push({ type: 'NotTracked', reason, atMs: at.receivedAtMs, latDeg: at.latDeg, lonDeg: at.lonDeg, jumpNm });
  }
}
