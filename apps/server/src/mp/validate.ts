/** Shape checks on multiplayer-crew request bodies (400 badRequest). */
import { catalogAircraftById, MP_CREWS, mpHomeBaseByCode, ONLINE } from '@smuggler/content';
import {
  normaliseAirportCode,
  normaliseAirportName,
  normaliseDisplayName,
  normaliseRouteCode,
  type MpCrewCreateInput,
  type MpDeliverInput,
  type MpDropInput,
  type MpJoinInput,
  type MpKickInput,
  type MpPositionInput,
  type MpProfileInput,
  type MpReturnInput,
  type MpTakeLoadInput,
} from '@smuggler/shared';
import { HttpError } from '../http';

function bad(message: string): never {
  throw new HttpError('badRequest', message);
}

function finite(body: Record<string, unknown>, key: string, min: number, max: number): number {
  const v = body[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) bad(`${key}: a number in ${min}..${max}`);
  return v;
}

function wholeNumber(body: Record<string, unknown>, key: string, min: number): number {
  const v = body[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) bad(`${key}: a whole number ≥ ${min}`);
  return v;
}

function aircraftId(body: Record<string, unknown>): string {
  const v = body['aircraftId'];
  if (typeof v !== 'string' || catalogAircraftById(v) === undefined) bad('aircraftId: a catalogue aircraft id');
  return v;
}

export function parseMpProfile(body: Record<string, unknown>): MpProfileInput {
  const { minLength, maxLength } = ONLINE.displayName;
  const displayName = normaliseDisplayName(body['displayName'], ONLINE.displayName);
  if (displayName === null) bad(`displayName: ${minLength}-${maxLength} letters, digits, spaces, - _ .`);
  return { displayName };
}

export function parseCrewCreate(body: Record<string, unknown>): MpCrewCreateInput {
  // Names reuse the display-name character rules (letters, digits, spaces, - _ .), with the crew lengths.
  const name = normaliseDisplayName(body['name'], MP_CREWS.crewName);
  if (name === null) bad(`name: ${MP_CREWS.crewName.minLength}-${MP_CREWS.crewName.maxLength} letters, digits, spaces, - _ .`);
  const rawTag = body['tag'];
  const tag = typeof rawTag === 'string' ? rawTag.trim().toUpperCase() : '';
  const { minLength, maxLength } = MP_CREWS.crewTag;
  if (!new RegExp(`^[A-Z0-9]{${minLength},${maxLength}}$`).test(tag)) bad(`tag: ${minLength}-${maxLength} letters or digits`);
  const rawColour = body['colour'];
  const colour = typeof rawColour === 'string' ? rawColour.trim().toLowerCase() : '';
  if (!/^#[0-9a-f]{6}$/.test(colour)) bad('colour: #rrggbb');
  return { name, tag, colour, ...parseCrewBase(body) };
}

/**
 * The crew base (M9 3c): any airport code with its name and position from the
 * client's airports.db (the server holds no airport table, so it checks shapes
 * and ranges only; the client's search applies the runway rule). A content
 * suggestion (MP_CREWS.homeBases) may come as a code alone.
 */
function parseCrewBase(body: Record<string, unknown>): Pick<MpCrewCreateInput, 'homeBaseCode' | 'homeBaseName' | 'homeBaseLatDeg' | 'homeBaseLonDeg'> {
  const homeBaseCode = normaliseAirportCode(body['homeBaseCode']) ?? bad('homeBaseCode: an airport code (2-10 letters, digits or -)');
  const suggestion = mpHomeBaseByCode(homeBaseCode);
  const given = ['homeBaseName', 'homeBaseLatDeg', 'homeBaseLonDeg'].some((k) => body[k] !== undefined && body[k] !== null);
  if (!given && suggestion) return { homeBaseCode, homeBaseName: suggestion.name, homeBaseLatDeg: suggestion.latDeg, homeBaseLonDeg: suggestion.lonDeg };
  const homeBaseName = normaliseAirportName(body['homeBaseName'], MP_CREWS.baseNameMaxLength) ?? bad(`homeBaseName: 1-${MP_CREWS.baseNameMaxLength} characters`);
  return { homeBaseCode, homeBaseName, homeBaseLatDeg: finite(body, 'homeBaseLatDeg', -90, 90), homeBaseLonDeg: finite(body, 'homeBaseLonDeg', -180, 180) };
}

/** Invite codes use the route-code alphabet, case-insensitive. */
export function parseInviteCode(raw: unknown): string | null {
  return normaliseRouteCode(raw, { codeAlphabet: ONLINE.routes.codeAlphabet, codeLength: MP_CREWS.inviteCodeLength });
}

export function parseJoin(body: Record<string, unknown>): MpJoinInput {
  const inviteCode = parseInviteCode(body['inviteCode']);
  if (inviteCode === null) throw new HttpError('notFound', 'no crew with that invite code');
  return { inviteCode };
}

export function parseKick(body: Record<string, unknown>): MpKickInput {
  const v = body['playerId'];
  if (typeof v !== 'string' || !/^[0-9a-f]{16}$/.test(v)) bad('playerId: a player id');
  return { playerId: v };
}

export function parseAircraft(body: Record<string, unknown>): { aircraftId: string } {
  return { aircraftId: aircraftId(body) };
}

export function parsePosition(body: Record<string, unknown>): MpPositionInput {
  return { latDeg: finite(body, 'latDeg', -90, 90), lonDeg: finite(body, 'lonDeg', -180, 180) };
}

export function parseDrop(body: Record<string, unknown>): MpDropInput {
  const code = normaliseAirportCode(body['code']) ?? bad('code: an airport code');
  const replace = body['replace'];
  if (replace !== undefined && typeof replace !== 'boolean') bad('replace: true or false');
  return { code, ...parsePosition(body), ...(replace === true ? { replace: true } : {}) };
}

export function parseTakeLoad(body: Record<string, unknown>): MpTakeLoadInput {
  return { crates: wholeNumber(body, 'crates', 1), aircraftId: aircraftId(body) };
}

export function parseDeliver(body: Record<string, unknown>): MpDeliverInput {
  return { ...parsePosition(body), airTimeSec: wholeNumber(body, 'airTimeSec', 0) };
}

export function parseReturn(body: Record<string, unknown>): MpReturnInput {
  const r = body['reason'];
  if (r !== 'dropped' && r !== 'crashed' && r !== 'putBack') bad('reason: dropped | crashed | putBack');
  return { reason: r };
}

/** A path id: a positive whole number. */
export function parseRowId(raw: string | undefined): number {
  const n = Number(raw);
  if (raw === undefined || !/^[0-9]{1,15}$/.test(raw) || !Number.isSafeInteger(n) || n < 1) throw new HttpError('notFound', 'not found');
  return n;
}
