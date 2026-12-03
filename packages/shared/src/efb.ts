/**
 * Wire contract between the desktop app (server) and the MSFS 2024 EFB tablet
 * app (client), over a localhost WebSocket with an HTTP polling fallback
 * (BUILD_PLAN §1 "EFB tile", §3, M0).
 *
 * The channel is read-only from the EFB: the server pushes `hello`, `simStatus`,
 * `position` and `mission`; the only thing the EFB may send is an optional `ping`.
 * Every message carries `protocol`; decoders reject any other version, so a
 * stale EFB package and a newer desktop app fail loudly instead of
 * misreading each other.
 *
 * This module is plain TypeScript with no DOM or Node imports, so both the
 * Electron main process and the EFB bundle can use it.
 *
 * v2 (M2 Mission Details, approved 2026-12-01): adds the `mission` message and
 * `EfbSnapshot.mission` (the active job's details, or null without one).
 *
 * v3 (M3 mission modifiers): five new Mission Details requirement kinds
 * (`modifier`, `altitudeCeiling`, `roughShare`, `night`, `propsOnly`). A v2
 * decoder rejects unknown requirement kinds, so a v2 EFB would fail on any job
 * with a modifier; the bump makes the mismatch explicit for every message.
 *
 * Still v3 (M3 task 1b): `EfbMissionDetails.modifierStatus`, the active run's
 * modifier live status, is OPTIONAL. That keeps it additive: this decoder
 * accepts it absent (a desktop that doesn't send it) and validates it when
 * present, and a decoder written before it builds the mission from the fields
 * it knows and ignores the extra key. No bump needed.
 *
 * Still v3 (M3 task 2a, divert calls): `MissionDetails.divert` (the original
 * destination and the diverted cash after the player accepts a divert call)
 * is OPTIONAL in the same way: validated when present, absent otherwise, and
 * ignored by a decoder written before it. When a divert is accepted the
 * desktop pushes a new `mission` whose destination and distance are already
 * the new ones, so an older EFB still shows the right destination. The
 * INCOMING CALL itself is not sent to the EFB (the channel stays read-only
 * from the tablet; answering is a desktop action), so no new message type.
 *
 * Still v3 (M3 task 2b, scripted operations): `MissionDetails.template` (the
 * operation's name and step list with each step's status) is OPTIONAL in the
 * same way: validated when present (known step kinds and statuses), absent
 * otherwise, ignored by an older decoder. A reveal pushes a new `mission`
 * with the new destination, so an older EFB still shows where to land.
 *
 * Still v3 (M3 tasks 3a/3b, Pickup Runs and runway lighting):
 * `MissionDetails.destinationLighting` and `MissionDetails.pickup` are
 * OPTIONAL in the same way: validated when present (known lighting and load
 * status values), absent otherwise, ignored by an older decoder.
 *
 * Still v3 (M3 task 4a, career mode): `MissionDetails.mode` (the run's mode
 * at accept, for the mode chip and the crash-rule text) is OPTIONAL in the
 * same way: validated when present (a known mode), absent otherwise (reads as
 * Normal), ignored by an older decoder.
 *
 * Still v3 (M3 task 4b, watched jobs): `MissionDetails.radar` (the ring of a
 * watched job accepted in Challenging) is OPTIONAL in the same way: validated
 * when present (strings, a finite centre and radius, a known ring type),
 * absent otherwise (not watched), ignored by an older decoder.
 *
 * Still v3 (M3 task 4c, radar heat): `EfbMissionDetails.radarStatus` (the
 * banner's heat pill) is OPTIONAL in the same way as `modifierStatus`:
 * absent, null, or validated (a known status, a site code, finite numbers).
 *
 * Still v3 (M3 task 4d, heat call): `MissionDetails.heatCall` (the destination
 * under the ring before the player took the heat call) is OPTIONAL in the same
 * way as `divert`: validated when present, absent otherwise, ignored by an
 * older decoder. Accepting it pushes a new `mission` whose destination is
 * already the alternate field, so an older EFB still shows where to land. The
 * call itself stays a desktop action (no new message type).
 *
 * Still v3 (M8 EFB cards: career, route status, live performance, moving map).
 * Every addition is OPTIONAL, so older desktop/EFB pairs keep working:
 * - `EfbPosition` gains `aglFt`, `vsFpm`, `gForce`, `fuelKg` and `onGround`
 *   (the live performance card). Absent → absent; present → a finite number
 *   (a boolean for onGround) or null. An older decoder builds the position
 *   from the fields it knows and drops these.
 * - `EfbMissionDetails.route` (the job's airport coordinates and the run's
 *   step, for the route status card and the map) is optional in the same way
 *   as `radar`: absent → absent, otherwise every field is checked. An older
 *   decoder ignores it.
 * - A new `career` message (and an optional `EfbSnapshot.career`) carries the
 *   career card: callsign, level, title, cash, crash debt, loan and XP. The
 *   desktop sends it only once a career exists, and then on change. An
 *   older EFB's decoder rejects the unknown message type: it records the
 *   error in its diagnostics (`lastError`, never shown as a failure) and
 *   keeps every other message, so it runs as before. An older snapshot
 *   decoder ignores the extra `career` key. A newer EFB against an older
 *   desktop simply never gets a career, route or performance data and shows
 *   those cards as not available.
 *
 * Still v3 (M3 item 3c, terrain): `MissionDetails.terrain` (the highest
 * terrain along the route and its HIGH TERRAIN / OVER CEILING flags) is
 * OPTIONAL in the same way: validated when present, absent otherwise,
 * ignored by an older decoder.
 *
 * Still v3 (M8 EFB cards: the cargo card). Additive in the same way as the
 * career card:
 * - A new `cargo` message (and an optional `EfbSnapshot.cargo`) carries the
 *   cargo card: the current aircraft's hold, the stash at the current field
 *   and the active trade run's buyer and expected sale. The desktop sends it
 *   only once there is cargo to show, then on change (null once there is
 *   none). An older EFB records the unknown message type in `lastError` and
 *   carries on; an older snapshot decoder ignores the extra key.
 * - `EfbHello.features` (optional) lists the optional cards this desktop
 *   app sends (`career`, `cargo`), so the tablet can tell "nothing to show"
 *   from "this desktop app is too old to send it". Absent from an older
 *   desktop (read as none); unknown names are dropped, so a newer desktop
 *   can add more. An older decoder ignores the key.
 *
 * Still v3 (M8 item 1, the map's overfly and hold points):
 * `TemplateStepView.point` (an overfly or hold step's centre) is OPTIONAL:
 * absent → absent (an older desktop, other step kinds, or a step still
 * behind a pending reveal, whose `place` is null too), otherwise a valid
 * latitude/longitude. An older decoder builds the step from the fields it
 * knows and drops it.
 *
 * Still v3 (off-field drops, user-approved 2026-12-02): an off-field job
 * travels in the OPTIONAL `EfbMissionDetails.offFieldDrop` block (its ring,
 * its XP bonus and the live status), never as enum values an older EFB
 * would reject. The desktop leaves the job's `modifier` and `offFieldDrop`
 * requirement lines and its `modifierStatus` out of the EFB copy (the
 * `arrival` line still carries the ring's radius), so an older decoder
 * accepts the mission and ignores the block; a newer EFB rebuilds the lines
 * from it (efbMissionRequirements, efbMissionModifierStatus).
 *
 * The decoder is also tolerant of enum additions from here on: a
 * requirement line of an unknown kind, a `modifier` line or a live modifier
 * status naming an unknown modifier (or fail reason or status) is dropped,
 * and the message still decodes; the dropped parts come back in
 * `DecodeResult.warnings` (the EFB link records them in `lastError`).
 *
 * Still v3 (deep dive §13 map modes, user-approved 2026-12-02): the player's
 * EFB map mode (desktop Settings → MSFS: `simTerrain`, `plain` or `off`)
 * travels in a new `mapMode` message, sent right after `hello` and on every
 * change, and in an optional `EfbSnapshot.mapMode`. `hello.features` lists
 * `mapMode`. Additive like the cards: an older EFB records the unknown
 * message type in `lastError` and carries on; an older snapshot decoder
 * ignores the key; a newer EFB against an older desktop uses the spec's
 * default (`simTerrain`).
 */
import { AIRCRAFT_PARTS, type AircraftClassNumber, type AircraftPart } from './aircraft.js';
import { RADAR_RING_TYPES, RUNWAY_LIGHTINGS, type JobRadar, type RunwayLighting } from './board.js';
import { CAREER_MODES, type CareerMode } from './career.js';
import type { RunwayFlag } from './cargo.js';
import type { LatLon } from './geo.js';
import type { MissionAircraft, MissionDetails, MissionDivert, MissionHeatCall, MissionPickup, MissionRequirement, MissionTemplateSteps } from './mission.js';
import { PICKUP_STATUSES, type PickupStatus, type RunStatus } from './run.js';
import { RADAR_LIVE_STATUSES, type RadarStatusView } from './radar.js';
import type { TemplateStepKind, TemplateStepStatus, TemplateStepView } from './template.js';
import { TERRAIN_SOURCES, type MissionTerrain } from './terrain.js';
import { isModifierId, MODIFIER_FAIL_REASONS, type ModifierFailReason, type ModifierLiveStatus, type ModifierStatusView } from './modifiers.js';

/** Wire protocol version. Bump it on any incompatible message change. */
export const EFB_PROTOCOL_VERSION = 3;

/** Default port of the desktop app's EFB server (loopback only). */
export const EFB_DEFAULT_PORT = 47652;

/** Environment variable that overrides the port on the desktop side. */
export const EFB_PORT_ENV = 'SMUGGLER_EFB_PORT';

/** Path of the WebSocket endpoint. */
export const EFB_WS_PATH = '/efb/v1/ws';

/** Path of the HTTP polling fallback (GET returns an `EfbSnapshot`). */
export const EFB_STATE_PATH = '/efb/v1/state';

/** Loopback host the server binds to and the EFB connects to. */
export const EFB_HOST = '127.0.0.1';

/** Minimum gap between position pushes: at most 2 Hz (M0 task brief). */
export const EFB_POSITION_MIN_INTERVAL_MS = 500;

/** Sim connection state as the EFB sees it (a subset of SimStatus). */
export type EfbSimState = 'disconnected' | 'connecting' | 'connected';

export interface EfbHello {
  type: 'hello';
  protocol: typeof EFB_PROTOCOL_VERSION;
  /** Desktop app version (package.json). */
  appVersion: string;
  /** The optional cards this desktop app sends (M8; optional within v3, see the header). Absent: none. */
  features?: EfbFeature[];
}

/** Optional cards (and the map mode, §13) a desktop app can advertise in `hello` (M8). */
export const EFB_FEATURES = ['career', 'cargo', 'mapMode'] as const;
export type EfbFeature = (typeof EFB_FEATURES)[number];

/**
 * The EFB moving map's background (deep dive §13 [C]): the sim's own terrain
 * map (the default), a plain dark coastline map (also the fallback when the
 * sim map fails), or no map at all.
 */
export const EFB_MAP_MODES = ['simTerrain', 'plain', 'off'] as const;
export type EfbMapMode = (typeof EFB_MAP_MODES)[number];

export function isEfbMapMode(v: unknown): v is EfbMapMode {
  return typeof v === 'string' && (EFB_MAP_MODES as readonly string[]).includes(v);
}

export interface EfbSimStatus {
  type: 'simStatus';
  protocol: typeof EFB_PROTOCOL_VERSION;
  state: EfbSimState;
  /** True in a flight, false in menus, null if not reported yet. */
  inFlight: boolean | null;
  /** Application name the sim reported (null unless connected). */
  simName: string | null;
}

export interface EfbPosition {
  type: 'position';
  protocol: typeof EFB_PROTOCOL_VERSION;
  latDeg: number;
  lonDeg: number;
  /** True heading, [0, 360). Null if the sim did not deliver it. */
  headingTrueDeg: number | null;
  /** Altitude MSL. */
  altFt: number | null;
  /** Ground speed. */
  gsKt: number | null;
  /** Sim UTC as ms since Unix epoch, null if not delivered. */
  simTime: number | null;
  // Optional live performance fields (M8 EFB cards; additive within v3, see the header).
  /** Height above ground. */
  aglFt?: number | null;
  /** Vertical speed, positive = climbing. */
  vsFpm?: number | null;
  /** G force. */
  gForce?: number | null;
  /** Total fuel on board. */
  fuelKg?: number | null;
  /** On the ground. */
  onGround?: boolean | null;
}

/**
 * The active job's geometry and run step for the route status card and the
 * moving map (M8; optional within v3). Coordinates are the airports' (the
 * same points the engine measures arrival against).
 */
export interface EfbRoute {
  origin: LatLon;
  /** The current destination (already the new one after a divert or a reveal). */
  destination: LatLon;
  /** A Pickup Run's pickup; null on every other job. */
  pickup: LatLon | null;
  /** The run's step: `accepted` on the ground (before takeoff, or after a stop), `airborne`, `landed` (rolling out). */
  status: RunStatus;
  /** The run has taken off at least once (a later stop on the ground is a fuel stop or the pickup). */
  departed: boolean;
}

/** The career card (M8; the `career` message, optional within v3). Money whole USD. */
export interface EfbCareerCard {
  callsign: string;
  level: number;
  /** The level's title. */
  title: string;
  cashUsd: number;
  /** Crash debt still owed. */
  crashDebtUsd: number;
  /** Still owed on the open loan; 0 without one. */
  loanUsd: number;
  totalXp: number;
  /** XP earned since reaching `level`. */
  xpIntoLevel: number;
  /** XP needed for the next level; null at the max level. */
  xpToNext: number | null;
}

/** The career card: sent once a career exists, then on change (null: no career). */
export interface EfbCareer {
  type: 'career';
  protocol: typeof EFB_PROTOCOL_VERSION;
  career: EfbCareerCard | null;
}

/**
 * The active job's details as the tablet shows them (the same object the
 * desktop shows), plus the modifier's live status (optional; see the v3 note).
 */
/** Mission Details plus the live banner states the EFB shows (each optional within v3). */
export type EfbMissionDetails = MissionDetails & {
  modifierStatus?: ModifierStatusView | null;
  radarStatus?: RadarStatusView | null;
  /** The job's coordinates and the run's step (M8 EFB cards and map). */
  route?: EfbRoute;
  /** An off-field drop (2026-12-02; see the v3 note): its rule lines and live status travel here, not in `requirements`. */
  offFieldDrop?: EfbOffFieldDrop;
};

/** An off-field drop on the tablet: the ring around the destination, the XP bonus and the live status. */
export interface EfbOffFieldDrop {
  radiusNm: number;
  /** The modifier's XP bonus (a fraction of base XP, 0.3 = +30%). */
  xpBonus: number;
  /** The live status (the banner's chip); absent before there is one. */
  status?: ModifierStatusView;
}

/**
 * The mission's requirement lines as the desktop shows them: the wire's
 * lines plus an off-field drop's two (the modifier and its rule), rebuilt
 * from `offFieldDrop` at the end, where Mission Details puts modifier lines.
 */
export function efbMissionRequirements(m: EfbMissionDetails): MissionRequirement[] {
  const d = m.offFieldDrop;
  if (!d) return m.requirements;
  return [
    ...m.requirements,
    { kind: 'modifier', modifierId: 'offField', xpBonus: d.xpBonus, allOrNothing: false },
    { kind: 'offFieldDrop', radiusNm: d.radiusNm },
  ];
}

/** The live modifier status: the wire's, else an off-field drop's (null: none). */
export function efbMissionModifierStatus(m: EfbMissionDetails): ModifierStatusView | null {
  return m.modifierStatus ?? m.offFieldDrop?.status ?? null;
}

/** An off-field drop's ring, nm: the block's, else an `offFieldDrop` line's; null on any other job. */
export function efbDropZoneNm(m: EfbMissionDetails): number | null {
  if (m.offFieldDrop) return m.offFieldDrop.radiusNm;
  for (const r of m.requirements) if (r.kind === 'offFieldDrop') return r.radiusNm;
  return null;
}

/** The active job's details: pushed on accept, on change, and as null when the run ends. */
export interface EfbMission {
  type: 'mission';
  protocol: typeof EFB_PROTOCOL_VERSION;
  mission: EfbMissionDetails | null;
}

/**
 * One good in the cargo card (M8): units, weight and what the units cost you
 * (cost basis, whole USD for all the units). The tablet names the good from
 * packages/content by its id.
 */
export interface EfbCargoLine {
  commodityId: string;
  units: number;
  kg: number;
  costUsd: number;
}

/** The current aircraft's hold: its goods against the hold's capacity. */
export interface EfbCargoHold {
  /** The aircraft's catalogue name. */
  name: string;
  capacityKg: number;
  loadKg: number;
  lines: EfbCargoLine[];
}

/** The stash at the current field. */
export interface EfbCargoStash {
  code: string;
  name: string;
  lines: EfbCargoLine[];
}

/** What the trade run's buyer takes at today's prices (the desktop's dispatch-list numbers). */
export interface EfbTradeSale {
  revenueUsd: number;
  /** What the goods it takes cost you. */
  costUsd: number;
  profitUsd: number;
  /** The buyer leaves some goods in the hold. */
  partial: boolean;
}

/** The active trade run (fly it yourself): the buyer, the expected sale and the runway flags there. */
export interface EfbTradeRun {
  buyer: { code: string; name: string };
  /** Null when the buyer trades none of the goods today (nothing would be sold; they stay aboard). */
  sale: EfbTradeSale | null;
  /** SHORT / STRIP UNVERIFIED / UNPAVED at the buyer, for this aircraft. */
  flags: RunwayFlag[];
  /** A hot market today; null when hot markets aren't visible at your level. */
  hot: boolean | null;
}

/**
 * The cargo card (M8; the `cargo` message, optional within v3). Only the
 * current aircraft's hold and the stash at the current field: never another
 * aircraft's hold or another field's stash. Money whole USD, weights kg.
 */
export interface EfbCargoCard {
  /** The current aircraft's hold; null when no owned aircraft is current (a rental, or none parked here). */
  hold: EfbCargoHold | null;
  /** The stash at the current field; null when it is empty. */
  stash: EfbCargoStash | null;
  /** The active trade run; null without one. */
  trade: EfbTradeRun | null;
}

/** The cargo card: sent once there is cargo to show, then on change (null: nothing to show). */
export interface EfbCargo {
  type: 'cargo';
  protocol: typeof EFB_PROTOCOL_VERSION;
  cargo: EfbCargoCard | null;
}

/**
 * The player's EFB map mode (§13; optional within v3): sent after `hello`, then on change. The desktop always
 * sends `mapMode`; it is absent only after decoding a mode this tablet doesn't know (a newer desktop; the decoder
 * drops it with a warning), and then the tablet uses its default.
 */
export interface EfbMapModeMessage {
  type: 'mapMode';
  protocol: typeof EFB_PROTOCOL_VERSION;
  mapMode?: EfbMapMode;
}

/** Server → EFB messages. */
export type EfbServerMessage = EfbHello | EfbSimStatus | EfbPosition | EfbMission | EfbCareer | EfbCargo | EfbMapModeMessage;

/** EFB → server: optional keep-alive. The server ignores its content. */
export interface EfbPing {
  type: 'ping';
  protocol: typeof EFB_PROTOCOL_VERSION;
}

export type EfbClientMessage = EfbPing;

/** Body of `GET /efb/v1/state`: the latest state the WebSocket would have pushed. */
export interface EfbSnapshot {
  type: 'snapshot';
  protocol: typeof EFB_PROTOCOL_VERSION;
  appVersion: string;
  simStatus: EfbSimStatus;
  /** Latest position, or null when the sim is not connected or has sent none. */
  position: EfbPosition | null;
  /** The active job's details, or null without an active job. */
  mission: EfbMissionDetails | null;
  /** The career card (M8; optional within v3): absent from an older desktop, null without a career. */
  career?: EfbCareerCard | null;
  /** The cargo card (M8; optional within v3): absent from an older desktop, null with nothing to show. */
  cargo?: EfbCargoCard | null;
  /** The map mode (§13; optional within v3): absent from an older desktop. */
  mapMode?: EfbMapMode;
}

/** `warnings`: parts the decoder dropped (unknown enum values) while still accepting the message; absent when none. */
export type DecodeResult<T> = { ok: true; value: T; warnings?: string[] } | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Validation helpers (no dependencies: the EFB bundle runs in Coherent GT and must stay
// small and plain).

type Obj = Record<string, unknown>;

class DecodeError extends Error {}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fail(message: string): never {
  throw new DecodeError(message);
}

/** What the current decode dropped (reset by `run`; the decoders are synchronous, so one collector is enough). */
let decodeWarnings: string[] = [];

function warn(message: string): void {
  decodeWarnings.push(message);
}

function finiteNumber(o: Obj, key: string): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${key}: expected a finite number`);
  return v;
}

function nullableNumber(o: Obj, key: string): number | null {
  if (!(key in o)) fail(`${key}: missing`);
  return o[key] === null ? null : finiteNumber(o, key);
}

function str(o: Obj, key: string): string {
  const v = o[key];
  if (typeof v !== 'string') fail(`${key}: expected a string`);
  return v;
}

function nullableStr(o: Obj, key: string): string | null {
  if (!(key in o)) fail(`${key}: missing`);
  return o[key] === null ? null : str(o, key);
}

function bool(o: Obj, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') fail(`${key}: expected a boolean`);
  return v;
}

function obj(o: Obj, key: string): Obj {
  const v = o[key];
  if (!isObj(v)) fail(`${key}: expected an object`);
  return v;
}

function nullableBool(o: Obj, key: string): boolean | null {
  if (!(key in o)) fail(`${key}: missing`);
  const v = o[key];
  if (v !== null && typeof v !== 'boolean') fail(`${key}: expected a boolean or null`);
  return v;
}

/** Checks the envelope: an object with the supported protocol and a string type. */
function envelope(v: unknown): Obj & { type: string } {
  if (!isObj(v)) fail('message: expected an object');
  if (!('protocol' in v)) fail('protocol: missing');
  if (v['protocol'] !== EFB_PROTOCOL_VERSION) {
    fail(`protocol: unsupported version ${JSON.stringify(v['protocol'])} (expected ${EFB_PROTOCOL_VERSION})`);
  }
  if (typeof v['type'] !== 'string') fail('type: expected a string');
  return v as Obj & { type: string };
}

function hello(o: Obj): EfbHello {
  return { type: 'hello', protocol: EFB_PROTOCOL_VERSION, appVersion: str(o, 'appVersion'), ...helloFeatures(o) };
}

/** The optional feature list (M8): absent → absent; otherwise an array of strings, unknown names dropped. */
function helloFeatures(o: Obj): { features?: EfbFeature[] } {
  if (!('features' in o) || o['features'] === undefined) return {};
  const v = o['features'];
  if (!Array.isArray(v)) fail('features: expected an array');
  const out: EfbFeature[] = [];
  for (const f of v) {
    if (typeof f !== 'string') fail('features: expected strings');
    const known = EFB_FEATURES.find((x) => x === f);
    if (known !== undefined && !out.includes(known)) out.push(known);
  }
  return { features: out };
}

function simStatus(o: Obj): EfbSimStatus {
  const state = str(o, 'state');
  if (state !== 'disconnected' && state !== 'connecting' && state !== 'connected') {
    fail(`state: unknown value ${JSON.stringify(state)}`);
  }
  return {
    type: 'simStatus',
    protocol: EFB_PROTOCOL_VERSION,
    state,
    inFlight: nullableBool(o, 'inFlight'),
    simName: nullableStr(o, 'simName'),
  };
}

function position(o: Obj): EfbPosition {
  const latDeg = finiteNumber(o, 'latDeg');
  const lonDeg = finiteNumber(o, 'lonDeg');
  if (latDeg < -90 || latDeg > 90) fail('latDeg: out of range');
  if (lonDeg < -180 || lonDeg > 180) fail('lonDeg: out of range');
  return {
    type: 'position',
    protocol: EFB_PROTOCOL_VERSION,
    latDeg,
    lonDeg,
    headingTrueDeg: nullableNumber(o, 'headingTrueDeg'),
    altFt: nullableNumber(o, 'altFt'),
    gsKt: nullableNumber(o, 'gsKt'),
    simTime: nullableNumber(o, 'simTime'),
    ...optionalNullableNumber(o, 'aglFt'),
    ...optionalNullableNumber(o, 'vsFpm'),
    ...optionalNullableNumber(o, 'gForce'),
    ...optionalNullableNumber(o, 'fuelKg'),
    ...optionalNullableBool(o, 'onGround'),
  };
}

function airport(o: Obj, key: string): { code: string; name: string } {
  const a = obj(o, key);
  return { code: str(a, 'code'), name: str(a, 'name') };
}

function aircraftClass(o: Obj, key: string): AircraftClassNumber {
  const v = finiteNumber(o, key);
  if (v !== 1 && v !== 2 && v !== 3 && v !== 4 && v !== 5 && v !== 6) fail(`${key}: unknown aircraft class ${v}`);
  return v;
}

function part(o: Obj, key: string): AircraftPart {
  const v = str(o, key);
  const found = AIRCRAFT_PARTS.find((p) => p === v);
  if (found === undefined) fail(`${key}: unknown aircraft part ${JSON.stringify(v)}`);
  return found;
}


const LIVE_STATUSES: readonly ModifierLiveStatus[] = ['onTrack', 'atRisk', 'failed'];

/**
 * A live modifier status. Its numbers must be well-formed (else the message
 * fails); an unknown modifier, status or fail reason (a newer desktop) drops
 * it with a warning (null).
 */
function modifierStatusView(s: Obj, key: string): ModifierStatusView | null {
  const id = str(s, 'modifierId');
  const status = str(s, 'status');
  const reason = nullableStr(s, 'reason');
  const numbers = {
    roughShare: nullableNumber(s, 'roughShare'),
    roughShareTarget: nullableNumber(s, 'roughShareTarget'),
    ceilingFtAgl: nullableNumber(s, 'ceilingFtAgl'),
    aboveSec: nullableNumber(s, 'aboveSec'),
    graceSec: nullableNumber(s, 'graceSec'),
  };
  const found = LIVE_STATUSES.find((x) => x === status);
  if (!isModifierId(id) || found === undefined || (reason !== null && !(MODIFIER_FAIL_REASONS as readonly string[]).includes(reason))) {
    warn(`${key}: dropped (unknown modifier ${JSON.stringify(id)}, status ${JSON.stringify(status)} or reason ${JSON.stringify(reason)})`);
    return null;
  }
  return { modifierId: id, status: found, reason: reason as ModifierFailReason | null, ...numbers };
}

/** The optional live modifier status: absent → absent; null → null; otherwise checked (modifierStatusView; dropped → absent). */
function modifierStatus(o: Obj): { modifierStatus?: ModifierStatusView | null } {
  if (!('modifierStatus' in o) || o['modifierStatus'] === undefined) return {};
  if (o['modifierStatus'] === null) return { modifierStatus: null };
  const view = modifierStatusView(obj(o, 'modifierStatus'), 'modifierStatus');
  return view ? { modifierStatus: view } : {};
}

/** The optional off-field drop block (2026-12-02): absent → absent; otherwise checked (an unknown status inside is dropped). */
function missionOffFieldDrop(o: Obj): { offFieldDrop?: EfbOffFieldDrop } {
  if (!('offFieldDrop' in o) || o['offFieldDrop'] === undefined) return {};
  const d = obj(o, 'offFieldDrop');
  const status = d['status'] === undefined || d['status'] === null ? null : modifierStatusView(obj(d, 'status'), 'offFieldDrop.status');
  return { offFieldDrop: { radiusNm: finiteNumber(d, 'radiusNm'), xpBonus: finiteNumber(d, 'xpBonus'), ...(status ? { status } : {}) } };
}

/** The optional radar pill (M3 task 4c): absent → absent; null → null; otherwise every field is checked. */
function radarStatus(o: Obj): { radarStatus?: RadarStatusView | null } {
  if (!('radarStatus' in o) || o['radarStatus'] === undefined) return {};
  if (o['radarStatus'] === null) return { radarStatus: null };
  const s = obj(o, 'radarStatus');
  const status = str(s, 'status');
  const found = RADAR_LIVE_STATUSES.find((x) => x === status);
  if (found === undefined) fail(`radarStatus.status: unknown radar status ${JSON.stringify(status)}`);
  return { radarStatus: { status: found, siteCode: str(s, 'siteCode'), heat: finiteNumber(s, 'heat'), spottedMultiplier: finiteNumber(s, 'spottedMultiplier') } };
}

/** The optional divert block (M3): absent → absent; otherwise every field is checked. */
function missionDivert(o: Obj): { divert?: MissionDivert } {
  if (!('divert' in o) || o['divert'] === undefined) return {};
  const d = obj(o, 'divert');
  return {
    divert: {
      originalDestination: airport(d, 'originalDestination'),
      cashMultiplier: finiteNumber(d, 'cashMultiplier'),
      divertedPayoutUsd: finiteNumber(d, 'divertedPayoutUsd'),
    },
  };
}

/** The optional heat call block (M3 task 4d): absent → absent; otherwise every field is checked. */
function missionHeatCall(o: Obj): { heatCall?: MissionHeatCall } {
  if (!('heatCall' in o) || o['heatCall'] === undefined) return {};
  const h = obj(o, 'heatCall');
  return { heatCall: { originalDestination: airport(h, 'originalDestination') } };
}

function missionAircraft(o: Obj): MissionAircraft | null {
  if (!('aircraft' in o)) fail('aircraft: missing');
  if (o['aircraft'] === null) return null;
  const a = obj(o, 'aircraft');
  return {
    catalogId: str(a, 'catalogId'),
    name: str(a, 'name'),
    class: aircraftClass(a, 'class'),
    cargoKg: finiteNumber(a, 'cargoKg'),
    rangeNm: finiteNumber(a, 'rangeNm'),
    rented: bool(a, 'rented'),
  };
}

/** The optional `waived` flag of the class and cargo lines (the first flight): absent, or exactly true. */
function waivedFlag(o: Obj): { waived?: true } {
  if (!('waived' in o)) return {};
  if (o['waived'] !== true) fail('waived: expected true or absent');
  return { waived: true };
}

/** The optional `recommended` flag of the class line (M8 sandbox Fly Any Class): absent, or exactly true. */
function recommendedFlag(o: Obj): { recommended?: true } {
  if (!('recommended' in o)) return {};
  if (o['recommended'] !== true) fail('recommended: expected true or absent');
  return { recommended: true };
}

/** One requirement line; null (with a warning) for a kind or modifier this decoder doesn't know (a newer desktop). */
function requirement(v: unknown): MissionRequirement | null {
  if (!isObj(v)) fail('requirements: expected objects');
  const kind = str(v, 'kind');
  switch (kind) {
    case 'aircraftClass':
      return { kind, requiredClass: finiteNumber(v, 'requiredClass'), met: nullableBool(v, 'met'), ...waivedFlag(v), ...recommendedFlag(v) };
    case 'cargoCapacity':
      return { kind, cargoKg: finiteNumber(v, 'cargoKg'), capacityKg: nullableNumber(v, 'capacityKg'), met: nullableBool(v, 'met'), ...waivedFlag(v) };
    case 'range':
      return { kind, distanceNm: finiteNumber(v, 'distanceNm'), rangeNm: nullableNumber(v, 'rangeNm'), fuelStopNeeded: nullableBool(v, 'fuelStopNeeded') };
    case 'arrival':
      return { kind, radiusNm: finiteNumber(v, 'radiusNm'), stoppedBelowKt: finiteNumber(v, 'stoppedBelowKt') };
    case 'fuelStopsAllowed':
      return { kind };
    case 'crashRule':
      return { kind, penaltyRadiusNm: finiteNumber(v, 'penaltyRadiusNm') };
    case 'notAtOrigin':
      return { kind };
    case 'failureRisk':
      return { kind, worstPart: part(v, 'worstPart') };
    case 'tutorialCeiling':
      return { kind, maxAglFt: finiteNumber(v, 'maxAglFt') };
    case 'modifier': {
      const id = str(v, 'modifierId');
      const line = { xpBonus: finiteNumber(v, 'xpBonus'), allOrNothing: bool(v, 'allOrNothing') };
      if (!isModifierId(id)) {
        warn(`requirements: dropped a modifier line (unknown modifier ${JSON.stringify(id)})`);
        return null;
      }
      return { kind, modifierId: id, ...line };
    }
    case 'altitudeCeiling':
      return { kind, maxAglFt: finiteNumber(v, 'maxAglFt'), graceSec: finiteNumber(v, 'graceSec') };
    case 'roughShare':
      return {
        kind,
        minShare: finiteNumber(v, 'minShare'),
        windKtAtLeast: finiteNumber(v, 'windKtAtLeast'),
        visibilityBelowM: finiteNumber(v, 'visibilityBelowM'),
      };
    case 'night':
      return { kind };
    case 'propsOnly':
      return { kind };
    case 'offFieldDrop':
      return { kind, radiusNm: finiteNumber(v, 'radiusNm') };
    default:
      warn(`requirements: dropped a line of unknown kind ${JSON.stringify(kind)}`);
      return null;
  }
}

const STEP_KINDS: readonly TemplateStepKind[] = ['depart', 'overfly', 'hold', 'call', 'reveal', 'land'];
const STEP_STATUSES: readonly TemplateStepStatus[] = ['done', 'current', 'pending', 'failed'];

function templateStep(v: unknown): TemplateStepView {
  if (!isObj(v)) fail('template.steps: expected objects');
  const kind = str(v, 'kind');
  const k = STEP_KINDS.find((x) => x === kind);
  if (k === undefined) fail(`kind: unknown step kind ${JSON.stringify(kind)}`);
  const status = str(v, 'status');
  const st = STEP_STATUSES.find((x) => x === status);
  if (st === undefined) fail(`status: unknown step status ${JSON.stringify(status)}`);
  return {
    kind: k,
    status: st,
    place: nullableStr(v, 'place'),
    radiusNm: nullableNumber(v, 'radiusNm'),
    minAglFt: nullableNumber(v, 'minAglFt'),
    maxAglFt: nullableNumber(v, 'maxAglFt'),
    holdSec: nullableNumber(v, 'holdSec'),
    distanceNm: nullableNumber(v, 'distanceNm'),
    heldSec: nullableNumber(v, 'heldSec'),
    ...stepPoint(v),
  };
}

/**
 * A step's optional point (M8 EFB map: overfly and hold): absent → absent
 * (an older desktop, another step kind, or hidden behind a pending reveal);
 * otherwise a valid latitude/longitude, or the message fails as a malformed
 * `route` does.
 */
function stepPoint(o: Obj): { point?: LatLon } {
  if (!('point' in o) || o['point'] === undefined) return {};
  return { point: latLon(o, 'point') };
}

/** The optional operation block (M3 task 2b): absent → absent; otherwise every step is checked. */
function missionTemplate(o: Obj): { template?: MissionTemplateSteps } {
  if (!('template' in o) || o['template'] === undefined) return {};
  const t = obj(o, 'template');
  const steps = t['steps'];
  if (!Array.isArray(steps)) fail('template.steps: expected an array');
  return { template: { name: str(t, 'name'), steps: steps.map(templateStep) } };
}

function lighting(o: Obj, key: string): RunwayLighting {
  const v = str(o, key);
  const found = RUNWAY_LIGHTINGS.find((l) => l === v);
  if (found === undefined) fail(`${key}: unknown runway lighting ${JSON.stringify(v)}`);
  return found;
}

/** The optional destination lighting (M3 task 3b): absent → absent; otherwise a known value. */
function missionLighting(o: Obj): { destinationLighting?: RunwayLighting } {
  if (!('destinationLighting' in o) || o['destinationLighting'] === undefined) return {};
  return { destinationLighting: lighting(o, 'destinationLighting') };
}

/** The optional Pickup Run block (M3 task 3a): absent → absent; otherwise every field is checked. */
function missionPickup(o: Obj): { pickup?: MissionPickup } {
  if (!('pickup' in o) || o['pickup'] === undefined) return {};
  const p = obj(o, 'pickup');
  const status = str(p, 'status');
  const st: PickupStatus | undefined = PICKUP_STATUSES.find((x) => x === status);
  if (st === undefined) fail(`pickup.status: unknown load status ${JSON.stringify(status)}`);
  return {
    pickup: {
      pickup: airport(p, 'pickup'),
      lighting: lighting(p, 'lighting'),
      firstLegNm: finiteNumber(p, 'firstLegNm'),
      secondLegNm: finiteNumber(p, 'secondLegNm'),
      multiplier: finiteNumber(p, 'multiplier'),
      status: st,
    },
  };
}

/** The optional career mode (M3 task 4a): absent → absent; otherwise a known mode. */
function missionMode(o: Obj): { mode?: CareerMode } {
  if (!('mode' in o) || o['mode'] === undefined) return {};
  const v = str(o, 'mode');
  const found = CAREER_MODES.find((m) => m === v);
  if (found === undefined) fail(`mode: unknown career mode ${JSON.stringify(v)}`);
  return { mode: found };
}

/** The optional radar block (M3 task 4b): absent → absent; otherwise every field is checked. */
function missionRadar(o: Obj): { radar?: JobRadar } {
  if (!('radar' in o) || o['radar'] === undefined) return {};
  const r = obj(o, 'radar');
  const centre = obj(r, 'centre');
  const type = str(r, 'type');
  const found = RADAR_RING_TYPES.find((t) => t === type);
  if (found === undefined) fail(`radar.type: unknown ring type ${JSON.stringify(type)}`);
  return {
    radar: {
      siteCode: str(r, 'siteCode'),
      siteName: str(r, 'siteName'),
      centre: { latDeg: finiteNumber(centre, 'latDeg'), lonDeg: finiteNumber(centre, 'lonDeg') },
      radiusNm: finiteNumber(r, 'radiusNm'),
      type: found,
    },
  };
}

/** An optional nullable number (M8 position fields): absent → absent; otherwise a finite number or null. */
function optionalNullableNumber<K extends string>(o: Obj, key: K): { [P in K]?: number | null } {
  if (!(key in o) || o[key] === undefined) return {};
  return { [key]: nullableNumber(o, key) } as { [P in K]?: number | null };
}

/** An optional nullable boolean (M8 position field): absent → absent; otherwise a boolean or null. */
function optionalNullableBool<K extends string>(o: Obj, key: K): { [P in K]?: boolean | null } {
  if (!(key in o) || o[key] === undefined) return {};
  return { [key]: nullableBool(o, key) } as { [P in K]?: boolean | null };
}

function latLon(o: Obj, key: string): LatLon {
  const p = obj(o, key);
  const latDeg = finiteNumber(p, 'latDeg');
  const lonDeg = finiteNumber(p, 'lonDeg');
  if (latDeg < -90 || latDeg > 90) fail(`${key}.latDeg: out of range`);
  if (lonDeg < -180 || lonDeg > 180) fail(`${key}.lonDeg: out of range`);
  return { latDeg, lonDeg };
}

const RUN_STATUSES: readonly RunStatus[] = ['accepted', 'airborne', 'landed', 'complete'];

/** The optional route block (M8): absent → absent; otherwise every field is checked. */
function missionRoute(o: Obj): { route?: EfbRoute } {
  if (!('route' in o) || o['route'] === undefined) return {};
  const r = obj(o, 'route');
  const status = str(r, 'status');
  const found = RUN_STATUSES.find((s) => s === status);
  if (found === undefined) fail(`route.status: unknown run status ${JSON.stringify(status)}`);
  if (!('pickup' in r)) fail('route.pickup: missing');
  return {
    route: {
      origin: latLon(r, 'origin'),
      destination: latLon(r, 'destination'),
      pickup: r['pickup'] === null ? null : latLon(r, 'pickup'),
      status: found,
      departed: bool(r, 'departed'),
    },
  };
}

function careerCard(v: unknown): EfbCareerCard {
  if (!isObj(v)) fail('career: expected an object or null');
  return {
    callsign: str(v, 'callsign'),
    level: finiteNumber(v, 'level'),
    title: str(v, 'title'),
    cashUsd: finiteNumber(v, 'cashUsd'),
    crashDebtUsd: finiteNumber(v, 'crashDebtUsd'),
    loanUsd: finiteNumber(v, 'loanUsd'),
    totalXp: finiteNumber(v, 'totalXp'),
    xpIntoLevel: finiteNumber(v, 'xpIntoLevel'),
    xpToNext: nullableNumber(v, 'xpToNext'),
  };
}

function nullableCareer(o: Obj): EfbCareerCard | null {
  if (!('career' in o)) fail('career: missing');
  return o['career'] === null ? null : careerCard(o['career']);
}

/** The snapshot's optional career (M8): absent → absent; otherwise null or a valid card. */
function optionalCareer(o: Obj): { career?: EfbCareerCard | null } {
  if (!('career' in o) || o['career'] === undefined) return {};
  return { career: nullableCareer(o) };
}

const RUNWAY_FLAGS: readonly RunwayFlag[] = ['short', 'stripUnverified', 'unpaved'];

function cargoLines(o: Obj, key: string): EfbCargoLine[] {
  const v = o[key];
  if (!Array.isArray(v)) fail(`${key}: expected an array`);
  return v.map((l: unknown) => {
    if (!isObj(l)) fail(`${key}: expected objects`);
    return { commodityId: str(l, 'commodityId'), units: finiteNumber(l, 'units'), kg: finiteNumber(l, 'kg'), costUsd: finiteNumber(l, 'costUsd') };
  });
}

function nullableObj(o: Obj, key: string): Obj | null {
  if (!(key in o)) fail(`${key}: missing`);
  return o[key] === null ? null : obj(o, key);
}

function cargoTrade(t: Obj): EfbTradeRun {
  const flags = t['flags'];
  if (!Array.isArray(flags)) fail('trade.flags: expected an array');
  const sale = nullableObj(t, 'sale');
  return {
    buyer: airport(t, 'buyer'),
    sale:
      sale === null
        ? null
        : { revenueUsd: finiteNumber(sale, 'revenueUsd'), costUsd: finiteNumber(sale, 'costUsd'), profitUsd: finiteNumber(sale, 'profitUsd'), partial: bool(sale, 'partial') },
    flags: flags.map((f: unknown) => {
      const found = RUNWAY_FLAGS.find((x) => x === f);
      if (found === undefined) fail(`trade.flags: unknown runway flag ${JSON.stringify(f)}`);
      return found;
    }),
    hot: nullableBool(t, 'hot'),
  };
}

function cargoCard(v: unknown): EfbCargoCard {
  if (!isObj(v)) fail('cargo: expected an object or null');
  const hold = nullableObj(v, 'hold');
  const stash = nullableObj(v, 'stash');
  const trade = nullableObj(v, 'trade');
  return {
    hold: hold === null ? null : { name: str(hold, 'name'), capacityKg: finiteNumber(hold, 'capacityKg'), loadKg: finiteNumber(hold, 'loadKg'), lines: cargoLines(hold, 'lines') },
    stash: stash === null ? null : { code: str(stash, 'code'), name: str(stash, 'name'), lines: cargoLines(stash, 'lines') },
    trade: trade === null ? null : cargoTrade(trade),
  };
}

function nullableCargo(o: Obj): EfbCargoCard | null {
  if (!('cargo' in o)) fail('cargo: missing');
  return o['cargo'] === null ? null : cargoCard(o['cargo']);
}

/** The snapshot's optional cargo card (M8): absent → absent; otherwise null or a valid card. */
function optionalCargo(o: Obj): { cargo?: EfbCargoCard | null } {
  if (!('cargo' in o) || o['cargo'] === undefined) return {};
  return { cargo: nullableCargo(o) };
}

/**
 * A map mode (§13): a known mode, or absent (with a warning) for a string this tablet doesn't know (a newer
 * desktop's mode; the tablet then uses its default). Anything but a string fails the message.
 */
function mapModeOf(o: Obj): { mapMode?: EfbMapMode } {
  const v = str(o, 'mapMode');
  if (isEfbMapMode(v)) return { mapMode: v };
  warn(`mapMode: dropped (unknown map mode ${JSON.stringify(v)})`);
  return {};
}

/** The snapshot's optional map mode (§13): absent → absent (the default); otherwise as mapModeOf. */
function optionalMapMode(o: Obj): { mapMode?: EfbMapMode } {
  if (!('mapMode' in o) || o['mapMode'] === undefined) return {};
  return mapModeOf(o);
}

/**
 * The optional terrain block (M3 item 3c): absent → absent; otherwise every
 * field is checked (finite heights, a known source, booleans). Still v3: an
 * older decoder ignores it.
 */
function missionTerrain(o: Obj): { terrain?: MissionTerrain } {
  if (!('terrain' in o) || o['terrain'] === undefined) return {};
  const t = obj(o, 'terrain');
  const source = str(t, 'source');
  const found = TERRAIN_SOURCES.find((s) => s === source);
  if (found === undefined) fail(`terrain.source: unknown terrain source ${JSON.stringify(source)}`);
  return {
    terrain: {
      maxElevationFt: finiteNumber(t, 'maxElevationFt'),
      source: found,
      highTerrain: bool(t, 'highTerrain'),
      overCeiling: bool(t, 'overCeiling'),
      safeCeilingFt: finiteNumber(t, 'safeCeilingFt'),
      ceilingClass: aircraftClass(t, 'ceilingClass'),
    },
  };
}

/** Validates a MissionDetails object (finite numbers, known requirement kinds, every field present). */
function missionDetails(v: unknown): EfbMissionDetails {
  if (!isObj(v)) fail('mission: expected an object or null');
  const fuel = obj(v, 'fuel');
  const timing = obj(v, 'timing');
  if (!('deadlineAtMs' in timing) || timing['deadlineAtMs'] !== null) fail('timing.deadlineAtMs: expected null');
  const reqs = v['requirements'];
  if (!Array.isArray(reqs)) fail('requirements: expected an array');
  return {
    jobId: str(v, 'jobId'),
    tier: finiteNumber(v, 'tier'),
    commodityId: str(v, 'commodityId'),
    origin: airport(v, 'origin'),
    destination: airport(v, 'destination'),
    distanceNm: finiteNumber(v, 'distanceNm'),
    cargoKg: finiteNumber(v, 'cargoKg'),
    payoutUsd: finiteNumber(v, 'payoutUsd'),
    xp: finiteNumber(v, 'xp'),
    aircraft: missionAircraft(v),
    fuel: {
      expectedBurnKg: nullableNumber(fuel, 'expectedBurnKg'),
      recommendedKg: nullableNumber(fuel, 'recommendedKg'),
      flowKgPerHour: nullableNumber(fuel, 'flowKgPerHour'),
      reserveMinutes: finiteNumber(fuel, 'reserveMinutes'),
      contingencyFraction: finiteNumber(fuel, 'contingencyFraction'),
    },
    timing: {
      deadlineAtMs: null,
      benchmarkSec: nullableNumber(timing, 'benchmarkSec'),
      slowAboveSec: nullableNumber(timing, 'slowAboveSec'),
    },
    requirements: reqs.map(requirement).filter((r): r is MissionRequirement => r !== null),
    ...missionDivert(v),
    ...missionTemplate(v),
    ...missionLighting(v),
    ...missionPickup(v),
    ...missionMode(v),
    ...missionRadar(v),
    ...missionHeatCall(v),
    ...modifierStatus(v),
    ...radarStatus(v),
    ...missionRoute(v),
    ...missionTerrain(v),
    ...missionOffFieldDrop(v),
  };
}

function nullableMission(o: Obj): EfbMissionDetails | null {
  if (!('mission' in o)) fail('mission: missing');
  return o['mission'] === null ? null : missionDetails(o['mission']);
}

function serverMessage(v: unknown): EfbServerMessage {
  const o = envelope(v);
  switch (o.type) {
    case 'hello':
      return hello(o);
    case 'simStatus':
      return simStatus(o);
    case 'position':
      return position(o);
    case 'mission':
      return { type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission: nullableMission(o) };
    case 'career':
      return { type: 'career', protocol: EFB_PROTOCOL_VERSION, career: nullableCareer(o) };
    case 'cargo':
      return { type: 'cargo', protocol: EFB_PROTOCOL_VERSION, cargo: nullableCargo(o) };
    case 'mapMode':
      return { type: 'mapMode', protocol: EFB_PROTOCOL_VERSION, ...mapModeOf(o) };
    default:
      return fail(`type: unknown message type ${JSON.stringify(o.type)}`);
  }
}

function run<T>(raw: string, parse: (v: unknown) => T): DecodeResult<T> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'not valid JSON' };
  }
  decodeWarnings = [];
  try {
    const value = parse(json);
    return decodeWarnings.length > 0 ? { ok: true, value, warnings: decodeWarnings } : { ok: true, value };
  } catch (err) {
    if (err instanceof DecodeError) return { ok: false, error: err.message };
    throw err;
  } finally {
    decodeWarnings = [];
  }
}

// ---------------------------------------------------------------------------
// Public codec

/** Serialises a server → EFB message. */
export function encodeServerMessage(message: EfbServerMessage): string {
  return JSON.stringify(message);
}

/** Parses and validates a server → EFB message. Never throws. */
export function decodeServerMessage(raw: string): DecodeResult<EfbServerMessage> {
  return run(raw, serverMessage);
}

/** Serialises an EFB → server message. */
export function encodeClientMessage(message: EfbClientMessage): string {
  return JSON.stringify(message);
}

/** Parses and validates an EFB → server message (only `ping` exists). Never throws. */
export function decodeClientMessage(raw: string): DecodeResult<EfbClientMessage> {
  return run(raw, (v) => {
    const o = envelope(v);
    if (o.type !== 'ping') fail(`type: unknown message type ${JSON.stringify(o.type)}`);
    return { type: 'ping', protocol: EFB_PROTOCOL_VERSION };
  });
}

/** Serialises the polling snapshot. */
export function encodeSnapshot(snapshot: EfbSnapshot): string {
  return JSON.stringify(snapshot);
}

/** Parses and validates the polling snapshot. Never throws. */
export function decodeSnapshot(raw: string): DecodeResult<EfbSnapshot> {
  return run(raw, (v) => {
    const o = envelope(v);
    if (o.type !== 'snapshot') fail(`type: expected "snapshot", got ${JSON.stringify(o.type)}`);
    const status = serverMessage(o['simStatus']);
    if (status.type !== 'simStatus') fail('simStatus: expected a simStatus message');
    if (!('position' in o)) fail('position: missing');
    let pos: EfbPosition | null = null;
    if (o['position'] !== null) {
      const p = serverMessage(o['position']);
      if (p.type !== 'position') fail('position: expected a position message');
      pos = p;
    }
    return {
      type: 'snapshot',
      protocol: EFB_PROTOCOL_VERSION,
      appVersion: str(o, 'appVersion'),
      simStatus: status,
      position: pos,
      mission: nullableMission(o),
      ...optionalCareer(o),
      ...optionalCargo(o),
      ...optionalMapMode(o),
    };
  });
}

/** Parses a port override; returns the default for anything that is not a valid TCP port. */
export function resolveEfbPort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return EFB_DEFAULT_PORT;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : EFB_DEFAULT_PORT;
}
