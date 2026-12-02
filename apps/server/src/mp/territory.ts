/**
 * MP territory (deep dive §14 [C]): the crew that ran the most recent work
 * through an airport holds it; ties are contested; it fades over time. Bragging
 * rights only: nothing reads it for pay. Work rows are written by deliveries
 * (board.ts); the fade is applied on read (rules.ts territoryStanding).
 */
import { MP_CREWS } from '@smuggler/content';
import type { MpCrewBadge, MpTerritoryReply } from '@smuggler/shared';
import { HttpError } from '../http';
import { territoryStanding } from './rules';


/** An airport code in a path, as the app stores them. */
export function parseAirportCode(raw: string | undefined): string {
  const code = (raw ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,10}$/.test(code)) throw new HttpError('notFound', 'not an airport code');
  return code;
}

export async function territoryOf(db: D1Database, airportCode: string, nowMs: number): Promise<MpTerritoryReply> {
  const cutoff = nowMs - MP_CREWS.territory.fadeDays * 24 * 3600 * 1000;
  const { results } = await db
    .prepare('SELECT crew_id AS crewId, kg, at AS atMs FROM mp_territory_work WHERE airport_code = ? AND at > ?')
    .bind(airportCode, cutoff)
    .all<{ crewId: string; kg: number; atMs: number }>();
  const standing = territoryStanding(results, nowMs);
  const top = standing.scores.slice(0, MP_CREWS.territoryContendersMax);
  const badges = new Map<string, MpCrewBadge>();
  for (const s of top) {
    const c = await db.prepare('SELECT crew_id, name, tag, colour FROM mp_crews WHERE crew_id = ?').bind(s.crewId).first<{ crew_id: string; name: string; tag: string; colour: string }>();
    if (c) badges.set(s.crewId, { crewId: c.crew_id, name: c.name, tag: c.tag, colour: c.colour });
  }
  const contenders = top.flatMap((s) => {
    const b = badges.get(s.crewId);
    return b ? [{ ...b, score: s.score }] : [];
  });
  return {
    ok: true,
    airportCode,
    holder: standing.holderId === null ? null : (badges.get(standing.holderId) ?? null),
    contested: standing.contested,
    contenders,
  };
}
