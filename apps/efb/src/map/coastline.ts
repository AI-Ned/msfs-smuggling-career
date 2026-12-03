/**
 * The Plain map's land (deep dive §13 map modes: "Plain (dark coastline
 * map)"): Natural Earth 1:110m land polygons (public domain; the same file
 * the desktop Map tab bundles; THIRD_PARTY_NOTICES.md). Bundled, so the
 * Plain map works without the sim's map and offline.
 *
 * The rings are plain longitude/latitude polygons split at ±180° (Natural
 * Earth's convention), so they are clipped in that plane: against a
 * longitude/latitude box round the visible disc, at the box's own longitude
 * and shifted by ±360° (a view across the antimeridian). Only the clipped
 * parts are projected, which keeps the azimuthal projection well clear of
 * its antipode, and the clipped edges are densified so the box's edges stay
 * outside the view once projected. Pure; display only.
 */
import type { LatLon } from '@smuggler/shared';
import land from './data/ne_110m_land.json';

/** A ring as flat [lon, lat] pairs with its bounding box. */
interface LandRing {
  coords: readonly (readonly [number, number])[];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

/** The GeoJSON shape the land file has (FeatureCollection of Polygons). */
interface LandFile {
  features: { geometry: { type: string; coordinates: number[][][] } }[];
}

/** The box round the visible disc is this much larger than the disc (projection and densifying slack). */
const BOX_MARGIN = 1.25;
/** Clipped edges longer than this (degrees) get intermediate points, so the projected box edges stay outside the view. */
const DENSIFY_DEG = 0.5;
const NM_PER_DEG_LAT = 60;

let rings: LandRing[] | null = null;

function landRings(): LandRing[] {
  if (rings) return rings;
  const out: LandRing[] = [];
  for (const f of (land as LandFile).features) {
    if (f.geometry.type !== 'Polygon') continue;
    for (const ring of f.geometry.coordinates) {
      const coords = ring.filter((p) => p.length >= 2).map((p) => [p[0]!, p[1]!] as const);
      if (coords.length < 3) continue;
      out.push({
        coords,
        minLon: Math.min(...coords.map((c) => c[0])),
        maxLon: Math.max(...coords.map((c) => c[0])),
        minLat: Math.min(...coords.map((c) => c[1])),
        maxLat: Math.max(...coords.map((c) => c[1])),
      });
    }
  }
  rings = out;
  return out;
}

/** The longitude/latitude box that holds a disc of `radiusNm` round `centre` (with BOX_MARGIN). */
export function viewBox(centre: LatLon, radiusNm: number): { minLon: number; maxLon: number; minLat: number; maxLat: number } {
  const dLat = (radiusNm * BOX_MARGIN) / NM_PER_DEG_LAT;
  const minLat = Math.max(-90, centre.latDeg - dLat);
  const maxLat = Math.min(90, centre.latDeg + dLat);
  // The widest longitude span of the disc is at its poleward edge; at a pole the box spans every longitude.
  const poleward = Math.max(Math.abs(minLat), Math.abs(maxLat));
  const cos = Math.cos((poleward * Math.PI) / 180);
  const dLon = cos <= dLat / 180 ? 180 : Math.min(180, dLat / cos);
  return { minLon: centre.lonDeg - dLon, maxLon: centre.lonDeg + dLon, minLat, maxLat };
}

type Box = ReturnType<typeof viewBox>;
type P = readonly [number, number];

/** Sutherland–Hodgman against one box edge: `inside` tests a point, `cut` intersects a segment with the edge. */
function clipEdge(pts: readonly P[], inside: (p: P) => boolean, cut: (a: P, b: P) => P): P[] {
  const out: P[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const ain = inside(a);
    const bin = inside(b);
    if (ain && bin) out.push(b);
    else if (ain && !bin) out.push(cut(a, b));
    else if (!ain && bin) {
      out.push(cut(a, b));
      out.push(b);
    }
  }
  return out;
}

const atLon = (lon: number) => (a: P, b: P): P => [lon, a[1] + ((b[1] - a[1]) * (lon - a[0])) / (b[0] - a[0])];
const atLat = (lat: number) => (a: P, b: P): P => [a[0] + ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]), lat];

/** A ring clipped to the box (Sutherland–Hodgman; the box is convex). Empty when nothing is left. */
export function clipRing(coords: readonly P[], box: Box): P[] {
  let pts: P[] = [...coords];
  pts = clipEdge(pts, (p) => p[0] >= box.minLon, atLon(box.minLon));
  if (pts.length > 0) pts = clipEdge(pts, (p) => p[0] <= box.maxLon, atLon(box.maxLon));
  if (pts.length > 0) pts = clipEdge(pts, (p) => p[1] >= box.minLat, atLat(box.minLat));
  if (pts.length > 0) pts = clipEdge(pts, (p) => p[1] <= box.maxLat, atLat(box.maxLat));
  return pts.length >= 3 ? pts : [];
}

/** The ring with extra points on every edge longer than DENSIFY_DEG (closing edge included). */
function densify(pts: readonly P[]): P[] {
  const out: P[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    out.push(a);
    const n = Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / DENSIFY_DEG);
    for (let k = 1; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/**
 * The land rings that show in a disc of `radiusNm` round `centre`, clipped
 * and densified, as LatLon rings (longitudes may run past ±180 near the
 * antimeridian; the projection doesn't mind). Draw them as one path with the
 * even-odd rule (the file's few holes are inner rings).
 */
export function visibleLand(centre: LatLon, radiusNm: number): LatLon[][] {
  const box = viewBox(centre, radiusNm);
  const out: LatLon[][] = [];
  for (const shift of [-360, 0, 360]) {
    const shifted = { minLon: box.minLon - shift, maxLon: box.maxLon - shift, minLat: box.minLat, maxLat: box.maxLat };
    for (const r of landRings()) {
      if (r.maxLon < shifted.minLon || r.minLon > shifted.maxLon || r.maxLat < shifted.minLat || r.minLat > shifted.maxLat) continue;
      const clipped = clipRing(r.coords, shifted);
      if (clipped.length === 0) continue;
      out.push(densify(clipped).map(([lon, lat]) => ({ latDeg: lat, lonDeg: lon + shift })));
    }
  }
  return out;
}
