import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PREFERENCE_RULES } from '@smuggler/content';
import { IPC_CHANNELS, PREFERENCE_KEYS, type UserPreferences } from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dbSettingsStore } from '../../src/main/db/failure-store';
import { MIGRATIONS } from '../../src/main/db/migrations';
import { openPlayerDb, type PlayerDb } from '../../src/main/db/player-db';
import {
  dbKeyValueSettings,
  defaultPreferences,
  memoryKeyValueSettings,
  parsePreferencesPatch,
  preferencesFromValues,
  PreferencesService,
  snapToStep,
} from '../../src/main/preferences/preferences';
import { registerPreferencesIpc, zoomFactorOf } from '../../src/main/preferences/preferences-ipc';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';

// M8 Settings: display scale, worn look, audio, units and the update-check opt-out.

describe('preference rules (content)', () => {
  it('Display Scale is 80–150% [C], step 10 and default 100 [D]', () => {
    expect(PREFERENCE_RULES.displayScalePct).toEqual({ min: 80, max: 150, step: 10, default: 100 });
  });

  it('defaults [D]: worn look on, volume 80%, not muted, kg, update checks on [C], the tablet map on sim terrain [C]', () => {
    expect(defaultPreferences()).toEqual({
      displayScalePct: 100,
      wornLook: true,
      masterVolumePct: 80,
      audioMuted: false,
      weightUnit: 'kg',
      checkForUpdates: true,
      efbMapMode: 'simTerrain',
    } satisfies UserPreferences);
  });
});

describe('parsePreferencesPatch (prefs:set validation)', () => {
  it('accepts the Display Scale edge values 80 and 150, and rejects 79 and 151', () => {
    expect(parsePreferencesPatch({ displayScalePct: 80 })).toEqual({ displayScalePct: 80 });
    expect(parsePreferencesPatch({ displayScalePct: 150 })).toEqual({ displayScalePct: 150 });
    expect(() => parsePreferencesPatch({ displayScalePct: 79 })).toThrow(TypeError);
    expect(() => parsePreferencesPatch({ displayScalePct: 151 })).toThrow(TypeError);
  });

  it('snaps an in-range scale to the 10% step', () => {
    expect(parsePreferencesPatch({ displayScalePct: 84 })).toEqual({ displayScalePct: 80 });
    expect(parsePreferencesPatch({ displayScalePct: 85 })).toEqual({ displayScalePct: 90 });
    expect(parsePreferencesPatch({ displayScalePct: 149.9 })).toEqual({ displayScalePct: 150 });
    expect(snapToStep(146, { min: 80, max: 150, step: 10 })).toBe(150);
  });

  it('volume: 0 and 100 pass, −1 and 101 are refused, 7 snaps to 5', () => {
    expect(parsePreferencesPatch({ masterVolumePct: 0 })).toEqual({ masterVolumePct: 0 });
    expect(parsePreferencesPatch({ masterVolumePct: 100 })).toEqual({ masterVolumePct: 100 });
    expect(parsePreferencesPatch({ masterVolumePct: 7 })).toEqual({ masterVolumePct: 5 });
    expect(() => parsePreferencesPatch({ masterVolumePct: -1 })).toThrow(TypeError);
    expect(() => parsePreferencesPatch({ masterVolumePct: 101 })).toThrow(TypeError);
  });

  it('refuses non-numbers, NaN and Infinity for the numbers, and non-booleans for the toggles', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '100', null]) {
      expect(() => parsePreferencesPatch({ displayScalePct: bad })).toThrow(TypeError);
    }
    expect(() => parsePreferencesPatch({ wornLook: 'yes' })).toThrow(TypeError);
    expect(() => parsePreferencesPatch({ audioMuted: 1 })).toThrow(TypeError);
    expect(() => parsePreferencesPatch({ checkForUpdates: null })).toThrow(TypeError);
  });

  it('weight unit: kg or lb only', () => {
    expect(parsePreferencesPatch({ weightUnit: 'lb' })).toEqual({ weightUnit: 'lb' });
    expect(parsePreferencesPatch({ weightUnit: 'kg' })).toEqual({ weightUnit: 'kg' });
    expect(() => parsePreferencesPatch({ weightUnit: 'st' })).toThrow(TypeError);
  });

  it('EFB map mode (deep dive §13): simTerrain, plain or off only', () => {
    expect(parsePreferencesPatch({ efbMapMode: 'plain' })).toEqual({ efbMapMode: 'plain' });
    expect(parsePreferencesPatch({ efbMapMode: 'off' })).toEqual({ efbMapMode: 'off' });
    expect(parsePreferencesPatch({ efbMapMode: 'simTerrain' })).toEqual({ efbMapMode: 'simTerrain' });
    expect(() => parsePreferencesPatch({ efbMapMode: 'satellite' })).toThrow(TypeError);
    expect(() => parsePreferencesPatch({ efbMapMode: 3 })).toThrow(TypeError);
  });

  it('refuses unknown keys and non-objects', () => {
    expect(() => parsePreferencesPatch({ realisticFailures: true })).toThrow(/unknown preference/);
    expect(() => parsePreferencesPatch(null)).toThrow(TypeError);
    expect(() => parsePreferencesPatch([])).toThrow(TypeError);
    expect(parsePreferencesPatch({})).toEqual({});
  });
});

describe('preferencesFromValues (stored values)', () => {
  it('falls back to the default for a missing or invalid value, per key', () => {
    const p = preferencesFromValues(
      new Map<string, unknown>([
        ['displayScalePct', 500],
        ['wornLook', false],
        ['masterVolumePct', 'loud'],
        ['weightUnit', 'lb'],
        ['checkForUpdates', false],
      ]),
    );
    expect(p).toEqual({ ...defaultPreferences(), wornLook: false, weightUnit: 'lb', checkForUpdates: false });
  });

  it('EFB map mode: a stored mode is kept; an unknown one reads as the default (Sim terrain)', () => {
    expect(preferencesFromValues(new Map<string, unknown>([['efbMapMode', 'off']])).efbMapMode).toBe('off');
    expect(preferencesFromValues(new Map<string, unknown>([['efbMapMode', 'satellite']])).efbMapMode).toBe(PREFERENCE_RULES.efbMapModeDefault);
    expect(PREFERENCE_RULES.efbMapModeDefault).toBe('simTerrain');
  });
});

describe('PreferencesService on player.db', () => {
  let dir: string;
  let player: PlayerDb;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-prefs-'));
    player = openPlayerDb(join(dir, 'player.db'), { now: () => 1 });
  });
  afterEach(() => {
    player.db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses the existing settings table: no new migration (the schema is unchanged by this track)', () => {
    expect(player.status.ok).toBe(true);
    expect(player.status.schemaVersion).toBe(MIGRATIONS.length);
  });

  it('starts at the defaults, saves only the changed keys, and reloads them', () => {
    const db = player.db;
    if (!db) throw new Error('no db');
    const changes: [UserPreferences, UserPreferences][] = [];
    const service = new PreferencesService({ store: dbKeyValueSettings(db), now: () => 42, onChange: (next, prev) => changes.push([next, prev]) });
    expect(service.get()).toEqual(defaultPreferences());
    expect(service.set({ weightUnit: 'lb', displayScalePct: 120 })).toEqual({ ...defaultPreferences(), weightUnit: 'lb', displayScalePct: 120 });
    const rows = db.prepare('SELECT key, value, updated_at FROM settings ORDER BY key').all();
    expect(rows).toEqual([
      { key: 'displayScalePct', value: '120', updated_at: 42 },
      { key: 'weightUnit', value: '"lb"', updated_at: 42 },
    ]);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.[1].weightUnit).toBe('kg');
    // The same values again: nothing written, no change event.
    service.set({ weightUnit: 'lb' });
    expect(changes).toHaveLength(1);
    const reloaded = new PreferencesService({ store: dbKeyValueSettings(db), now: () => 43, onChange: () => {} });
    expect(reloaded.get().weightUnit).toBe('lb');
    expect(reloaded.get().displayScalePct).toBe(120);
  });

  it('persists the EFB map mode and reloads it', () => {
    const db = player.db;
    if (!db) throw new Error('no db');
    const service = new PreferencesService({ store: dbKeyValueSettings(db), now: () => 42, onChange: () => {} });
    expect(service.get().efbMapMode).toBe('simTerrain');
    expect(service.set({ efbMapMode: 'plain' }).efbMapMode).toBe('plain');
    expect(db.prepare("SELECT value FROM settings WHERE key = 'efbMapMode'").get()).toEqual({ value: '"plain"' });
    const reloaded = new PreferencesService({ store: dbKeyValueSettings(db), now: () => 43, onChange: () => {} });
    expect(reloaded.get().efbMapMode).toBe('plain');
  });

  it('leaves the realistic-failures setting in the same table alone', () => {
    const db = player.db;
    if (!db) throw new Error('no db');
    dbSettingsStore(db).save({ realisticFailures: true }, 5);
    new PreferencesService({ store: dbKeyValueSettings(db), now: () => 6, onChange: () => {} }).set({ audioMuted: true });
    expect(dbSettingsStore(db).load()).toEqual({ realisticFailures: true });
  });

  it('ignores an unreadable stored value', () => {
    const db = player.db;
    if (!db) throw new Error('no db');
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('wornLook', 'not json', 1)").run();
    expect(new PreferencesService({ store: dbKeyValueSettings(db), now: () => 2, onChange: () => {} }).get().wornLook).toBe(true);
  });
});

describe('memory store and IPC', () => {
  it('a memory store keeps changes for the session', () => {
    const store = memoryKeyValueSettings();
    new PreferencesService({ store, now: () => 1, onChange: () => {} }).set({ masterVolumePct: 30 });
    expect(new PreferencesService({ store, now: () => 2, onChange: () => {} }).get().masterVolumePct).toBe(30);
  });

  it('prefs:get / prefs:set validate in main', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (c, l) => handlers.set(c, l) };
    const service = new PreferencesService({ store: memoryKeyValueSettings(), now: () => 1, onChange: () => {} });
    registerPreferencesIpc(ipc, service);
    expect(handlers.get(IPC_CHANNELS.prefsGet)?.({})).toEqual(defaultPreferences());
    expect((handlers.get(IPC_CHANNELS.prefsSet)?.({}, { wornLook: false }) as UserPreferences).wornLook).toBe(false);
    expect(() => handlers.get(IPC_CHANNELS.prefsSet)?.({}, { displayScalePct: 200 })).toThrow(TypeError);
    expect(service.get().displayScalePct).toBe(100);
  });

  it('the zoom factor is the scale / 100 (80% → 0.8, 150% → 1.5)', () => {
    expect(zoomFactorOf({ displayScalePct: 80 })).toBe(0.8);
    expect(zoomFactorOf({ displayScalePct: 150 })).toBe(1.5);
  });

  it('PREFERENCE_KEYS covers every preference', () => {
    expect([...PREFERENCE_KEYS].sort()).toEqual(Object.keys(defaultPreferences()).sort());
  });
});
