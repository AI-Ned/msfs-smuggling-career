/**
 * The Map tab's live layer (M9 2b) in main: the viewer's map area as the
 * server wants it, and the player's own public id (to leave their own marker out).
 */
import { createHash } from 'node:crypto';
import type { BBox } from '@smuggler/shared';

/** Longitude into [-180, 180]; ±180 itself is kept as given. */
function wrapLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * The renderer's map bounds as a server bbox, or a TypeError for anything
 * that isn't four finite numbers with south ≤ north.
 *
 * [D] The antimeridian: the map shows one world (renderWorldCopies false),
 * but MapLibre's bounds can still run past ±180 when the view is wider than
 * the world or sits at its edge. So:
 * - latitude is clamped to ±90;
 * - a view 360° or more wide becomes the whole world (-180..180);
 * - otherwise each longitude is wrapped into -180..180, and a box whose west
 *   ends up east of its east crosses the antimeridian (west > east), which the
 *   server reads as two strips (apps/server live-map.ts `inBBox`).
 */
export function normaliseViewBBox(raw: unknown): BBox {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('online:livePlayers needs a bbox object');
  const r = raw as Record<string, unknown>;
  const num = (k: string): number => {
    const v = r[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`online:livePlayers: ${k} must be a finite number`);
    return v;
  };
  const west = num('west');
  const east = num('east');
  const south = Math.max(-90, Math.min(90, num('south')));
  const north = Math.max(-90, Math.min(90, num('north')));
  if (south > north) throw new TypeError('online:livePlayers: south must not be north of north');
  if (east - west >= 360) return { west: -180, south, east: 180, north };
  return { west: wrapLon(west), south, east: wrapLon(east), north };
}

/** The public id the server derives from a player key (apps/server identity.ts): first 16 hex chars of SHA-256("smuggler-player:" + key). */
export function playerIdOfKey(key: string): string {
  return createHash('sha256').update(`smuggler-player:${key}`).digest('hex').slice(0, 16);
}
