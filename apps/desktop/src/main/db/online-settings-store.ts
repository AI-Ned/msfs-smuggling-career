/**
 * The Online settings (M9 phase 1) in player.db: keys online* of the
 * `settings` key/value table (migration 7), read and written through the M8
 * KeyValueSettings helper. No new migration. A missing or malformed value
 * means its default: online OFF.
 *
 * `onlinePlayerKeys` holds the secrets behind the anonymous player ids, one
 * per server URL (M9 2a: another server is another identity, and the old
 * server can still be told to forget the player). A key is made the first time
 * something is sent to that server, per career (a new career is a new player,
 * so its totals start at zero without tripping the server's "totals never go
 * down" check). Keys never leave the main process except in the x-player-key
 * header. The single-key `onlinePlayerKey` of M9 phase 1 is read once as the
 * key of the stored server URL and written as null from then on.
 *
 * `onlineRetiredKeys` holds, per server URL, keys a new career replaced whose
 * DELETE /v1/me has not succeeded yet: they are only ever used for that DELETE
 * (opting out and "Remove me" retry them), so no server rows are left without a key.
 *
 * `onlineMpKeys` (M9 3c) holds a second key per server URL for multiplayer
 * crews (and reports). It does NOT change with the career: a new career
 * retires and deletes the career key above, which must not take the player's
 * MP profile, crew seat and wallet with it. Opting out, another server and
 * "Remove me" still delete with it (OnlineService.keysFor).
 *
 * `onlineSharedRoutes` (M9 2c-i) remembers the route code each logbook entry
 * was shared as, per server and career (sharedRouteKey), so a second SHARE
 * ROUTE on the same delivery shows the same code without another POST.
 *
 * The default server moved from a local `wrangler dev` (LOCAL_DEV_SERVER_URL)
 * to the hosted Worker on 2026-12-03. Every save writes the server URL, so a
 * player.db from before then holds the old default even if the player never
 * chose a server. `onlineServerUrlChosen` (written true by every save from
 * then on; no migration, it is one more key of the `settings` table) tells
 * the two apart: a stored LOCAL_DEV_SERVER_URL without it is read as "not
 * chosen", i.e. the current default (resolveStoredServerUrl), and online is
 * read as OFF so nothing goes to the hosted server before the player turns
 * online on again for it. The keys stored for the local URL stay where they
 * are and nothing is sent to it, as with any server change while online is
 * off ("Remove me" still reaches it if the player sets that URL again). Any
 * other stored URL, and the local URL saved by this or a later build, is kept.
 */
import { ONLINE } from '@smuggler/content';
import { DEFAULT_ONLINE_SERVER_URL, LOCAL_DEV_SERVER_URL, normaliseRouteCode } from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { dbKeyValueSettings, memoryKeyValueSettings, type KeyValueSettings } from '../preferences/preferences';

export interface StoredOnlineSettings {
  enabled: boolean;
  shareLocation: boolean;
  displayName: string;
  serverUrl: string;
  /** The secret player key and the career it belongs to, per server URL; empty until first needed. */
  playerKeys: Readonly<Record<string, PlayerKey>>;
  /** Superseded keys per server URL, kept until their DELETE /v1/me succeeds (deletion only). */
  retiredKeys: Readonly<Record<string, readonly string[]>>;
  /** Route codes already shared, by sharedRouteKey(server URL, career, logbook entry). */
  sharedRoutes: Readonly<Record<string, string>>;
  /** The multiplayer-crews key per server URL (M9 3c): kept across careers; empty until first needed. */
  mpKeys: Readonly<Record<string, string>>;
}

/** The sharedRoutes key of one logbook entry of one career on one server. */
export function sharedRouteKey(serverUrl: string, careerId: string, logbookId: number): string {
  return JSON.stringify([serverUrl, careerId, logbookId]);
}

export interface PlayerKey {
  careerId: string;
  key: string;
}

export const DEFAULT_ONLINE_SETTINGS: Readonly<StoredOnlineSettings> = Object.freeze({
  enabled: false,
  // Deep dive §11 "Live map sharing: on by default" [C], but only once the player has opted in to online at all.
  shareLocation: true,
  displayName: '',
  serverUrl: DEFAULT_ONLINE_SERVER_URL,
  playerKeys: Object.freeze({}),
  retiredKeys: Object.freeze({}),
  sharedRoutes: Object.freeze({}),
  mpKeys: Object.freeze({}),
});

export const ONLINE_SETTING_KEYS = {
  enabled: 'onlineEnabled',
  shareLocation: 'onlineShareLocation',
  displayName: 'onlineDisplayName',
  serverUrl: 'onlineServerUrl',
  /** true once a build with the hosted default (2026-12-03) saved the URL (module notes). */
  serverUrlChosen: 'onlineServerUrlChosen',
  playerKeys: 'onlinePlayerKeys',
  /** M9 phase 1's single key (for the stored server URL); read for migration, then null. */
  legacyPlayerKey: 'onlinePlayerKey',
  retiredKeys: 'onlineRetiredKeys',
  sharedRoutes: 'onlineSharedRoutes',
  mpKeys: 'onlineMpKeys',
} as const;

export interface OnlineSettingsStore {
  load(): StoredOnlineSettings;
  save(settings: StoredOnlineSettings, atMs: number): void;
}

function parsePlayerKey(v: unknown): PlayerKey | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  return typeof r['careerId'] === 'string' && typeof r['key'] === 'string' && /^[0-9a-f]{64}$/.test(r['key'])
    ? { careerId: r['careerId'], key: r['key'] }
    : null;
}

const isKey = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/** The valid entries of a stored { serverUrl: [key, ...] } object (malformed keys and empty lists are dropped). */
function parseRetiredKeys(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [url, raw] of Object.entries(v as Record<string, unknown>)) {
    const keys = Array.isArray(raw) ? [...new Set(raw.filter(isKey))] : [];
    if (keys.length > 0) out[url] = keys;
  }
  return out;
}

/** The valid entries of a stored { serverUrl: key } object (malformed keys are dropped). */
function parseMpKeys(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [url, raw] of Object.entries(v as Record<string, unknown>)) if (isKey(raw)) out[url] = raw;
  return out;
}

/** The valid entries of a stored { key: routeCode } object (anything else is dropped). */
function parseSharedRoutes(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [key, raw] of Object.entries(v as Record<string, unknown>)) {
    const code = normaliseRouteCode(raw, ONLINE.routes);
    if (code !== null) out[key] = code;
  }
  return out;
}

/** The valid entries of a stored { serverUrl: PlayerKey } object (malformed ones are dropped). */
function parsePlayerKeys(v: unknown): Record<string, PlayerKey> {
  const out: Record<string, PlayerKey> = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [url, raw] of Object.entries(v as Record<string, unknown>)) {
    const pk = parsePlayerKey(raw);
    if (pk) out[url] = pk;
  }
  return out;
}

/**
 * The server URL to use for a stored one: the old local default saved before
 * the hosted default existed (no `chosen` mark) means "never chosen", so the
 * current default; anything else is kept. null: use the default.
 */
export function resolveStoredServerUrl(stored: unknown, chosen: unknown): { url: string; movedFromOldDefault: boolean } | null {
  if (typeof stored !== 'string') return null;
  if (stored === LOCAL_DEV_SERVER_URL && chosen !== true) return { url: DEFAULT_ONLINE_SERVER_URL, movedFromOldDefault: true };
  return { url: stored, movedFromOldDefault: false };
}

/** The Online settings over any KeyValueSettings (player.db, or memory without one). */
export function onlineSettingsStore(kv: KeyValueSettings): OnlineSettingsStore {
  const K = ONLINE_SETTING_KEYS;
  return {
    load: () => {
      const v = kv.read(Object.values(K));
      const out: StoredOnlineSettings = { ...DEFAULT_ONLINE_SETTINGS };
      const enabled = v.get(K.enabled);
      const share = v.get(K.shareLocation);
      const name = v.get(K.displayName);
      const url = v.get(K.serverUrl);
      if (typeof enabled === 'boolean') out.enabled = enabled;
      if (typeof share === 'boolean') out.shareLocation = share;
      if (typeof name === 'string') out.displayName = name;
      const resolved = resolveStoredServerUrl(url, v.get(K.serverUrlChosen));
      if (resolved) {
        out.serverUrl = resolved.url;
        // The player opted in for a server on this PC, not the hosted one: they turn online on again for it.
        if (resolved.movedFromOldDefault) out.enabled = false;
      }
      const keys = parsePlayerKeys(v.get(K.playerKeys));
      const legacy = parsePlayerKey(v.get(K.legacyPlayerKey));
      // The phase 1 key belongs to the URL stored then (or that build's default, the local one), not a resolved default.
      const legacyUrl = typeof url === 'string' ? url : LOCAL_DEV_SERVER_URL;
      if (legacy && keys[legacyUrl] === undefined) keys[legacyUrl] = legacy;
      out.playerKeys = keys;
      out.retiredKeys = parseRetiredKeys(v.get(K.retiredKeys));
      out.sharedRoutes = parseSharedRoutes(v.get(K.sharedRoutes));
      out.mpKeys = parseMpKeys(v.get(K.mpKeys));
      return out;
    },
    save: (s, atMs) =>
      kv.write(
        [
          [K.enabled, s.enabled],
          [K.shareLocation, s.shareLocation],
          [K.displayName, s.displayName],
          [K.serverUrl, s.serverUrl],
          [K.serverUrlChosen, true],
          [K.playerKeys, s.playerKeys],
          [K.legacyPlayerKey, null],
          [K.retiredKeys, s.retiredKeys],
          [K.sharedRoutes, s.sharedRoutes],
          [K.mpKeys, s.mpKeys],
        ],
        atMs,
      ),
  };
}

export function dbOnlineSettingsStore(db: Database.Database): OnlineSettingsStore {
  return onlineSettingsStore(dbKeyValueSettings(db));
}

/** For a run without a healthy player.db (and tests): kept for this session only. */
export function memoryOnlineSettingsStore(initial: Partial<StoredOnlineSettings> = {}): OnlineSettingsStore {
  const store = onlineSettingsStore(memoryKeyValueSettings());
  store.save({ ...DEFAULT_ONLINE_SETTINGS, ...initial }, 0);
  return store;
}
