/**
 * Airport data read from the sim's facility database through SimConnect
 * (M0 facilities spike; the M1 airport pipeline decides whether to merge it,
 * BUILD_PLAN §5 step 6). SI units, plus degrees for angles.
 *
 * A field is `null` when the sim did not deliver it.
 */

/**
 * Runway surface category used by game rules. `unknown` covers the sim's
 * UNKNOWN/UNDEFINED values and any value this version doesn't know.
 */
export type RunwaySurfaceCategory = 'paved' | 'unpaved' | 'water' | 'unknown';

export interface FacilityRunway {
  /** e.g. "09L/27R"; null when the runway numbers were not delivered. */
  designation: string | null;
  /** Runway heading (true), degrees. */
  headingDeg: number | null;
  /** Includes displaced thresholds, excludes blast pads and overruns (SimConnect docs). */
  lengthM: number | null;
  widthM: number | null;
  surface: RunwaySurfaceCategory;
  /** The raw SimConnect SURFACE enum value, kept so the mapping can be revised later. */
  surfaceRaw: number | null;
  /**
   * True when the runway has edge or centre-line lights, false when it has
   * neither, null when the sim did not report lighting.
   */
  lighted: boolean | null;
}

export interface FacilityAirport {
  /** Sim ident (ICAO code, or a local ident for small fields). */
  ident: string;
  /** ICAO region code from the sim's facility list ("" when none). */
  region: string;
  latDeg: number;
  lonDeg: number;
  elevationM: number | null;
  runways: FacilityRunway[];
}
