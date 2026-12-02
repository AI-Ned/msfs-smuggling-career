/**
 * Scripted operations (M3 task 2b; deep dive §3 "Special missions"): the
 * mission template runner's state on the active run, the step checklist the
 * banner, Mission Details and the EFB show, the template call and the
 * debrief block. The template definitions live in @smuggler/content
 * (missionTemplates.ts); the runner in @smuggler/engine (run/template.ts).
 * Distances nm, heights ft AGL, durations sim seconds.
 */
import type { BoardAirport } from './board.js';
import type { LatLon } from './geo.js';

/** How a template call is answered: `info` (OK) or a choice (`acceptDecline`). */
export type TemplateCallMode = 'info' | 'acceptDecline';

/**
 * Why an operation failed:
 * - `leftHoldArea`: left a `hold` whose template says leaving fails it;
 * - `callDeclined`: declined an accept/decline call;
 * - `notTracked`: the saved runner state was unreadable (the job is kept);
 * - `stepsMissing`: stopped at the destination before every step was done.
 */
export const TEMPLATE_FAIL_REASONS = ['leftHoldArea', 'callDeclined', 'notTracked', 'stepsMissing'] as const;
export type TemplateFailReason = (typeof TEMPLATE_FAIL_REASONS)[number];

/** A resolved place: an airport (its code) or a named position (code null). */
export interface TemplatePoint {
  code: string | null;
  name: string;
  latDeg: number;
  lonDeg: number;
}

/** One step of a running template, its parameters resolved (airports.db) and its progress. */
export type TemplateStepState =
  | { kind: 'depart' }
  | { kind: 'overfly'; point: TemplatePoint; radiusNm: number; minAglFt: number | null; maxAglFt: number | null }
  | {
      kind: 'hold';
      point: TemplatePoint;
      radiusNm: number;
      holdSec: number;
      onLeave: 'reset' | 'fail';
      /** Sim seconds held so far (inside the area, airborne). */
      heldSec: number;
      /** The previous counted sample (inside, airborne); null when continuity broke. */
      lastAtMs: number | null;
    }
  | {
      kind: 'call';
      lineKey: string;
      mode: TemplateCallMode;
      /** `idle` until the step is reached, then `ringing`, then `answered`. */
      call: 'idle' | 'ringing' | 'answered';
      /** The rendered line (set when it rang); null when none could be rendered. */
      line: string | null;
    }
  | { kind: 'reveal'; destination: BoardAirport }
  | { kind: 'land' };

export type TemplateStepKind = TemplateStepState['kind'];

/** The template runner on the active run (ActiveRun.template). */
export interface TemplateRunState {
  templateId: string;
  /** The operation's name (the logbook logs the run under it). */
  name: string;
  steps: TemplateStepState[];
  /** The current step; every step before it is done. */
  index: number;
  /** Set when the operation failed; it then pays nothing. */
  failed: TemplateFailReason | null;
  /** The reveal: where the aircraft was (the route point for the grades), when, and the destination it replaced; null before. */
  reveal: { pivot: LatLon; atMs: number; fromDestination: BoardAirport } | null;
}

export type TemplateStepStatus = 'done' | 'current' | 'pending' | 'failed';

/** One checklist line. */
export interface TemplateStepView {
  kind: TemplateStepKind;
  status: TemplateStepStatus;
  /**
   * The step's place: the origin (depart), the point (overfly, hold), the
   * current destination (land), the new destination once revealed; null for
   * a call and for a reveal not yet done (the destination is a secret until
   * then), and for an overfly or hold after a reveal not done yet (secret
   * until the reveal; the land step keeps the cover destination meanwhile).
   */
  place: string | null;
  radiusNm: number | null;
  minAglFt: number | null;
  maxAglFt: number | null;
  holdSec: number | null;
  /** Live, current overfly or hold only: distance to the point; null otherwise or when unknown. */
  distanceNm: number | null;
  /** Live, current hold only: sim seconds held; null otherwise. */
  heldSec: number | null;
  /**
   * Overfly and hold only: the point (the centre of `radiusNm`), for the maps
   * (M8 EFB moving map; optional within EFB protocol v3). Absent on every
   * other step, and on an overfly or hold that comes after a reveal not done
   * yet (what lies past a reveal stays secret until then: no point, and
   * `place` null).
   */
  point?: LatLon;
}

/** The step checklist (the banner; Mission Details and the EFB without the live fields). */
export interface TemplateChecklistView {
  templateId: string;
  name: string;
  failed: TemplateFailReason | null;
  steps: TemplateStepView[];
}

/** A template call as the pager shows it (DivertCallView's sibling; IncomingCallView). */
export interface TemplateCallView {
  source: 'template';
  offerId: string;
  status: 'ringing' | 'answered';
  mode: TemplateCallMode;
  /** The operation's name. */
  operation: string;
  line: string | null;
}

/** The debrief's operation block. */
export interface DebriefTemplate {
  templateId: string;
  name: string;
  /** True: every step done, paid as usual. False: failed, no payout and no XP. */
  completed: boolean;
  failReason: TemplateFailReason | null;
  stepsDone: number;
  stepsTotal: number;
}
