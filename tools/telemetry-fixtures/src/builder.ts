/**
 * Synthetic telemetry generator. Builds TelemetrySample sequences segment by
 * segment (parked, taxi, roll, climb, …) instead of hand-typing thousands of
 * samples. Deterministic: no clock, no randomness.
 *
 * Runs under Node's type stripping (scripts/write-fixtures.ts), so it only has
 * type imports from workspace packages and relative imports with `.ts`.
 *
 * Time model, matching how the tracker reads samples:
 * - every sample advances wall time by 1000 / hz ms and sim time by that × simRate;
 * - simZuluMs carries the sim clock, so tests can check simAirborneSec against it;
 * - setSimRate() and pause() emit zero-sim-time samples at the change, like the
 *   adapter re-sending the last packet on a Pause event.
 */
import type { EngineKind, PrecipState, TelemetrySample } from '@smuggler/shared';

export interface BuilderStart {
  /** Wall clock of the first sample (ms since epoch). */
  startMs: number;
  latDeg: number;
  lonDeg: number;
  headingDeg: number;
  elevationFt: number;
  fuelKg: number;
  /** PLANE TOUCHDOWN NORMAL VELOCITY before this flight (a previous landing's value). */
  touchdownFpm?: number;
  /** Weather from the first sample (default CALM). */
  weather?: Weather;
  /** ENGINE TYPE from the first sample; absent: the field is not emitted. */
  engineType?: EngineKind;
}

export interface AirOpts {
  /** Ground speed at the end of the segment (linear ramp from the current value). */
  gsKt: number;
  /** Vertical speed, constant through the segment (fpm, positive = climbing). */
  vsFpm: number;
  hz?: number;
}

export interface LandOpts {
  /** New PLANE TOUCHDOWN NORMAL VELOCITY (fpm, positive = descent, user-confirmed sign). */
  touchdownFpm: number;
  /** G of the edge sample and the samples after it, in order. */
  gSeries: number[];
  /** On-ground samples that still show the old touchdown value before the new one appears (default 0). */
  staleSamples?: number;
}

/** Weather the samples report (AMBIENT WIND VELOCITY / VISIBILITY / PRECIP STATE). */
export interface Weather {
  windKt: number;
  visibilityM: number;
  precip: PrecipState;
}

/** The calm default every scenario had before weather() existed. */
export const CALM: Readonly<Weather> = Object.freeze({ windKt: 6, visibilityM: 30000, precip: 'none' });

const NM_PER_DEG_LAT = 60;
const FUEL_KG_PER_SIM_SEC_GROUND = 0.004;
const FUEL_KG_PER_SIM_SEC_AIR = 0.012;

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export class FlightBuilder {
  private wallMs: number;
  private simZuluMs: number;
  private latDeg: number;
  private lonDeg: number;
  private headingDeg: number;
  private readonly elevationFt: number;
  private aglFt = 0;
  private gsKt = 0;
  private vsFpm = 0;
  private fuelKg: number;
  private touchdownFpm: number;
  private onGround = true;
  private simRate = 1;
  private paused = false;
  private pendingTouchdown: { value: number; afterSamples: number } | null = null;
  private gQueue: number[] = [];
  private weatherNow: Weather = { ...CALM };
  /** ENGINE TYPE; undefined: not emitted (the fixtures written before M3 have no such field). */
  private readonly engineType: EngineKind | undefined;
  private readonly samples: TelemetrySample[] = [];

  constructor(start: BuilderStart) {
    this.wallMs = start.startMs;
    this.simZuluMs = start.startMs;
    this.latDeg = start.latDeg;
    this.lonDeg = start.lonDeg;
    this.headingDeg = start.headingDeg;
    this.elevationFt = start.elevationFt;
    this.fuelKg = start.fuelKg;
    this.touchdownFpm = start.touchdownFpm ?? 0;
    this.weatherNow = { ...(start.weather ?? CALM) };
    this.engineType = start.engineType;
    this.emit();
  }

  /** On the ground for `sec` sim seconds, ground speed ramping linearly to `gsKt`. */
  ground(sec: number, gsKt: number, hz = 1): this {
    this.onGround = true;
    this.aglFt = 0;
    this.vsFpm = 0;
    return this.segment(sec, hz, gsKt, 0);
  }

  /** Airborne for `sec` sim seconds. The first sample after a ground segment is the liftoff sample. */
  air(sec: number, opts: AirOpts): this {
    this.onGround = false;
    return this.segment(sec, opts.hz ?? 1, opts.gsKt, opts.vsFpm);
  }

  /** The next sample is the on-ground edge: G series and a (possibly delayed) new touchdown value. */
  land(opts: LandOpts): this {
    this.onGround = true;
    this.aglFt = 0;
    this.vsFpm = 0;
    this.gQueue = [...opts.gSeries];
    this.pendingTouchdown = { value: opts.touchdownFpm, afterSamples: opts.staleSamples ?? 0 };
    return this;
  }

  /** The next sample gets this G (e.g. a mid-air spike). */
  spikeG(g: number): this {
    this.gQueue = [g];
    return this;
  }

  /** Changes SIMULATION RATE; emits a zero-time sample showing the new rate. */
  setSimRate(rate: number): this {
    this.simRate = rate;
    this.emit();
    return this;
  }

  /** Paused for `wallSec`: paused samples at 1 Hz, nothing moves; ends with an unpaused re-send. */
  pause(wallSec: number): this {
    this.paused = true;
    this.emit(); // the Pause event re-send
    for (let i = 0; i < wallSec; i++) this.advance(1000, 0, 0);
    this.paused = false;
    this.emit(); // the unpause re-send
    return this;
  }

  /** Teleports `nm` along the current heading without time passing (slew), then emits a sample. */
  jump(nm: number): this {
    this.move(nm);
    this.emit();
    return this;
  }

  /** The weather of the samples from the next one on (partial: the rest stays). */
  weather(w: Partial<Weather>): this {
    this.weatherNow = { ...this.weatherNow, ...w };
    return this;
  }

  heading(deg: number): this {
    this.headingDeg = ((deg % 360) + 360) % 360;
    return this;
  }

  build(): TelemetrySample[] {
    return this.samples.map((s) => ({ ...s }));
  }

  private segment(sec: number, hz: number, gsTo: number, vsFpm: number): this {
    const dtSimSec = this.simRate / hz;
    const n = Math.max(1, Math.round(sec / dtSimSec));
    const gsFrom = this.gsKt;
    for (let i = 1; i <= n; i++) {
      const gs = gsFrom + ((gsTo - gsFrom) * i) / n;
      this.advance(1000 / hz, dtSimSec, gs, vsFpm);
    }
    return this;
  }

  /** Moves the state forward by one sample interval and emits a sample. */
  private advance(dtWallMs: number, dtSimSec: number, gsKt: number, vsFpm = 0): void {
    this.wallMs += dtWallMs;
    if (dtSimSec > 0) {
      this.simZuluMs += dtSimSec * 1000;
      this.gsKt = gsKt;
      this.vsFpm = this.onGround ? 0 : vsFpm;
      this.move((gsKt * dtSimSec) / 3600);
      if (!this.onGround) this.aglFt = Math.max(0, this.aglFt + (vsFpm * dtSimSec) / 60);
      this.fuelKg -= (this.onGround ? FUEL_KG_PER_SIM_SEC_GROUND : FUEL_KG_PER_SIM_SEC_AIR) * dtSimSec;
    }
    this.emit();
  }

  private move(nm: number): void {
    const h = (this.headingDeg * Math.PI) / 180;
    this.latDeg += (nm * Math.cos(h)) / NM_PER_DEG_LAT;
    this.lonDeg += (nm * Math.sin(h)) / (NM_PER_DEG_LAT * Math.cos((this.latDeg * Math.PI) / 180));
  }

  private emit(): void {
    if (this.onGround && this.pendingTouchdown) {
      if (this.pendingTouchdown.afterSamples <= 0) {
        this.touchdownFpm = this.pendingTouchdown.value;
        this.pendingTouchdown = null;
      } else {
        this.pendingTouchdown.afterSamples--;
      }
    }
    const g = this.gQueue.length > 0 ? (this.gQueue.shift() ?? 1) : 1;
    this.samples.push({
      receivedAtMs: Math.round(this.wallMs),
      latDeg: round(this.latDeg, 6),
      lonDeg: round(this.lonDeg, 6),
      altMslFt: round(this.elevationFt + this.aglFt, 1),
      altAglFt: round(this.aglFt, 1),
      headingTrueDeg: round(this.headingDeg, 1),
      groundSpeedKt: round(this.gsKt, 2),
      verticalSpeedFpm: round(this.vsFpm, 1),
      gForce: round(g, 2),
      onGround: this.onGround,
      touchdownNormalVelocityFpm: round(this.touchdownFpm, 1),
      simRate: this.simRate,
      fuelTotalKg: round(this.fuelKg, 2),
      windSpeedKt: this.weatherNow.windKt,
      visibilityM: this.weatherNow.visibilityM,
      precip: this.weatherNow.precip,
      simZuluMs: Math.round(this.simZuluMs),
      ...(this.engineType !== undefined ? { engineType: this.engineType } : {}),
      title: 'Synthetic Trainer',
      liveryName: 'Synthetic',
      atcModel: 'SYN',
      paused: this.paused,
      pauseEx1Flags: this.paused ? 4 : 0,
    });
  }
}
