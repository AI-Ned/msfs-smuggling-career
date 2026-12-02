/**
 * Lambert Conformal Conic (two standard parallels) on an ellipsoid, forward
 * only: geographic degrees → projected metres. The FAA sectional GeoTIFFs use
 * it (GeoKeys ProjCoordTrans 8, NAD83 / GRS 80). Pure.
 *
 * Formulas: J. P. Snyder, "Map Projections: A Working Manual" (USGS PP 1395,
 * 1987), eqs. 15-9 to 15-11 and 14-15; also IOGP Guidance Note 7-2 §3.2.1.1
 * (EPSG method 9802), whose worked example the tests check.
 */

export interface LccParams {
  /** Ellipsoid semi-major axis, m. */
  semiMajorM: number;
  inverseFlattening: number;
  stdParallel1Deg: number;
  stdParallel2Deg: number;
  originLatDeg: number;
  centralMeridianDeg: number;
  falseEastingM: number;
  falseNorthingM: number;
}

/** GRS 80 (NAD83), the FAA charts' ellipsoid. */
export const GRS80 = { semiMajorM: 6378137, inverseFlattening: 298.257222101 } as const;

const RAD = Math.PI / 180;

/** Returns a forward projection (lon, lat in degrees → x, y in metres). */
export function lambertConformalConic(p: LccParams): (lonDeg: number, latDeg: number) => { x: number; y: number } {
  const a = p.semiMajorM;
  const f = 1 / p.inverseFlattening;
  const e = Math.sqrt(2 * f - f * f);
  const m = (phi: number): number => Math.cos(phi) / Math.sqrt(1 - e * e * Math.sin(phi) ** 2);
  const t = (phi: number): number => {
    const es = e * Math.sin(phi);
    return Math.tan(Math.PI / 4 - phi / 2) / ((1 - es) / (1 + es)) ** (e / 2);
  };
  const phi1 = p.stdParallel1Deg * RAD;
  const phi2 = p.stdParallel2Deg * RAD;
  const m1 = m(phi1);
  const t1 = t(phi1);
  const n = Math.abs(phi1 - phi2) < 1e-12 ? Math.sin(phi1) : (Math.log(m1) - Math.log(m(phi2))) / (Math.log(t1) - Math.log(t(phi2)));
  const F = m1 / (n * t1 ** n);
  const rho0 = a * F * t(p.originLatDeg * RAD) ** n;
  return (lonDeg, latDeg) => {
    const rho = a * F * t(latDeg * RAD) ** n;
    let dLon = lonDeg - p.centralMeridianDeg;
    dLon = ((((dLon + 180) % 360) + 360) % 360) - 180;
    const theta = n * dLon * RAD;
    return { x: p.falseEastingM + rho * Math.sin(theta), y: p.falseNorthingM + rho0 - rho * Math.cos(theta) };
  };
}
