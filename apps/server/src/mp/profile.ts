/**
 * The separate MP profile (deep dive §14 [C]): its own wallet, rank and hangar.
 * It starts at rank 1 with a free light single; classes unlock at the career's
 * level ranks; no rentals and no wear. Personal planes resell at 60% [C]; the
 * free starter and crew planes can't be sold.
 */
import { catalogAircraftById, MP_CREWS } from '@smuggler/content';
import type { MpHangarEntry, MpProfileReply, MpProfileView } from '@smuggler/shared';
import { HttpError } from '../http';
import { upsertPlayerStatement } from '../players';
import { newTxn } from './ids';
import { maxClassOf, rankOf } from './rules';

export interface ProfileRow {
  player_id: string;
  display_name: string;
  wallet_cents: number;
  xp: number;
  earned_cents: number;
  distance_nm: number;
  delivered_kg: number;
  runs: number;
  air_time_s: number;
  strikes: number;
  flagged_at: number | null;
  created_at: number;
}

const PROFILE_SELECT =
  'SELECT m.player_id, p.display_name, m.wallet_cents, m.xp, m.earned_cents, m.distance_nm, m.delivered_kg, m.runs, m.air_time_s, m.strikes, m.flagged_at, m.created_at ' +
  'FROM mp_profiles m JOIN players p ON p.player_id = m.player_id';

export async function profileRow(db: D1Database, playerId: string): Promise<ProfileRow | null> {
  return db.prepare(`${PROFILE_SELECT} WHERE m.player_id = ?`).bind(playerId).first<ProfileRow>();
}

/** The caller's MP profile; 404 until POST /v1/mp/profile made one. */
export async function requireProfile(db: D1Database, playerId: string): Promise<ProfileRow> {
  const row = await profileRow(db, playerId);
  if (!row) throw new HttpError('notFound', 'no multiplayer profile yet: POST /v1/mp/profile first');
  return row;
}

export function classOf(aircraftId: string): number {
  const a = catalogAircraftById(aircraftId);
  if (!a) throw new HttpError('badRequest', 'aircraftId: a catalogue aircraft id');
  return a.class;
}

export function priceCentsOf(aircraftId: string): number {
  const a = catalogAircraftById(aircraftId);
  if (!a) throw new HttpError('badRequest', 'aircraftId: a catalogue aircraft id');
  return a.priceUsd * 100;
}

export function resaleCents(priceCents: number): number {
  return Math.round(priceCents * MP_CREWS.resaleShare);
}

/** A stats-and-rank view of a profile row. */
export function profileView(row: ProfileRow, crewId: string | null): MpProfileView {
  const rank = rankOf(row.xp);
  return {
    playerId: row.player_id,
    displayName: row.display_name,
    walletCents: row.wallet_cents,
    xp: row.xp,
    rank,
    maxClass: maxClassOf(rank),
    flagged: row.flagged_at !== null,
    stats: { earnedCents: row.earned_cents, distanceNm: row.distance_nm, deliveredKg: row.delivered_kg, runs: row.runs },
    crewId,
  };
}

async function crewIdOf(db: D1Database, playerId: string): Promise<string | null> {
  const row = await db.prepare('SELECT crew_id FROM mp_members WHERE player_id = ?').bind(playerId).first<{ crew_id: string }>();
  return row?.crew_id ?? null;
}

interface HangarRow {
  id: number;
  aircraft_id: string;
  source: 'starter' | 'bought';
  price_cents: number;
}

interface GarageRow {
  id: number;
  aircraft_id: string;
}

/** Own planes (unsold) plus the crew-garage planes the rank allows. */
export async function hangarOf(db: D1Database, playerId: string, crewId: string | null, maxClass: number): Promise<MpHangarEntry[]> {
  const own = await db
    .prepare('SELECT id, aircraft_id, source, price_cents FROM mp_hangar WHERE player_id = ? AND sold_at IS NULL ORDER BY id')
    .bind(playerId)
    .all<HangarRow>();
  const entries: MpHangarEntry[] = own.results.map((r) => ({
    id: r.id,
    aircraftId: r.aircraft_id,
    aircraftClass: classOf(r.aircraft_id),
    source: r.source,
    sellable: r.source === 'bought',
    resaleCents: r.source === 'bought' ? resaleCents(r.price_cents) : null,
  }));
  if (crewId !== null) {
    const garage = await db.prepare('SELECT id, aircraft_id FROM mp_garage WHERE crew_id = ? ORDER BY id').bind(crewId).all<GarageRow>();
    for (const g of garage.results) {
      const aircraftClass = classOf(g.aircraft_id);
      if (aircraftClass <= maxClass) entries.push({ id: g.id, aircraftId: g.aircraft_id, aircraftClass, source: 'crew', sellable: false, resaleCents: null });
    }
  }
  return entries;
}

export async function getProfile(db: D1Database, playerId: string): Promise<MpProfileReply> {
  const row = await requireProfile(db, playerId);
  const crewId = await crewIdOf(db, playerId);
  const profile = profileView(row, crewId);
  return { ok: true, profile, hangar: await hangarOf(db, playerId, crewId, profile.maxClass) };
}

/** Makes the profile (idempotent): wallet 0, rank 1 and the free starter, in one transaction. */
export async function ensureProfile(db: D1Database, playerId: string, displayName: string, nowMs: number): Promise<MpProfileReply> {
  const starter = MP_CREWS.starterCatalogId;
  await db.batch([
    upsertPlayerStatement(db, playerId, displayName, nowMs),
    db.prepare('INSERT OR IGNORE INTO mp_profiles (player_id, created_at) VALUES (?, ?)').bind(playerId, nowMs),
    db
      .prepare(
        "INSERT INTO mp_hangar (player_id, aircraft_id, source, price_cents, acquired_at) SELECT ?1, ?2, 'starter', ?3, ?4 " +
          "WHERE NOT EXISTS (SELECT 1 FROM mp_hangar WHERE player_id = ?1 AND source = 'starter')",
      )
      .bind(playerId, starter, priceCentsOf(starter), nowMs),
  ]);
  return getProfile(db, playerId);
}

/** Buys a personal plane from the wallet; the rank must allow its class. */
export async function buyPlane(db: D1Database, playerId: string, aircraftId: string, nowMs: number): Promise<MpProfileReply> {
  const row = await requireProfile(db, playerId);
  const cls = classOf(aircraftId);
  if (cls > maxClassOf(rankOf(row.xp))) throw new HttpError('forbidden', `class ${cls} needs a higher rank`);
  const price = priceCentsOf(aircraftId);
  const txn = newTxn();
  const won = 'EXISTS (SELECT 1 FROM mp_profiles WHERE player_id = ?1 AND txn = ?2)';
  const res = await db.batch([
    db.prepare('UPDATE mp_profiles SET wallet_cents = wallet_cents - ?2, txn = ?3 WHERE player_id = ?1 AND wallet_cents >= ?2').bind(playerId, price, txn),
    db
      .prepare(`INSERT INTO mp_hangar (player_id, aircraft_id, source, price_cents, acquired_at, txn) SELECT ?1, ?3, 'bought', ?4, ?5, ?2 WHERE ${won}`)
      .bind(playerId, txn, aircraftId, price, nowMs),
    db
      .prepare(`INSERT INTO mp_ledger (owner_kind, owner_id, category, amount_cents, ref, at) SELECT 'player', ?1, 'mpPlaneBought', ?3, ?4, ?5 WHERE ${won}`)
      .bind(playerId, txn, -price, `aircraft:${aircraftId}`, nowMs),
  ]);
  if (res[0]?.meta.changes !== 1) throw new HttpError('conflict', 'not enough in the wallet');
  return getProfile(db, playerId);
}

/** Sells a bought plane at resaleShare of its price; the starter can't be sold. */
export async function sellPlane(db: D1Database, playerId: string, hangarId: number, nowMs: number): Promise<MpProfileReply> {
  await requireProfile(db, playerId);
  const row = await db
    .prepare('SELECT id, aircraft_id, source, price_cents FROM mp_hangar WHERE id = ? AND player_id = ? AND sold_at IS NULL')
    .bind(hangarId, playerId)
    .first<HangarRow>();
  if (!row) throw new HttpError('notFound', 'no such plane in your hangar');
  if (row.source !== 'bought') throw new HttpError('forbidden', 'the free starter plane can’t be sold');
  // [D] A plane of the type carrying the player's load in progress can't be sold (checked again in the UPDATE).
  const busy = "EXISTS (SELECT 1 FROM mp_loads l WHERE l.player_id = ?1 AND l.state IN ('claimed', 'loaded') AND l.aircraft_id = mp_hangar.aircraft_id)";
  const pay = resaleCents(row.price_cents);
  const txn = newTxn();
  const won = 'EXISTS (SELECT 1 FROM mp_hangar WHERE id = ?2 AND txn = ?3)';
  const res = await db.batch([
    db
      .prepare(`UPDATE mp_hangar SET sold_at = ?4, txn = ?3 WHERE id = ?2 AND player_id = ?1 AND source = 'bought' AND sold_at IS NULL AND NOT ${busy}`)
      .bind(playerId, hangarId, txn, nowMs),
    db.prepare(`UPDATE mp_profiles SET wallet_cents = wallet_cents + ?4 WHERE player_id = ?1 AND ${won}`).bind(playerId, hangarId, txn, pay),
    db
      .prepare(`INSERT INTO mp_ledger (owner_kind, owner_id, category, amount_cents, ref, at) SELECT 'player', ?1, 'mpPlaneSold', ?4, ?5, ?6 WHERE ${won}`)
      .bind(playerId, hangarId, txn, pay, `aircraft:${row.aircraft_id}`, nowMs),
  ]);
  if (res[0]?.meta.changes !== 1) {
    const flying = await db
      .prepare("SELECT 1 AS x FROM mp_loads WHERE player_id = ? AND state IN ('claimed', 'loaded') AND aircraft_id = ?")
      .bind(playerId, row.aircraft_id)
      .first();
    throw new HttpError('conflict', flying ? 'that plane is carrying your load: deliver it or return it to the ramp first' : 'that plane was already sold');
  }
  return getProfile(db, playerId);
}
