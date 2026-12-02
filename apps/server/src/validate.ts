/**
 * Shape checks on request bodies (400 badRequest). Range checks that judge
 * whether the numbers could be real live in plausibility.ts (422).
 */
import { ONLINE } from '@smuggler/content';
import {
  normaliseDisplayName,
  normaliseRouteCode,
  type BBox,
  type CareerSummaryInput,
  type LivePositionInput,
  type RouteCreateInput,
  type RouteResultInput,
} from '@smuggler/shared';
import { HttpError } from './http';

function bad(message: string): never {
  throw new HttpError('badRequest', message);
}

function displayName(body: Record<string, unknown>): string {
  const { minLength, maxLength } = ONLINE.displayName;
  return normaliseDisplayName(body['displayName'], ONLINE.displayName) ?? bad(`displayName: ${minLength}-${maxLength} letters, digits, spaces, - _ .`);
}

/** A whole number ≥ 0 that JSON can carry exactly. */
function count(body: Record<string, unknown>, key: string): number {
  const v = body[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) bad(`${key}: a whole number ≥ 0`);
  return v;
}

function finite(body: Record<string, unknown>, key: string, min: number, max: number): number {
  const v = body[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) bad(`${key}: a number in ${min}..${max}`);
  return v;
}

/** Content ids are short lowercase slugs. */
function optionalId(body: Record<string, unknown>, key: string): string | null {
  const v = body[key];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !/^[a-z0-9-]{1,40}$/.test(v)) bad(`${key}: a content id or null`);
  return v;
}

function level(body: Record<string, unknown>): number {
  const v = body['level'];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > ONLINE.plausibility.maxLevel) bad(`level: 1..${ONLINE.plausibility.maxLevel}`);
  return v;
}

/** Airport codes as the app stores them (ICAO or an OurAirports ident). */
function airportCode(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== 'string') bad(`${key}: an airport code`);
  const code = v.trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,10}$/.test(code)) bad(`${key}: an airport code`);
  return code;
}

export function parseCareerSummary(body: Record<string, unknown>): CareerSummaryInput {
  const contraband = body['contrabandKg'];
  return {
    displayName: displayName(body),
    level: level(body),
    factionId: optionalId(body, 'factionId'),
    moneyEarnedCents: count(body, 'moneyEarnedCents'),
    contrabandKg: contraband === null || contraband === undefined ? null : count(body, 'contrabandKg'),
    distanceNm: count(body, 'distanceNm'),
    airTimeSec: count(body, 'airTimeSec'),
    flights: count(body, 'flights'),
  };
}

export function parseLivePosition(body: Record<string, unknown>): LivePositionInput {
  const cls = body['aircraftClass'];
  if (cls !== null && cls !== undefined && (typeof cls !== 'number' || !Number.isInteger(cls) || cls < 1 || cls > 6)) bad('aircraftClass: 1..6 or null');
  return {
    displayName: displayName(body),
    latDeg: finite(body, 'latDeg', -90, 90),
    lonDeg: finite(body, 'lonDeg', -180, 180),
    headingDeg: finite(body, 'headingDeg', 0, 360),
    level: level(body),
    factionId: optionalId(body, 'factionId'),
    aircraftClass: typeof cls === 'number' ? cls : null,
  };
}

export function parseRouteCreate(body: Record<string, unknown>): RouteCreateInput {
  const originCode = airportCode(body, 'originCode');
  const destinationCode = airportCode(body, 'destinationCode');
  if (originCode === destinationCode) bad('origin and destination must differ');
  return {
    displayName: displayName(body),
    originCode,
    destinationCode,
    distanceNm: finite(body, 'distanceNm', 0, Number.MAX_SAFE_INTEGER),
  };
}

export function parseRouteResult(body: Record<string, unknown>): RouteResultInput {
  return {
    displayName: displayName(body),
    airTimeSec: count(body, 'airTimeSec'),
    fuelUsedKg: finite(body, 'fuelUsedKg', 0, Number.MAX_SAFE_INTEGER),
    landingFpm: Math.abs(finite(body, 'landingFpm', -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)),
  };
}

/** A share code: the content alphabet and length, case-insensitive (the rule shared with the desktop app). */
export function parseRouteCode(raw: string): string {
  let code: string | null = null;
  try {
    code = normaliseRouteCode(decodeURIComponent(raw), ONLINE.routes);
  } catch {
    // A malformed %-escape: no such code.
  }
  if (code === null) throw new HttpError('notFound', 'no such route code');
  return code;
}

/** ?bbox=west,south,east,north (degrees), required: viewers only get their map area (deep dive §17.1). */
export function parseBBox(raw: string | null): BBox {
  if (raw === null) bad('bbox is required: west,south,east,north');
  const parts = raw.split(',').map((p) => Number(p));
  const [west, south, east, north] = parts;
  if (parts.length !== 4 || west === undefined || south === undefined || east === undefined || north === undefined) bad('bbox: west,south,east,north');
  const lonOk = (v: number) => Number.isFinite(v) && v >= -180 && v <= 180;
  const latOk = (v: number) => Number.isFinite(v) && v >= -90 && v <= 90;
  if (!lonOk(west) || !lonOk(east) || !latOk(south) || !latOk(north) || south > north) bad('bbox: west,south,east,north in degrees');
  return { west, south, east, north };
}
