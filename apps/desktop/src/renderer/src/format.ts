/**
 * Display formatting for telemetry. Unit conversions for display happen here,
 * at the UI edge (BUILD_PLAN rule: store SI / aviation units, convert in the UI).
 */
import { DB_STATUS_TEXT, MISSIONS_TEXT, RUN_TEXT, SETTINGS_TEXT, TELEMETRY_TEXT, type BoardSortKey } from '@smuggler/content';
import { KG_PER_LB, type AirportDataStatus, type WeightUnit } from '@smuggler/shared';

const METERS_PER_STATUTE_MILE = 1609.344;

export function fmtNumber(v: number | null, digits: number, unit = ''): string {
  if (v === null) return TELEMETRY_TEXT.noValue;
  const n = v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return unit ? `${n} ${unit}` : n;
}

export function fmtLatLon(lat: number | null, lon: number | null): string {
  if (lat === null || lon === null) return TELEMETRY_TEXT.noValue;
  const u = TELEMETRY_TEXT.units;
  const ns = lat >= 0 ? u.north : u.south;
  const ew = lon >= 0 ? u.east : u.west;
  return `${Math.abs(lat).toFixed(4)}${u.deg} ${ns}, ${Math.abs(lon).toFixed(4)}${u.deg} ${ew}`;
}

export function fmtBool(v: boolean | null): string {
  if (v === null) return TELEMETRY_TEXT.noValue;
  return v ? TELEMETRY_TEXT.yes : TELEMETRY_TEXT.no;
}

/** Visibility: metres → statute miles (the unit the rough-weather rule uses). */
export function fmtVisibility(m: number | null): string {
  return m === null ? TELEMETRY_TEXT.noValue : fmtNumber(m / METERS_PER_STATUTE_MILE, 1, TELEMETRY_TEXT.units.sm);
}

/** Sim UTC as "YYYY-MM-DD HH:MM:SSZ". */
export function fmtZulu(ms: number | null): string {
  if (ms === null) return TELEMETRY_TEXT.noValue;
  return `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')}Z`;
}

export function fmtText(v: string | null): string {
  return v ?? TELEMETRY_TEXT.noValue;
}

/** Status-bar DB tooltip line for the shipped airport data. */
export function airportDataTooltip(status: AirportDataStatus): string {
  return status.ok
    ? DB_STATUS_TEXT.airportDataOk(status.sourceDate, status.airportCount, status.runwayCount)
    : DB_STATUS_TEXT.airportDataError(status.error);
}

/** Job payout: "$1,234". */
export function fmtUsd(usd: number): string {
  return `${MISSIONS_TEXT.units.usd}${Math.round(usd).toLocaleString('en-US')}`;
}

/** Money that may carry cents (the loan): "$1,153.45"; a whole amount shows no cents ("$1,200"). */
export function fmtUsdCents(usd: number): string {
  const cents = Math.round(usd * 100);
  const whole = cents % 100 === 0;
  const n = (cents / 100).toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  return `${MISSIONS_TEXT.units.usd}${n}`;
}

/** "550 XP". */
export function fmtXp(xp: number): string {
  return `${Math.round(xp).toLocaleString('en-US')} ${MISSIONS_TEXT.units.xp}`;
}

/**
 * The unit weights show in (M8 Settings → Units). Weights are stored and sent
 * in kg everywhere; only these formatters convert. App sets it from the
 * player's preferences at the top of every render, before any child renders,
 * so every weight on screen follows a change straight away.
 */
let displayWeightUnit: WeightUnit = 'kg';

export function setDisplayWeightUnit(unit: WeightUnit): void {
  displayWeightUnit = unit;
}

export function getDisplayWeightUnit(): WeightUnit {
  return displayWeightUnit;
}

/** A weight in kg as a whole number of the given unit (default: the display unit). */
export function kgIn(kg: number, unit: WeightUnit = displayWeightUnit): number {
  return Math.round(unit === 'lb' ? kg / KG_PER_LB : kg);
}

/** A whole number of the given unit back to kg (a form's input; kg stays as typed). */
export function kgFrom(value: number, unit: WeightUnit = displayWeightUnit): number {
  return unit === 'lb' ? Math.round(value * KG_PER_LB) : value;
}

function fmtWeightIn(kg: number, unit: WeightUnit): string {
  return `${kgIn(kg, unit).toLocaleString('en-US')} ${MISSIONS_TEXT.units[unit]}`;
}

/**
 * A whole weight in the display unit: "12 kg" or "26 lb". [D] No tonnes
 * display: heavy loads stay in kg or lb ("12,500 kg"), so the units match the
 * Settings choice and the board's KG / LB sort everywhere.
 */
export function fmtKg(kg: number): string {
  return fmtWeightIn(kg, displayWeightUnit);
}

/** A board sort key's label; the cargo key follows the display unit ("KG" / "LB"). */
export function sortKeyLabel(key: BoardSortKey): string {
  return key === 'cargo' ? SETTINGS_TEXT.units.sortKey[displayWeightUnit] : MISSIONS_TEXT.sort.keys[key];
}

/** Cargo weight in the display unit with the other in brackets: "60 kg (132 lb)" or "132 lb (60 kg)". */
export function fmtKgWithLb(kg: number): string {
  const other: WeightUnit = displayWeightUnit === 'lb' ? 'kg' : 'lb';
  return `${fmtWeightIn(kg, displayWeightUnit)} (${fmtWeightIn(kg, other)})`;
}

/** Whole feet: "1,200 ft". */
export function fmtFeet(ft: number): string {
  return `${Math.round(ft).toLocaleString('en-US')} ${TELEMETRY_TEXT.units.ft}`;
}

/** Whole nautical miles: "42 nm". */
export function fmtDistanceNm(nm: number): string {
  return `${Math.round(nm).toLocaleString('en-US')} ${MISSIONS_TEXT.units.nm}`;
}

/** Live distance to go, one decimal: "12.3 nm". */
export function fmtDistanceTenthNm(nm: number): string {
  return `${nm.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${MISSIONS_TEXT.units.nm}`;
}

/** A bonus fraction of base XP as a signed percent: 0.25 → "+25%", −0.05 → "−5%", 0 → "0%". */
export function fmtBonus(fraction: number): string {
  const pct = Math.round(fraction * 100);
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct)}${RUN_TEXT.units.percent}`;
}

/** A signed XP delta: 8 → "+8 XP", −2 → "−2 XP", 0 → "0 XP". */
export function fmtXpDelta(xp: number): string {
  const n = Math.round(xp);
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${Math.abs(n).toLocaleString('en-US')} ${MISSIONS_TEXT.units.xp}`;
}

/** Touchdown rate magnitude: "45 fpm". */
export function fmtFpm(fpm: number): string {
  return `${Math.round(Math.abs(fpm)).toLocaleString('en-US')} ${RUN_TEXT.units.fpm}`;
}

/** Seconds as whole minutes: "31 min". */
export function fmtMinutes(sec: number): string {
  return `${Math.round(sec / 60).toLocaleString('en-US')} ${RUN_TEXT.units.min}`;
}

/** Seconds as minutes and whole seconds: 65.7 → "1:05". */
export function fmtMinSec(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** A fraction as a whole percent: 0.254 → "25%". */
export function fmtPercent(fraction: number): string {
  return `${Math.round(fraction * 100)}${RUN_TEXT.units.percent}`;
}

/** A multiplier: 1.5 → "×1.5", 1 → "×1". */
export function fmtMultiplier(m: number): string {
  return `${RUN_TEXT.units.multiplier}${m.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

/** A UTC date and time to the minute: 1764497700000 → "2025-11-30 10:15". */
export function fmtDateTimeUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}
