/**
 * Watched jobs: radar ring placement on the board (M3 task 4b; deep dive §10
 * [C], BUILD_PLAN §4 "Radar"). Pure: the large airports come from a host
 * lookup (`RadarSiteLookup`, airports.db in the desktop app), randomness from
 * the seeded RNG, numbers from balance.radar.
 *
 * Eligibility [C]: from the RADAR_UNLOCK_ID level, standard board jobs only.
 * Never on pickups, special ops, hits or story runs (job kind), the starter
 * run, Medium/Heavy jobs (class 5-6), or a job whose destination is the radar
 * site itself. [D] A watched job may also carry a mission modifier.
 *
 * Placement [C]: classes 1-3 get a ring `across` the route or over the
 * `destination` ([D] balance.radar.acrossShare); class 4 (light jets,
 * balance.radar.destinationOnlyClasses) `destination` only. Classes above
 * balance.radar.maxWatchedClass are never watched. Sites are airports of the
 * balance.radar.siteSizes size classes ([D] large and medium).
 * - `across`: centred on the great-circle midpoint of origin → destination.
 *   The site is the nearest large airport within siteSearchNm of the
 *   midpoint; it gives the name, the ring stays on the midpoint.
 * - `destination`: centred on the nearest large airport within siteSearchNm
 *   of the destination. [D] The destination must lie inside the ring, so a
 *   site farther than ringRadiusNm from it does not count.
 * - [D] The destination is never a candidate site (§10: "never jobs flying
 *   into the radar airport itself"); the next nearest may be.
 * - No site found: the job is not watched (no redraw).
 *
 * Determinism: one stream per job (the board passes hashSeed(boardSeed,
 * 'radar', slot)); the watch roll and the ring-type roll are always drawn in
 * that order. The draw does not read the career mode, so a mode switch never
 * changes the board; the UI and the run apply radar only in Challenging.
 */
import { balance, RADAR_UNLOCK_ID, type AircraftClass, type Balance, type ModifierJobKind } from '@smuggler/content';
import { createRng, greatCircleMidpoint, haversineNm, type BoardAirport, type JobRadar, type LatLon, type RadarRingType, type RadarSite } from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';

/** Site airports (balance.radar.siteSizes) within `withinNm` of `point` (any order; the engine sorts and filters). */
export type RadarSiteLookup = (point: LatLon, withinNm: number) => readonly RadarSite[];

export type RadarConfig = Pick<Balance, 'radar'>;

export const DEFAULT_RADAR_CONFIG: RadarConfig = { radar: balance.radar };

/** The facts about a job its radar draw reads. */
export interface RadarJobFacts {
  level: number;
  jobKind: ModifierJobKind;
  starter: boolean;
  /** The job's class: the board draws classes 1-2 today, the rules cover all six (deep dive §10). */
  requiredClass: AircraftClass;
  origin: LatLon;
  destination: BoardAirport;
}

/** True when watched jobs appear on the board at this level (the unlock ladder, RADAR_UNLOCK_ID). */
export function radarUnlocked(level: number): boolean {
  return isUnlocked('feature', RADAR_UNLOCK_ID, level);
}

/** True when a job may be watched at all (before the roll and the site search). */
export function radarEligible(f: Pick<RadarJobFacts, 'level' | 'jobKind' | 'starter' | 'requiredClass'>, cfg: RadarConfig = DEFAULT_RADAR_CONFIG): boolean {
  return radarUnlocked(f.level) && f.jobKind === 'standard' && !f.starter && f.requiredClass <= cfg.radar.maxWatchedClass;
}

/** The nearest site to `point` within `withinNm` (ties by ident), never `excludeIdent`; null when none. */
function nearestSite(sites: readonly RadarSite[], point: LatLon, withinNm: number, excludeIdent: string): { site: RadarSite; distanceNm: number } | null {
  let best: { site: RadarSite; distanceNm: number } | null = null;
  for (const site of sites) {
    if (site.ident === excludeIdent) continue;
    const distanceNm = haversineNm(point, site);
    if (distanceNm > withinNm) continue;
    if (!best || distanceNm < best.distanceNm || (distanceNm === best.distanceNm && site.ident < best.site.ident)) best = { site, distanceNm };
  }
  return best;
}

/**
 * A job's radar ring, or null when it isn't watched (see the module notes).
 * `seed`: the job's radar stream. `lookup` is only called for a job that won
 * the watch roll.
 */
export function placeRadar(seed: number, f: RadarJobFacts, lookup: RadarSiteLookup, cfg: RadarConfig = DEFAULT_RADAR_CONFIG): JobRadar | null {
  if (!radarEligible(f, cfg)) return null;
  const r = cfg.radar;
  const rng = createRng(seed);
  const watched = rng.next() < r.watchChance;
  const acrossRoll = rng.next();
  if (!watched) return null;
  const type: RadarRingType = r.destinationOnlyClasses.includes(f.requiredClass) ? 'destination' : acrossRoll < r.acrossShare ? 'across' : 'destination';

  if (type === 'across') {
    const centre = greatCircleMidpoint(f.origin, f.destination);
    const found = nearestSite(lookup(centre, r.siteSearchNm), centre, r.siteSearchNm, f.destination.ident);
    if (!found) return null;
    return { siteCode: found.site.code, siteName: found.site.name, centre, radiusNm: r.ringRadiusNm, type };
  }
  const found = nearestSite(lookup(f.destination, r.siteSearchNm), f.destination, Math.min(r.siteSearchNm, r.ringRadiusNm), f.destination.ident);
  if (!found) return null;
  return {
    siteCode: found.site.code,
    siteName: found.site.name,
    centre: { latDeg: found.site.latDeg, lonDeg: found.site.lonDeg },
    radiusNm: r.ringRadiusNm,
    type,
  };
}
