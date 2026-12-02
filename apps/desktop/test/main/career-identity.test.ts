import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FACTIONS, PORTRAITS } from '@smuggler/content';
import { cumulativeXpToReach, LEDGER_CATEGORIES } from '@smuggler/engine';
import { IPC_CHANNELS, type CareerCreateInput, type CareerCreateResult, type CareerIdentity } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerCareerIpc } from '../../src/main/db/career-ipc';
import { boardCareerOf, changeCareerMode, createCareer, createCareerIdentity, loadCareerIdentity, setCareerMode } from '../../src/main/db/career-identity';
import { loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { openPlayerDb } from '../../src/main/db/player-db';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';

const INPUT: CareerCreateInput = { factionId: FACTIONS[1].id, mode: 'normal', pilotName: 'Sam Rivera', callsign: 'NIGHTJAR', portraitId: PORTRAITS[2].id };
const T = Date.UTC(2026, 10, 30, 12, 0, 0);
/** Total XP of the M1 save below: exactly level 4. */
const XP = cumulativeXpToReach(4);

let dir: string;
let file: string;
const open: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-identity-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function launch(): Database.Database {
  const opened = openPlayerDb(file);
  if (!opened.db) throw new Error('player.db failed to open');
  open.push(opened.db);
  return opened.db;
}

function ledgerRows(db: Database.Database) {
  return db.prepare('SELECT ts, category, amount_cents, ref FROM ledger ORDER BY id').all();
}

describe('career identity (migration 3)', () => {
  it('a new save has no identity; creation writes it once and it survives a restart', () => {
    const db = launch();
    expect(loadCareerIdentity(db)).toBeNull();
    const out = createCareerIdentity(db, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0 });
    const expected: CareerIdentity = { ...INPUT, careerId: 'uuid-1', createdAtMs: T };
    expect(out).toEqual({ ok: true, identity: expected });
    db.close();
    expect(loadCareerIdentity(launch())).toEqual(expected);
  });

  it('a second create is rejected and changes nothing (the faction is write-once)', () => {
    const db = launch();
    createCareerIdentity(db, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 50_000 });
    const before = { identity: loadCareerIdentity(db), ledger: ledgerRows(db) };
    const second = createCareerIdentity(db, { ...INPUT, factionId: FACTIONS[3].id }, { careerId: 'uuid-2', nowMs: T + 1, startingCashCents: 50_000 });
    expect(second).toEqual({ ok: false, reason: 'alreadyExists' });
    expect({ identity: loadCareerIdentity(db), ledger: ledgerRows(db) }).toEqual(before);
    expect(loadCareerIdentity(db)?.factionId).toBe(FACTIONS[1].id);
  });

  it('the table allows exactly one row, even written directly', () => {
    const db = launch();
    createCareerIdentity(db, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0 });
    expect(() =>
      db.prepare("INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at) VALUES (2, 'x', 'f', 'n', 'c', 'p', 0)").run(),
    ).toThrow(/CHECK/);
  });

  it('a careerStart grant row only when the starting cash is non-zero', () => {
    const zero = launch();
    createCareerIdentity(zero, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0 });
    expect(ledgerRows(zero)).toEqual([]);
    zero.close();
    rmSync(file);
    for (const side of ['-wal', '-shm']) rmSync(`${file}${side}`, { force: true });

    const granted = launch();
    createCareerIdentity(granted, INPUT, { careerId: 'uuid-2', nowMs: T, startingCashCents: 50_000 });
    expect(ledgerRows(granted)).toEqual([{ ts: T, category: LEDGER_CATEGORIES.careerStart, amount_cents: 50_000, ref: 'uuid-2' }]);
    expect(replayLedgerFromDb(granted)).toEqual({ cashUsd: 500, crashDebtUsd: 0, unknownCategories: [] });
    expect(loadCareer(granted).issues).toEqual([]);
  });

  it('atomic: when the grant write fails, the identity is not written either', () => {
    const db = launch();
    // A fractional cent amount makes appendLedger throw inside the transaction.
    expect(() => createCareerIdentity(db, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0.5 })).toThrow(RangeError);
    expect(loadCareerIdentity(db)).toBeNull();
    expect(ledgerRows(db)).toEqual([]);
    // createCareer (the app's path) reports it instead of throwing, and doesn't call onCreated.
    const onCreated = vi.fn();
    expect(createCareer(db, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0.5 }, onCreated)).toMatchObject({ ok: false, reason: 'error' });
    expect(onCreated).not.toHaveBeenCalled();
    expect(loadCareerIdentity(db)).toBeNull();
  });

  it('createCareer: dbUnavailable without player.db; onCreated gets the identity and grant once', () => {
    const onCreated = vi.fn();
    expect(createCareer(null, INPUT, { careerId: 'u', nowMs: T, startingCashCents: 0 }, onCreated)).toEqual({ ok: false, reason: 'dbUnavailable' });
    const db = launch();
    const ok = createCareer(db, INPUT, { careerId: 'u', nowMs: T, startingCashCents: 1_000 }, onCreated);
    expect(ok.ok).toBe(true);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith({ ...INPUT, careerId: 'u', createdAtMs: T }, 1_000);
    expect(createCareer(db, INPUT, { careerId: 'v', nowMs: T, startingCashCents: 1_000 }, onCreated)).toEqual({ ok: false, reason: 'alreadyExists' });
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('the mode (M3 task 4a): stored at creation, switchable, survives a restart; nothing else changes', () => {
    const db = launch();
    const created = createCareerIdentity(db, { ...INPUT, mode: 'challenging' }, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0 });
    expect(created).toMatchObject({ ok: true, identity: { mode: 'challenging' } });
    expect(loadCareerIdentity(db)?.mode).toBe('challenging');
    const ledgerBefore = ledgerRows(db);
    expect(setCareerMode(db, 'normal')).toEqual({ ...INPUT, mode: 'normal', careerId: 'uuid-1', createdAtMs: T });
    expect(ledgerRows(db)).toEqual(ledgerBefore);
    db.close();
    expect(loadCareerIdentity(launch())?.mode).toBe('normal');
  });

  it('changeCareerMode: validates the untrusted mode; no career, no db and success are reported; onChanged only on success', () => {
    const onChanged = vi.fn();
    expect(changeCareerMode(null, 'normal', onChanged)).toEqual({ ok: false, reason: 'dbUnavailable' });
    const db = launch();
    expect(changeCareerMode(db, 'normal', onChanged)).toEqual({ ok: false, reason: 'noCareer' });
    createCareerIdentity(db, { ...INPUT, mode: 'normal' }, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0 });
    for (const bad of ['hard', 1, null, undefined, { mode: 'normal' }]) expect(changeCareerMode(db, bad, onChanged)).toEqual({ ok: false, reason: 'invalid' });
    expect(loadCareerIdentity(db)?.mode).toBe('normal');
    expect(onChanged).not.toHaveBeenCalled();
    const ok = changeCareerMode(db, 'challenging', onChanged);
    expect(ok).toMatchObject({ ok: true, identity: { mode: 'challenging' } });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(loadCareerIdentity(db)?.mode).toBe('challenging');
  });

  it('an unknown stored mode reads as Normal (never thrown)', () => {
    const db = launch();
    createCareerIdentity(db, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0 });
    db.prepare("UPDATE career_identity SET mode = 'brutal' WHERE id = 1").run();
    expect(loadCareerIdentity(db)?.mode).toBe('normal');
  });

  it('boardCareerOf: the career id, the faction home and the faction (its region ladder)', () => {
    const identity: CareerIdentity = { ...INPUT, careerId: 'u', createdAtMs: T };
    expect(boardCareerOf(identity)).toEqual({ careerId: 'u', homeCode: FACTIONS[1].homeCode, factionId: FACTIONS[1].id });
    expect(boardCareerOf({ ...identity, factionId: 'faction.removed' })).toEqual({ careerId: 'u', homeCode: null, factionId: 'faction.removed' });
  });
});

describe('pre-M2 saves (schema v2) going through onboarding', () => {
  /** A v2 save as M1 wrote it: career totals, ledger rows, no identity. */
  function m1Save(): void {
    const v2 = new Database(file);
    runMigrations(v2, MIGRATIONS.slice(0, 2));
    const row = v2.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)');
    row.run(1, 'runPayout', 51_200, 'a'); // +512 cash
    row.run(2, 'crashPenalty', -30_000, 'b'); // −300 cash
    row.run(2, 'crashDebt', -21_200, 'b'); // +212 debt
    row.run(3, 'crashDebtRepayment', 10_000, 'c'); // −100 debt
    v2.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, 4, 21200, 11200, 3)').run(XP);
    v2.close();
  }

  it('upgrades to v3 with identical cash, debt, XP and level, and no identity (→ onboarding)', () => {
    m1Save();
    const db = launch();
    const restored = loadCareer(db);
    expect(restored.issues).toEqual([]);
    expect(restored.state.career).toEqual({ cashUsd: 212, crashDebtUsd: 112, totalXp: XP, level: 4 });
    expect(loadCareerIdentity(db)).toBeNull();
  });

  it('creating the career keeps the XP, level and every ledger row; the grant (if any) adds to cash and the cross-check', () => {
    m1Save();
    const db = launch();
    const ledgerBefore = ledgerRows(db);
    createCareerIdentity(db, INPUT, { careerId: 'uuid-1', nowMs: T, startingCashCents: 0 });
    expect(ledgerRows(db)).toEqual(ledgerBefore);
    expect(loadCareer(db).state.career).toEqual({ cashUsd: 212, crashDebtUsd: 112, totalXp: XP, level: 4 });
    db.close();

    // With a non-zero starting cash the grant is one more row, and the stored totals still agree.
    rmSync(file);
    for (const side of ['-wal', '-shm']) rmSync(`${file}${side}`, { force: true });
    m1Save();
    const db2 = launch();
    createCareerIdentity(db2, INPUT, { careerId: 'uuid-2', nowMs: T, startingCashCents: 50_000 });
    expect(ledgerRows(db2)).toEqual([...ledgerBefore, { ts: T, category: 'careerStart', amount_cents: 50_000, ref: 'uuid-2' }]);
    const after = loadCareer(db2);
    expect(after.issues).toEqual([]);
    expect(after.state.career).toEqual({ cashUsd: 712, crashDebtUsd: 112, totalXp: XP, level: 4 });
  });
});

describe('registerCareerIpc: career channels', () => {
  function register(createCareerImpl: (input: CareerCreateInput) => CareerCreateResult) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => void handlers.set(channel, listener) };
    const create = vi.fn(createCareerImpl);
    registerCareerIpc(ipc, {
      listLogbook: () => [],
      restoreBackup: () => ({ ok: false, error: 'x' }),
      startNewCareer: () => ({ ok: false, error: 'y' }),
      getIdentity: () => null,
      createCareer: create,
      setCareerMode: (raw) => (raw === 'normal' || raw === 'challenging' ? { ok: true, identity: { ...INPUT, mode: raw, careerId: 'u', createdAtMs: T } } : { ok: false, reason: 'invalid' }),
    });
    return { handlers, create };
  }

  it('career:create validates the renderer input before it reaches the host', () => {
    const { handlers, create } = register((input) => ({ ok: true, identity: { ...input, careerId: 'u', createdAtMs: T } }));
    const call = handlers.get(IPC_CHANNELS.careerCreate)!;
    expect(call({}, { ...INPUT, factionId: 'nope', extra: 'ignored' })).toEqual({ ok: false, reason: 'invalid', fields: ['factionId'] });
    expect(call({}, 'junk')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(create).not.toHaveBeenCalled();
    expect(call({}, { ...INPUT, pilotName: '  Sam  Rivera ', callsign: 'nightjar', extra: 'x' })).toMatchObject({ ok: true });
    expect(create).toHaveBeenCalledWith(INPUT); // normalised, extra fields dropped
  });

  it('career:setMode passes the raw argument to the host, which validates it', () => {
    const { handlers } = register(() => ({ ok: false, reason: 'dbUnavailable' }));
    const call = handlers.get(IPC_CHANNELS.careerSetMode)!;
    expect(call({}, 'challenging')).toMatchObject({ ok: true, identity: { mode: 'challenging' } });
    expect(call({}, 'junk')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('career:getIdentity and db:startNewCareer go to the host', () => {
    const { handlers } = register(() => ({ ok: false, reason: 'dbUnavailable' }));
    expect(handlers.get(IPC_CHANNELS.careerGetIdentity)!({})).toBeNull();
    expect(handlers.get(IPC_CHANNELS.dbStartNewCareer)!({})).toEqual({ ok: false, error: 'y' });
  });
});
