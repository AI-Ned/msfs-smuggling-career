/**
 * Aircraft mappings, owned aircraft and custom aircraft in player.db
 * (migrations 5, 6 and 8; BUILD_PLAN §6 M2 item 2, tasks 2a, 2b and 2c). The rules (recognition, remapping, which grants
 * become which aircraft) are pure engine functions (@smuggler/engine
 * aircraft/aircraft.ts); this module only reads and writes.
 */
import { applyWear, mappingFor, parseCondition, parseCustomAircraft, starterHandovers, type GrantRow } from '@smuggler/engine';
import type { AircraftCondition, AircraftMapping, AircraftWear, CustomAircraft, OwnedAircraft } from '@smuggler/shared';
import type Database from 'better-sqlite3';

/** What AircraftService needs from storage (player.db, or memory when it is unavailable). */
export interface AircraftStore {
  listMappings(): AircraftMapping[];
  /** Stores the mapping, replacing any for the same aircraft (title + livery in normal form). */
  saveMapping(mapping: AircraftMapping): void;
  /** Deletes the mapping(s) for this aircraft (title + livery in normal form). */
  deleteMapping(title: string, livery: string | null): void;
  /** Owned aircraft, oldest first. */
  listOwned(): OwnedAircraft[];
  /** Custom aircraft, oldest first (malformed rows are skipped). */
  listCustom(): CustomAircraft[];
  /** Stores a new custom aircraft. */
  saveCustom(custom: CustomAircraft): void;
  /** Deletes a custom aircraft and every mapping to it, in one transaction. */
  deleteCustom(id: string): void;
}

export function listMappings(db: Database.Database): AircraftMapping[] {
  const rows = db.prepare('SELECT title, livery, catalog_id, created_at FROM aircraft_catalog_mappings ORDER BY created_at, title, livery').all() as {
    title: string;
    livery: string;
    catalog_id: string;
    created_at: number;
  }[];
  return rows.map((r) => ({ title: r.title, livery: r.livery, catalogId: r.catalog_id, createdAtMs: r.created_at }));
}

/** Deletes every stored row that is the same aircraft (normal form) as title + livery. */
function deleteEquivalent(db: Database.Database, title: string, livery: string | null): void {
  const del = db.prepare('DELETE FROM aircraft_catalog_mappings WHERE title = ? AND livery = ?');
  let rest = listMappings(db);
  for (let m = mappingFor(rest, title, livery); m; m = mappingFor(rest, title, livery)) {
    del.run(m.title, m.livery);
    const found = m;
    rest = rest.filter((x) => x !== found);
  }
}

export function saveMapping(db: Database.Database, mapping: AircraftMapping): void {
  db.transaction(() => {
    deleteEquivalent(db, mapping.title, mapping.livery);
    db.prepare('INSERT INTO aircraft_catalog_mappings (title, livery, catalog_id, created_at) VALUES (?, ?, ?, ?)').run(
      mapping.title,
      mapping.livery,
      mapping.catalogId,
      mapping.createdAtMs,
    );
  })();
}

export function deleteMapping(db: Database.Database, title: string, livery: string | null): void {
  db.transaction(() => deleteEquivalent(db, title, livery))();
}

interface OwnedRow {
  id: string;
  catalog_id: string;
  location_code: string;
  acquired_at: number;
  source: string;
  engine_condition: number;
  gear_condition: number;
  airframe_condition: number;
}

const OWNED_COLUMNS = 'id, catalog_id, location_code, acquired_at, source, engine_condition, gear_condition, airframe_condition';

/** A row's condition, clamped to 0–100 by the engine; a non-numeric value (never written by this app) reads as 0, the safe side. */
function conditionOf(r: OwnedRow): AircraftCondition {
  return (
    parseCondition({ engine: r.engine_condition, gear: r.gear_condition, airframe: r.airframe_condition }) ?? { engine: 0, gear: 0, airframe: 0 }
  );
}

function ownedOf(r: OwnedRow): OwnedAircraft {
  return { id: r.id, catalogId: r.catalog_id, locationCode: r.location_code, acquiredAtMs: r.acquired_at, source: r.source, condition: conditionOf(r) };
}

export function listOwned(db: Database.Database): OwnedAircraft[] {
  const rows = db.prepare(`SELECT ${OWNED_COLUMNS} FROM owned_aircraft ORDER BY acquired_at, id`).all() as OwnedRow[];
  return rows.map(ownedOf);
}

function writeCondition(db: Database.Database, id: string, c: AircraftCondition): void {
  db.prepare('UPDATE owned_aircraft SET engine_condition = ?, gear_condition = ?, airframe_condition = ? WHERE id = ?').run(c.engine, c.gear, c.airframe, id);
}

/**
 * Takes `wear` off an owned aircraft (engine applyWear, clamped to 0–100),
 * reading the row inside the caller's transaction. A missing aircraft is
 * skipped. Call inside the run's commit transaction.
 */
export function wearOwned(db: Database.Database, id: string, wear: AircraftWear): void {
  const row = db.prepare(`SELECT ${OWNED_COLUMNS} FROM owned_aircraft WHERE id = ?`).get(id) as OwnedRow | undefined;
  if (!row) return;
  writeCondition(db, id, applyWear(conditionOf(row), wear));
}

/** Sets an owned aircraft's condition (a repair). Call inside the commit transaction. */
export function setOwnedCondition(db: Database.Database, id: string, condition: AircraftCondition): void {
  writeCondition(db, id, condition);
}

/** Removes a sold aircraft. Call inside the commit transaction (with its sale's ledger rows). */
export function deleteOwned(db: Database.Database, id: string): void {
  db.prepare('DELETE FROM owned_aircraft WHERE id = ?').run(id);
}

/** Adds an owned aircraft (a purchase). Call inside the commit transaction (with its ledger row). */
export function insertOwned(db: Database.Database, a: OwnedAircraft): void {
  db.prepare(
    'INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source, engine_condition, gear_condition, airframe_condition) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(a.id, a.catalogId, a.locationCode, a.acquiredAtMs, a.source, a.condition.engine, a.condition.gear, a.condition.airframe);
}

interface CustomRow {
  id: string;
  name: string;
  msfs_title: string;
  class: number;
  cargo_kg: number;
  cruise_kt: number;
  range_nm: number;
  min_runway_ft: number | null;
  created_at: number;
}

/** Custom aircraft, oldest first; a row the engine can't read (never written by this app) is skipped. */
export function listCustom(db: Database.Database): CustomAircraft[] {
  const rows = db.prepare('SELECT * FROM custom_aircraft ORDER BY created_at, id').all() as CustomRow[];
  const out: CustomAircraft[] = [];
  for (const r of rows) {
    const c = parseCustomAircraft({
      id: r.id,
      name: r.name,
      msfsTitle: r.msfs_title,
      class: r.class,
      cargoKg: r.cargo_kg,
      cruiseKt: r.cruise_kt,
      rangeNm: r.range_nm,
      minRunwayFt: r.min_runway_ft,
      createdAtMs: r.created_at,
    });
    if (c) out.push(c);
  }
  return out;
}

export function saveCustom(db: Database.Database, c: CustomAircraft): void {
  db.prepare(
    'INSERT INTO custom_aircraft (id, name, msfs_title, class, cargo_kg, cruise_kt, range_nm, min_runway_ft, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(c.id, c.name, c.msfsTitle, c.class, c.cargoKg, c.cruiseKt, c.rangeNm, c.minRunwayFt, c.createdAtMs);
}

/** Deletes the custom aircraft and the player's mappings to it, in one transaction. */
export function deleteCustom(db: Database.Database, id: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM aircraft_catalog_mappings WHERE catalog_id = ?').run(id);
    db.prepare('DELETE FROM custom_aircraft WHERE id = ?').run(id);
  })();
}

/** Moves an owned aircraft (a completed run's destination). Call inside the run's commit transaction. */
export function moveOwned(db: Database.Database, id: string, locationCode: string): void {
  db.prepare('UPDATE owned_aircraft SET location_code = ? WHERE id = ?').run(locationCode, id);
}

/**
 * Hands over every unfulfilled starterAircraft grant (engine starterHandovers):
 * per grant, one owned aircraft and the grant's fulfilled_at, all in ONE
 * transaction (BEGIN IMMEDIATE), so a failure leaves neither. Idempotent: a
 * fulfilled grant is skipped, and the aircraft id derives from the grant id.
 * Returns the aircraft created.
 */
export function fulfilStarterGrants(db: Database.Database, locationCode: string, nowMs: number): OwnedAircraft[] {
  const fulfil = db.transaction((): OwnedAircraft[] => {
    const grants = (db.prepare('SELECT id, kind, fulfilled_at FROM pending_grants ORDER BY id').all() as { id: number; kind: string; fulfilled_at: number | null }[]).map(
      (g): GrantRow => ({ id: g.id, kind: g.kind, fulfilledAtMs: g.fulfilled_at }),
    );
    const handovers = starterHandovers(grants, locationCode, nowMs);
    const insert = db.prepare(
      'INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source, engine_condition, gear_condition, airframe_condition) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const mark = db.prepare('UPDATE pending_grants SET fulfilled_at = ? WHERE id = ? AND fulfilled_at IS NULL');
    for (const h of handovers) {
      const a = h.aircraft;
      insert.run(a.id, a.catalogId, a.locationCode, a.acquiredAtMs, a.source, a.condition.engine, a.condition.gear, a.condition.airframe);
      mark.run(nowMs, h.grantId);
    }
    return handovers.map((h) => h.aircraft);
  });
  return fulfil.immediate();
}

/** The player.db-backed store. */
export function dbAircraftStore(db: Database.Database): AircraftStore {
  return {
    listMappings: () => listMappings(db),
    saveMapping: (m) => saveMapping(db, m),
    deleteMapping: (title, livery) => deleteMapping(db, title, livery),
    listOwned: () => listOwned(db),
    listCustom: () => listCustom(db),
    saveCustom: (c) => saveCustom(db, c),
    deleteCustom: (id) => deleteCustom(db, id),
  };
}

/** A store in memory (player.db unavailable: assignments and custom aircraft last for the session; nothing is owned). Also used by tests. */
export function memoryAircraftStore(initial: { mappings?: AircraftMapping[]; owned?: OwnedAircraft[]; custom?: CustomAircraft[] } = {}): AircraftStore {
  let mappings = [...(initial.mappings ?? [])];
  const owned = [...(initial.owned ?? [])];
  let custom = [...(initial.custom ?? [])];
  const without = (title: string, livery: string | null): AircraftMapping[] => {
    const m = mappingFor(mappings, title, livery);
    return m ? mappings.filter((x) => x !== m) : mappings;
  };
  return {
    listMappings: () => [...mappings],
    saveMapping: (m) => {
      mappings = [...without(m.title, m.livery), m];
    },
    deleteMapping: (title, livery) => {
      mappings = without(title, livery);
    },
    listOwned: () => [...owned],
    listCustom: () => [...custom],
    saveCustom: (c) => {
      custom = [...custom, c];
    },
    deleteCustom: (id) => {
      custom = custom.filter((c) => c.id !== id);
      mappings = mappings.filter((m) => m.catalogId !== id);
    },
  };
}
