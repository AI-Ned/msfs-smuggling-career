import { MAP_STEP_STYLE } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  M_PER_NM,
  missionDropZoneNm,
  type LatLon,
  type MapJobLeg,
  type MapJobOverlay,
  type MissionDetails,
  type TemplateStepStatus,
} from '@smuggler/shared';

/**
 * GeoJSON for the Map tab's active job overlay (M4 Map 2; deep dive §12 [C]):
 * the route legs as great circles, the job airports, and the radar ring as a
 * circle of the ring's radius on the ground. Pure (no DOM), so it is
 * unit-tested. Everything drawn comes from main's MapJobOverlay (public view),
 * except a Special Op's overfly and hold points (jobStepsGeoJson), which come
 * from the public Mission Details the renderer already has (run:get/run:updated).
 *
 * Longitudes are unwrapped along each line (consecutive points never jump by
 * more than 180°), so a leg or ring across the antimeridian draws as one
 * piece; MapLibre accepts longitudes beyond ±180 in GeoJSON.
 */

/** Minimal GeoJSON shapes (RFC 7946), structurally compatible with MapLibre's GeoJSON `data`. */
export interface LineFeature<P> {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: [number, number][] };
  properties: P;
}
export interface PointFeature<P> {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: P;
}
export interface FeatureCollectionOf<F> {
  type: 'FeatureCollection';
  features: F[];
}

export interface RouteProps {
  leg: MapJobLeg;
  /** The leg flown now (drawn emphasised). */
  current: boolean;
}
export type JobPointRole = 'origin' | 'pickup' | 'destination';
export interface JobPointProps {
  role: JobPointRole;
  code: string;
}
export interface RadarProps {
  siteCode: string;
}

export interface JobOverlayGeoJson {
  route: FeatureCollectionOf<LineFeature<RouteProps>>;
  points: FeatureCollectionOf<PointFeature<JobPointProps>>;
  radarRing: FeatureCollectionOf<LineFeature<RadarProps>>;
  radarSite: FeatureCollectionOf<PointFeature<RadarProps>>;
}

/** A great-circle leg is split so no segment is longer than this (a smooth curve on the Mercator map). */
const MAX_SEGMENT_NM = 25;
/** Points on the radar ring. */
const RING_STEPS = 96;

const rad = (deg: number): number => (deg * Math.PI) / 180;
const deg = (r: number): number => (r * 180) / Math.PI;

/** `lon` moved by whole turns to within 180° of `ref`. */
function unwrap(lon: number, ref: number): number {
  let l = lon;
  while (l - ref > 180) l -= 360;
  while (l - ref < -180) l += 360;
  return l;
}

/** The great circle a → b as [lon, lat] points, both ends included, longitudes unwrapped. */
export function greatCirclePath(a: LatLon, b: LatLon, maxSegmentNm = MAX_SEGMENT_NM): [number, number][] {
  const lat1 = rad(a.latDeg);
  const lon1 = rad(a.lonDeg);
  const lat2 = rad(b.latDeg);
  const lon2 = rad(b.lonDeg);
  const v1 = [Math.cos(lat1) * Math.cos(lon1), Math.cos(lat1) * Math.sin(lon1), Math.sin(lat1)] as const;
  const v2 = [Math.cos(lat2) * Math.cos(lon2), Math.cos(lat2) * Math.sin(lon2), Math.sin(lat2)] as const;
  const dot = Math.min(1, Math.max(-1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]));
  const omega = Math.acos(dot);
  const distanceNm = (omega * EARTH_MEAN_RADIUS_M) / M_PER_NM;
  const steps = Math.max(1, Math.ceil(distanceNm / maxSegmentNm));
  const out: [number, number][] = [];
  let prevLon = a.lonDeg;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    let lat: number;
    let lon: number;
    if (i === 0) {
      lat = a.latDeg;
      lon = a.lonDeg;
    } else if (i === steps || omega < 1e-12) {
      lat = b.latDeg;
      lon = b.lonDeg;
    } else {
      // Spherical linear interpolation between the two unit vectors.
      const s1 = Math.sin((1 - t) * omega) / Math.sin(omega);
      const s2 = Math.sin(t * omega) / Math.sin(omega);
      const x = s1 * v1[0] + s2 * v2[0];
      const y = s1 * v1[1] + s2 * v2[1];
      const z = s1 * v1[2] + s2 * v2[2];
      lat = deg(Math.atan2(z, Math.hypot(x, y)));
      lon = deg(Math.atan2(y, x));
    }
    const unwrapped = unwrap(lon, prevLon);
    out.push([unwrapped, lat]);
    prevLon = unwrapped;
  }
  return out;
}

/** The point `distanceNm` from `centre` on true bearing `bearingDeg` (spherical Earth). */
export function destinationPoint(centre: LatLon, bearingDeg: number, distanceNm: number): LatLon {
  const delta = (distanceNm * M_PER_NM) / EARTH_MEAN_RADIUS_M;
  const theta = rad(bearingDeg);
  const lat1 = rad(centre.latDeg);
  const lon1 = rad(centre.lonDeg);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(delta) + Math.cos(lat1) * Math.sin(delta) * Math.cos(theta));
  const lon2 = lon1 + Math.atan2(Math.sin(theta) * Math.sin(delta) * Math.cos(lat1), Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2));
  return { latDeg: deg(lat2), lonDeg: deg(lon2) };
}

/** A closed ring of points `radiusNm` from `centre` as [lon, lat], longitudes unwrapped around the centre. */
export function ringPath(centre: LatLon, radiusNm: number, steps = RING_STEPS): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const p = destinationPoint(centre, (360 * (i % steps)) / steps, radiusNm);
    out.push([unwrap(p.lonDeg, centre.lonDeg), p.latDeg]);
  }
  return out;
}

const empty = <F>(): FeatureCollectionOf<F> => ({ type: 'FeatureCollection', features: [] });

/** The overlay's GeoJSON; every collection is empty without an active job (and the radar ones without a ring). */
export function jobOverlayGeoJson(job: MapJobOverlay | null): JobOverlayGeoJson {
  if (!job) return { route: empty(), points: empty(), radarRing: empty(), radarSite: empty() };
  const line = (from: LatLon, to: LatLon, leg: MapJobLeg): LineFeature<RouteProps> => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: greatCirclePath(from, to) },
    properties: { leg, current: job.currentLeg === leg },
  });
  const point = (p: LatLon & { code: string }, role: JobPointRole): PointFeature<JobPointProps> => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [p.lonDeg, p.latDeg] },
    properties: { role, code: p.code },
  });
  const route = job.pickup
    ? [line(job.origin, job.pickup, 'first'), line(job.pickup, job.destination, 'second')]
    : [line(job.origin, job.destination, 'only')];
  const points = [point(job.origin, 'origin'), ...(job.pickup ? [point(job.pickup, 'pickup')] : []), point(job.destination, 'destination')];
  const radar = job.radar;
  if (!radar) return { route: { type: 'FeatureCollection', features: route }, points: { type: 'FeatureCollection', features: points }, radarRing: empty(), radarSite: empty() };
  const centre: LatLon = { latDeg: radar.centreLatDeg, lonDeg: radar.centreLonDeg };
  return {
    route: { type: 'FeatureCollection', features: route },
    points: { type: 'FeatureCollection', features: points },
    radarRing: {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: ringPath(centre, radar.radiusNm) }, properties: { siteCode: radar.siteCode } }],
    },
    radarSite: {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [radar.centreLonDeg, radar.centreLatDeg] }, properties: { siteCode: radar.siteCode } }],
    },
  };
}

/** A scripted operation's overfly or hold point on the Map tab (one ring and one centre dot per step). */
export interface StepProps {
  /** The step's place in the operation's step list (0-based). */
  step: number;
  kind: 'overfly' | 'hold';
  status: TemplateStepStatus;
  /** The status colour (content MAP_STEP_STYLE, [D]). */
  colour: string;
  /** The step is the current one (its ring is drawn wider). */
  current: boolean;
  /** The step's place (a code or a name) for the label; '' when it has none. */
  label: string;
}

export interface JobStepsGeoJson {
  rings: FeatureCollectionOf<LineFeature<StepProps>>;
  points: FeatureCollectionOf<PointFeature<StepProps>>;
}

/** A step status's colour on the Map tab (content, [D]; the EFB's palette). */
export function stepColour(status: TemplateStepStatus): string {
  return MAP_STEP_STYLE.colours[status];
}

/**
 * The active Special Op's overfly and hold points (user-approved 2026-12-02,
 * matching the EFB moving map). For each step that carries a `point`, it
 * draws a ring of the step's `radiusNm` on the ground and a centre dot
 * labelled with the step's place, coloured by status.
 *
 * Built only from the public Mission Details (`mission.template.steps`). For
 * every step behind a reveal that has not happened yet, the engine leaves out
 * the point and nulls the place, so nothing secret can be drawn. Empty when
 * there is no active job overlay, when the job is not a scripted operation (a
 * standard job or a hit), and when the details are for another job (one push
 * can arrive before the other).
 */
export function jobStepsGeoJson(job: MapJobOverlay | null, mission: MissionDetails | null): JobStepsGeoJson {
  const rings: LineFeature<StepProps>[] = [];
  const points: PointFeature<StepProps>[] = [];
  const steps = job && mission && mission.jobId === job.jobId ? (mission.template?.steps ?? []) : [];
  steps.forEach((s, step) => {
    if ((s.kind !== 'overfly' && s.kind !== 'hold') || !s.point || s.radiusNm === null) return;
    const properties: StepProps = { step, kind: s.kind, status: s.status, colour: stepColour(s.status), current: s.status === 'current', label: s.place ?? '' };
    rings.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ringPath(s.point, s.radiusNm) }, properties });
    points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.point.lonDeg, s.point.latDeg] }, properties });
  });
  return { rings: { type: 'FeatureCollection', features: rings }, points: { type: 'FeatureCollection', features: points } };
}

/** An off-field drop's ring: the destination it is drawn around. */
export interface DropZoneProps {
  code: string;
}

/**
 * An off-field drop's ring around the destination (2026-12-02): where to put
 * down off any airport. Built only from the public Mission Details (its
 * `offFieldDrop` line gives the radius) and the overlay's destination. Empty
 * without an active job overlay, on any other job, or when the details are
 * for another job (one push can arrive before the other).
 */
export function jobDropZoneGeoJson(job: MapJobOverlay | null, mission: MissionDetails | null): FeatureCollectionOf<LineFeature<DropZoneProps>> {
  const radiusNm = job && mission && mission.jobId === job.jobId ? missionDropZoneNm(mission) : null;
  if (!job || radiusNm === null) return empty();
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: ringPath(job.destination, radiusNm) }, properties: { code: job.destination.code } }],
  };
}
