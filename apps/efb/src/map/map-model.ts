/**
 * The moving map's display list (M8 EFB map; deep dive §13): everything to
 * draw, already in screen pixels. Pure, so it is unit-tested; map-draw.ts
 * only paints it on a canvas.
 *
 * - Track-up follow: the aircraft sits low in the view with its ground track
 *   (from the trail) pointing up; heading-up while slow or without a track;
 *   north-up without a heading. Without a position the map shows the route,
 *   north-up, centred between its ends.
 * - The route: origin → (pickup →) destination as great-circle legs, the
 *   current leg emphasised; the job airports with their codes.
 * - The flown trail, the radar ring of a watched job, and a 25 nm scale bar.
 * - A scripted operation's overfly and hold points with their radius rings,
 *   coloured by step status (M8 item 1; only the points the public Mission
 *   Details carry, so nothing past a pending reveal).
 * - An off-field drop's ring around the destination (2026-12-02; the
 *   mission's `offFieldDrop` block gives the radius).
 *
 * - The background (deep dive §13 map modes; map-mode.ts): on the Plain map,
 *   the land under the view (Natural Earth, coastline.ts) projected like
 *   everything else; for the sim's map, where its image goes (simMapViewOf).
 *
 * Display rules only (zoom steps, layout); no gameplay numbers.
 */
import { EFB_MAP_STEP_STYLE } from '@smuggler/content';
import { efbDropZoneNm, greatCircleMidpoint, haversineNm, M_PER_NM, type EfbMissionDetails, type EfbPosition, type LatLon, type TemplateStepStatus } from '@smuggler/shared';
import { visibleLand } from './coastline';
import type { SimMapView } from './map-mode';
import { bearingDeg, destinationPoint, greatCirclePoints, normDeg, project, type Projection, type Pt } from './projection';

/** Zoom steps: the distance from the aircraft to the top of the map, nm. */
export const MAP_RANGES_NM: readonly number[] = [30, 60, 120, 250, 500];
/** The zoom step the map opens at (60 nm). */
export const MAP_DEFAULT_RANGE_INDEX = 1;
/** [C] deep dive §13: "a 25 nm scale bar". */
export const SCALE_BAR_NM = 25;
/** Track-up needs at least this ground speed; slower (taxi, hover) the map turns heading-up. */
export const TRACK_UP_MIN_GS_KT = 30;
/** Where the followed aircraft sits, as a fraction of the map height from the top (more room ahead). */
export const AIRCRAFT_Y_FRACTION = 0.65;
/** Great-circle legs are drawn with one segment per this many nm (at most MAX_LEG_SEGMENTS). */
const LEG_SEGMENT_NM = 10;
const MAX_LEG_SEGMENTS = 64;
/** Points on the radar ring polygon. */
const RING_POINTS = 72;

export type UpMode = 'track' | 'heading' | 'north';
export type MapAirportRole = 'origin' | 'pickup' | 'destination';

export interface MapInput {
  /** The map area in CSS pixels. */
  width: number;
  height: number;
  /** One of MAP_RANGES_NM. */
  rangeNm: number;
  position: EfbPosition | null;
  mission: EfbMissionDetails | null;
  trail: readonly (readonly LatLon[])[];
  /** The ground track (trackFrom), or null. */
  trackDeg: number | null;
  /** The map's background (map-mode.ts): `plain` adds the land; absent or `simTerrain`: none (the sim map shows through). */
  background?: 'plain' | 'simTerrain';
}

export interface MapStepPoint {
  kind: 'overfly' | 'hold';
  status: TemplateStepStatus;
  /** The step's place (a code or a name), for the label; null when the step has none. */
  label: string | null;
  at: Pt;
  radiusPx: number;
  colour: string;
}

/** A step status's colour on the map (content, [D]). */
export function stepColour(status: TemplateStepStatus): string {
  return EFB_MAP_STEP_STYLE.colours[status];
}

export interface MapModel {
  upMode: UpMode;
  /** Bearing at the top of the map, degrees true. */
  upDeg: number;
  pxPerNm: number;
  /** The aircraft symbol; rotation is its heading relative to the top of the map. Null without a position. */
  aircraft: { at: Pt; rotationDeg: number } | null;
  /** Range circles around the aircraft (half and full range); empty without a position. */
  rangeRings: { at: Pt; radiusPx: number; nm: number }[];
  /** The route legs in flying order; the current one is emphasised. */
  legs: { points: Pt[]; current: boolean }[];
  trail: Pt[][];
  airports: { code: string; role: MapAirportRole; at: Pt }[];
  /**
   * A scripted operation's overfly and hold points in step order, each with
   * its radius ring (in px) and its status colour (EFB_MAP_STEP_STYLE); empty
   * on every other job.
   */
  steps: MapStepPoint[];
  /** An off-field drop's ring around the destination (EFB_MAP_DROP_ZONE_STYLE); null on any other job. */
  dropZone: { at: Pt; radiusPx: number } | null;
  /** A watched job's radar ring (deep dive §10 "drawn on the EFB"); null otherwise. */
  ring: { points: Pt[]; centre: Pt; code: string } | null;
  scaleBar: { nm: number; px: number };
  /** Where north points on the screen, degrees clockwise from up. */
  northDeg: number;
  /** The geographic point at the centre of the map area (ahead of a followed aircraft). */
  screenCentre: LatLon;
  /** The Plain map's land rings (closed; draw with the even-odd rule); empty on any other background. */
  land: Pt[][];
}

/**
 * The ground track from the newest trail point to the current position, or
 * null when too slow or too close to tell (the trail keeps points at least
 * TRAIL_MIN_SPACING_NM apart, so the gap is long enough once moving).
 */
export function trackFrom(last: LatLon | null, pos: LatLon, gsKt: number | null): number | null {
  if (!last || gsKt === null || gsKt < TRACK_UP_MIN_GS_KT) return null;
  if (haversineNm(last, pos) === 0) return null;
  return bearingDeg(last, pos);
}

/** Which way is up: the track when moving, else the heading, else north. */
export function upOf(position: EfbPosition | null, trackDeg: number | null): { mode: UpMode; deg: number } {
  if (position && trackDeg !== null) return { mode: 'track', deg: normDeg(trackDeg) };
  if (position && position.headingTrueDeg !== null) return { mode: 'heading', deg: normDeg(position.headingTrueDeg) };
  return { mode: 'north', deg: 0 };
}

function legSegments(a: LatLon, b: LatLon): number {
  return Math.min(MAX_LEG_SEGMENTS, Math.max(1, Math.ceil(haversineNm(a, b) / LEG_SEGMENT_NM)));
}

/** The map's display list, or null when there is nothing to show (no position and no route). */
export function buildMapModel(input: MapInput): MapModel | null {
  const { width, height, rangeNm, position, mission } = input;
  const route = mission?.route ?? null;
  const here: LatLon | null = position ? { latDeg: position.latDeg, lonDeg: position.lonDeg } : null;
  if (!here && !route) return null;

  const up = upOf(position, input.trackDeg);
  const following = here !== null;
  const cy = following ? height * AIRCRAFT_Y_FRACTION : height / 2;
  const pxPerNm = cy / rangeNm;
  const centre = here ?? (route ? greatCircleMidpoint(route.origin, route.destination) : { latDeg: 0, lonDeg: 0 });
  const proj: Projection = { centre, upDeg: up.deg, pxPerNm, cx: width / 2, cy };
  const at = (p: LatLon) => project(proj, p);

  const legs: MapModel['legs'] = [];
  const airports: MapModel['airports'] = [];
  if (route && mission) {
    const stops: { p: LatLon; code: string; role: MapAirportRole }[] = [{ p: route.origin, code: mission.origin.code, role: 'origin' }];
    if (route.pickup) stops.push({ p: route.pickup, code: mission.pickup?.pickup.code ?? '', role: 'pickup' });
    stops.push({ p: route.destination, code: mission.destination.code, role: 'destination' });
    // A Pickup Run flies to the pickup until the load is on board (or lost); then on to the destination.
    const currentLeg = route.pickup && mission.pickup?.status === 'pending' ? 0 : stops.length - 2;
    for (let i = 0; i + 1 < stops.length; i++) {
      const a = stops[i]!.p;
      const b = stops[i + 1]!.p;
      legs.push({ points: greatCirclePoints(a, b, legSegments(a, b)).map(at), current: i === currentLeg });
    }
    for (const s of stops) airports.push({ code: s.code, role: s.role, at: at(s.p) });
  }

  const radar = mission?.radar ?? null;
  const ring = radar
    ? {
        points: Array.from({ length: RING_POINTS }, (_, i) => at(destinationPoint(radar.centre, (360 * i) / RING_POINTS, radar.radiusNm))),
        centre: at(radar.centre),
        code: radar.siteCode,
      }
    : null;

  // Only steps that carry a point (overfly and hold, not behind a pending reveal) and a radius.
  const steps: MapStepPoint[] = [];
  for (const s of mission?.template?.steps ?? []) {
    if ((s.kind !== 'overfly' && s.kind !== 'hold') || !s.point || s.radiusNm === null) continue;
    steps.push({ kind: s.kind, status: s.status, label: s.place, at: at(s.point), radiusPx: s.radiusNm * pxPerNm, colour: stepColour(s.status) });
  }

  const dropZoneNm = mission && route ? efbDropZoneNm(mission) : null;
  const dropZone = route && dropZoneNm !== null ? { at: at(route.destination), radiusPx: dropZoneNm * pxPerNm } : null;

  const aircraftAt = here ? at(here) : null;
  // The map area's centre on the ground: a followed aircraft sits below it, so it lies ahead along the up bearing.
  const screenCentre = cy === height / 2 ? centre : destinationPoint(centre, up.deg, (cy - height / 2) / pxPerNm);
  const land = input.background === 'plain' ? visibleLand(screenCentre, Math.hypot(width, height) / 2 / pxPerNm).map((ring) => ring.map(at)) : [];
  return {
    upMode: up.mode,
    upDeg: up.deg,
    pxPerNm,
    aircraft: aircraftAt && position ? { at: aircraftAt, rotationDeg: normDeg((position.headingTrueDeg ?? up.deg) - up.deg) } : null,
    rangeRings: aircraftAt
      ? [
          { at: aircraftAt, radiusPx: (rangeNm / 2) * pxPerNm, nm: rangeNm / 2 },
          { at: aircraftAt, radiusPx: rangeNm * pxPerNm, nm: rangeNm },
        ]
      : [],
    legs,
    trail: input.trail.map((seg) => seg.map(at)),
    airports,
    steps,
    dropZone,
    ring,
    scaleBar: { nm: SCALE_BAR_NM, px: SCALE_BAR_NM * pxPerNm },
    northDeg: normDeg(-up.deg),
    screenCentre,
    land,
  };
}

/**
 * Where the sim's map image goes for a model on a `width` × `height` map
 * area: a square the size of the area's diagonal (so no corner shows when
 * it turns), centred on the area, covering the same ground per pixel, and
 * turned so the map's up bearing points up. As the SDK's MapBingLayer
 * sizes and turns its Bing image. The sim's image is not azimuthal, so far
 * from the centre at the widest zoom steps it drifts a little from the
 * canvas overlays.
 */
export function simMapViewOf(model: Pick<MapModel, 'screenCentre' | 'pxPerNm' | 'upDeg'>, width: number, height: number): SimMapView {
  const sizePx = Math.ceil(Math.hypot(width, height));
  return {
    centre: model.screenCentre,
    radiusM: (sizePx / 2 / model.pxPerNm) * M_PER_NM,
    sizePx,
    left: (width - sizePx) / 2,
    top: (height - sizePx) / 2,
    rotationDeg: normDeg(-model.upDeg),
  };
}

/** The next zoom step in (−1) or out (+1), clamped to MAP_RANGES_NM. */
export function zoomIndex(index: number, step: -1 | 1): number {
  return Math.min(MAP_RANGES_NM.length - 1, Math.max(0, index + step));
}
