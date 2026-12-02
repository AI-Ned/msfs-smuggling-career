/**
 * Multiplayer crews replies (M9 3b) are untrusted like every server reply
 * (online/sanitise.ts): main rebuilds each record from its known fields only,
 * drops list entries that don't make sense, and trims strings, before
 * anything reaches the renderer. A reply whose top-level record is missing or
 * malformed is null (the caller shows an error). Pure functions, for tests.
 */
import { balance, catalogAircraftById, MP_CREWS, ONLINE } from '@smuggler/content';
import {
  isMpCrewRankBoard,
  isMpLaneId,
  MP_LANE_IDS,
  normaliseAirportName,
  type MpBaseView,
  type MpCrewBadge,
  type MpCrewRankEntry,
  type MpCrewRanksState,
  type MpCrewView,
  type MpGarageEntry,
  type MpHangarEntry,
  type MpHaulStatus,
  type MpHaulView,
  type MpLaneView,
  type MpLoadState,
  type MpLoadView,
  type MpMemberView,
  type MpProfileView,
  type MpStats,
  type MpTerritoryReply,
} from '@smuggler/shared';

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const whole = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const finiteAtLeast = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min;
const CONTROL = /[\u0000-\u001f\u007f]/g;
/** A display string: control characters removed, trimmed, at most `max` characters; null when empty. */
const text = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.replace(CONTROL, '').trim().slice(0, max) || null : null);
/** Server ids (player, crew): 16 lowercase hex characters. */
const hexId = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f]{16}$/.test(v) ? v : null);
const airportCode = (v: unknown): string | null => (typeof v === 'string' && /^[A-Z0-9-]{2,10}$/.test(v) ? v : null);
const colour = (v: unknown): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v) ? v : null);
const tag = (v: unknown): string | null => (typeof v === 'string' && new RegExp(`^[A-Z0-9]{${MP_CREWS.crewTag.minLength},${MP_CREWS.crewTag.maxLength}}$`).test(v) ? v : null);
/** A catalogue aircraft id (the server only stores those). */
const aircraftId = (v: unknown): string | null => (typeof v === 'string' && catalogAircraftById(v) !== undefined ? v : null);
/** The aircraft classes the content defines (balance.classes: 1-6). */
const CLASSES: ReadonlySet<number> = new Set(Object.keys(balance.classes).map(Number));
const aircraftClass = (v: unknown): number | null => (whole(v, 1) && CLASSES.has(v) ? v : null);
const lat = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -90 && v <= 90;
const lon = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -180 && v <= 180;

/** Every element rebuilt with `each`; the ones it rejects (null) dropped. null when `raw` isn't a list. */
function list<T>(raw: unknown, each: (v: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  const out: T[] = [];
  for (const v of raw) {
    const t = each(v);
    if (t !== null) out.push(t);
  }
  return out;
}

/** A server error message as shown text (it travels as text only; never markup). */
export function sanitiseMessage(v: unknown): string {
  return text(v, 200) ?? 'request failed';
}

function stats(raw: unknown): MpStats {
  const s = isRec(raw) ? raw : {};
  const n = (v: unknown): number => (finiteAtLeast(v, 0) ? v : 0);
  return { earnedCents: n(s['earnedCents']), distanceNm: n(s['distanceNm']), deliveredKg: n(s['deliveredKg']), runs: n(s['runs']) };
}

export function sanitiseMpProfileView(raw: unknown): MpProfileView | null {
  if (!isRec(raw)) return null;
  const playerId = hexId(raw['playerId']);
  const displayName = text(raw['displayName'], ONLINE.displayName.maxLength);
  const { walletCents, xp, rank, maxClass } = raw;
  if (playerId === null || displayName === null || !whole(walletCents) || !whole(xp) || !whole(rank, 1) || aircraftClass(maxClass) === null) return null;
  return {
    playerId,
    displayName,
    walletCents,
    xp,
    rank,
    maxClass: maxClass as number,
    flagged: raw['flagged'] === true,
    stats: stats(raw['stats']),
    crewId: raw['crewId'] === null ? null : hexId(raw['crewId']),
  };
}

function hangarEntry(raw: unknown): MpHangarEntry | null {
  if (!isRec(raw)) return null;
  const id = raw['id'];
  const plane = aircraftId(raw['aircraftId']);
  const source = raw['source'];
  if (!whole(id, 1) || plane === null || (source !== 'starter' && source !== 'bought' && source !== 'crew')) return null;
  const sellable = source === 'bought' && raw['sellable'] === true;
  const resale = raw['resaleCents'];
  return {
    id,
    aircraftId: plane,
    // The class is the catalogue's (the server's rule), whatever the reply says.
    aircraftClass: catalogAircraftById(plane)?.class ?? 1,
    source,
    sellable,
    resaleCents: sellable && whole(resale) ? resale : null,
  };
}

/** GET/POST /v1/mp/profile (and the hangar buys and sells): the profile and hangar; null when malformed. */
export function sanitiseMpProfile(raw: unknown): { profile: MpProfileView; hangar: MpHangarEntry[] } | null {
  if (!isRec(raw)) return null;
  const profile = sanitiseMpProfileView(raw['profile']);
  const hangar = list(raw['hangar'], hangarEntry);
  if (profile === null || hangar === null) return null;
  return { profile, hangar };
}

function member(raw: unknown): MpMemberView | null {
  if (!isRec(raw)) return null;
  const playerId = hexId(raw['playerId']);
  const displayName = text(raw['displayName'], ONLINE.displayName.maxLength);
  const { rank, joinedAtMs } = raw;
  if (playerId === null || displayName === null || !whole(rank, 1) || !whole(joinedAtMs)) return null;
  const flying = raw['flying'] === 'claimed' || raw['flying'] === 'loaded' ? raw['flying'] : null;
  return { playerId, displayName, rank, joinedAtMs, isBoss: raw['isBoss'] === true, flying, flagged: raw['flagged'] === true, stats: stats(raw['stats']) };
}

function garageEntry(raw: unknown): MpGarageEntry | null {
  if (!isRec(raw)) return null;
  const plane = aircraftId(raw['aircraftId']);
  const { id, boughtAtMs } = raw;
  if (!whole(id, 1) || plane === null || !whole(boughtAtMs)) return null;
  return { id, aircraftId: plane, aircraftClass: catalogAircraftById(plane)?.class ?? 1, boughtAtMs };
}

/** A crew (GET /v1/mp/crew and the crew writes): null when malformed. */
/** The crew base (M9 3c): a code, a cleaned name and a position in range. */
function base(raw: unknown): MpBaseView | null {
  if (!isRec(raw)) return null;
  const code = airportCode(raw['code']);
  const name = normaliseAirportName(raw['name'], MP_CREWS.baseNameMaxLength);
  const { latDeg, lonDeg } = raw;
  return code !== null && name !== null && lat(latDeg) && lon(lonDeg) ? { code, name, latDeg, lonDeg } : null;
}

export function sanitiseMpCrew(raw: unknown): MpCrewView | null {
  if (!isRec(raw)) return null;
  const crewId = hexId(raw['crewId']);
  const name = text(raw['name'], MP_CREWS.crewName.maxLength);
  const t = tag(raw['tag']);
  const c = colour(raw['colour']);
  const homeBaseCode = airportCode(raw['homeBaseCode']);
  const homeBase = base(raw['homeBase']);
  const bossId = hexId(raw['bossId']);
  const { stashCents, createdAtMs } = raw;
  const members = list(raw['members'], member);
  const garage = list(raw['garage'], garageEntry);
  if (crewId === null || name === null || t === null || c === null || homeBaseCode === null || homeBase === null || homeBase.code !== homeBaseCode || bossId === null) return null;
  if (!whole(stashCents) || !whole(createdAtMs) || members === null || garage === null) return null;
  return { crewId, name, tag: t, colour: c, homeBaseCode, homeBase, bossId, stashCents, createdAtMs, members: members.slice(0, MP_CREWS.maxMembers), garage };
}

const LOAD_STATES: readonly MpLoadState[] = ['claimed', 'loaded', 'delivered', 'returned'];
const HAUL_STATUSES: readonly MpHaulStatus[] = ['fresh', 'finishing', 'done', 'swapped'];

export function sanitiseMpLoad(raw: unknown): MpLoadView | null {
  if (!isRec(raw)) return null;
  const { id, haulId, crates, claimedAtMs, state } = raw;
  const plane = aircraftId(raw['aircraftId']);
  if (!whole(id, 1) || !whole(haulId, 1) || !whole(crates, 1) || !whole(claimedAtMs) || plane === null) return null;
  if (typeof state !== 'string' || !(LOAD_STATES as readonly string[]).includes(state)) return null;
  return {
    id,
    haulId,
    playerId: raw['playerId'] === null ? null : hexId(raw['playerId']),
    displayName: raw['displayName'] === null ? null : text(raw['displayName'], ONLINE.displayName.maxLength),
    aircraftId: plane,
    crates,
    state: state as MpLoadState,
    claimedAtMs,
  };
}

function drop(raw: unknown): MpHaulView['drop'] | 'bad' {
  if (raw === null) return null;
  if (!isRec(raw)) return 'bad';
  const code = airportCode(raw['code']);
  const { latDeg, lonDeg, distanceNm } = raw;
  if (code === null || !lat(latDeg) || !lon(lonDeg) || !finiteAtLeast(distanceNm, 0)) return 'bad';
  return { code, latDeg, lonDeg, distanceNm };
}

export function sanitiseMpHaul(raw: unknown): MpHaulView | null {
  if (!isRec(raw)) return null;
  const { id, lane, seq, seed, status, crateKg, totalCrates, maxLoadCrates, availableCrates, inFlightCrates, deliveredCrates, createdAtMs, swappableAtMs } = raw;
  if (!whole(id, 1) || !isMpLaneId(lane) || !whole(seq, 1) || !whole(seed) || seed > 0xffffffff) return null;
  if (typeof status !== 'string' || !(HAUL_STATUSES as readonly string[]).includes(status)) return null;
  if (!finiteAtLeast(crateKg, 0) || crateKg === 0 || !whole(totalCrates, 1) || !whole(maxLoadCrates, 1) || !whole(availableCrates) || !whole(inFlightCrates) || !whole(deliveredCrates)) return null;
  if (availableCrates > totalCrates || maxLoadCrates > totalCrates || !whole(createdAtMs) || !whole(swappableAtMs)) return null;
  const d = drop(raw['drop']);
  const pay = raw['payPerCrateCents'];
  const loads = list(raw['loads'], sanitiseMpLoad);
  if (d === 'bad' || loads === null) return null;
  return {
    id,
    lane,
    seq,
    seed,
    status: status as MpHaulStatus,
    crateKg,
    totalCrates,
    maxLoadCrates,
    availableCrates,
    inFlightCrates,
    deliveredCrates,
    drop: d,
    payPerCrateCents: d !== null && whole(pay) ? pay : null,
    createdAtMs,
    swappableAtMs,
    loads: loads.filter((l) => l.haulId === id),
  };
}

function lane(raw: unknown): MpLaneView | null {
  if (!isRec(raw) || !isMpLaneId(raw['lane'])) return null;
  const fresh = sanitiseMpHaul(raw['fresh']);
  const finishing = list(raw['finishing'], sanitiseMpHaul);
  const id = raw['lane'];
  if (fresh === null || finishing === null || fresh.lane !== id) return null;
  return { lane: id, fresh, finishing: finishing.filter((h) => h.lane === id) };
}

/** GET /v1/mp/crew/board: the lanes in MP_LANE_IDS order, one each; a lane whose newest haul is malformed is left out. null when `lanes` isn't a list. */
export function sanitiseMpBoard(raw: unknown): MpLaneView[] | null {
  if (!isRec(raw)) return null;
  const lanes = list(raw['lanes'], lane);
  if (lanes === null) return null;
  const out: MpLaneView[] = [];
  for (const id of MP_LANE_IDS) {
    const l = lanes.find((x) => x.lane === id);
    if (l) out.push(l);
  }
  return out;
}

/** POST .../deliver: what the delivery paid; null when malformed. */
export function sanitiseMpDelivery(raw: unknown): { walletCents: number; stashCents: number; xp: number; bonusCents: number | null } | null {
  if (!isRec(raw)) return null;
  const { walletCents, stashCents, xp } = raw;
  if (!whole(walletCents) || !whole(stashCents) || !whole(xp)) return null;
  const bonus = raw['bonus'];
  const yours = isRec(bonus) && whole(bonus['yourCents']) ? bonus['yourCents'] : null;
  return { walletCents, stashCents, xp, bonusCents: yours };
}

/** GET/POST .../invite: the code, in the invite alphabet; null when malformed. */
export function sanitiseInviteCode(raw: unknown): string | null {
  if (!isRec(raw)) return null;
  const code = raw['inviteCode'];
  const alphabet = ONLINE.routes.codeAlphabet;
  if (typeof code !== 'string' || code.length !== MP_CREWS.inviteCodeLength) return null;
  for (const ch of code) if (!alphabet.includes(ch)) return null;
  return code;
}

function badge(raw: Rec): MpCrewBadge | null {
  const crewId = hexId(raw['crewId']);
  const name = text(raw['name'], MP_CREWS.crewName.maxLength);
  const t = tag(raw['tag']);
  const c = colour(raw['colour']);
  if (crewId === null || name === null || t === null || c === null) return null;
  return { crewId, name, tag: t, colour: c };
}

function rankEntry(raw: unknown): MpCrewRankEntry | null {
  if (!isRec(raw)) return null;
  const b = badge(raw);
  const { rank, value } = raw;
  if (b === null || !whole(rank, 1) || !finiteAtLeast(value, 0)) return null;
  return { ...b, rank, value };
}

/** GET /v1/mp/crews/ranks/:board (keyless); an error state when malformed or not the board asked for. */
export function sanitiseMpCrewRanks(raw: unknown, asked: string): MpCrewRanksState {
  if (!isRec(raw) || !isMpCrewRankBoard(raw['board']) || raw['board'] !== asked) return { status: 'error', message: 'malformed reply' };
  const entries = list(raw['entries'], rankEntry);
  if (entries === null) return { status: 'error', message: 'malformed reply' };
  const total = raw['total'];
  const kept = entries.slice(0, MP_CREWS.ranksTopMax);
  return { status: 'ok', board: raw['board'], entries: kept, total: whole(total) && total >= kept.length ? total : kept.length };
}

/** GET /v1/mp/territory/:airport (keyless); null when malformed or not the airport asked for. */
export function sanitiseMpTerritory(raw: unknown, asked: string): Omit<MpTerritoryReply, 'ok'> | null {
  if (!isRec(raw) || raw['airportCode'] !== asked) return null;
  const holder = raw['holder'] === null ? null : isRec(raw['holder']) ? badge(raw['holder']) : null;
  const contenders = list(raw['contenders'], (v) => {
    if (!isRec(v)) return null;
    const b = badge(v);
    const score = v['score'];
    return b !== null && finiteAtLeast(score, 0) ? { ...b, score } : null;
  });
  if (contenders === null) return null;
  return { airportCode: asked, holder, contested: raw['contested'] === true, contenders: contenders.slice(0, MP_CREWS.territoryContendersMax) };
}
