/**
 * The player's app preferences (BUILD_PLAN §6 M8 "Settings": display scale,
 * worn look, audio, kg/lb units, the update-check opt-out, and the EFB map
 * mode of deep dive §13). Stored in
 * player.db's `settings` key/value table (migration 7; one key per field, no
 * new migration). Ranges and defaults come from @smuggler/content.
 */
import { defaultPreferences as contentDefaults, PREFERENCE_RULES } from '@smuggler/content';
import { isEfbMapMode, isWeightUnit, PREFERENCE_KEYS, type UserPreferences } from '@smuggler/shared';
import type Database from 'better-sqlite3';

/** Keys of the `settings` table as JSON values. Shared by the preferences and What's New. */
export interface KeyValueSettings {
  /** The stored values of these keys (absent or unreadable keys are missing from the map). */
  read(keys: readonly string[]): Map<string, unknown>;
  write(entries: readonly (readonly [string, unknown])[], atMs: number): void;
}

export function dbKeyValueSettings(db: Database.Database): KeyValueSettings {
  return {
    read: (keys) => {
      const out = new Map<string, unknown>();
      if (keys.length === 0) return out;
      const rows = db.prepare(`SELECT key, value FROM settings WHERE key IN (${keys.map(() => '?').join(', ')})`).all(...keys) as { key: string; value: string }[];
      for (const r of rows) {
        try {
          out.set(r.key, JSON.parse(r.value) as unknown);
        } catch {
          // Unreadable: treated as missing (its default).
        }
      }
      return out;
    },
    write: (entries, atMs) => {
      const up = db.prepare(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      );
      db.transaction(() => {
        for (const [key, value] of entries) up.run(key, JSON.stringify(value), atMs);
      })();
    },
  };
}

/** For a run without a healthy player.db: kept for this session only. */
export function memoryKeyValueSettings(): KeyValueSettings {
  const values = new Map<string, string>();
  return {
    read: (keys) => {
      const out = new Map<string, unknown>();
      for (const k of keys) {
        const v = values.get(k);
        if (v !== undefined) out.set(k, JSON.parse(v) as unknown);
      }
      return out;
    },
    write: (entries) => {
      for (const [key, value] of entries) values.set(key, JSON.stringify(value));
    },
  };
}

/** Every preference at its default (from content). */
export function defaultPreferences(): UserPreferences {
  return contentDefaults();
}

interface StepRule {
  min: number;
  max: number;
  step: number;
}

/** Inside [min, max], on the nearest step from min. */
export function snapToStep(v: number, rule: StepRule): number {
  const clamped = Math.min(rule.max, Math.max(rule.min, v));
  return Math.min(rule.max, rule.min + Math.round((clamped - rule.min) / rule.step) * rule.step);
}

/** A finite number within the rule's range, snapped to its step; null otherwise. */
function rangeValue(v: unknown, rule: StepRule): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= rule.min && v <= rule.max ? snapToStep(v, rule) : null;
}

/** One key's value if valid, else null. */
function validValue<K extends keyof UserPreferences>(key: K, v: unknown): UserPreferences[K] | null {
  const r = PREFERENCE_RULES;
  switch (key) {
    case 'displayScalePct':
      return rangeValue(v, r.displayScalePct) as UserPreferences[K] | null;
    case 'masterVolumePct':
      return rangeValue(v, r.masterVolumePct) as UserPreferences[K] | null;
    case 'weightUnit':
      return (isWeightUnit(v) ? v : null) as UserPreferences[K] | null;
    case 'efbMapMode':
      return (isEfbMapMode(v) ? v : null) as UserPreferences[K] | null;
    case 'wornLook':
    case 'audioMuted':
    case 'checkForUpdates':
      return (typeof v === 'boolean' ? v : null) as UserPreferences[K] | null;
    default:
      return null;
  }
}

/** Stored values → preferences; a missing or invalid value is its default. */
export function preferencesFromValues(values: ReadonlyMap<string, unknown>): UserPreferences {
  const out = defaultPreferences();
  const set = <K extends keyof UserPreferences>(key: K): void => {
    const v = validValue(key, values.get(key));
    if (v !== null) out[key] = v;
  };
  for (const key of PREFERENCE_KEYS) set(key);
  return out;
}

const KNOWN = new Set<string>(PREFERENCE_KEYS);

/** A prefs:set argument: only known keys with valid values pass; anything else throws. */
export function parsePreferencesPatch(raw: unknown): Partial<UserPreferences> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('prefs:set needs an object');
  const out: Partial<UserPreferences> = {};
  const take = <K extends keyof UserPreferences>(key: K, value: unknown): void => {
    const v = validValue(key, value);
    if (v === null) throw new TypeError(`prefs:set: bad value for ${key}`);
    out[key] = v;
  };
  for (const [key, value] of Object.entries(raw)) {
    if (!KNOWN.has(key)) throw new TypeError(`prefs:set: unknown preference ${key}`);
    take(key as keyof UserPreferences, value);
  }
  return out;
}

export interface PreferencesServiceDeps {
  store: KeyValueSettings;
  now: () => number;
  /** After a change was saved (not called when nothing changed). */
  onChange: (prefs: UserPreferences, previous: UserPreferences) => void;
}

/** Holds the preferences; saves only the keys a change touched. */
export class PreferencesService {
  private prefs: UserPreferences;

  constructor(private readonly deps: PreferencesServiceDeps) {
    this.prefs = preferencesFromValues(deps.store.read(PREFERENCE_KEYS));
  }

  get(): UserPreferences {
    return { ...this.prefs };
  }

  /** Applies a validated patch (see parsePreferencesPatch) and returns the preferences. */
  set(patch: Partial<UserPreferences>): UserPreferences {
    const previous = this.prefs;
    const next: UserPreferences = { ...previous, ...patch };
    const changed = PREFERENCE_KEYS.filter((k) => next[k] !== previous[k]);
    if (changed.length === 0) return this.get();
    this.deps.store.write(
      changed.map((k) => [k, next[k]] as const),
      this.deps.now(),
    );
    this.prefs = next;
    this.deps.onChange(this.get(), { ...previous });
    return this.get();
  }
}
