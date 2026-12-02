import { balance, factionById, MAP_PLAYER_STYLE, rivalOrgById } from '@smuggler/content';
import type { AirportInfluenceView, CrewRunView, HoldTier, LabView, LatLon, OwnedAircraftView } from '@smuggler/shared';
import { greatCirclePath, ringPath, type FeatureCollectionOf, type LineFeature, type PointFeature } from './job-overlay-geo';

/**
 * GeoJSON for the Map tab's player layers (deep dive §12 [C]; BUILD_PLAN §6
 * M4 item 4 "layers", with the M5 territory, M6 crew and M7 lab data):
 * - crew: a portrait disc with initials at each member, framed green when
 *   flying a run (at the run's estimated position, on an amber dashed route
 *   start → pickup → buyer) and red when idle at their station;
 * - fleet: a gold star per field with parked owned aircraft (not the one on
 *   your active run, not one a crew member flies);
 * - labs: a flask per lab, coloured by its product;
 * - territory: per airport, the leading faction's circle sized and faded by
 *   its influence (yours green), a dot for low zooms, and the hold ring
 *   (dashed Strong, solid Fortified) from main's hold tier.
 * Everything comes from main's views (CrewState, CrewRunsState, LabsView,
 * AircraftState, TerritoryState) and map:places positions; no game rule is
 * decided here. Pure (no DOM), so it is unit-tested. Colours and sizes are
 * MAP_PLAYER_STYLE (content).
 */

export interface PolygonFeature<P> {
  type: 'Feature';
  geometry: { type: 'Polygon'; coordinates: [number, number][][] };
  properties: P;
}

/** Where airport codes are (map:places). */
export type Places = ReadonlyMap<string, LatLon>;

const collection = <F>(features: F[]): FeatureCollectionOf<F> => ({ type: 'FeatureCollection', features });
const point = <P>(p: LatLon, properties: P): PointFeature<P> => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lonDeg, p.latDeg] }, properties });
const finite = (p: LatLon | null | undefined): p is LatLon => !!p && Number.isFinite(p.latDeg) && Number.isFinite(p.lonDeg);

// ---- crew ----

/** A roster member as the crew layer reads it (CrewState ranks' members). */
export interface CrewMarkerMember {
  id: string;
  name: string;
  stationCode: string;
}

export interface CrewPointProps {
  memberId: string;
  initials: string;
  name: string;
  flying: boolean;
  frame: string;
}

export interface CrewRouteProps {
  memberId: string;
  runId: string;
}

export interface CrewGeoJson {
  points: FeatureCollectionOf<PointFeature<CrewPointProps>>;
  routes: FeatureCollectionOf<LineFeature<CrewRouteProps>>;
}

/** Up to two initials: the first letters of the first and last words ("Ana de la Cruz" → "AC"). */
export function crewInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return '?';
  const first = [...words[0]!][0] ?? '';
  const last = words.length > 1 ? ([...words[words.length - 1]!][0] ?? '') : '';
  return (first + last).toUpperCase();
}

/**
 * Crew markers: a member on a run in flight is drawn at the run's estimated
 * position (or its start, before a position is known) with a green frame and
 * the run's route; any other member at their station with a red frame. A
 * member whose station has no known position is left out.
 */
export function crewGeoJson(
  members: readonly CrewMarkerMember[],
  inFlight: readonly Pick<CrewRunView, 'id' | 'memberId' | 'memberName' | 'path'>[],
  places: Places,
  style: typeof MAP_PLAYER_STYLE.crew = MAP_PLAYER_STYLE.crew,
): CrewGeoJson {
  const points: PointFeature<CrewPointProps>[] = [];
  const routes: LineFeature<CrewRouteProps>[] = [];
  const flying = new Set<string>();
  for (const run of inFlight) {
    const where = finite(run.path.position) ? run.path.position : finite(run.path.start) ? run.path.start : null;
    if (!where) continue;
    flying.add(run.memberId);
    const name = members.find((m) => m.id === run.memberId)?.name ?? run.memberName;
    points.push(point(where, { memberId: run.memberId, initials: crewInitials(name), name, flying: true, frame: style.flyingFrame }));
    const stops = [run.path.start, run.path.pickup, run.path.dest].filter(finite);
    for (let i = 1; i < stops.length; i += 1) {
      const a = stops[i - 1]!;
      const b = stops[i]!;
      if (a.latDeg === b.latDeg && a.lonDeg === b.lonDeg) continue;
      routes.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: greatCirclePath(a, b) }, properties: { memberId: run.memberId, runId: run.id } });
    }
  }
  for (const m of members) {
    if (flying.has(m.id)) continue;
    const at = places.get(m.stationCode);
    if (!finite(at)) continue;
    points.push(point(at, { memberId: m.id, initials: crewInitials(m.name), name: m.name, flying: false, frame: style.idleFrame }));
  }
  return { points: collection(points), routes: collection(routes) };
}

// ---- fleet ----

export interface FleetPointProps {
  code: string;
  count: number;
  names: string;
}

/**
 * One gold star per field with parked owned aircraft: not the aircraft on
 * your active run (it moves with you) and not one a crew member flies (it is
 * on the crew route). Fields with no known position are left out.
 */
export function fleetGeoJson(
  owned: readonly Pick<OwnedAircraftView, 'id' | 'name' | 'locationCode' | 'onActiveRun'>[],
  crewFlownIds: ReadonlySet<string>,
  places: Places,
): FeatureCollectionOf<PointFeature<FleetPointProps>> {
  const byCode = new Map<string, string[]>();
  for (const o of owned) {
    if (o.onActiveRun || crewFlownIds.has(o.id)) continue;
    const names = byCode.get(o.locationCode) ?? [];
    names.push(o.name);
    byCode.set(o.locationCode, names);
  }
  const features: PointFeature<FleetPointProps>[] = [];
  for (const [code, names] of [...byCode].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const at = places.get(code);
    if (finite(at)) features.push(point(at, { code, count: names.length, names: names.join(', ') }));
  }
  return collection(features);
}

// ---- labs ----

export interface LabPointProps {
  labId: string;
  code: string;
  productId: string;
  colour: string;
  opacity: number;
  /** Icon offset in px, so several labs at one field sit side by side. */
  offset: [number, number];
}

/** The flask colour of a lab product (MAP_PLAYER_STYLE.labs). */
export function labProductColour(productId: string, style: typeof MAP_PLAYER_STYLE.labs = MAP_PLAYER_STYLE.labs): string {
  return style.productColours[productId] ?? style.otherColour;
}

/** A flask per lab, coloured by product, faded while paused; labs at one field side by side. */
export function labsGeoJson(
  labs: readonly Pick<LabView, 'id' | 'code' | 'productId' | 'status'>[],
  places: Places,
  style: typeof MAP_PLAYER_STYLE.labs = MAP_PLAYER_STYLE.labs,
): FeatureCollectionOf<PointFeature<LabPointProps>> {
  const byCode = new Map<string, Pick<LabView, 'id' | 'code' | 'productId' | 'status'>[]>();
  for (const lab of labs) byCode.set(lab.code, [...(byCode.get(lab.code) ?? []), lab]);
  const features: PointFeature<LabPointProps>[] = [];
  for (const [code, here] of byCode) {
    const at = places.get(code);
    if (!finite(at)) continue;
    here.forEach((lab, i) => {
      const dx = (i - (here.length - 1) / 2) * style.spacingPx;
      features.push(
        point(at, {
          labId: lab.id,
          code,
          productId: lab.productId,
          colour: labProductColour(lab.productId, style),
          opacity: lab.status === 'paused' ? style.pausedOpacity : 1,
          offset: [dx, 0],
        }),
      );
    });
  }
  return collection(features);
}

// ---- territory ----

export type HoldRing = 'none' | 'strong' | 'fortified';

export interface TerritoryProps {
  code: string;
  factionId: string;
  influence: number;
  colour: string;
  yours: boolean;
  /** Circle fill opacity. */
  opacity: number;
  /** Dot radius at low zoom, px. */
  dotPx: number;
  /** §12 small ring: dashed Strong, solid Fortified (main's hold tier). */
  hold: HoldRing;
  /** The ring's colour: the controlling faction's. */
  ringColour: string;
}

export interface TerritoryGeoJson {
  /** Circles on the ground, drawn from MAP_PLAYER_STYLE.territory.collapseBelowZoom. */
  areas: FeatureCollectionOf<PolygonFeature<TerritoryProps>>;
  /** One point per airport: the dot below the collapse zoom, and the hold ring at every zoom. */
  dots: FeatureCollectionOf<PointFeature<TerritoryProps>>;
}

/** A faction's map colour: your side green; else the playable faction's or rival organisation's colour (content); else the unknown colour. */
export function factionMapColour(factionId: string, sideId: string | null, style: typeof MAP_PLAYER_STYLE.territory = MAP_PLAYER_STYLE.territory): string {
  if (sideId !== null && factionId === sideId) return style.yoursColour;
  return factionById(factionId)?.colour ?? rivalOrgById(factionId)?.colour ?? style.unknownColour;
}

const holdRingOf = (tier: HoldTier): HoldRing => (tier === 'strong' || tier === 'fortified' ? tier : 'none');

/**
 * Per airport with influence and a position: the leading faction (main sorts
 * them highest first) drawn in its colour, the circle's radius and opacity
 * scaled by its influence over balance.territory.maxInfluence (clamped), and
 * the hold ring of the airport's hold tier in the controller's colour.
 */
export function territoryGeoJson(
  airports: readonly AirportInfluenceView[] | null | undefined,
  sideId: string | null,
  style: typeof MAP_PLAYER_STYLE.territory = MAP_PLAYER_STYLE.territory,
  maxInfluence: number = balance.territory.maxInfluence,
): TerritoryGeoJson {
  const areas: PolygonFeature<TerritoryProps>[] = [];
  const dots: PointFeature<TerritoryProps>[] = [];
  for (const a of airports ?? []) {
    const lead = a.factions[0];
    if (!lead || !(lead.influence > 0)) continue;
    const centre = { latDeg: a.latDeg ?? Number.NaN, lonDeg: a.lonDeg ?? Number.NaN };
    if (!finite(centre)) continue;
    const share = Math.min(1, Math.max(0, lead.influence / maxInfluence));
    const hold = holdRingOf(a.holdTier);
    const ringColour = factionMapColour(hold !== 'none' && a.controllerId !== null ? a.controllerId : lead.factionId, sideId, style);
    const props: TerritoryProps = {
      code: a.code,
      factionId: lead.factionId,
      influence: lead.influence,
      colour: factionMapColour(lead.factionId, sideId, style),
      yours: sideId !== null && lead.factionId === sideId,
      opacity: style.minOpacity + (style.maxOpacity - style.minOpacity) * share,
      dotPx: style.minDotPx + (style.maxDotPx - style.minDotPx) * share,
      hold,
      ringColour,
    };
    const radiusNm = style.minRadiusNm + (style.maxRadiusNm - style.minRadiusNm) * share;
    areas.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ringPath(centre, radiusNm)] }, properties: props });
    dots.push(point(centre, props));
  }
  return { areas: collection(areas), dots: collection(dots) };
}
