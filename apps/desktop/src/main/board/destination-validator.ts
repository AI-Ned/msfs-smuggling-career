import type { FacilityAirport } from '@smuggler/shared';

/** The one facility read validation needs (FacilitiesClient.getAirport in the app, a fake in tests). */
export interface AirportLookup {
  getAirport(ident: string): Promise<FacilityAirport>;
}

/**
 * Outcome of checking one destination code against MSFS (BUILD_PLAN §5 step 6,
 * the M0 decision "validate each candidate ident"):
 * - `found`: the sim has it, at these coordinates;
 * - `notFound`: the sim definitely doesn't have it (drop the destination);
 * - `notValidated`: no answer (not connected, timeout, code too long for the
 *   protocol). The job stays on the board.
 */
export type ValidationResult =
  | { kind: 'found'; latDeg: number; lonDeg: number }
  | { kind: 'notFound' }
  | { kind: 'notValidated'; reason: 'identTooLong' | 'unavailable' };

/**
 * Idents longer than this can't be looked up under protocol KittyHawk, whose
 * ICAO field holds at most 5 characters (packages/sim/README.md "Findings").
 */
export const MSFS_MAX_IDENT_LENGTH = 5;

/** Errors carrying `notFound: true` (FacilityRequestError) mean "the sim has no such airport". */
function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { notFound?: unknown }).notFound === true;
}

/**
 * Checks destination codes against MSFS one at a time and caches definite
 * answers (found / not found) for the session. "No answer" is not cached, so
 * a later attempt (e.g. once the sim connects) tries again.
 */
export class DestinationValidator {
  private readonly cache = new Map<string, ValidationResult>();

  constructor(
    private readonly lookup: AirportLookup,
    private readonly maxIdentLength = MSFS_MAX_IDENT_LENGTH,
  ) {}

  /** A cached definite answer, or undefined. */
  cached(code: string): ValidationResult | undefined {
    return this.cache.get(code);
  }

  /** True when MSFS already said it has no airport with this code. */
  isKnownMissing(code: string): boolean {
    return this.cache.get(code)?.kind === 'notFound';
  }

  async validate(code: string): Promise<ValidationResult> {
    if (code.length > this.maxIdentLength) return { kind: 'notValidated', reason: 'identTooLong' };
    const hit = this.cache.get(code);
    if (hit) return hit;
    try {
      const airport = await this.lookup.getAirport(code);
      const result: ValidationResult = { kind: 'found', latDeg: airport.latDeg, lonDeg: airport.lonDeg };
      this.cache.set(code, result);
      return result;
    } catch (err) {
      if (isNotFound(err)) {
        const result: ValidationResult = { kind: 'notFound' };
        this.cache.set(code, result);
        return result;
      }
      return { kind: 'notValidated', reason: 'unavailable' };
    }
  }
}
