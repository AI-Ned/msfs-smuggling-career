/**
 * A synthetic airport field for the balance simulation: the engine's board
 * generator needs destination candidates, and the economy depends on the
 * distances and runways, not on real geography. Each board gets a fresh,
 * seeded scatter of airports around one fixed origin, spread evenly over the
 * search disc (so, like a real map, there are more airports far out than
 * near in), with a mix of runway lengths and surfaces.
 */
import type { CandidateRunway, DestinationCandidate } from '@smuggler/engine';
import { createRng, type BoardAirport } from '@smuggler/shared';

/** The fixed origin of every simulated board (on the equator, so a 2,000 nm disc stays well away from the poles). */
export const SIM_ORIGIN: BoardAirport = { ident: 'SIM0', code: 'SIM0', name: 'Sim origin', latDeg: 0, lonDeg: 0 };

/** Runway mix of the synthetic fields (share, length, surface). Not gameplay numbers: a rough real-world mix. */
const RUNWAY_MIX: readonly { share: number; lengthFt: number; surface: CandidateRunway['surface'] }[] = [
  { share: 0.2, lengthFt: 2_000, surface: 'unpaved' },
  { share: 0.3, lengthFt: 3_800, surface: 'paved' },
  { share: 0.3, lengthFt: 6_000, surface: 'paved' },
  { share: 0.2, lengthFt: 9_500, surface: 'paved' },
];
const LIT_SHARE = 0.7;
const EARTH_RADIUS_NM = 3440.065;

function destinationPoint(from: BoardAirport, bearingRad: number, distanceNm: number): { latDeg: number; lonDeg: number } {
  const d = distanceNm / EARTH_RADIUS_NM;
  const lat1 = (from.latDeg * Math.PI) / 180;
  const lon1 = (from.lonDeg * Math.PI) / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearingRad));
  const lon2 = lon1 + Math.atan2(Math.sin(bearingRad) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { latDeg: (lat2 * 180) / Math.PI, lonDeg: (lon2 * 180) / Math.PI };
}

/** `count` seeded airports spread evenly over the disc of `radiusNm` around SIM_ORIGIN; idents are unique per `tag`. */
export function syntheticCandidates(seed: number, tag: string, radiusNm: number, count: number): DestinationCandidate[] {
  const rng = createRng(seed);
  const out: DestinationCandidate[] = [];
  for (let i = 0; i < count; i++) {
    // r = R·√u spreads the points evenly over the disc's area.
    const r = radiusNm * Math.sqrt(rng.next());
    const pos = destinationPoint(SIM_ORIGIN, rng.next() * 2 * Math.PI, r);
    let roll = rng.next();
    let mix = RUNWAY_MIX[RUNWAY_MIX.length - 1];
    for (const m of RUNWAY_MIX) {
      if (roll < m.share) {
        mix = m;
        break;
      }
      roll -= m.share;
    }
    const lighted = rng.next() < LIT_SHARE;
    const ident = `${tag}-${i}`;
    out.push({
      ident,
      code: ident,
      name: ident,
      latDeg: pos.latDeg,
      lonDeg: pos.lonDeg,
      kind: 'airport',
      runways: [{ lengthFt: mix?.lengthFt ?? 6_000, surface: mix?.surface ?? 'paved', lighted }],
    });
  }
  return out;
}
