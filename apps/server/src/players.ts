/** The players table: the display name each player chose, kept current by every write that carries it. */
import { leaveStatements } from './mp/crews';

export function upsertPlayerStatement(db: D1Database, playerId: string, displayName: string, nowMs: number): D1PreparedStatement {
  return db
    .prepare(
      'INSERT INTO players (player_id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT (player_id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at',
    )
    .bind(playerId, displayName, nowMs, nowMs);
}

/**
 * Prefix of the placeholder creator a shared route gets when its creator
 * removes themselves: 'route:<code>'. One placeholder per route keeps the
 * (creator, origin, destination) unique index and the creator_id foreign key
 * satisfied without a schema change; it holds no player id and an empty name,
 * and replies show such a route's creator as null.
 */
export const DETACHED_CREATOR_PREFIX = 'route:';

/**
 * DELETE /v1/me (D1 part): removes every row that holds the player's id or
 * name, in one batch (D1 runs a batch as a transaction):
 * - their leaderboard summary and their route results;
 * - their rate-limit counters (buckets '<action>:<id>');
 * - their players row (the display name);
 * - routes they shared STAY (others may have flown them), with the creator
 *   detached to a 'route:<code>' placeholder, so no id or name remains.
 * - multiplayer crews: they leave their crew first (their load in progress
 *   goes back; the longest-serving member takes over as boss; the last member
 *   leaving disbands it), then their MP profile, hangar and wallet ledger go.
 *   Crates they already delivered stay delivered, with no player id.
 * - reports (M9 3c) they filed, and reports about them as a player (those
 *   hold their name); reports about a crew they were in stay (crew rows).
 * The live-map entry is the Durable Object's (removed by the caller).
 */
export async function deletePlayerData(db: D1Database, playerId: string, nowMs: number): Promise<void> {
  await db.batch([
    // No membership read first: the leave statements find the crew inside this batch.
    ...leaveStatements(db, playerId, nowMs, 'removed'),
    db.prepare('UPDATE mp_loads SET player_id = NULL WHERE player_id = ?').bind(playerId),
    db.prepare('DELETE FROM mp_hangar WHERE player_id = ?').bind(playerId),
    db.prepare("DELETE FROM mp_ledger WHERE owner_kind = 'player' AND owner_id = ?").bind(playerId),
    db.prepare('DELETE FROM mp_profiles WHERE player_id = ?').bind(playerId),
    db.prepare('DELETE FROM route_results WHERE player_id = ?').bind(playerId),
    db.prepare('DELETE FROM career_summaries WHERE player_id = ?').bind(playerId),
    db.prepare("DELETE FROM reports WHERE reporter_id = ?1 OR (target_type = 'player' AND target_id = ?1)").bind(playerId),
    db
      // Stamped with the route's own time: the placeholder says nothing about when the player left.
      .prepare(`INSERT OR IGNORE INTO players (player_id, display_name, created_at, updated_at) SELECT '${DETACHED_CREATOR_PREFIX}' || code, '', created_at, created_at FROM routes WHERE creator_id = ?`)
      .bind(playerId),
    db.prepare(`UPDATE routes SET creator_id = '${DETACHED_CREATOR_PREFIX}' || code WHERE creator_id = ?`).bind(playerId),
    // Player ids are 16 hex chars, so the pattern has no LIKE wildcards in it.
    db.prepare("DELETE FROM rate_limits WHERE bucket LIKE '%:' || ?").bind(playerId),
    db.prepare('DELETE FROM players WHERE player_id = ?').bind(playerId),
  ]);
}
