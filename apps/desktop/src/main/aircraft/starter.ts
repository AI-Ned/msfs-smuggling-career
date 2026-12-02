/**
 * Hands over the starter aircraft (deep dive §18.3 [C]: a Cessna 152 after
 * the tutorial; BUILD_PLAN §6 M2 item 1): every unfulfilled starterAircraft
 * grant becomes one owned aircraft, in one transaction with the grant's
 * fulfilment (db/aircraft-store.ts fulfilStarterGrants). Called at launch and
 * right after the commit that completed the tutorial; idempotent.
 */
import type { AirportQueries } from '@smuggler/airportdb/db';
import { starterLocationCode } from '@smuggler/engine';
import type { OwnedAircraft } from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { fulfilStarterGrants } from '../db/aircraft-store';
import type { SavedBoardOrigin } from '../db/career-store';

/** The airport code of the saved board origin (where the aircraft arrived or last stopped), or null. */
export function boardOriginCodeOf(saved: SavedBoardOrigin | null, queries: AirportQueries | null): string | null {
  const ident = saved?.arrivedAt?.ident ?? saved?.lastStopIdent ?? null;
  if (ident === null) return null;
  return queries?.getAirport(ident)?.code ?? ident;
}

/**
 * Fulfils the pending starter grants. [D] The aircraft is parked at the
 * faction home, or at the board origin when the save has no identity yet, or
 * at the board's fallback airport. A failed write is logged and changes nothing.
 */
export function handOverStarterAircraft(
  db: Database.Database,
  where: { homeCode: string | null; boardOriginCode: string | null },
  nowMs: number,
  log: (message: string) => void,
): OwnedAircraft[] {
  try {
    const created = fulfilStarterGrants(db, starterLocationCode(where.homeCode, where.boardOriginCode), nowMs);
    for (const a of created) log(`[aircraft] starter aircraft ${a.catalogId} (${a.id}) handed over at ${a.locationCode}`);
    return created;
  } catch (err) {
    log(`[aircraft] could not hand over the starter aircraft: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
