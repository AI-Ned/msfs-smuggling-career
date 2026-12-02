import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAREER_MODE_DEFAULTS } from '@smuggler/content';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getSchemaVersion,
  MIGRATIONS,
  MigrationError,
  runMigrations,
  type Migration,
} from '../../src/main/db/migrations';
import { openPlayerDb } from '../../src/main/db/player-db';
import { loadRivalHits, saveRivalWorld } from '../../src/main/db/rival-store';
import { appendLogbook, listLogbook } from '../../src/main/db/career-store';
import type { LogbookEntry } from '@smuggler/shared';

// Runs under plain Node: better-sqlite3 >= 13 is a Node-API addon whose
// prebuilt binary works in both Node and Electron, so no separate build is needed.

const FIXED_NOW = () => 1_700_000_000_000;

function tableNames(db: Database.Database): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((r) => r.name);
}

function columns(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

describe('runMigrations', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
  });
  afterEach(() => {
    db.close();
  });

  it('migrates a fresh database to the latest version', () => {
    expect(getSchemaVersion(db)).toBe(0);
    expect(runMigrations(db, MIGRATIONS, FIXED_NOW)).toBe(MIGRATIONS.length);
    expect(tableNames(db)).toEqual([
      'achievement',
      'active_run',
      'aircraft_catalog_mappings',
      'board_origin',
      'career',
      'career_identity',
      'cargo_hold',
      'cargo_stash',
      'crew_draw',
      'crew_member',
      'crew_run',
      'crew_run_clock',
      'custom_aircraft',
      'discovered_airport',
      'influence',
      'journey_entry',
      'lab',
      'ledger',
      'loan',
      'logbook',
      'market_purchase',
      'meta',
      'modifier_explainer_seen',
      'owned_aircraft',
      'pager_message',
      'pending_grants',
      'reward_card',
      'reward_card_offer',
      'rival_clock',
      'rival_hit',
      'rival_state',
      'safehouse',
      'schema_version',
      'settings',
      'sim_failures',
      'special_op',
      'turf_war',
      'tutorial',
    ]);
  });

  it('migration 1 creates meta(key, value) and ledger(id, ts, category, amount_cents, ref)', () => {
    runMigrations(db, MIGRATIONS, FIXED_NOW);
    expect(columns(db, 'meta')).toEqual(['key', 'value']);
    expect(columns(db, 'ledger')).toEqual(['id', 'ts', 'category', 'amount_cents', 'ref']);

    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(
      FIXED_NOW(),
      'test',
      -12345,
      null,
    );
    const row = db.prepare('SELECT amount_cents FROM ledger').get() as { amount_cents: number };
    expect(row.amount_cents).toBe(-12345);
  });

  it('records each applied migration in schema_version', () => {
    runMigrations(db, MIGRATIONS, FIXED_NOW);
    const rows = db.prepare('SELECT version, name, applied_at FROM schema_version ORDER BY version').all();
    expect(rows).toEqual([
      { version: 1, name: 'meta_and_ledger', applied_at: FIXED_NOW() },
      { version: 2, name: 'career_save_and_logbook', applied_at: FIXED_NOW() },
      { version: 3, name: 'career_identity', applied_at: FIXED_NOW() },
      { version: 4, name: 'tutorial_and_pending_grants', applied_at: FIXED_NOW() },
      { version: 5, name: 'aircraft_mappings_and_owned', applied_at: FIXED_NOW() },
      { version: 6, name: 'owned_aircraft_condition', applied_at: FIXED_NOW() },
      { version: 7, name: 'settings_and_sim_failures', applied_at: FIXED_NOW() },
      { version: 8, name: 'custom_aircraft', applied_at: FIXED_NOW() },
      { version: 9, name: 'loan', applied_at: FIXED_NOW() },
      { version: 10, name: 'reward_cards', applied_at: FIXED_NOW() },
      { version: 11, name: 'pager', applied_at: FIXED_NOW() },
      { version: 12, name: 'journey_and_achievements', applied_at: FIXED_NOW() },
      { version: 13, name: 'logbook_modifier', applied_at: FIXED_NOW() },
      { version: 14, name: 'modifier_explainer_seen', applied_at: FIXED_NOW() },
      { version: 15, name: 'logbook_divert', applied_at: FIXED_NOW() },
      { version: 16, name: 'logbook_template', applied_at: FIXED_NOW() },
      { version: 17, name: 'special_op', applied_at: FIXED_NOW() },
      { version: 18, name: 'logbook_pickup', applied_at: FIXED_NOW() },
      { version: 19, name: 'career_mode', applied_at: FIXED_NOW() },
      { version: 20, name: 'logbook_radar', applied_at: FIXED_NOW() },
      { version: 21, name: 'logbook_heat_call', applied_at: FIXED_NOW() },
      { version: 22, name: 'discovered_airport', applied_at: FIXED_NOW() },
      { version: 23, name: 'crew', applied_at: FIXED_NOW() },
      { version: 24, name: 'influence', applied_at: FIXED_NOW() },
      { version: 25, name: 'rivals', applied_at: FIXED_NOW() },
      { version: 26, name: 'trade_cargo', applied_at: FIXED_NOW() },
      { version: 27, name: 'turf_wars', applied_at: FIXED_NOW() },
      { version: 28, name: 'crew_runs', applied_at: FIXED_NOW() },
      { version: 29, name: 'labs', applied_at: FIXED_NOW() },
      { version: 30, name: 'rival_hits', applied_at: FIXED_NOW() },
      { version: 31, name: 'logbook_hit', applied_at: FIXED_NOW() },
    ]);
  });

  it('is idempotent: a second run applies nothing', () => {
    runMigrations(db, MIGRATIONS, FIXED_NOW);
    expect(runMigrations(db, MIGRATIONS, FIXED_NOW)).toBe(MIGRATIONS.length);
    const count = db.prepare('SELECT COUNT(*) AS n FROM schema_version').get() as { n: number };
    expect(count.n).toBe(MIGRATIONS.length);
  });

  it('applies only the pending migrations on an older database', () => {
    runMigrations(db, MIGRATIONS, FIXED_NOW);
    const extra: Migration = {
      version: MIGRATIONS.length + 1,
      name: 'add_test_table',
      sql: 'CREATE TABLE extra (id INTEGER PRIMARY KEY);',
    };
    expect(runMigrations(db, [...MIGRATIONS, extra], FIXED_NOW)).toBe(MIGRATIONS.length + 1);
    expect(tableNames(db)).toContain('extra');
  });

  it('rolls back a failing migration and keeps the previous version', () => {
    runMigrations(db, MIGRATIONS, FIXED_NOW);
    const broken: Migration = {
      version: MIGRATIONS.length + 1,
      name: 'broken',
      sql: 'CREATE TABLE half_done (id INTEGER); THIS IS NOT SQL;',
    };
    expect(() => runMigrations(db, [...MIGRATIONS, broken], FIXED_NOW)).toThrow(MigrationError);
    expect(getSchemaVersion(db)).toBe(MIGRATIONS.length);
    expect(tableNames(db)).not.toContain('half_done');
  });

  it('rejects non-contiguous migration lists', () => {
    const gap: Migration[] = [
      { version: 1, name: 'a', sql: 'CREATE TABLE a (id INTEGER);' },
      { version: 3, name: 'c', sql: 'CREATE TABLE c (id INTEGER);' },
    ];
    expect(() => runMigrations(db, gap, FIXED_NOW)).toThrow(/expected 2/);
    expect(getSchemaVersion(db)).toBe(0);
  });

  it('refuses a database written by a newer app version', () => {
    const future: Migration[] = [
      ...MIGRATIONS,
      { version: MIGRATIONS.length + 1, name: 'future', sql: 'CREATE TABLE future (id INTEGER);' },
    ];
    runMigrations(db, future, FIXED_NOW);
    expect(() => runMigrations(db, MIGRATIONS, FIXED_NOW)).toThrow(/newer version/);
  });
});

describe('MIGRATIONS (additive-only rule)', () => {
  it('never drops or renames anything', () => {
    for (const m of MIGRATIONS) {
      const sql = m.sql.replace(/--.*$/gm, '');
      expect(sql, `migration ${m.version}`).not.toMatch(/\bDROP\b/i);
      expect(sql, `migration ${m.version}`).not.toMatch(/\bRENAME\b/i);
    }
  });

  it('every statement after v1 is CREATE TABLE, CREATE INDEX or ALTER TABLE ... ADD COLUMN', () => {
    for (const m of MIGRATIONS.slice(1)) {
      const statements = m.sql
        .replace(/--.*$/gm, '')
        .split(';')
        .map((st) => st.trim().replace(/\s+/g, ' '))
        .filter((st) => st.length > 0);
      expect(statements.length, `migration ${m.version}`).toBeGreaterThan(0);
      for (const st of statements) {
        expect(st, `migration ${m.version}`).toMatch(/^(CREATE TABLE|CREATE INDEX|CREATE UNIQUE INDEX|ALTER TABLE \S+ ADD COLUMN) /i);
      }
    }
  });

  it('version 1 is unchanged since it shipped (name and exact SQL)', () => {
    const v1 = MIGRATIONS[0]!;
    expect(v1.version).toBe(1);
    expect(v1.name).toBe('meta_and_ledger');
    // SHA-256 of migration 1's SQL as committed in 3a590cd (and every commit before it).
    expect(createHash('sha256').update(v1.sql).digest('hex')).toBe('2146b3b5cf5e8eb34d19f444f71b286eda3f17e49740b8138368fe89022ae8fa');
  });

  it('version 2 is unchanged since it shipped (name and exact SQL)', () => {
    const v2 = MIGRATIONS[1]!;
    expect(v2.version).toBe(2);
    expect(v2.name).toBe('career_save_and_logbook');
    // SHA-256 of migration 2's SQL as committed in 78cb2dd (M1 complete).
    expect(createHash('sha256').update(v2.sql).digest('hex')).toBe('f4665da8061f1505af8c5c3db5765a30de8252eb29e37a443cc04a71f968a62d');
  });

  it('version 3 adds only the career_identity table (career_id, faction_id, pilot_name, callsign, portrait_id, created_at)', () => {
    const v3 = MIGRATIONS[2]!;
    expect(v3).toMatchObject({ version: 3, name: 'career_identity' });
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 2), FIXED_NOW);
    const before = tableNames(db);
    runMigrations(db, MIGRATIONS.slice(0, 3), FIXED_NOW);
    expect(tableNames(db).filter((t) => !before.includes(t))).toEqual(['career_identity']);
    expect(columns(db, 'career_identity')).toEqual(['id', 'career_id', 'faction_id', 'pilot_name', 'callsign', 'portrait_id', 'created_at']);
    db.close();
  });

  it('version 3 is unchanged since it shipped (name and exact SQL)', () => {
    const v3 = MIGRATIONS[2]!;
    expect(v3.version).toBe(3);
    expect(v3.name).toBe('career_identity');
    // SHA-256 of migration 3's SQL as committed in 23737b3 (M2 task 1a).
    expect(createHash('sha256').update(v3.sql).digest('hex')).toBe('ad086562450eb3e74fbcec52ed1a961c43c2e95a592c5669e2d40a910566fe2f');
  });

  it('version 4 adds only the tutorial and pending_grants tables', () => {
    const v4 = MIGRATIONS[3]!;
    expect(v4).toMatchObject({ version: 4, name: 'tutorial_and_pending_grants' });
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 3), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    runMigrations(db, MIGRATIONS.slice(0, 4), FIXED_NOW);
    expect(tableNames(db).filter((t) => !before.includes(t))).toEqual(['pending_grants', 'tutorial']);
    // Nothing that existed changed shape.
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'tutorial')).toEqual(['id', 'status', 'attempts', 'completed_at', 'updated_at']);
    expect(columns(db, 'pending_grants')).toEqual(['id', 'kind', 'created_at', 'fulfilled_at']);
    expect(() => db.prepare("INSERT INTO tutorial (id, status, attempts, updated_at) VALUES (2, 'pending', 0, 1)").run()).toThrow(/CHECK/);
    db.close();
  });

  it('version 4 is unchanged since it shipped (name and exact SQL)', () => {
    const v4 = MIGRATIONS[3]!;
    expect(v4.version).toBe(4);
    expect(v4.name).toBe('tutorial_and_pending_grants');
    // SHA-256 of migration 4's SQL as committed in fcb0dc4 (M2 task 1b).
    expect(createHash('sha256').update(v4.sql).digest('hex')).toBe('ac2de91d5672e3520ca8420dd5a31aed397ce05813b613231fe585dd93667cde');
  });

  it('version 5 adds only the aircraft_catalog_mappings and owned_aircraft tables; nothing that existed changes shape', () => {
    const v5 = MIGRATIONS[4]!;
    expect(v5).toMatchObject({ version: 5, name: 'aircraft_mappings_and_owned' });
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 4), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    runMigrations(db, MIGRATIONS.slice(0, 5), FIXED_NOW);
    expect(tableNames(db).filter((t) => !before.includes(t))).toEqual(['aircraft_catalog_mappings', 'owned_aircraft']);
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'aircraft_catalog_mappings')).toEqual(['title', 'livery', 'catalog_id', 'created_at']);
    expect(columns(db, 'owned_aircraft')).toEqual(['id', 'catalog_id', 'location_code', 'acquired_at', 'source']);
    // One mapping per exact title + livery; one row per owned aircraft id.
    db.prepare("INSERT INTO aircraft_catalog_mappings VALUES ('T', '', 'cessna-152', 1)").run();
    expect(() => db.prepare("INSERT INTO aircraft_catalog_mappings VALUES ('T', '', 'cessna-172', 2)").run()).toThrow(/UNIQUE|PRIMARY/);
    db.prepare("INSERT INTO owned_aircraft VALUES ('starter-1', 'cessna-152', 'KAAA', 1, 'starterGrant')").run();
    expect(() => db.prepare("INSERT INTO owned_aircraft VALUES ('starter-1', 'cessna-152', 'KBBB', 2, 'starterGrant')").run()).toThrow(/UNIQUE|PRIMARY/);
    db.close();
  });

  it('upgrades a populated v4 database to v5 and keeps every row', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 4), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'tutorialReward', 50_000, 'tutorial');
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 41, 1, 50000, 0, 5)').run();
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7)",
    ).run();
    db.prepare("INSERT INTO tutorial (id, status, attempts, completed_at, updated_at) VALUES (1, 'completed', 2, 9, 9)").run();
    db.prepare("INSERT INTO pending_grants (kind, created_at, fulfilled_at) VALUES ('starterAircraft', 9, NULL)").run();
    db.prepare("INSERT INTO active_run (id, run_json, updated_at) VALUES (1, '{\"x\":1}', 9)").run();
    expect(runMigrations(db, MIGRATIONS.slice(0, 5), FIXED_NOW)).toBe(5);
    expect(db.prepare('SELECT ts, category, amount_cents, ref FROM ledger').all()).toEqual([{ ts: 1, category: 'tutorialReward', amount_cents: 50_000, ref: 'tutorial' }]);
    expect(db.prepare('SELECT total_xp, level, cash_cents FROM career').all()).toEqual([{ total_xp: 41, level: 1, cash_cents: 50_000 }]);
    expect(db.prepare('SELECT career_id FROM career_identity').all()).toEqual([{ career_id: 'c-1' }]);
    expect(db.prepare('SELECT status, attempts, completed_at FROM tutorial').all()).toEqual([{ status: 'completed', attempts: 2, completed_at: 9 }]);
    expect(db.prepare('SELECT kind, fulfilled_at FROM pending_grants').all()).toEqual([{ kind: 'starterAircraft', fulfilled_at: null }]);
    expect(db.prepare('SELECT run_json FROM active_run').all()).toEqual([{ run_json: '{"x":1}' }]);
    // The migration itself owns and maps nothing; the launch hands the starter over (aircraft/starter.ts).
    expect(db.prepare('SELECT COUNT(*) AS n FROM owned_aircraft').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM aircraft_catalog_mappings').get()).toEqual({ n: 0 });
    db.close();
  });

  it('version 5 is unchanged since it shipped (name and exact SQL)', () => {
    const v5 = MIGRATIONS[4]!;
    expect(v5.version).toBe(5);
    expect(v5.name).toBe('aircraft_mappings_and_owned');
    // SHA-256 of migration 5's SQL as committed in 5186c02 (M2 task 2a).
    expect(createHash('sha256').update(v5.sql).digest('hex')).toBe('8f8bdb7827246d3436360b798c9dd602a2b4420e9196d7ccd18c7e7dbff43b55');
  });

  it('version 6 only adds engine/gear/airframe_condition to owned_aircraft (REAL NOT NULL DEFAULT 100); nothing else changes', () => {
    const v6 = MIGRATIONS[5]!;
    expect(v6).toMatchObject({ version: 6, name: 'owned_aircraft_condition' });
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 5), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    runMigrations(db, MIGRATIONS.slice(0, 6), FIXED_NOW);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) {
      if (t === 'owned_aircraft') expect(columns(db, t), t).toEqual([...cols, 'engine_condition', 'gear_condition', 'airframe_condition']);
      else expect(columns(db, t), t).toEqual(cols);
    }
    const info = db.prepare('PRAGMA table_info(owned_aircraft)').all() as { name: string; type: string; notnull: number; dflt_value: string | null }[];
    for (const name of ['engine_condition', 'gear_condition', 'airframe_condition']) {
      expect(info.find((c) => c.name === name)).toMatchObject({ type: 'REAL', notnull: 1, dflt_value: '100' });
    }
    db.close();
  });

  it('version 6 SQL is unchanged since it shipped', () => {
    expect(createHash('sha256').update(MIGRATIONS[5]!.sql).digest('hex')).toBe('b3a6b3ff2d4eb9f2435af5a6761e3bc04be92d256aa39cb5de63c946655ee74f');
  });

  it('version 7 only adds the settings and sim_failures tables (and an index); nothing that existed changes shape', () => {
    const v7 = MIGRATIONS[6]!;
    expect(v7).toMatchObject({ version: 7, name: 'settings_and_sim_failures' });
    expect(v7.sql).not.toMatch(/\b(DROP|RENAME|ALTER)\b/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 6), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    runMigrations(db, MIGRATIONS.slice(0, 7), FIXED_NOW);
    expect(tableNames(db)).toEqual([...before, 'settings', 'sim_failures'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'settings')).toEqual(['key', 'value', 'updated_at']);
    expect(columns(db, 'sim_failures')).toEqual(['id', 'event', 'part', 'run_id', 'set_at', 'cleared_at', 'clear_note']);
    expect(createHash('sha256').update(v7.sql).digest('hex')).toBe('50dcc3c8b04648061d95b7056f4940bb3adc39a9114bbd082b0aea396b8e2d2c');
    db.close();
  });

  it('upgrades a v6 database with data to v7 and keeps every row', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 6), FIXED_NOW);
    db.prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source, engine_condition) VALUES ('starter-1', 'cessna-152', 'KAAA', 7, 'starterGrant', 42)").run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'tutorialReward', 50_000, 'tutorial');
    expect(runMigrations(db, MIGRATIONS.slice(0, 7), FIXED_NOW)).toBe(7);
    expect(db.prepare('SELECT id, engine_condition FROM owned_aircraft').all()).toEqual([{ id: 'starter-1', engine_condition: 42 }]);
    expect(db.prepare('SELECT category, amount_cents FROM ledger').all()).toEqual([{ category: 'tutorialReward', amount_cents: 50_000 }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM sim_failures').get()).toEqual({ n: 0 });
    db.close();
  });

  it('version 8 only adds the custom_aircraft table; nothing that existed changes shape', () => {
    const v8 = MIGRATIONS[7]!;
    expect(v8).toMatchObject({ version: 8, name: 'custom_aircraft' });
    expect(v8.sql).not.toMatch(/(DROP|RENAME|ALTER)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 7), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    runMigrations(db, MIGRATIONS.slice(0, 8), FIXED_NOW);
    expect(tableNames(db)).toEqual([...before, 'custom_aircraft'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'custom_aircraft')).toEqual(['id', 'name', 'msfs_title', 'class', 'cargo_kg', 'cruise_kt', 'range_nm', 'min_runway_ft', 'created_at']);
    expect(createHash('sha256').update(v8.sql).digest('hex')).toBe('67b9eb0ed9564b558a1e91a3d44ee4e28697fdf177a627995584d0c900f83385');
    db.close();
  });

  it('version 9 only adds the loan table; nothing that existed changes shape', () => {
    const v9 = MIGRATIONS[8]!;
    expect(v9).toMatchObject({ version: 9, name: 'loan' });
    expect(v9.sql).not.toMatch(/(DROP|RENAME|ALTER)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 8), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    runMigrations(db, MIGRATIONS.slice(0, 9), FIXED_NOW);
    expect(tableNames(db)).toEqual([...before, 'loan'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'loan')).toEqual([
      'id',
      'tier_class',
      'principal_cents',
      'interest_rate',
      'interest_cents',
      'remaining_cents',
      'opened_at',
      'closed_at',
      'updated_at',
    ]);
    db.close();
  });

  it('upgrades a v8 database with data to v9: every row is kept and there is no loan', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 8), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'tutorialReward', 50_000, 'tutorial');
    db.prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source) VALUES ('starter-1', 'cessna-152', 'KAAA', 7, 'starterGrant')").run();
    expect(runMigrations(db, MIGRATIONS.slice(0, 9), FIXED_NOW)).toBe(9);
    expect(db.prepare('SELECT category, amount_cents FROM ledger').all()).toEqual([{ category: 'tutorialReward', amount_cents: 50_000 }]);
    expect(db.prepare('SELECT id FROM owned_aircraft').all()).toEqual([{ id: 'starter-1' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM loan').get()).toEqual({ n: 0 });
    db.close();
  });

  it('version 10 only adds the reward_card_offer and reward_card tables (and indexes); nothing that existed changes shape', () => {
    const v10 = MIGRATIONS[9]!;
    expect(v10).toMatchObject({ version: 10, name: 'reward_cards' });
    expect(v10.sql).not.toMatch(/(DROP|RENAME|ALTER)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 9), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    runMigrations(db, MIGRATIONS.slice(0, 10), FIXED_NOW);
    expect(tableNames(db)).toEqual([...before, 'reward_card', 'reward_card_offer'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'reward_card_offer')).toEqual(['id', 'job_id', 'level', 'cards_json', 'offered_at', 'picked_card_id', 'closed_at']);
    expect(columns(db, 'reward_card')).toEqual(['id', 'card_id', 'kind', 'effect', 'offer_id', 'params_json', 'picked_at', 'used_at', 'used_ref']);
    expect(createHash('sha256').update(v10.sql).digest('hex')).toBe('93924edd51fcf87c12adb5507db443b99ff981740c87d4644eb539d9719d6986');
    db.close();
  });

  it('upgrades a v9 database with data to v10: every row is kept and there are no cards', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 9), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'loanDrawn', 100_000, 'loan-x;interest=15000');
    db.prepare("INSERT INTO loan (id, tier_class, principal_cents, interest_rate, interest_cents, remaining_cents, opened_at, closed_at, updated_at) VALUES ('loan-x', 1, 100000, 0.15, 15000, 115000, 1, NULL, 1)").run();
    expect(runMigrations(db, MIGRATIONS.slice(0, 10), FIXED_NOW)).toBe(10);
    expect(db.prepare('SELECT category, amount_cents FROM ledger').all()).toEqual([{ category: 'loanDrawn', amount_cents: 100_000 }]);
    expect(db.prepare('SELECT id, remaining_cents, closed_at FROM loan').all()).toEqual([{ id: 'loan-x', remaining_cents: 115_000, closed_at: null }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM reward_card_offer').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM reward_card').get()).toEqual({ n: 0 });
    db.close();
  });

  it('version 11 only adds the pager_message table (and its index); nothing that existed changes shape', () => {
    const v11 = MIGRATIONS[10]!;
    expect(v11).toMatchObject({ version: 11, name: 'pager' });
    expect(v11.sql).not.toMatch(/(DROP|RENAME|ALTER)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 10), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    db.prepare("INSERT INTO reward_card_offer (id, job_id, level, cards_json, offered_at) VALUES ('o1', 'j1', 3, '[]', 1)").run();
    expect(runMigrations(db, MIGRATIONS.slice(0, 11), FIXED_NOW)).toBe(11);
    expect(tableNames(db)).toEqual([...before, 'pager_message'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'pager_message')).toEqual(['id', 'at_ms', 'event', 'faction_id', 'text', 'read']);
    expect(db.prepare('SELECT id FROM reward_card_offer').all()).toEqual([{ id: 'o1' }]);
    db.close();
  });

  it('version 12 only adds the journey_entry and achievement tables (and a unique index); nothing that existed changes shape', () => {
    const v12 = MIGRATIONS[11]!;
    expect(v12).toMatchObject({ version: 12, name: 'journey_and_achievements' });
    expect(v12.sql).not.toMatch(/(DROP|RENAME|ALTER)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 11), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 12), FIXED_NOW)).toBe(12);
    expect(tableNames(db)).toEqual([...before, 'achievement', 'journey_entry'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'journey_entry')).toEqual(['id', 'career_id', 'key', 'kind', 'at_ms', 'level', 'facts_json', 'approximate']);
    expect(columns(db, 'achievement')).toEqual(['career_id', 'achievement_id', 'unlocked_at', 'approximate']);
    // The (career, key) and (career, achievement) pairs are unique: a second insert is refused.
    const entry = db.prepare("INSERT INTO journey_entry (career_id, key, kind, at_ms, level, facts_json) VALUES ('c1', 'firstJob', 'firstJob', 1, 1, '{}')");
    entry.run();
    expect(() => entry.run()).toThrow(/UNIQUE/);
    const ach = db.prepare("INSERT INTO achievement (career_id, achievement_id, unlocked_at) VALUES ('c1', 'ach.first-job', 1)");
    ach.run();
    expect(() => ach.run()).toThrow(/UNIQUE/);
    db.close();
  });

  it('upgrades a populated v11 database to v12: every row is kept and the new tables are empty', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 11), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'loanDrawn', 100_000, 'loan-x;interest=15000');
    db.prepare("INSERT INTO loan (id, tier_class, principal_cents, interest_rate, interest_cents, remaining_cents, opened_at, closed_at, updated_at) VALUES ('loan-x', 1, 100000, 0.15, 15000, 0, 1, 2, 2)").run();
    db.prepare("INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at) VALUES (1, 'c1', 'f', 'P', 'CS', 'p1', 1)").run();
    db.prepare("INSERT INTO pager_message (at_ms, event, faction_id, text, read) VALUES (1, 'welcome', NULL, 'hi', 1)").run();
    const snapshot = (t: string) => db.prepare(`SELECT * FROM ${t}`).all();
    const kept = ['ledger', 'loan', 'career_identity', 'pager_message'].map((t) => [t, snapshot(t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 12), FIXED_NOW)).toBe(12);
    for (const [t, rows] of kept) expect(snapshot(t), t).toEqual(rows);
    expect(db.prepare('SELECT COUNT(*) AS n FROM journey_entry').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM achievement').get()).toEqual({ n: 0 });
    db.close();
  });

  it('version 13 only adds three nullable modifier columns to logbook; nothing else changes shape', () => {
    const v13 = MIGRATIONS[12]!;
    expect(v13).toMatchObject({ version: 13, name: 'logbook_modifier' });
    expect(v13.sql).not.toMatch(/(DROP|RENAME|CREATE)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 12), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 13), FIXED_NOW)).toBe(13);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) {
      expect(columns(db, t), t).toEqual(t === 'logbook' ? [...cols, 'modifier_id', 'modifier_result', 'modifier_reason'] : cols);
    }
    db.close();
  });

  it('upgrades a v12 database with a logbook row to v13: the row is kept and its modifier columns read NULL', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 12), FIXED_NOW);
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents)
       VALUES ('j1', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 40, 64000, 0, 0)`,
    ).run();
    const before = db.prepare('SELECT * FROM logbook').all();
    expect(runMigrations(db, MIGRATIONS.slice(0, 13), FIXED_NOW)).toBe(13);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(
      (before as Record<string, unknown>[]).map((r) => ({ ...r, modifier_id: null, modifier_result: null, modifier_reason: null })),
    );
    db.close();
  });

  it('version 14 only adds the modifier_explainer_seen table; nothing that existed changes shape', () => {
    const v14 = MIGRATIONS[13]!;
    expect(v14).toMatchObject({ version: 14, name: 'modifier_explainer_seen' });
    expect(v14.sql).not.toMatch(/(DROP|RENAME|ALTER)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 13), FIXED_NOW);
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, modifier_id, modifier_result)
       VALUES ('j1', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 40, 64000, 0, 0, 'rough', 'passed')`,
    ).run();
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    const logbookBefore = db.prepare('SELECT * FROM logbook').all();
    expect(runMigrations(db, MIGRATIONS.slice(0, 14), FIXED_NOW)).toBe(14);
    expect(tableNames(db)).toEqual([...before, 'modifier_explainer_seen'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(logbookBefore);
    expect(columns(db, 'modifier_explainer_seen')).toEqual(['modifier_id', 'seen_at']);
    const mark = db.prepare("INSERT INTO modifier_explainer_seen (modifier_id, seen_at) VALUES ('rough', 1)");
    mark.run();
    expect(() => mark.run()).toThrow(/UNIQUE|PRIMARY/);
    db.close();
  });

  it('version 15 only adds two nullable divert columns to logbook; nothing else changes shape', () => {
    const v15 = MIGRATIONS[14]!;
    expect(v15).toMatchObject({ version: 15, name: 'logbook_divert' });
    expect(v15.sql).not.toMatch(/(DROP|RENAME|CREATE)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 14), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 15), FIXED_NOW)).toBe(15);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) {
      expect(columns(db, t), t).toEqual(t === 'logbook' ? [...cols, 'diverted', 'original_destination_code'] : cols);
    }
    db.close();
  });

  it('upgrades a v14 database with a logbook row to v15: the row is kept and its divert columns read NULL', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 14), FIXED_NOW);
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, modifier_id, modifier_result)
       VALUES ('j1', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 40, 64000, 0, 0, 'rough', 'passed')`,
    ).run();
    db.prepare("INSERT INTO modifier_explainer_seen (modifier_id, seen_at) VALUES ('rough', 1)").run();
    const before = db.prepare('SELECT * FROM logbook').all();
    const seenBefore = db.prepare('SELECT * FROM modifier_explainer_seen').all();
    expect(runMigrations(db, MIGRATIONS.slice(0, 15), FIXED_NOW)).toBe(15);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(
      (before as Record<string, unknown>[]).map((r) => ({ ...r, diverted: null, original_destination_code: null })),
    );
    expect(db.prepare('SELECT * FROM modifier_explainer_seen').all()).toEqual(seenBefore);
    db.close();
  });

  it('version 16 only adds two nullable operation columns to logbook; nothing else changes shape', () => {
    const v16 = MIGRATIONS[15]!;
    expect(v16).toMatchObject({ version: 16, name: 'logbook_template' });
    expect(v16.sql).not.toMatch(/(DROP|RENAME|CREATE|UPDATE|DELETE)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 15), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 16), FIXED_NOW)).toBe(16);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) {
      expect(columns(db, t), t).toEqual(t === 'logbook' ? [...cols, 'template_id', 'template_name'] : cols);
    }
    db.close();
  });

  it('upgrades a v15 database with a diverted logbook row to v16: the row is kept and its operation columns read NULL', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 15), FIXED_NOW);
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, diverted, original_destination_code)
       VALUES ('j1', 'completed', 'ZAAA', 'ZNEW', 1, 42, 1, 2, 40, 73600, 0, 0, 1, 'ZBBB')`,
    ).run();
    const before = db.prepare('SELECT * FROM logbook').all();
    expect(runMigrations(db, MIGRATIONS.slice(0, 16), FIXED_NOW)).toBe(16);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(
      (before as Record<string, unknown>[]).map((r) => ({ ...r, template_id: null, template_name: null })),
    );
    db.close();
  });

  it('version 17 only adds the special_op table; nothing that existed changes shape', () => {
    const v17 = MIGRATIONS[16]!;
    expect(v17).toMatchObject({ version: 17, name: 'special_op' });
    expect(v17.sql).not.toMatch(/(DROP|RENAME|ALTER|UPDATE|DELETE|INSERT)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 16), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 17), FIXED_NOW)).toBe(17);
    expect(tableNames(db).filter((t) => !before.includes(t))).toEqual(['special_op']);
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'special_op')).toEqual(['career_id', 'template_id', 'offered_at', 'completed_at']);
    // One row per career and operation; completed_at may be NULL.
    db.prepare("INSERT INTO special_op VALUES ('c1', 'op-a', 1, NULL)").run();
    db.prepare("INSERT INTO special_op VALUES ('c2', 'op-a', 1, 5)").run();
    expect(() => db.prepare("INSERT INTO special_op VALUES ('c1', 'op-a', 2, NULL)").run()).toThrow(/UNIQUE|PRIMARY/);
    db.close();
  });

  it('upgrades a v16 database with a career, ledger and an operation logbook row to v17: every row kept, no op offered yet', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 16), FIXED_NOW);
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 900, 6, 10000, 0, 5)').run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'op-x');
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, diverted, template_id, template_name)
       VALUES ('op-x', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 200, 480000, 0, 0, 0, 'x', 'Operation X')`,
    ).run();
    const tables = ['career', 'ledger', 'logbook'];
    const before = tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 17), FIXED_NOW)).toBe(17);
    expect(tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM special_op').get()).toEqual({ n: 0 });
    db.close();
  });

  it('version 18 only adds the logbook pickup_code column; nothing that existed changes shape', () => {
    const v18 = MIGRATIONS[17]!;
    expect(v18).toMatchObject({ version: 18, name: 'logbook_pickup' });
    expect(v18.sql).not.toMatch(/(DROP|RENAME|UPDATE|DELETE|INSERT|CREATE)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 17), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 18), FIXED_NOW)).toBe(18);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(t === 'logbook' ? [...cols, 'pickup_code'] : cols);
    db.close();
  });

  it('upgrades a v17 database with a career, ledger, a logbook row and an op to v18: every row kept, pickup_code NULL', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 17), FIXED_NOW);
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 90000, 22, 10000, 0, 5)').run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, diverted, template_id, template_name)
       VALUES ('job-x', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 200, 480000, 0, 0, 0, NULL, NULL)`,
    ).run();
    db.prepare("INSERT INTO special_op VALUES ('c1', 'op-a', 1, 5)").run();
    const before = ['career', 'ledger', 'special_op'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    const logBefore = db.prepare('SELECT * FROM logbook').all() as Record<string, unknown>[];
    expect(runMigrations(db, MIGRATIONS.slice(0, 18), FIXED_NOW)).toBe(18);
    expect(['career', 'ledger', 'special_op'].map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(logBefore.map((r) => ({ ...r, pickup_code: null })));
    db.close();
  });

  it('version 19 only adds the career_identity mode column (default normal) and the logbook mode column; nothing else changes shape', () => {
    const v19 = MIGRATIONS[18]!;
    expect(v19).toMatchObject({ version: 19, name: 'career_mode' });
    expect(v19.sql).not.toMatch(/(DROP|RENAME|UPDATE|DELETE|INSERT|CREATE)/i);
    // The column default must match content's existing-career default (Normal) [D].
    expect(v19.sql).toContain(`DEFAULT '${CAREER_MODE_DEFAULTS.existingCareer}'`);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 18), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 19), FIXED_NOW)).toBe(19);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(t === 'logbook' || t === 'career_identity' ? [...cols, 'mode'] : cols);
    db.close();
  });

  it('upgrades a v18 database with an identity, ledger and a logbook row to v19: every row kept, the career reads Normal, logbook mode NULL', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 18), FIXED_NOW);
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7)",
    ).run();
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 90000, 22, 10000, 0, 5)').run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, pickup_code)
       VALUES ('job-x', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 200, 480000, 0, 0, 'ZPPP')`,
    ).run();
    const before = ['career', 'ledger'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    const identityBefore = db.prepare('SELECT * FROM career_identity').all() as Record<string, unknown>[];
    const logBefore = db.prepare('SELECT * FROM logbook').all() as Record<string, unknown>[];
    expect(runMigrations(db, MIGRATIONS.slice(0, 19), FIXED_NOW)).toBe(19);
    expect(['career', 'ledger'].map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(db.prepare('SELECT * FROM career_identity').all()).toEqual(identityBefore.map((r) => ({ ...r, mode: 'normal' })));
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(logBefore.map((r) => ({ ...r, mode: null })));
    db.close();
  });

  it('every shipped migration (v1-v31) is pinned: its SQL is unchanged', () => {
    const pinned = [
      '2146b3b5cf5e8eb34d19f444f71b286eda3f17e49740b8138368fe89022ae8fa',
      'f4665da8061f1505af8c5c3db5765a30de8252eb29e37a443cc04a71f968a62d',
      'ad086562450eb3e74fbcec52ed1a961c43c2e95a592c5669e2d40a910566fe2f',
      'ac2de91d5672e3520ca8420dd5a31aed397ce05813b613231fe585dd93667cde',
      '8f8bdb7827246d3436360b798c9dd602a2b4420e9196d7ccd18c7e7dbff43b55',
      'b3a6b3ff2d4eb9f2435af5a6761e3bc04be92d256aa39cb5de63c946655ee74f',
      '50dcc3c8b04648061d95b7056f4940bb3adc39a9114bbd082b0aea396b8e2d2c',
      '67b9eb0ed9564b558a1e91a3d44ee4e28697fdf177a627995584d0c900f83385',
      '4f1b288b9430d47c9324a7811c5d3bbe59bcab6a3c6aa4e1ad8e9a7d7be07a86',
      // v10 reward_cards (shipped in b5017dd).
      '93924edd51fcf87c12adb5507db443b99ff981740c87d4644eb539d9719d6986',
      // v11 pager (shipped in b696aba).
      'bfc09342472cafbf0f471b05ce26c905312f7f25aa2e55381218627d53bf9b30',
      // v12 journey and achievements (shipped in ec8c625).
      '342f42bb0e0f39c1b76081f81de4e970cc2f05c1e409b101670a99e2efaa440e',
      // v13 logbook modifier columns (shipped in 0987c18).
      '598c19253119bb564ab9a53e25a11c6cec85982ce2503a4961251107ef6ed42a',
      // v14 modifier_explainer_seen (shipped in 68e2133).
      'e207fbcd0073e7713122ef495ab59ab7b05424a2e4acd0f00424a3b74c7ac9ef',
      // v15 logbook divert columns (shipped in f413eac).
      '1f961f9484f739f02218e8e5526eed9a25231eae5e4bdc111b21e9dc9d995886',
      // v16 logbook template columns (shipped in ef15666).
      '662001c9c50e6de1fcf6c92326043f42d07bc5ec3895a25f37b6d21ca14d1961',
      // v17 special_op (shipped in 12df73d).
      'e10b933fd7cd8252fe392eb590018e44734f45c7eca4840e62cf5422ad34060c',
      // v18 logbook_pickup (shipped in 5d1095a).
      'b0cf3c2c55baac29d7ebe39ff568e80c085adaeedabacf234acca2897d3e5777',
      // v19 career_mode (shipped in b37ecb1).
      'a1eff40bb763872b3e3b742f31ba589906a9415c79d3738cbfc3f060a4933c9e',
      // v20 logbook_radar (shipped in 35b94c2).
      '43b4a7d4ac4a9e5ec0079420cd6d1f6bd1f01352dc62af4a1e70fe6fb317c54f',
      // v21 logbook_heat_call (shipped in 40600cb).
      'd02ea52c828ab746e7e55d35821f56b807e8273c61ea7fe406d5ab6f3c6b3aa2',
      // v22 discovered_airport (shipped in 46d0efb).
      'fb4f405a9beb548df2f818dad3932aa585616034712937c4b382c60d6f5dd659',
      // v23 crew (M6), v24 influence (M5) and v25 rivals (M5), on master before trade_cargo (v26) merged.
      '286b3bd9d0d523a777a7aa0fa55c269490ea06867a49108b7cc85f68ef89815f',
      '384fceb52cd86e4c06d4c423e864d0639f71b5dc1f3effeb57caeb4a0007eacd',
      'b548b4c058e8dabb106c18d451051bc717878206b46e59f96a38ced26f1813cc',
      // v26 trade_cargo (M4 item 3, merged in f995e36).
      '439e25dd84d7ddb747b916fb5f176ce4aad3a091de0d4eb1329894c242ee2170',
      // v27 turf_wars (M5 item 3b, merged in a5444d7).
      '925c145701ea5833ede4c3ca01f674e7b877da61faec8d18e08699b5f758daf2',
      // v28 crew_runs (M6 item 3, merged in c11807b).
      '97f4474c362e77f7bab74f33310f280663f1b860344c3d30ce88f31518ecb1bd',
      // v29 labs (M7 item 1, merged in 42abf35).
      'd6c0c84e4035aca02688cc8fa48b88fd6dc9c3b00ef8a584e2566c601f0002f9',
      // v30 rival_hits (M5 item 4, merged in 4aa0479).
      '4ce8b6928a11ed863ebe96f5151d135ead8bc097553b1eae34be89dff97d1ca4',
      // v31 logbook_hit (M5 hits nit, merged in e038549).
      '865f6bec453482866d3496323b9e2ba40a3add106e5615a8b9b33441a0dfc668',
    ];
    expect(MIGRATIONS.slice(0, 31).map((m) => createHash('sha256').update(m.sql).digest('hex'))).toEqual(pinned);
  });

  it('version 20 only adds the logbook radar_site and radar_result columns; nothing else changes shape', () => {
    const v20 = MIGRATIONS[19]!;
    expect(v20).toMatchObject({ version: 20, name: 'logbook_radar' });
    expect(v20.sql).not.toMatch(/(DROP|RENAME|UPDATE|DELETE|INSERT|CREATE)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 19), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 20), FIXED_NOW)).toBe(20);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(t === 'logbook' ? [...cols, 'radar_site', 'radar_result'] : cols);
    db.close();
  });

  it('upgrades a v19 database with an identity, ledger and a logbook row to v20: every row kept, radar columns NULL', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 19), FIXED_NOW);
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at, mode) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7, 'challenging')",
    ).run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, mode)
       VALUES ('job-x', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 200, 480000, 0, 0, 'challenging')`,
    ).run();
    const before = ['career_identity', 'ledger'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    const logBefore = db.prepare('SELECT * FROM logbook').all() as Record<string, unknown>[];
    expect(runMigrations(db, MIGRATIONS.slice(0, 20), FIXED_NOW)).toBe(20);
    expect(['career_identity', 'ledger'].map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(logBefore.map((r) => ({ ...r, radar_site: null, radar_result: null })));
    db.close();
  });

  it('version 21 only adds the logbook heat_call_from column; nothing else changes shape', () => {
    const v21 = MIGRATIONS[20]!;
    expect(v21).toMatchObject({ version: 21, name: 'logbook_heat_call' });
    expect(v21.sql).not.toMatch(/(DROP|RENAME|UPDATE|DELETE|INSERT|CREATE)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 20), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 21), FIXED_NOW)).toBe(21);
    expect(tableNames(db)).toEqual(before);
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(t === 'logbook' ? [...cols, 'heat_call_from'] : cols);
    db.close();
  });

  it('upgrades a v20 database with an identity, ledger and a logbook row to v21: every row kept, heat_call_from NULL', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 20), FIXED_NOW);
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at, mode) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7, 'challenging')",
    ).run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, mode, radar_site, radar_result)
       VALUES ('job-x', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 200, 480000, 0, 0, 'challenging', 'ZBIG', 'clean')`,
    ).run();
    const before = ['career_identity', 'ledger'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    const logBefore = db.prepare('SELECT * FROM logbook').all() as Record<string, unknown>[];
    expect(runMigrations(db, MIGRATIONS.slice(0, 21), FIXED_NOW)).toBe(21);
    expect(['career_identity', 'ledger'].map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(logBefore.map((r) => ({ ...r, heat_call_from: null })));
    db.close();
  });

  it('version 22 only adds the discovered_airport table; nothing else changes shape', () => {
    const v22 = MIGRATIONS[21]!;
    expect(v22).toMatchObject({ version: 22, name: 'discovered_airport' });
    expect(v22.sql).not.toMatch(/(DROP|RENAME|UPDATE|DELETE|INSERT|ALTER)/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 21), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 22), FIXED_NOW)).toBe(22);
    expect(tableNames(db)).toEqual([...before, 'discovered_airport'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'discovered_airport')).toEqual(['career_id', 'code', 'first_at']);
    db.close();
  });

  it('upgrades a v21 database with an identity, ledger and a logbook row to v22: every row kept, no landings', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 21), FIXED_NOW);
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at, mode) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7, 'normal')",
    ).run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents)
       VALUES ('job-x', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 200, 480000, 0, 0)`,
    ).run();
    const before = ['career_identity', 'ledger', 'logbook'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 22), FIXED_NOW)).toBe(22);
    expect(['career_identity', 'ledger', 'logbook'].map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM discovered_airport').get()).toEqual({ n: 0 });
    db.close();
  });

  it('version 23 (M6 crew) only creates the crew_member and crew_draw tables; every v22 row is kept', () => {
    const v23 = MIGRATIONS[22]!;
    expect(v23).toMatchObject({ version: 23, name: 'crew' });
    // Whole words: the crew_draw table's updated_at column is not an UPDATE.
    expect(v23.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT|ALTER)\b/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 22), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    const ledgerBefore = db.prepare('SELECT * FROM ledger').all();
    expect(runMigrations(db, MIGRATIONS.slice(0, 23), FIXED_NOW)).toBe(23);
    expect(tableNames(db)).toEqual([...before, 'crew_draw', 'crew_member'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(db.prepare('SELECT * FROM ledger').all()).toEqual(ledgerBefore);
    expect(columns(db, 'crew_member')).toEqual([
      'id',
      'career_id',
      'rank',
      'role',
      'name',
      'nickname',
      'bio',
      'skill',
      'loyalty',
      'station_code',
      'station_continent',
      'recruit_cost_cents',
      'hired_at',
      'fired_at',
    ]);
    expect(columns(db, 'crew_draw')).toEqual(['career_id', 'rank', 'counter', 'updated_at']);
    db.close();
  });

  it('version 24 (M5 territory) only creates the influence table; existing rows kept', () => {
    const v24 = MIGRATIONS[23]!;
    expect(v24).toMatchObject({ version: 24, name: 'influence' });
    expect(v24.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT|ALTER)\b/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 23), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    const ledgerBefore = db.prepare('SELECT * FROM ledger').all();
    expect(runMigrations(db, MIGRATIONS.slice(0, 24), FIXED_NOW)).toBe(24);
    expect(tableNames(db)).toEqual([...before, 'influence'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'influence')).toEqual(['career_id', 'airport_code', 'faction_id', 'value', 'as_of_ms', 'grace_until_ms']);
    expect(db.prepare('SELECT * FROM ledger').all()).toEqual(ledgerBefore);
    db.close();
  });

  it('version 25 (M5 rival AI) only creates the rival_state and rival_clock tables; every v24 row is kept', () => {
    const v25 = MIGRATIONS[24]!;
    expect(v25).toMatchObject({ version: 25, name: 'rivals' });
    expect(v25.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT|ALTER)\b/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 24), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare("INSERT INTO influence (career_id, airport_code, faction_id, value, as_of_ms, grace_until_ms) VALUES ('c-1', 'ZAAA', 'player', 12.5, 1, 2)").run();
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    const rowsBefore = ['ledger', 'influence'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 25), FIXED_NOW)).toBe(25);
    expect(tableNames(db)).toEqual([...before, 'rival_clock', 'rival_state'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(['ledger', 'influence'].map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(rowsBefore);
    expect(columns(db, 'rival_state')).toEqual(['career_id', 'rival_id', 'attitude', 'active_since_ms']);
    expect(columns(db, 'rival_clock')).toEqual(['career_id', 'last_tick_minute', 'saved_at']);
    db.close();
  });

  it('version 26 (M4 trade cargo) only adds the trade cargo tables and the logbook cargo_kg column; nothing else changes shape', () => {
    const v26 = MIGRATIONS[25]!;
    expect(v26).toMatchObject({ version: 26, name: 'trade_cargo' });
    // Additive only: new tables and one ALTER TABLE ... ADD COLUMN.
    expect(v26.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT)\b/i);
    expect(v26.sql.match(/ALTER TABLE/gi)).toHaveLength(1);
    expect(v26.sql).toMatch(/ALTER TABLE logbook ADD COLUMN cargo_kg REAL;/);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 25), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 26), FIXED_NOW)).toBe(26);
    expect(tableNames(db)).toEqual([...before, 'cargo_hold', 'cargo_stash', 'market_purchase'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(t === 'logbook' ? [...cols, 'cargo_kg'] : cols);
    expect(columns(db, 'cargo_hold')).toEqual(['career_id', 'owned_aircraft_id', 'commodity_id', 'units', 'cost_cents', 'updated_at']);
    expect(columns(db, 'cargo_stash')).toEqual(['career_id', 'code', 'commodity_id', 'units', 'cost_cents', 'updated_at']);
    expect(columns(db, 'market_purchase')).toEqual(['career_id', 'code', 'date_utc', 'tier', 'units']);
    db.close();
  });

  it('upgrades a v25 database with an identity, ledger, a logbook row and a landing to v26: every row kept, no cargo', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 25), FIXED_NOW);
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at, mode) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7, 'normal')",
    ).run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents)
       VALUES ('job-x', 'completed', 'ZAAA', 'ZBBB', 1, 42, 1, 2, 200, 480000, 0, 0)`,
    ).run();
    db.prepare("INSERT INTO discovered_airport (career_id, code, first_at) VALUES ('c-1', 'ZCCC', 3)").run();
    const tables = ['career_identity', 'ledger', 'logbook', 'discovered_airport'];
    const before = tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 26), FIXED_NOW)).toBe(26);
    const after = tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    // The old logbook row reads cargo_kg NULL (written before the column).
    expect(after).toEqual(before.map((rows, i) => (tables[i] === 'logbook' ? (rows as object[]).map((r) => ({ ...r, cargo_kg: null })) : rows)));
    for (const t of ['cargo_hold', 'cargo_stash', 'market_purchase']) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });
    db.close();
  });

  it('version 27 (M5 turf wars) creates turf_war and appends a nullable last_attack_ms to rival_state; every v26 row is kept', () => {
    const v27 = MIGRATIONS[26]!;
    expect(v27).toMatchObject({ version: 27, name: 'turf_wars' });
    expect(v27.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT)\b/i);
    // The only ALTER appends one column.
    expect(v27.sql.match(/\bALTER\b/gi)).toHaveLength(1);
    expect(v27.sql).toMatch(/ALTER TABLE rival_state ADD COLUMN last_attack_ms INTEGER;/);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 26), FIXED_NOW);
    db.prepare("INSERT INTO rival_state (career_id, rival_id, attitude, active_since_ms) VALUES ('c-1', 'rival.x', 42.5, 7)").run();
    db.prepare("INSERT INTO rival_clock (career_id, last_tick_minute, saved_at) VALUES ('c-1', 99, 8)").run();
    db.prepare("INSERT INTO influence (career_id, airport_code, faction_id, value, as_of_ms, grace_until_ms) VALUES ('c-1', 'ZAAA', 'rival.x', 60, 1, 2)").run();
    db.prepare("INSERT INTO cargo_stash (career_id, code, commodity_id, units, cost_cents, updated_at) VALUES ('c-1', 'ZAAA', 't1-herb-bales', 5, 500, 3)").run();
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    const kept = ['rival_clock', 'influence', 'cargo_stash'];
    const rowsBefore = kept.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 27), FIXED_NOW)).toBe(27);
    expect(tableNames(db)).toEqual([...before, 'turf_war'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(t === 'rival_state' ? [...cols, 'last_attack_ms'] : cols);
    expect(db.prepare('SELECT * FROM rival_state').all()).toEqual([{ career_id: 'c-1', rival_id: 'rival.x', attitude: 42.5, active_since_ms: 7, last_attack_ms: null }]);
    expect(kept.map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(rowsBefore);
    expect(columns(db, 'turf_war')).toEqual(['career_id', 'rival_id', 'airport_code', 'started_at_ms', 'deadline_ms', 'outcome', 'resolved_at_ms', 'hardened_until_ms']);
    db.close();
  });

  it('version 28 (M6 crew runs) only creates the crew_run and crew_run_clock tables (and an index); every v27 row is kept', () => {
    const v28 = MIGRATIONS[27]!;
    expect(v28).toMatchObject({ version: 28, name: 'crew_runs' });
    expect(v28.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT|ALTER)\b/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 27), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare(
      `INSERT INTO crew_member (id, career_id, rank, role, name, nickname, bio, skill, loyalty, station_code, station_continent, recruit_cost_cents, hired_at)
       VALUES ('crew-1', 'c-1', 1, 'broker', 'N', 'K', 'B', 40, 60, 'ZAAA', NULL, 100000, 1)`,
    ).run();
    db.prepare("INSERT INTO cargo_hold (career_id, owned_aircraft_id, commodity_id, units, cost_cents, updated_at) VALUES ('c-1', 'own-1', 't1-herb-bales', 4, 40000, 1)").run();
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    const kept = ['ledger', 'crew_member', 'cargo_hold'];
    const rowsBefore = kept.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 28), FIXED_NOW)).toBe(28);
    expect(tableNames(db)).toEqual([...before, 'crew_run', 'crew_run_clock'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(kept.map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(rowsBefore);
    expect(columns(db, 'crew_run')).toEqual([
      'career_id',
      'id',
      'member_id',
      'owned_aircraft_id',
      'start_code',
      'pickup_code',
      'dest_code',
      'ferry_nm',
      'route_nm',
      'cruise_kt',
      'tier',
      'intercept_chance',
      'depart_at',
      'arrive_at',
      'status',
      'ended_at',
      'result_json',
    ]);
    expect(columns(db, 'crew_run_clock')).toEqual(['career_id', 'last_tick_ms', 'saved_at']);
    db.close();
  });

  it('version 29 (M7 labs) only adds the lab and safehouse tables; nothing else changes shape', () => {
    const v29 = MIGRATIONS[28]!;
    expect(v29).toMatchObject({ version: 29, name: 'labs' });
    // Additive only: two new tables.
    expect(v29.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT|ALTER)\b/i);
    expect(v29.sql.match(/CREATE TABLE/gi)).toHaveLength(2);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 28), FIXED_NOW);
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    expect(runMigrations(db, MIGRATIONS.slice(0, 29), FIXED_NOW)).toBe(29);
    expect(tableNames(db)).toEqual([...before, 'lab', 'safehouse'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(columns(db, 'lab')).toEqual(['career_id', 'lab_id', 'line', 'tier', 'code', 'status', 'period_start_ms', 'carry_units', 'invested_cents', 'built_at_ms', 'updated_at']);
    expect(columns(db, 'safehouse')).toEqual(['career_id', 'safehouse_id', 'code', 'country', 'price_cents', 'bought_at_ms']);
    db.close();
  });

  it('upgrades a v28 database with an identity, ledger, a stash, a turf war and a crew run to v29: every row kept, no labs', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 28), FIXED_NOW);
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at, mode) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7, 'normal')",
    ).run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 480_000, 'job-x');
    db.prepare("INSERT INTO cargo_stash (career_id, code, commodity_id, units, cost_cents, updated_at) VALUES ('c-1', 'ZAAA', 't1-herb-bales', 3, 120000, 5)").run();
    db.prepare("INSERT INTO turf_war (career_id, rival_id, airport_code, started_at_ms, deadline_ms) VALUES ('c-1', 'rival.x', 'ZAAA', 1, 2)").run();
    db.prepare(
      `INSERT INTO crew_run (career_id, id, member_id, owned_aircraft_id, start_code, pickup_code, dest_code, ferry_nm, route_nm, cruise_kt, tier, intercept_chance, depart_at, arrive_at, status)
       VALUES ('c-1', 'run-1', 'crew-1', 'own-1', 'ZAAA', 'ZAAA', 'ZBBB', 0, 120, 110, 1, 0.1, 1, 2, 'inFlight')`,
    ).run();
    db.prepare("INSERT INTO crew_run_clock (career_id, last_tick_ms, saved_at) VALUES ('c-1', 1, 1)").run();
    const tables = ['career_identity', 'ledger', 'cargo_stash', 'turf_war', 'crew_run', 'crew_run_clock'];
    const before = tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 29), FIXED_NOW)).toBe(29);
    expect(tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    for (const t of ['lab', 'safehouse']) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });
    db.close();
  });

  it('version 30 (M5 hits) only creates the rival_hit table; every v29 row is kept; a round trip through the store', () => {
    const v30 = MIGRATIONS[29]!;
    expect(v30).toMatchObject({ version: 30, name: 'rival_hits' });
    expect(v30.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT|ALTER)\b/i);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 29), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 1_500_000, 'job-x');
    db.prepare("INSERT INTO rival_state (career_id, rival_id, attitude, active_since_ms, last_attack_ms) VALUES ('c-1', 'rival.copperhead', 42.5, 7, NULL)").run();
    db.prepare("INSERT INTO influence (career_id, airport_code, faction_id, value, as_of_ms, grace_until_ms) VALUES ('c-1', 'ZAAA', 'rival.copperhead', 60, 1, 2)").run();
    const before = tableNames(db);
    const beforeColumns = before.map((t) => [t, columns(db, t)] as const);
    const kept = ['ledger', 'rival_state', 'influence'];
    const rowsBefore = kept.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    expect(runMigrations(db, MIGRATIONS.slice(0, 30), FIXED_NOW)).toBe(30);
    expect(tableNames(db)).toEqual([...before, 'rival_hit'].sort());
    for (const [t, cols] of beforeColumns) expect(columns(db, t), t).toEqual(cols);
    expect(kept.map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(rowsBefore);
    expect(columns(db, 'rival_hit')).toEqual(['career_id', 'rival_id', 'rank', 'target_name', 'job_id', 'completed_at_ms']);
    // Round trip: a save's hits are read back; a rank is written once (the first row stands).
    const world = { careerId: 'c-1', lastTickMinute: null, rivals: [], wars: [], hardened: [] };
    const soldier = { rivalId: 'rival.copperhead', rank: 'soldier' as const, targetName: 'Dale Pruett', jobId: 'job-1', atMs: 100 };
    saveRivalWorld(db, world, [], 100, { hits: [soldier] });
    saveRivalWorld(db, world, [], 200, { hits: [{ ...soldier, targetName: 'Other', jobId: 'job-2', atMs: 200 }, { ...soldier, rank: 'lieutenant', targetName: 'June Halvorsen', jobId: 'job-3', atMs: 300 }] });
    expect(loadRivalHits(db, 'c-1')).toEqual([soldier, { ...soldier, rank: 'lieutenant', targetName: 'June Halvorsen', jobId: 'job-3', atMs: 300 }]);
    expect(loadRivalHits(db, 'c-2')).toEqual([]);
    // A row with an unknown rank (hand-edited) is skipped.
    db.prepare("INSERT INTO rival_hit VALUES ('c-1', 'rival.copperhead', 'janitor', 'X', 'job-9', 400)").run();
    expect(loadRivalHits(db, 'c-1')).toHaveLength(2);
    db.close();
  });

  it('version 31 (M5 hits nit) only adds the logbook hit columns; older rows read without a hit; a round trip through the store', () => {
    const v31 = MIGRATIONS[30]!;
    expect(v31).toMatchObject({ version: 31, name: 'logbook_hit' });
    // Additive only: four new nullable logbook columns.
    expect(v31.sql).not.toMatch(/\b(DROP|RENAME|UPDATE|DELETE|INSERT|CREATE)\b/i);
    expect(v31.sql.match(/ALTER TABLE logbook ADD COLUMN/gi)).toHaveLength(4);
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 30), FIXED_NOW);
    const entry: LogbookEntry = {
      jobId: 'ZORG-4-h0-ZN06',
      outcome: 'completed',
      originCode: 'ZORG',
      destinationCode: 'ZN06',
      tier: 2,
      distanceNm: 120,
      acceptedAtMs: 1,
      takeoffAtMs: 2,
      landingAtMs: 3,
      stopAtMs: 4,
      endedAtMs: 5,
      landingGrade: 'smooth',
      timeGrade: null,
      fuelGrade: null,
      vsFpm: 120,
      xp: 300,
      payoutUsd: 15_000,
      debtRepaidUsd: 0,
      crashCause: null,
      crashPenaltyUsd: 0,
      cargoKg: 0,
    };
    // A row written at v30 (no hit columns yet).
    db.prepare(
      `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, takeoff_at, landing_at, stop_at, ended_at,
         xp, payout_cents, debt_repaid_cents, crash_penalty_cents, cargo_kg) VALUES ('old-1', 'completed', 'ZAAA', 'ZBBB', 1, 50, 1, 2, 3, 4, 5, 10, 1000, 0, 0, 60)`,
    ).run();
    const before = tableNames(db);
    const oldRows = db.prepare('SELECT * FROM logbook').all() as Record<string, unknown>[];
    expect(runMigrations(db, MIGRATIONS.slice(0, 31), FIXED_NOW)).toBe(31);
    expect(tableNames(db)).toEqual(before);
    expect(db.prepare('SELECT * FROM logbook').all()).toEqual(
      oldRows.map((r) => ({ ...r, hit_rival_name: null, hit_rank: null, hit_target_name: null, hit_no_effect: null })),
    );
    const hit = { rivalName: 'The Copperhead Union', rank: 'soldier' as const, targetName: 'Dale Pruett' };
    appendLogbook(db, { ...entry, hit });
    appendLogbook(db, { ...entry, jobId: 'ZORG-5-h0-ZN05', hit, hitNoEffect: true });
    // hitNoEffect without a hit is meaningless: not stored.
    appendLogbook(db, { ...entry, jobId: 'plain-1', hitNoEffect: true });
    const [plain, stale, done, old] = listLogbook(db, 10);
    expect(done).toMatchObject({ jobId: 'ZORG-4-h0-ZN06', hit });
    expect(done!.hitNoEffect).toBeUndefined();
    expect(stale).toMatchObject({ jobId: 'ZORG-5-h0-ZN05', hit, hitNoEffect: true });
    for (const r of [plain!, old!]) {
      expect(r.hit).toBeUndefined();
      expect(r.hitNoEffect).toBeUndefined();
    }
    expect(db.prepare('SELECT job_id, hit_rank, hit_no_effect FROM logbook ORDER BY id').all()).toEqual([
      { job_id: 'old-1', hit_rank: null, hit_no_effect: null },
      { job_id: 'ZORG-4-h0-ZN06', hit_rank: 'soldier', hit_no_effect: 0 },
      { job_id: 'ZORG-5-h0-ZN05', hit_rank: 'soldier', hit_no_effect: 1 },
      { job_id: 'plain-1', hit_rank: null, hit_no_effect: null },
    ]);
    // A row with a rank this version doesn't know (hand-edited) reads without a hit.
    db.prepare("UPDATE logbook SET hit_rank = 'janitor' WHERE job_id = 'ZORG-4-h0-ZN06'").run();
    expect(listLogbook(db, 10).find((r) => r.jobId === 'ZORG-4-h0-ZN06')!.hit).toBeUndefined();
    db.close();
  });

  it('upgrades a v7 database with data to v8 and keeps every row', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 7), FIXED_NOW);
    db.prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source, engine_condition) VALUES ('starter-1', 'cessna-152', 'KAAA', 7, 'starterGrant', 42)").run();
    db.prepare("INSERT INTO aircraft_catalog_mappings VALUES ('T', '', 'cessna-152', 1)").run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'tutorialReward', 50_000, 'tutorial');
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('realisticFailures', 'true', 3)").run();
    expect(runMigrations(db, MIGRATIONS.slice(0, 8), FIXED_NOW)).toBe(8);
    expect(db.prepare('SELECT id, engine_condition FROM owned_aircraft').all()).toEqual([{ id: 'starter-1', engine_condition: 42 }]);
    expect(db.prepare('SELECT title, catalog_id FROM aircraft_catalog_mappings').all()).toEqual([{ title: 'T', catalog_id: 'cessna-152' }]);
    expect(db.prepare('SELECT category, amount_cents FROM ledger').all()).toEqual([{ category: 'tutorialReward', amount_cents: 50_000 }]);
    expect(db.prepare('SELECT key, value FROM settings').all()).toEqual([{ key: 'realisticFailures', value: 'true' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM custom_aircraft').get()).toEqual({ n: 0 });
    db.close();
  });

  it('upgrades a v5 database with an owned aircraft to v6: the row is kept and every part reads 100', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 5), FIXED_NOW);
    db.prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source) VALUES ('starter-1', 'cessna-152', 'KAAA', 7, 'starterGrant')").run();
    db.prepare("INSERT INTO aircraft_catalog_mappings VALUES ('T', '', 'cessna-152', 1)").run();
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'tutorialReward', 50_000, 'tutorial');
    expect(runMigrations(db, MIGRATIONS.slice(0, 6), FIXED_NOW)).toBe(6);
    expect(db.prepare('SELECT * FROM owned_aircraft').all()).toEqual([
      {
        id: 'starter-1',
        catalog_id: 'cessna-152',
        location_code: 'KAAA',
        acquired_at: 7,
        source: 'starterGrant',
        engine_condition: 100,
        gear_condition: 100,
        airframe_condition: 100,
      },
    ]);
    expect(db.prepare('SELECT title, catalog_id FROM aircraft_catalog_mappings').all()).toEqual([{ title: 'T', catalog_id: 'cessna-152' }]);
    expect(db.prepare('SELECT category, amount_cents FROM ledger').all()).toEqual([{ category: 'tutorialReward', amount_cents: 50_000 }]);
    db.close();
  });

  it('upgrades a v3 database with data to v4 and keeps every row', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 3), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'careerStart', 10_000, 'c-1');
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 70, 2, 10000, 0, 5)').run();
    db.prepare(
      "INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at) VALUES (1, 'c-1', 'faction.x', 'P', 'CS', 'p', 7)",
    ).run();
    db.prepare("INSERT INTO board_origin (id, last_stop_ident, refresh_counter, updated_at) VALUES (1, 'KAAA', 3, 9)").run();
    expect(runMigrations(db, MIGRATIONS.slice(0, 4), FIXED_NOW)).toBe(4);
    expect(db.prepare('SELECT ts, category, amount_cents, ref FROM ledger').all()).toEqual([{ ts: 1, category: 'careerStart', amount_cents: 10_000, ref: 'c-1' }]);
    expect(db.prepare('SELECT total_xp, level, cash_cents FROM career').all()).toEqual([{ total_xp: 70, level: 2, cash_cents: 10_000 }]);
    expect(db.prepare('SELECT career_id, faction_id FROM career_identity').all()).toEqual([{ career_id: 'c-1', faction_id: 'faction.x' }]);
    expect(db.prepare('SELECT last_stop_ident, refresh_counter FROM board_origin').all()).toEqual([{ last_stop_ident: 'KAAA', refresh_counter: 3 }]);
    // The migration itself writes no tutorial row or grant; the first launch decides (db/tutorial-store.ts).
    expect(db.prepare('SELECT COUNT(*) AS n FROM tutorial').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM pending_grants').get()).toEqual({ n: 0 });
    db.close();
  });

  it('upgrades a v2 database with data to v3 and keeps every row', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 2), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 51_200, 'job-1');
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 70, 2, 51200, 0, 5)').run();
    expect(runMigrations(db, MIGRATIONS.slice(0, 3), FIXED_NOW)).toBe(3);
    expect(db.prepare('SELECT ts, category, amount_cents, ref FROM ledger').all()).toEqual([{ ts: 1, category: 'runPayout', amount_cents: 51_200, ref: 'job-1' }]);
    expect(db.prepare('SELECT total_xp, level, cash_cents FROM career').all()).toEqual([{ total_xp: 70, level: 2, cash_cents: 51_200 }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM career_identity').get()).toEqual({ n: 0 });
    db.close();
  });

  it('upgrades a v1 database with ledger rows to the latest version and keeps every row', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS.slice(0, 1), FIXED_NOW);
    db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(1, 'runPayout', 51_200, 'job-1');
    expect(runMigrations(db, MIGRATIONS, FIXED_NOW)).toBe(MIGRATIONS.length);
    expect(db.prepare('SELECT ts, category, amount_cents, ref FROM ledger').all()).toEqual([
      { ts: 1, category: 'runPayout', amount_cents: 51_200, ref: 'job-1' },
    ]);
    expect(columns(db, 'logbook')).toEqual([
      'id',
      'job_id',
      'outcome',
      'origin_code',
      'destination_code',
      'tier',
      'distance_nm',
      'accepted_at',
      'takeoff_at',
      'landing_at',
      'stop_at',
      'ended_at',
      'landing_grade',
      'time_grade',
      'fuel_grade',
      'vs_fpm',
      'xp',
      'payout_cents',
      'debt_repaid_cents',
      'crash_cause',
      'crash_penalty_cents',
      // v13 (M3 modifiers)
      'modifier_id',
      'modifier_result',
      'modifier_reason',
      // v15 (M3 divert calls)
      'diverted',
      'original_destination_code',
      // v16 (M3 scripted operations)
      'template_id',
      'template_name',
      // v18 (M3 Pickup Runs)
      'pickup_code',
      // v19 (M3 career mode)
      'mode',
      // v20 (M3 radar heat)
      'radar_site',
      'radar_result',
      // v21 (M3 heat call)
      'heat_call_from',
      'cargo_kg',
      // v31 (M5 hits)
      'hit_rival_name',
      'hit_rank',
      'hit_target_name',
      'hit_no_effect',
    ]);
    db.close();
  });
});

describe('openPlayerDb (file on disk)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-test-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates player.db (and missing folders) and reports OK with the schema version', () => {
    const file = join(dir, 'nested', 'player.db');
    const first = openPlayerDb(file);
    expect(first.status).toEqual({ ok: true, schemaVersion: MIGRATIONS.length, path: file });
    first.db?.close();

    const second = openPlayerDb(file);
    expect(second.status.ok).toBe(true);
    second.db?.close();
  });

  it('reports an error status instead of throwing when the file is not a database', () => {
    const file = join(dir, 'player.db');
    writeFileSync(file, 'this is not a sqlite file, just junk bytes '.repeat(20));
    const result = openPlayerDb(file);
    expect(result.db).toBeNull();
    expect(result.status.ok).toBe(false);
    if (!result.status.ok) expect(result.status.error).toMatch(/not a database|file is not/i);
  });
});
