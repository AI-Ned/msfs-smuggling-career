/**
 * Sun position and sunrise/sunset (M3 mission modifiers: the night rules).
 * Pure: latitude/longitude in degrees, time as UTC epoch ms (the sim's UTC,
 * so the time slider counts).
 *
 * The algorithm is NOAA's solar calculator (the "General Solar Position
 * Calculations" and spreadsheet equations by the NOAA Global Monitoring
 * Laboratory, after Meeus, "Astronomical Algorithms"): accurate to about a
 * minute for sunrise/sunset between ±72° latitude, plenty for a game rule.
 * https://gml.noaa.gov/grad/solcalc/calcdetails.html
 *
 * The night test compares the sun's GEOMETRIC elevation with
 * balance.modifiers.sunDownBelowDeg (−0.833°, the standard sunrise/sunset
 * definition that already includes refraction and the sun's radius), so
 * "sun down" and "between sunset and sunrise" agree.
 *
 * Polar regions need no special case for the night test: in polar night the
 * sun stays below the threshold all day (always night), in the midnight sun
 * it stays above (never night). sunTimesUtc reports those days as
 * `polarNight` / `polarDay` instead of times.
 */

const DEG = Math.PI / 180;
const MS_PER_DAY = 86_400_000;
/** Julian date of the Unix epoch (1970-01-01T00:00Z). */
const JD_UNIX_EPOCH = 2_440_587.5;
/** Julian date of J2000.0 (2000-01-01T12:00 TT). */
const JD_J2000 = 2_451_545;

interface SunState {
  /** Declination, radians. */
  declRad: number;
  /** Equation of time, minutes. */
  eqTimeMin: number;
}

function sunState(utcMs: number): SunState {
  const jd = utcMs / MS_PER_DAY + JD_UNIX_EPOCH;
  const t = (jd - JD_J2000) / 36_525; // Julian centuries since J2000
  const l0 = (((280.46646 + t * (36_000.76983 + t * 0.0003032)) % 360) + 360) % 360; // mean longitude, deg
  const m = 357.52911 + t * (35_999.05029 - 0.0001537 * t); // mean anomaly, deg
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t); // orbit eccentricity
  const mRad = m * DEG;
  const c =
    Math.sin(mRad) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(2 * mRad) * (0.019993 - 0.000101 * t) + Math.sin(3 * mRad) * 0.000289;
  const trueLong = l0 + c;
  const omega = 125.04 - 1934.136 * t;
  const apparentLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG);
  const meanObliq = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliq = meanObliq + 0.00256 * Math.cos(omega * DEG);
  const declRad = Math.asin(Math.sin(obliq * DEG) * Math.sin(apparentLong * DEG));
  const y = Math.tan((obliq * DEG) / 2) ** 2;
  const l0Rad = l0 * DEG;
  const eqTimeRad =
    y * Math.sin(2 * l0Rad) -
    2 * e * Math.sin(mRad) +
    4 * e * y * Math.sin(mRad) * Math.cos(2 * l0Rad) -
    0.5 * y * y * Math.sin(4 * l0Rad) -
    1.25 * e * e * Math.sin(2 * mRad);
  return { declRad, eqTimeMin: (4 * eqTimeRad) / DEG };
}

/** The sun's geometric elevation above the horizon (degrees, −90…90) at a place and UTC time. */
export function solarElevationDeg(latDeg: number, lonDeg: number, utcMs: number): number {
  const { declRad, eqTimeMin } = sunState(utcMs);
  const minutesUtc = (((utcMs % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY) / 60_000;
  const trueSolarMin = (((minutesUtc + eqTimeMin + 4 * lonDeg) % 1440) + 1440) % 1440;
  const hourAngleDeg = trueSolarMin / 4 - 180;
  const lat = latDeg * DEG;
  const cosZenith = Math.sin(lat) * Math.sin(declRad) + Math.cos(lat) * Math.cos(declRad) * Math.cos(hourAngleDeg * DEG);
  const zenithDeg = Math.acos(Math.min(1, Math.max(-1, cosZenith))) / DEG;
  return 90 - zenithDeg;
}

/** True when the sun is down (elevation strictly below `belowDeg`) at the place and UTC time. */
export function isSunDown(latDeg: number, lonDeg: number, utcMs: number, belowDeg: number): boolean {
  return solarElevationDeg(latDeg, lonDeg, utcMs) < belowDeg;
}

/**
 * Sunrise and sunset around the local solar noon that falls on the UTC date
 * of `dateUtcMs` (so for a place far east, sunrise can be on the previous
 * UTC date). `polarDay` / `polarNight`: the sun never crosses `belowDeg` that day.
 */
export type SunTimes = { kind: 'normal'; sunriseMs: number; sunsetMs: number; solarNoonMs: number } | { kind: 'polarDay' } | { kind: 'polarNight' };

export function sunTimesUtc(latDeg: number, lonDeg: number, dateUtcMs: number, belowDeg: number): SunTimes {
  const dayStart = Math.floor(dateUtcMs / MS_PER_DAY) * MS_PER_DAY;
  const lat = latDeg * DEG;
  const zenithRad = (90 - belowDeg) * DEG;

  // Solar noon: refine once with the equation of time at the noon estimate.
  let noonMs = dayStart + (720 - 4 * lonDeg) * 60_000;
  noonMs = dayStart + (720 - 4 * lonDeg - sunState(noonMs).eqTimeMin) * 60_000;

  const event = (sign: -1 | 1): number | 'polarDay' | 'polarNight' => {
    // Two passes: the second uses the sun's declination and equation of time at the first estimate.
    let at = noonMs;
    for (let pass = 0; pass < 2; pass++) {
      const s = sunState(at);
      const cosHa = Math.cos(zenithRad) / (Math.cos(lat) * Math.cos(s.declRad)) - Math.tan(lat) * Math.tan(s.declRad);
      if (cosHa > 1) return 'polarNight';
      if (cosHa < -1) return 'polarDay';
      const haDeg = Math.acos(cosHa) / DEG;
      at = dayStart + (720 - 4 * lonDeg - s.eqTimeMin + sign * 4 * haDeg) * 60_000;
    }
    return at;
  };
  const rise = event(-1);
  const set = event(1);
  if (rise === 'polarDay' || set === 'polarDay') return { kind: 'polarDay' };
  if (rise === 'polarNight' || set === 'polarNight') return { kind: 'polarNight' };
  return { kind: 'normal', sunriseMs: Math.round(rise), sunsetMs: Math.round(set), solarNoonMs: Math.round(noonMs) };
}
