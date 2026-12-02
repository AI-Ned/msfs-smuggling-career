/**
 * The crew board (deep dive §14 [C]): four lanes from the crew base, each one
 * shared haul sized to the crew. A member takes one load at a time, at most
 * 50% of the haul; lands at the base to load, then within 3 nm of the drop to
 * deliver, and is paid per crate (wallet / stash split). Dropping a load or
 * crashing returns it to the haul; "put it back" frees a stuck one. Swap
 * rerolls an unstarted lane after 30 s. A fully claimed haul moves to the
 * finishing view and a fresh one replaces it; the haul that is fully
 * delivered pays the completion bonus.
 *
 * Concurrency: each rule a race could break is decided inside one SQL
 * statement or one batch (a D1 transaction); see migrations/0002_mp_crews.sql.
 *
 * The drop (M9 3c): the crew chooses it. The server holds no airport database,
 * so a member's app lists the airports in the lane band from its airports.db
 * (the haul seed's pick is only the suggestion) and sends the chosen code and
 * position. The server checks its distance from the crew base is inside the
 * lane band; the first choice is kept, and only the boss may `replace` it, on a
 * haul nobody has taken a load from (checked inside the UPDATE). It can't check
 * that a code and its coordinates belong together [D].
 */
import { catalogAircraftById, MP_CREWS } from '@smuggler/content';
import {
  haversineNm,
  MP_LANE_IDS,
  type MpBoardReply,
  type MpDeliverInput,
  type MpDeliveryReply,
  type MpDropInput,
  type MpHaulReply,
  type MpHaulStatus,
  type MpHaulView,
  type MpLaneId,
  type MpLoadReply,
  type MpLoadState,
  type MpLoadView,
  type MpPositionInput,
  type MpReturnReason,
  type MpTakeLoadInput,
} from '@smuggler/shared';
import { HttpError } from '../http';
import { crewBase, requireBoss, requireCrew, type CrewRow } from './crews';
import { newTxn } from './ids';
import { requireProfile } from './profile';
import {
  completionBonusCents,
  deliveryImplausibility,
  deliveryXp,
  haulSpec,
  inLaneBand,
  laneBalance,
  maxClassOf,
  payPerCrateCents,
  rankOf,
  shouldFlag,
  splitBonus,
  splitPay,
  swappableAtMs,
} from './rules';

interface HaulRow {
  id: number;
  crew_id: string;
  lane: MpLaneId;
  seq: number;
  seed: number;
  status: MpHaulStatus;
  crate_kg: number;
  total_crates: number;
  max_load_crates: number;
  drop_code: string | null;
  drop_lat: number | null;
  drop_lon: number | null;
  distance_nm: number | null;
  pay_per_crate_cents: number | null;
  created_at: number;
  /** Crates in loads claimed or loaded. */
  in_flight: number;
  delivered: number;
  /** Loads ever taken from it (any state). */
  load_count: number;
}

interface LoadRow {
  id: number;
  crew_id: string;
  haul_id: number;
  player_id: string | null;
  display_name: string | null;
  aircraft_id: string;
  crates: number;
  state: MpLoadState;
  claimed_at: number;
  loaded_at: number | null;
}

const HAUL_SELECT =
  'SELECT h.id, h.crew_id, h.lane, h.seq, h.seed, h.status, h.crate_kg, h.total_crates, h.max_load_crates, h.drop_code, h.drop_lat, h.drop_lon, ' +
  'h.distance_nm, h.pay_per_crate_cents, h.created_at, ' +
  "COALESCE((SELECT SUM(l.crates) FROM mp_loads l WHERE l.haul_id = h.id AND l.state IN ('claimed', 'loaded')), 0) AS in_flight, " +
  "COALESCE((SELECT SUM(l.crates) FROM mp_loads l WHERE l.haul_id = h.id AND l.state = 'delivered'), 0) AS delivered, " +
  '(SELECT COUNT(*) FROM mp_loads l WHERE l.haul_id = h.id) AS load_count FROM mp_hauls h';

const LOAD_SELECT =
  'SELECT l.id, l.crew_id, l.haul_id, l.player_id, p.display_name, l.aircraft_id, l.crates, l.state, l.claimed_at, l.loaded_at ' +
  'FROM mp_loads l LEFT JOIN players p ON p.player_id = l.player_id';

/** Crates claimed, loaded or delivered: what is no longer on the ramp. */
const TAKEN_CRATES = "COALESCE((SELECT SUM(x.crates) FROM mp_loads x WHERE x.haul_id = h.id AND x.state IN ('claimed', 'loaded', 'delivered')), 0)";

function loadView(r: LoadRow): MpLoadView {
  return {
    id: r.id,
    haulId: r.haul_id,
    playerId: r.player_id,
    displayName: r.display_name,
    aircraftId: r.aircraft_id,
    crates: r.crates,
    state: r.state,
    claimedAtMs: r.claimed_at,
  };
}

function haulView(h: HaulRow, loads: readonly LoadRow[]): MpHaulView {
  const drop =
    h.drop_code !== null && h.drop_lat !== null && h.drop_lon !== null && h.distance_nm !== null
      ? { code: h.drop_code, latDeg: h.drop_lat, lonDeg: h.drop_lon, distanceNm: h.distance_nm }
      : null;
  return {
    id: h.id,
    lane: h.lane,
    seq: h.seq,
    seed: h.seed,
    status: h.status,
    crateKg: h.crate_kg,
    totalCrates: h.total_crates,
    maxLoadCrates: h.max_load_crates,
    availableCrates: Math.max(0, h.total_crates - h.in_flight - h.delivered),
    inFlightCrates: h.in_flight,
    deliveredCrates: h.delivered,
    drop,
    payPerCrateCents: h.pay_per_crate_cents,
    createdAtMs: h.created_at,
    swappableAtMs: swappableAtMs(h.created_at),
    loads: loads.filter((l) => l.haul_id === h.id && (l.state === 'claimed' || l.state === 'loaded')).map(loadView),
  };
}

function baseOf(crew: CrewRow): { latDeg: number; lonDeg: number } {
  return crewBase(crew);
}

async function haulRow(db: D1Database, crewId: string, haulId: number): Promise<HaulRow> {
  const h = await db.prepare(`${HAUL_SELECT} WHERE h.id = ? AND h.crew_id = ?`).bind(haulId, crewId).first<HaulRow>();
  if (!h) throw new HttpError('notFound', 'no such haul on your crew board');
  return h;
}

async function activeLoads(db: D1Database, crewId: string): Promise<LoadRow[]> {
  const { results } = await db.prepare(`${LOAD_SELECT} WHERE l.crew_id = ? AND l.state IN ('claimed', 'loaded') ORDER BY l.id`).bind(crewId).all<LoadRow>();
  return results;
}

async function haulReply(db: D1Database, crewId: string, haulId: number): Promise<MpHaulReply> {
  return { ok: true, haul: haulView(await haulRow(db, crewId, haulId), await activeLoads(db, crewId)) };
}

/**
 * Puts up a fresh haul on every lane that has none (the lane's next seq, sized
 * to the crew now). INSERT OR IGNORE: the partial unique index keeps one fresh
 * haul per lane when two requests race.
 */
export async function ensureFreshHauls(db: D1Database, crewId: string, nowMs: number): Promise<void> {
  const { results } = await db
    .prepare("SELECT lane, MAX(seq) AS seq, SUM(CASE WHEN status = 'fresh' THEN 1 ELSE 0 END) AS fresh FROM mp_hauls WHERE crew_id = ? GROUP BY lane")
    .bind(crewId)
    .all<{ lane: string; seq: number; fresh: number }>();
  const missing = MP_LANE_IDS.filter((lane) => !results.some((r) => r.lane === lane && r.fresh > 0));
  if (missing.length === 0) return;
  const members = await db.prepare('SELECT COUNT(*) AS n FROM mp_members WHERE crew_id = ?').bind(crewId).first<{ n: number }>();
  const n = members?.n ?? 0;
  if (n === 0) return; // a disbanded crew gets no new hauls
  await db.batch(
    missing.map((lane) => {
      const seq = (results.find((r) => r.lane === lane)?.seq ?? 0) + 1;
      const spec = haulSpec(crewId, lane, seq, n);
      return db
        .prepare(
          "INSERT OR IGNORE INTO mp_hauls (crew_id, lane, seq, seed, status, crate_kg, total_crates, max_load_crates, created_at) VALUES (?, ?, ?, ?, 'fresh', ?, ?, ?, ?)",
        )
        .bind(crewId, lane, seq, spec.seed, spec.crateKg, spec.totalCrates, spec.maxLoadCrates, nowMs);
    }),
  );
}

/**
 * Self-heal (M9 3b review): finishes steps a request may have stopped between
 * (each step is safe to repeat):
 * - a fresh haul that is fully claimed moves to finishing (a fresh one then goes up);
 * - a haul fully delivered but still open pays its completion bonus (the
 *   bonus_txn gate pays it at most once).
 */
async function healBoard(db: D1Database, crew: CrewRow, nowMs: number): Promise<void> {
  await db
    .prepare(`UPDATE mp_hauls AS h SET status = 'finishing' WHERE h.crew_id = ?1 AND h.status = 'fresh' AND h.total_crates <= ${TAKEN_CRATES}`)
    .bind(crew.crew_id)
    .run();
  const { results } = await db
    .prepare(
      `${HAUL_SELECT} WHERE h.crew_id = ? AND h.status IN ('fresh', 'finishing') AND h.bonus_txn IS NULL ` +
        "AND h.total_crates <= COALESCE((SELECT SUM(x.crates) FROM mp_loads x WHERE x.haul_id = h.id AND x.state = 'delivered'), 0)",
    )
    .bind(crew.crew_id)
    .all<HaulRow>();
  for (const h of results) await payCompletionBonus(db, crew, h, null, nowMs);
}

export async function getBoard(db: D1Database, playerId: string, nowMs: number): Promise<MpBoardReply> {
  const crew = await requireCrew(db, playerId);
  await healBoard(db, crew, nowMs);
  await ensureFreshHauls(db, crew.crew_id, nowMs);
  const { results } = await db
    .prepare(`${HAUL_SELECT} WHERE h.crew_id = ? AND h.status IN ('fresh', 'finishing') ORDER BY h.seq`)
    .bind(crew.crew_id)
    .all<HaulRow>();
  const loads = await activeLoads(db, crew.crew_id);
  const lanes = MP_LANE_IDS.flatMap((lane) => {
    const fresh = results.find((h) => h.lane === lane && h.status === 'fresh');
    if (!fresh) return [];
    const finishing = results.filter((h) => h.lane === lane && h.status === 'finishing').map((h) => haulView(h, loads));
    return [{ lane, fresh: haulView(fresh, loads), finishing }];
  });
  return { ok: true, lanes };
}

/** Swap: rerolls a lane's fresh haul if nobody has taken a load from it and it has been up ≥ 30 s [C]. */
export async function swapLane(db: D1Database, playerId: string, lane: MpLaneId, nowMs: number): Promise<MpHaulReply> {
  const crew = await requireCrew(db, playerId);
  await ensureFreshHauls(db, crew.crew_id, nowMs);
  const fresh = await db
    .prepare(`${HAUL_SELECT} WHERE h.crew_id = ? AND h.lane = ? AND h.status = 'fresh'`)
    .bind(crew.crew_id, lane)
    .first<HaulRow>();
  if (!fresh) throw new HttpError('notFound', 'no haul on that lane');
  const res = await db
    .prepare(
      "UPDATE mp_hauls SET status = 'swapped' WHERE id = ?1 AND status = 'fresh' AND created_at <= ?2 AND NOT EXISTS (SELECT 1 FROM mp_loads WHERE haul_id = ?1)",
    )
    .bind(fresh.id, nowMs - MP_CREWS.swapMinAgeSec * 1000)
    .run();
  if (res.meta.changes !== 1) {
    if (fresh.load_count > 0) throw new HttpError('conflict', 'someone has started this haul: it can’t be swapped');
    if (nowMs < swappableAtMs(fresh.created_at)) throw new HttpError('conflict', `a haul can be swapped ${MP_CREWS.swapMinAgeSec} s after it went up`);
    throw new HttpError('conflict', 'that haul just changed: reload the board');
  }
  await ensureFreshHauls(db, crew.crew_id, nowMs);
  const next = await db.prepare("SELECT id FROM mp_hauls WHERE crew_id = ? AND lane = ? AND status = 'fresh'").bind(crew.crew_id, lane).first<{ id: number }>();
  if (!next) throw new HttpError('serverError', 'no new haul after the swap');
  return haulReply(db, crew.crew_id, next.id);
}

/**
 * Sets a haul's drop, chosen by the crew (M9 3c); it must be inside the lane's
 * distance band from the base [C]. Without `replace` the first one wins (a
 * later one changes nothing). With `replace` the boss changes the drop of a
 * haul nobody has taken a load from: checked inside the UPDATE, so a load
 * taken meanwhile wins.
 */
export async function setDrop(db: D1Database, playerId: string, haulId: number, input: MpDropInput): Promise<MpHaulReply> {
  const crew = await requireCrew(db, playerId);
  if (input.replace === true) requireBoss(crew, playerId);
  const h = await haulRow(db, crew.crew_id, haulId);
  if (h.status !== 'fresh' && h.status !== 'finishing') throw new HttpError('conflict', 'that haul is closed');
  if (h.drop_code !== null && input.replace !== true) return haulReply(db, crew.crew_id, haulId);
  if (input.code === crew.home_base) throw new HttpError('badRequest', 'the drop can’t be the crew base');
  const distanceNm = Math.round(haversineNm(baseOf(crew), input) * 10) / 10;
  const band = laneBalance(h.lane);
  if (!inLaneBand(h.lane, distanceNm)) throw new HttpError('badRequest', `the drop must be ${band.minNm}-${band.maxNm} nm from the base (it is ${distanceNm} nm)`);
  const pay = payPerCrateCents(h.lane, distanceNm, h.crate_kg, h.total_crates);
  const set = 'UPDATE mp_hauls SET drop_code = ?1, drop_lat = ?2, drop_lon = ?3, distance_nm = ?4, pay_per_crate_cents = ?5 WHERE id = ?6';
  if (input.replace !== true) {
    await db.prepare(`${set} AND drop_code IS NULL`).bind(input.code, input.latDeg, input.lonDeg, distanceNm, pay, haulId).run();
  } else {
    const res = await db
      .prepare(
        `${set} AND crew_id = ?7 AND status IN ('fresh', 'finishing') AND NOT EXISTS (SELECT 1 FROM mp_loads WHERE haul_id = ?6) ` +
          'AND EXISTS (SELECT 1 FROM mp_crews WHERE crew_id = ?7 AND boss_id = ?8)',
      )
      .bind(input.code, input.latDeg, input.lonDeg, distanceNm, pay, haulId, crew.crew_id, playerId)
      .run();
    if (res.meta.changes !== 1) throw new HttpError('conflict', 'only the drop of a haul nobody has started can be changed');
  }
  return haulReply(db, crew.crew_id, haulId);
}

/** Can the player fly this aircraft: their own plane (unsold), or a crew-garage plane their rank allows. */
async function canUseAircraft(db: D1Database, playerId: string, crewId: string, aircraftId: string, maxClass: number): Promise<boolean> {
  const own = await db.prepare('SELECT 1 AS x FROM mp_hangar WHERE player_id = ? AND aircraft_id = ? AND sold_at IS NULL').bind(playerId, aircraftId).first();
  if (own) return true;
  const a = catalogAircraftById(aircraftId);
  if (!a || a.class > maxClass) return false;
  const garage = await db.prepare('SELECT 1 AS x FROM mp_garage WHERE crew_id = ? AND aircraft_id = ?').bind(crewId, aircraftId).first();
  return garage !== null;
}

/**
 * Take a load. Checked here: the plane is the player's to fly and can lift the
 * crates; the drop is set; the crates are within the 50% cap. Checked inside
 * the INSERT (so two requests can't both pass): the haul is open, enough crates
 * are left, the player is a member with no other load in progress (the
 * partial unique index mp_loads_active backs that up).
 */
export async function takeLoad(db: D1Database, playerId: string, haulId: number, input: MpTakeLoadInput, nowMs: number): Promise<MpLoadReply> {
  const profile = await requireProfile(db, playerId);
  const crew = await requireCrew(db, playerId);
  const h = await haulRow(db, crew.crew_id, haulId);
  if (h.status !== 'fresh' && h.status !== 'finishing') throw new HttpError('conflict', 'that haul is closed');
  if (h.drop_code === null) throw new HttpError('conflict', 'the drop isn’t set yet: set it first');
  if (input.crates > h.max_load_crates) throw new HttpError('conflict', `one load is at most ${h.max_load_crates} crates (50% of the haul)`);
  if (!(await canUseAircraft(db, playerId, crew.crew_id, input.aircraftId, maxClassOf(rankOf(profile.xp))))) {
    throw new HttpError('forbidden', 'that plane isn’t in your hangar or one your rank can take from the crew garage');
  }
  const cargoKg = catalogAircraftById(input.aircraftId)?.cargoKg ?? 0;
  if (input.crates * h.crate_kg > cargoKg) throw new HttpError('conflict', `${input.crates} crates (${input.crates * h.crate_kg} kg) are more than the plane lifts (${cargoKg} kg)`);
  let inserted: number;
  try {
    const res = await db
      .prepare(
        "INSERT INTO mp_loads (crew_id, haul_id, player_id, aircraft_id, crates, state, claimed_at) SELECT h.crew_id, h.id, ?3, ?4, ?5, 'claimed', ?6 FROM mp_hauls h " +
          "WHERE h.id = ?1 AND h.crew_id = ?2 AND h.status IN ('fresh', 'finishing') AND h.drop_code IS NOT NULL AND ?5 <= h.max_load_crates " +
          `AND h.total_crates - ${TAKEN_CRATES} >= ?5 ` +
          'AND EXISTS (SELECT 1 FROM mp_members m WHERE m.player_id = ?3 AND m.crew_id = ?2) ' +
          "AND NOT EXISTS (SELECT 1 FROM mp_loads a WHERE a.player_id = ?3 AND a.state IN ('claimed', 'loaded'))",
      )
      .bind(haulId, crew.crew_id, playerId, input.aircraftId, input.crates, nowMs)
      .run();
    inserted = res.meta.changes;
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE')) throw new HttpError('conflict', 'one load at a time: deliver or return to the ramp the one you have');
    throw err;
  }
  if (inserted !== 1) {
    const active = await db.prepare("SELECT 1 AS x FROM mp_loads WHERE player_id = ? AND state IN ('claimed', 'loaded')").bind(playerId).first();
    if (active) throw new HttpError('conflict', 'one load at a time: deliver or return to the ramp the one you have');
    const now = await haulRow(db, crew.crew_id, haulId);
    const left = Math.max(0, now.total_crates - now.in_flight - now.delivered);
    throw new HttpError('conflict', `only ${left} crates left on that haul`);
  }
  // Fully claimed: the haul moves to the finishing view and a fresh one goes up [C].
  const flipped = await db
    .prepare(`UPDATE mp_hauls AS h SET status = 'finishing' WHERE h.id = ?1 AND h.status = 'fresh' AND h.total_crates <= ${TAKEN_CRATES}`)
    .bind(haulId)
    .run();
  if (flipped.meta.changes === 1) await ensureFreshHauls(db, crew.crew_id, nowMs);
  const load = await db
    .prepare(`${LOAD_SELECT} WHERE l.player_id = ? AND l.haul_id = ? AND l.state = 'claimed' ORDER BY l.id DESC LIMIT 1`)
    .bind(playerId, haulId)
    .first<LoadRow>();
  if (!load) throw new HttpError('serverError', 'the load vanished');
  return { ok: true, load: loadView(load) };
}

async function ownLoad(db: D1Database, playerId: string, loadId: number): Promise<LoadRow> {
  const l = await db.prepare(`${LOAD_SELECT} WHERE l.id = ? AND l.player_id = ?`).bind(loadId, playerId).first<LoadRow>();
  if (!l) throw new HttpError('notFound', 'no such load of yours');
  return l;
}

/** Landed at the crew base: the crates are on board. */
export async function pickUpLoad(db: D1Database, playerId: string, loadId: number, at: MpPositionInput, nowMs: number): Promise<MpLoadReply> {
  const crew = await requireCrew(db, playerId);
  const l = await ownLoad(db, playerId, loadId);
  if (l.state !== 'claimed') throw new HttpError('conflict', 'that load isn’t waiting at the base');
  const away = haversineNm(baseOf(crew), at);
  if (away > MP_CREWS.pickupRadiusNm) throw new HttpError('conflict', `land within ${MP_CREWS.pickupRadiusNm} nm of the crew base to load (you are ${away.toFixed(1)} nm away)`);
  const res = await db.prepare("UPDATE mp_loads SET state = 'loaded', loaded_at = ? WHERE id = ? AND state = 'claimed'").bind(nowMs, loadId).run();
  if (res.meta.changes !== 1) throw new HttpError('conflict', 'that load just changed');
  return { ok: true, load: loadView({ ...l, state: 'loaded', loaded_at: nowMs }) };
}

/**
 * Delivery: landed within 3 nm of the drop [C]. The anti-cheat refuses numbers no
 * flight could produce, counting a strike (flagged at strikesToFlag). Pay goes out
 * exactly once: every money statement in the batch is gated by this request's
 * txn token, which only the request that moved the load to 'delivered' holds.
 */
export async function deliverLoad(db: D1Database, playerId: string, loadId: number, input: MpDeliverInput, nowMs: number): Promise<MpDeliveryReply> {
  const profile = await requireProfile(db, playerId);
  const crew = await requireCrew(db, playerId);
  const l = await ownLoad(db, playerId, loadId);
  if (l.state !== 'loaded' || l.loaded_at === null) throw new HttpError('conflict', 'land at the crew base to load first');
  const h = await haulRow(db, crew.crew_id, l.haul_id);
  if (h.drop_lat === null || h.drop_lon === null || h.drop_code === null || h.distance_nm === null || h.pay_per_crate_cents === null) {
    throw new HttpError('serverError', 'the haul has no drop');
  }
  const away = haversineNm({ latDeg: h.drop_lat, lonDeg: h.drop_lon }, input);
  if (away > MP_CREWS.deliveryRadiusNm) throw new HttpError('conflict', `land within ${MP_CREWS.deliveryRadiusNm} nm of the drop (you are ${away.toFixed(1)} nm away)`);
  const why = deliveryImplausibility({
    distanceNm: h.distance_nm,
    loadedAtMs: l.loaded_at,
    nowMs,
    airTimeSec: input.airTimeSec,
    profileAirTimeSec: profile.air_time_s,
    profileCreatedAtMs: profile.created_at,
  });
  if (why) {
    await db
      .prepare('UPDATE mp_profiles SET strikes = strikes + 1, flagged_at = CASE WHEN flagged_at IS NULL AND strikes + 1 >= ?2 THEN ?3 ELSE flagged_at END, flag_reason = ?4 WHERE player_id = ?1')
      .bind(playerId, MP_CREWS.plausibility.strikesToFlag, nowMs, why)
      .run();
    throw new HttpError('implausible', shouldFlag(profile.strikes + 1) ? `${why} (flagged)` : why);
  }
  const total = l.crates * h.pay_per_crate_cents;
  const { walletCents, stashCents } = splitPay(total);
  const xp = deliveryXp(h.distance_nm);
  const kg = l.crates * h.crate_kg;
  const txn = newTxn();
  const won = 'EXISTS (SELECT 1 FROM mp_loads WHERE id = ?1 AND txn = ?2)';
  const fadeCutoff = nowMs - MP_CREWS.territory.fadeDays * 24 * 3600 * 1000;
  const res = await db.batch([
    db
      .prepare("UPDATE mp_loads SET state = 'delivered', ended_at = ?3, wallet_cents = ?4, stash_cents = ?5, air_time_s = ?6, txn = ?2 WHERE id = ?1 AND state = 'loaded'")
      .bind(loadId, txn, nowMs, walletCents, stashCents, input.airTimeSec),
    db
      .prepare(
        'UPDATE mp_profiles SET wallet_cents = wallet_cents + ?4, earned_cents = earned_cents + ?4, xp = xp + ?5, distance_nm = distance_nm + ?6, ' +
          `delivered_kg = delivered_kg + ?7, runs = runs + 1, air_time_s = air_time_s + ?8 WHERE player_id = ?3 AND ${won}`,
      )
      .bind(loadId, txn, playerId, walletCents, xp, Math.round(h.distance_nm), kg, input.airTimeSec),
    db.prepare(`UPDATE mp_crews SET stash_cents = stash_cents + ?4 WHERE crew_id = ?3 AND ${won}`).bind(loadId, txn, crew.crew_id, stashCents),
    db
      .prepare(`INSERT INTO mp_ledger (owner_kind, owner_id, category, amount_cents, ref, at) SELECT 'player', ?3, 'mpRunPay', ?4, ?5, ?6 WHERE ${won}`)
      .bind(loadId, txn, playerId, walletCents, `load:${loadId}`, nowMs),
    db
      .prepare(`INSERT INTO mp_ledger (owner_kind, owner_id, category, amount_cents, ref, at) SELECT 'crew', ?3, 'mpRunCut', ?4, ?5, ?6 WHERE ${won}`)
      .bind(loadId, txn, crew.crew_id, stashCents, `load:${loadId}`, nowMs),
    // MP territory: the work went through the base and the drop.
    db
      .prepare(`INSERT INTO mp_territory_work (airport_code, crew_id, kg, at) SELECT ?3, ?4, ?5, ?6 WHERE ${won}`)
      .bind(loadId, txn, crew.home_base, crew.crew_id, kg, nowMs),
    db
      .prepare(`INSERT INTO mp_territory_work (airport_code, crew_id, kg, at) SELECT ?3, ?4, ?5, ?6 WHERE ${won}`)
      .bind(loadId, txn, h.drop_code, crew.crew_id, kg, nowMs),
    db.prepare('DELETE FROM mp_territory_work WHERE airport_code IN (?1, ?2) AND at < ?3').bind(crew.home_base, h.drop_code, fadeCutoff),
  ]);
  if (res[0]?.meta.changes !== 1) throw new HttpError('conflict', 'that load was already delivered or returned');
  const bonus = await payCompletionBonus(db, crew, h, playerId, nowMs);
  if (h.status === 'fresh') await ensureFreshHauls(db, crew.crew_id, nowMs);
  return {
    ok: true,
    load: loadView({ ...l, state: 'delivered' }),
    walletCents,
    stashCents,
    xp,
    bonus,
  };
}

/** Pays the completion bonus once, when this delivery finished the haul. */
async function payCompletionBonus(db: D1Database, crew: CrewRow, h: HaulRow, playerId: string | null, nowMs: number): Promise<MpDeliveryReply['bonus']> {
  const { results } = await db
    .prepare("SELECT player_id, SUM(crates) AS crates FROM mp_loads WHERE haul_id = ? AND state = 'delivered' GROUP BY player_id")
    .bind(h.id)
    .all<{ player_id: string | null; crates: number }>();
  const delivered = results.reduce((s, r) => s + r.crates, 0);
  if (delivered < h.total_crates || h.distance_nm === null) return null;
  const contributors = results.filter((r) => r.player_id !== null).length;
  const totalCents = completionBonusCents(h.distance_nm, contributors);
  // Only current members get a share; the crates of anyone who left (or removed themselves) count for the stash.
  const { results: members } = await db.prepare('SELECT player_id FROM mp_members WHERE crew_id = ?').bind(crew.crew_id).all<{ player_id: string }>();
  const current = new Set(members.map((m) => m.player_id));
  const crates = new Map<string | null, number>();
  for (const r of results) {
    const id = r.player_id !== null && current.has(r.player_id) ? r.player_id : null;
    crates.set(id, (crates.get(id) ?? 0) + r.crates);
  }
  const split = splitBonus(totalCents, crates);
  const txn = newTxn();
  const won = 'EXISTS (SELECT 1 FROM mp_hauls WHERE id = ?1 AND bonus_txn = ?2)';
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        "UPDATE mp_hauls SET status = 'done', completed_at = ?3, bonus_cents = ?4, bonus_txn = ?2 WHERE id = ?1 AND status IN ('fresh', 'finishing') AND bonus_txn IS NULL " +
          "AND total_crates <= COALESCE((SELECT SUM(crates) FROM mp_loads WHERE haul_id = ?1 AND state = 'delivered'), 0)",
      )
      .bind(h.id, txn, nowMs, totalCents),
    db.prepare(`UPDATE mp_crews SET stash_cents = stash_cents + ?4 WHERE crew_id = ?3 AND ${won}`).bind(h.id, txn, crew.crew_id, split.stashCents),
    db
      .prepare(`INSERT INTO mp_ledger (owner_kind, owner_id, category, amount_cents, ref, at) SELECT 'crew', ?3, 'mpHaulBonus', ?4, ?5, ?6 WHERE ${won}`)
      .bind(h.id, txn, crew.crew_id, split.stashCents, `haul:${h.id}`, nowMs),
  ];
  for (const [id, cents] of split.byPlayer) {
    statements.push(
      db.prepare(`UPDATE mp_profiles SET wallet_cents = wallet_cents + ?4, earned_cents = earned_cents + ?4 WHERE player_id = ?3 AND ${won}`).bind(h.id, txn, id, cents),
      db
        .prepare(`INSERT INTO mp_ledger (owner_kind, owner_id, category, amount_cents, ref, at) SELECT 'player', ?3, 'mpHaulBonus', ?4, ?5, ?6 WHERE ${won}`)
        .bind(h.id, txn, id, cents, `haul:${h.id}`, nowMs),
    );
  }
  const res = await db.batch(statements);
  if (res[0]?.meta.changes !== 1) return null;
  return { totalCents, yourCents: playerId === null ? 0 : (split.byPlayer.get(playerId) ?? 0), stashCents: split.stashCents, contributors };
}

/**
 * Returns a load to its haul: dropped or crashed by its pilot (a crash costs
 * only that run's pay [C]), or put back (the pilot, or the boss for a member's
 * stuck load [D]).
 */
export async function returnLoad(db: D1Database, playerId: string, loadId: number, reason: MpReturnReason, nowMs: number): Promise<MpLoadReply> {
  const crew = await requireCrew(db, playerId);
  const l = await db.prepare(`${LOAD_SELECT} WHERE l.id = ? AND l.crew_id = ?`).bind(loadId, crew.crew_id).first<LoadRow>();
  if (!l) throw new HttpError('notFound', 'no such load on your crew board');
  if (l.player_id !== playerId) {
    if (reason !== 'putBack') throw new HttpError('forbidden', 'only its pilot can drop or crash a load');
    requireBoss(crew, playerId);
  }
  const res = await db
    .prepare("UPDATE mp_loads SET state = 'returned', ended_at = ?, return_reason = ? WHERE id = ? AND state IN ('claimed', 'loaded')")
    .bind(nowMs, reason, loadId)
    .run();
  if (res.meta.changes !== 1) throw new HttpError('conflict', 'that load is already delivered or back on the ramp');
  return { ok: true, load: loadView({ ...l, state: 'returned' }) };
}
