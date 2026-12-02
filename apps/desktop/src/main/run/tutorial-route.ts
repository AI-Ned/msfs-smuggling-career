import type { AirportQueries } from '@smuggler/airportdb/db';
import { factionById } from '@smuggler/content';
import { tutorialRouteOf } from '@smuggler/engine';
import type { TutorialRoute } from '@smuggler/shared';
import { toBoardAirport } from '../board/candidates';

/**
 * The faction's tutorial route (content FACTIONS[].tutorialRoute) resolved
 * against airports.db. Null when the faction is unknown to this build or
 * either airport is missing from the shipped data.
 */
export function resolveTutorialRoute(factionId: string, queries: AirportQueries | null): TutorialRoute | null {
  const faction = factionById(factionId);
  if (!faction || !queries) return null;
  const origin = queries.getByCode(faction.tutorialRoute.originCode)[0];
  const destination = queries.getByCode(faction.tutorialRoute.destinationCode)[0];
  if (!origin || !destination) return null;
  return tutorialRouteOf(toBoardAirport(origin), toBoardAirport(destination));
}
