/**
 * airports.db for multiplayer crews (M9 3c): the crew-base search and lookup
 * (any airport with a paved runway of at least MP_CREWS.baseRule.minRunwayFt,
 * balance.classes[4]) and the drop candidates around a base. Read-only.
 */
import { balance, MP_CREWS, type MpLaneKey } from '@smuggler/content';
import type { AirportQueries, AirportRecord } from '@smuggler/airportdb/db';
import type { DestinationCandidate, MpDropBase } from '@smuggler/engine';
import type { MpBaseOption } from '@smuggler/shared';
import { loadCandidates } from '../board/candidates';

export interface MpAirports {
  /** Drop candidates around a crew base for a lane (the lane's outer edge as the radius). */
  candidates(base: MpDropBase, lane: MpLaneKey): readonly DestinationCandidate[];
  /** Airports matching `text` (code, name or town) that meet the base rule; at most MP_CREWS.baseSearchLimit. */
  searchBases(text: string): MpBaseOption[];
  /** The airport with this code if it meets the base rule, else null. */
  base(code: string): MpBaseOption | null;
}

const RULE = MP_CREWS.baseRule;

export function mpAirports(queries: AirportQueries): MpAirports {
  /** The hits that meet the rule, with their longest paved runway (one batched runway read). */
  const asBases = (found: readonly AirportRecord[]): MpBaseOption[] => {
    const runways = queries.getRunwaysMany(found.map((a) => a.ident));
    const out: MpBaseOption[] = [];
    for (const a of found) {
      const paved = (runways.get(a.ident) ?? []).filter((r) => r.surfaceCategory === 'paved').reduce((m, r) => Math.max(m, r.lengthFt), 0);
      if (paved < RULE.minRunwayFt) continue;
      out.push({ code: a.code, name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg, municipality: a.municipality, isoCountry: a.isoCountry, longestPavedFt: paved });
    }
    return out;
  };
  return {
    candidates: (base, lane) => loadCandidates(queries, base, MP_CREWS.lanes[lane].maxNm, balance.classes[MP_CREWS.lanes[lane].dropClass].minRunwayFt),
    searchBases: (text) => asBases(queries.search(text, { minRunwayFt: RULE.minRunwayFt, requirePaved: RULE.requirePaved }, MP_CREWS.baseSearchLimit)),
    base: (code) => {
      const hit = queries.getByCode(code)[0];
      return hit ? (asBases([hit])[0] ?? null) : null;
    },
  };
}
