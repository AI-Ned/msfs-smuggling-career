import { balance } from '@smuggler/content';
import { haversineNm, type LatLon } from '@smuggler/shared';

/**
 * True when `pos` lies within the arrival radius of `dest` (inclusive):
 * deep dive §3 [C] "land within 3 nm of the destination", BUILD_PLAN §4
 * "Stopped (GS < 5 kt) within 3 nm of the destination ARP". Job completion
 * itself is decided by the engine (M1 item 4).
 */
export function isWithinArrival(pos: LatLon, dest: LatLon, radiusNm: number = balance.arrival.radiusNm): boolean {
  return haversineNm(pos, dest) <= radiusNm;
}
