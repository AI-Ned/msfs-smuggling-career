import { AIRCRAFT_TEXT, balance, CAREER_MODE_TEXT, EFB_TEXT, HEAT_CALL_TEXT, LIGHTING_TEXT, MISSION_DETAILS_TEXT, MISSIONS_TEXT, jobCargoName, modifierById, MODIFIER_TEXT, PICKUP_TEXT, RADAR_TEXT, RUN_TEXT, TEMPLATE_TEXT, TERRAIN_TEXT } from '@smuggler/content';
import { efbMissionModifierStatus, efbMissionRequirements, KG_PER_LB, pickupStepStatuses, type CareerMode, type EfbMissionDetails, type MissionRequirement, type MissionTerrain, type ModifierLiveStatus, type ModifierStatusView, type RadarLiveStatus, type RadarStatusView, type TemplateStepStatus, type TemplateStepView } from '@smuggler/shared';
import type { EfbLinkState } from './link/efb-link';

/** The text rows the status page shows, derived from the link state. Pure, so it is unit-tested. */
export interface StatusRows {
  connection: string;
  appVersion: string;
  sim: string;
  position: string;
  heading: string;
  altitude: string;
  groundSpeed: string;
}

const T = EFB_TEXT;

function coord(value: number, positive: string, negative: string): string {
  return `${Math.abs(value).toFixed(4)}${T.units.deg} ${value >= 0 ? positive : negative}`;
}

function rounded(value: number | null | undefined, unit: string): string {
  return value === null || value === undefined ? T.noValue : `${Math.round(value)} ${unit}`;
}

export function statusRows(state: EfbLinkState): StatusRows {
  const p = state.position;
  const s = state.simStatus;
  let sim: string = T.noValue;
  if (s) {
    sim = T.simState[s.state];
    if (s.state === 'connected' && s.inFlight !== null) sim += ` (${s.inFlight ? T.inFlight : T.inMenus})`;
  }
  return {
    connection: T.connection[state.connection],
    appVersion: state.appVersion ?? T.noValue,
    sim,
    position: p ? `${coord(p.latDeg, T.units.north, T.units.south)}  ${coord(p.lonDeg, T.units.east, T.units.west)}` : T.noValue,
    heading: p && p.headingTrueDeg !== null ? `${Math.round(p.headingTrueDeg) % 360}${T.units.deg}` : T.noValue,
    altitude: rounded(p?.altFt, T.units.ft),
    groundSpeed: rounded(p?.gsKt, T.units.kt),
  };
}

// ---------------------------------------------------------------------------
// Mission view (M2 Mission Details, approved 2026-12-01): the desktop's
// sentences (content MISSION_DETAILS_TEXT), formatted without Intl so it runs
// the same in Coherent GT.

/** Whole number with thousands separators: 12345.6 → "12,346". */
export function whole(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function nm(n: number): string {
  return `${whole(n)} ${T.units.nm}`;
}

/** Weight in kg with lb: "60 kg (132 lb)". */
export function kgWithLb(kg: number): string {
  return `${whole(kg)} ${T.units.kg} (${whole(kg / KG_PER_LB)} ${T.units.lb})`;
}

/** A bonus fraction as a signed whole percent: 0.25 → "+25%". */
function bonus(fraction: number): string {
  const pct = Math.round(fraction * 100);
  return `${pct > 0 ? '+' : ''}${pct}${T.units.percent}`;
}

/** Metres as statute miles, one decimal: 4828 → "3.0 sm". */
function statuteMiles(m: number): string {
  return `${(m / 1609.344).toFixed(1)} ${T.units.sm}`;
}

function minutes(sec: number): string {
  return `${whole(sec / 60)} ${T.units.min}`;
}

export type EfbRequirementStatus = 'met' | 'unmet' | 'unknown' | 'risk' | 'info';

export interface EfbRow {
  label: string;
  value: string;
}

export interface EfbRequirementRow {
  status: EfbRequirementStatus;
  /** The status chip text (OK, NOT MET, UNKNOWN, RISK, RULE). */
  chip: string;
  text: string;
}

/** The modifier's live status line on the Mission view (M3 task 1b). */
export interface EfbModifierLine {
  status: ModifierLiveStatus;
  label: string;
  text: string;
}

/** The radar pill as one line: "Radar: Seen by ZBIG · heat 40%". */
export interface EfbRadarLine {
  label: string;
  status: RadarLiveStatus;
  text: string;
}

/** The radar pill's line, in the desktop banner's wording (M3 task 4c). Heat in whole percent, rounded down. */
export function radarStatusLine(v: RadarStatusView): EfbRadarLine {
  const p = RADAR_TEXT.pill;
  const heat = `${Math.floor(Math.min(1, Math.max(0, v.heat)) * 100)}%`;
  const cut = `${Math.round((1 - v.spottedMultiplier) * 100)}%`;
  const text =
    v.status === 'waiting'
      ? p.waiting
      : v.status === 'seen'
        ? p.seen(v.siteCode, heat)
        : v.status === 'heat'
          ? p.heat(heat)
          : v.status === 'clear'
            ? p.clear
            : v.status === 'spotted'
              ? p.spotted(cut)
              : p.notTracked;
  return { label: RADAR_TEXT.label, status: v.status, text };
}

/** The Mission view: "No active job", or the three sections (with the modifier's live status line when the job has one). */
export type MissionView =
  | { kind: 'none'; text: string }
  | {
      kind: 'mission';
      title: string;
      /** The modifier's live status line; absent when the job has none. */
      modifier?: EfbModifierLine;
      /** The radar heat line (M3 task 4c); absent unless the run is a watched Challenging run. */
      radar?: EfbRadarLine;
      route: EfbRow[];
      fuel: EfbRow[];
      notes: string[];
      requirements: EfbRequirementRow[];
      /** A scripted operation's steps (M3 task 2b); absent on every other job. */
      operation?: EfbOperation;
      /** A Pickup Run's two steps (M3 task 3a); absent on every other job. */
      pickup?: EfbOperation;
    };

/** A scripted operation on the Mission view: its name and one line per step with its status. */
export interface EfbOperation {
  title: string;
  steps: { status: TemplateStepStatus; chip: string; text: string }[];
}

/** One operation step as text, the desktop checklist's wording (TEMPLATE_TEXT.steps). */
export function operationStepText(s: TemplateStepView): string {
  const t = TEMPLATE_TEXT.steps;
  const place = s.place ?? '?';
  const ft = (v: number) => `${whole(v)} ${T.units.ft}`;
  switch (s.kind) {
    case 'depart':
      return t.depart(place);
    case 'overfly': {
      const radius = nm(s.radiusNm ?? 0);
      const band =
        s.minAglFt !== null && s.maxAglFt !== null
          ? TEMPLATE_TEXT.bandBetween(ft(s.minAglFt), ft(s.maxAglFt))
          : s.maxAglFt !== null
            ? TEMPLATE_TEXT.bandBelow(ft(s.maxAglFt))
            : s.minAglFt !== null
              ? TEMPLATE_TEXT.bandAbove(ft(s.minAglFt))
              : null;
      return band ? t.overflyBand(place, radius, band) : t.overfly(place, radius);
    }
    case 'hold':
      return t.hold(place, nm(s.radiusNm ?? 0), minutes(s.holdSec ?? 0));
    case 'call':
      return t.call;
    case 'reveal':
      return s.place === null ? t.reveal : t.revealed(s.place);
    case 'land':
      return t.land(place);
  }
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}${T.units.percent}`;
}

/**
 * The modifier's live status as one line, the desktop banner's wording
 * (MODIFIER_TEXT.live): "Low Level · AT RISK · above 2,500 ft for 2 s / 3 s".
 */
export function modifierStatusLine(v: ModifierStatusView): EfbModifierLine {
  const t = MODIFIER_TEXT.live;
  const parts = [modifierById(v.modifierId)?.name ?? MODIFIER_TEXT.unknown(v.modifierId), t.status[v.status]];
  if (v.roughShareTarget !== null) parts.push(v.roughShare === null ? t.roughNone(percent(v.roughShareTarget)) : t.rough(percent(v.roughShare), percent(v.roughShareTarget)));
  if (v.ceilingFtAgl !== null && v.graceSec !== null) {
    const ceiling = `${whole(v.ceilingFtAgl)} ${T.units.ft}`;
    parts.push(v.aboveSec !== null ? t.above(ceiling, `${Math.floor(v.aboveSec)} ${T.units.sec}`, `${whole(v.graceSec)} ${T.units.sec}`) : t.ceiling(ceiling));
  }
  return { status: v.status, label: t.efbLabel, text: parts.join(' · ') };
}

function statusOf(met: boolean | null): EfbRequirementStatus {
  return met === null ? 'unknown' : met ? 'met' : 'unmet';
}

/**
 * One requirement as a status and a sentence (exhaustive: a new kind fails to compile here).
 * `opOrigin` (M3 task 2c nit): a scripted operation's origin; "accepted away from the origin"
 * then says its takeoff still has to be from there.
 * `mode` (M3 task 4a): the run's mode at accept; the crash rule reads differently per mode.
 */
export function requirementRow(r: MissionRequirement, opOrigin: string | null = null, mode: CareerMode = 'normal'): EfbRequirementRow {
  const t = MISSION_DETAILS_TEXT.requirement;
  let status: EfbRequirementStatus;
  let text: string;
  switch (r.kind) {
    case 'aircraftClass':
      // The first flight accepts any aircraft, and under Fly Any Class (M8 sandbox) the class is a recommendation: notes, never failures.
      if (r.waived) {
        status = 'info';
        text = t.aircraftClassAnyAircraft(MISSIONS_TEXT.aircraftClass(r.requiredClass));
      } else if (r.recommended) {
        status = r.met === true ? 'met' : 'info';
        text = t.aircraftClassRecommended(MISSIONS_TEXT.aircraftClass(r.requiredClass));
      } else {
        status = statusOf(r.met);
        text = t.aircraftClass(MISSIONS_TEXT.aircraftClass(r.requiredClass));
      }
      break;
    case 'cargoCapacity':
      if (r.waived) {
        status = 'info';
        text = t.cargoAnyAircraft(kgWithLb(r.cargoKg));
      } else if (r.capacityKg === null || r.met === null) {
        status = 'unknown';
        text = t.cargoUnknown(kgWithLb(r.cargoKg));
      } else {
        status = statusOf(r.met);
        text = r.met ? t.cargoFits(kgWithLb(r.cargoKg), kgWithLb(r.capacityKg)) : t.tooHeavy(kgWithLb(r.cargoKg), kgWithLb(r.capacityKg));
      }
      break;
    case 'range':
      if (r.rangeNm === null || r.fuelStopNeeded === null) {
        status = 'unknown';
        text = t.rangeUnknown(nm(r.distanceNm));
      } else {
        status = r.fuelStopNeeded ? 'unmet' : 'met';
        text = r.fuelStopNeeded ? t.fuelStops(nm(r.distanceNm), nm(r.rangeNm)) : t.rangeFits(nm(r.distanceNm), nm(r.rangeNm));
      }
      break;
    case 'arrival':
      status = 'info';
      text = t.arrival(nm(r.radiusNm), `${whole(r.stoppedBelowKt)} ${T.units.kt}`);
      break;
    case 'fuelStopsAllowed':
      status = 'info';
      text = t.fuelStopsAllowed;
      break;
    case 'crashRule':
      status = 'info';
      text = mode === 'challenging' ? t.crashRuleChallenging : t.crashRule(nm(r.penaltyRadiusNm));
      break;
    case 'notAtOrigin':
      status = 'info';
      text = opOrigin === null ? t.notAtOrigin : t.notAtOriginOp(opOrigin);
      break;
    case 'failureRisk':
      status = 'risk';
      text = t.failureRisk(AIRCRAFT_TEXT.parts[r.worstPart]);
      break;
    case 'tutorialCeiling':
      status = 'info';
      text = t.tutorialCeiling(`${whole(r.maxAglFt)} ${T.units.ft}`);
      break;
    case 'modifier': {
      status = 'info';
      const name = modifierById(r.modifierId)?.name ?? MODIFIER_TEXT.unknown(r.modifierId);
      text = r.allOrNothing ? t.modifierCombo(name, bonus(r.xpBonus)) : t.modifier(name, bonus(r.xpBonus));
      break;
    }
    case 'altitudeCeiling':
      status = 'info';
      text = t.altitudeCeiling(`${whole(r.maxAglFt)} ${T.units.ft}`, `${whole(r.graceSec)} ${T.units.sec}`);
      break;
    case 'roughShare':
      status = 'info';
      text = t.roughShare(`${Math.round(r.minShare * 100)}${T.units.percent}`, `${whole(r.windKtAtLeast)} ${T.units.kt}`, statuteMiles(r.visibilityBelowM));
      break;
    case 'night':
      status = 'info';
      text = t.night;
      break;
    case 'propsOnly':
      status = 'info';
      text = t.propsOnly;
      break;
    case 'offFieldDrop':
      status = 'info';
      text = t.offFieldDrop(nm(r.radiusNm));
      break;
    default: {
      const unknown: never = r;
      return unknown;
    }
  }
  return { status, chip: MISSION_DETAILS_TEXT.status[status], text };
}

/** The Mission view of the link state's mission (null: "No active job"). Pure, so it is unit-tested. */
export function missionView(m: EfbMissionDetails | null): MissionView {
  if (!m) return { kind: 'none', text: T.mission.noActiveJob };
  const d = MISSION_DETAILS_TEXT;
  const l = d.labels;
  // A hit (M5 item 4) carries one passenger (jobCargoName), not a good.
  const commodity = jobCargoName(m.commodityId) ?? MISSIONS_TEXT.unknownCommodity;
  const aircraftName = m.aircraft ? d.aircraft(m.aircraft.name, MISSIONS_TEXT.aircraftClass(m.aircraft.class)) : d.noAircraft;
  const { fuel, timing } = m;
  const fuelRows: EfbRow[] =
    fuel.expectedBurnKg === null || fuel.recommendedKg === null
      ? [{ label: l.recommended, value: d.noFuelBaseline }]
      : [
          { label: l.recommended, value: kgWithLb(fuel.recommendedKg) },
          { label: l.expectedBurn, value: kgWithLb(fuel.expectedBurnKg) },
          ...(fuel.flowKgPerHour === null ? [] : [{ label: l.flow, value: d.perHour(kgWithLb(fuel.flowKgPerHour)) }]),
        ];
  const opOrigin = m.template?.steps.some((s) => s.kind === 'depart') ? m.origin.code : null;
  // An off-field drop's modifier line, rule line and live status arrive in its own block (shared efb.ts v3 note).
  const modifierStatus = efbMissionModifierStatus(m);
  // The run's mode at accept (M3 task 4a; optional on the wire): absent reads as Normal.
  const mode = m.mode ?? 'normal';
  const lights = LIGHTING_TEXT;
  const p = m.pickup;
  const pickupRows: EfbRow[] = p
    ? [
        { label: PICKUP_TEXT.missionPickup, value: d.airport(p.pickup.code, p.pickup.name) },
        { label: lights.labelAt(p.pickup.code), value: lights.value[p.lighting] },
      ]
    : [];
  return {
    kind: 'mission',
    title: p ? `${m.origin.code} → ${p.pickup.code} → ${m.destination.code}` : `${m.origin.code} → ${m.destination.code}`,
    ...(modifierStatus ? { modifier: modifierStatusLine(modifierStatus) } : {}),
    ...(m.radarStatus ? { radar: radarStatusLine(m.radarStatus) } : {}),
    route: [
      { label: l.from, value: d.airport(m.origin.code, m.origin.name) },
      ...pickupRows,
      { label: l.to, value: d.airport(m.destination.code, m.destination.name) },
      // The heat call (M3 task 4d; optional on the wire): "ZDST → ZALT, same pay". The destination above is already the alternate.
      ...(m.heatCall ? [{ label: HEAT_CALL_TEXT.efbLabel, value: HEAT_CALL_TEXT.efbValue(m.heatCall.originalDestination.code, m.destination.code) }] : []),
      { label: lights.label, value: lights.value[m.destinationLighting ?? 'unknown'] },
      // A watched job (M3 task 4b; optional on the wire, Challenging runs only). The ring is drawn on the EFB map in M8.
      ...(m.radar ? [{ label: RADAR_TEXT.label, value: RADAR_TEXT.value(m.radar.siteCode, RADAR_TEXT.ringType[m.radar.type]) }] : []),
      // Terrain (M3 item 3c; optional on the wire).
      ...(m.terrain ? [terrainRow(m.terrain)] : []),
      { label: l.distance, value: nm(m.distanceNm) },
      ...(p ? [{ label: PICKUP_TEXT.missionLegs, value: PICKUP_TEXT.legs(nm(p.firstLegNm), nm(p.secondLegNm)) }] : []),
      { label: l.cargo, value: d.cargo(commodity, kgWithLb(m.cargoKg)) },
      { label: l.tier, value: d.tier(m.tier) },
      { label: l.payout, value: `${T.units.usd}${whole(m.payoutUsd)}` },
      { label: l.xp, value: `${whole(m.xp)} ${T.units.xp}` },
      { label: l.aircraft, value: m.aircraft?.rented ? d.rented(aircraftName) : aircraftName },
      { label: CAREER_MODE_TEXT.label, value: CAREER_MODE_TEXT.names[mode] },
    ],
    fuel: [
      ...fuelRows,
      { label: l.deadline, value: d.deadlineNone },
      {
        label: l.timeTarget,
        value: timing.benchmarkSec === null || timing.slowAboveSec === null ? d.noTimeTarget : d.timeTarget(minutes(timing.benchmarkSec), minutes(timing.slowAboveSec)),
      },
    ],
    notes: [
      d.fuelIncludes(`${Math.round(fuel.contingencyFraction * 100)}%`, `${whole(fuel.reserveMinutes)} ${T.units.min}`),
      d.notTimed,
      ...(p ? [`${PICKUP_TEXT.missionMultiplier(`${RUN_TEXT.units.multiplier}${String(Math.round(p.multiplier * 100) / 100)}`)} ${PICKUP_TEXT.missionRange}`] : []),
    ],
    requirements: [
      ...efbMissionRequirements(m).map((r) => requirementRow(r, opOrigin, mode)),
      ...(m.radar
        ? [{ status: 'info' as const, chip: d.status.info, text: RADAR_TEXT.requirement(m.radar.siteCode, m.radar.siteName, nm(m.radar.radiusNm), RADAR_TEXT.ringType[m.radar.type], `${whole(balance.radar.minAglFt)} ${T.units.ft}`) }]
        : []),
      ...(m.terrain ? terrainRequirementRows(m.terrain, m.aircraft?.name ?? null) : []),
    ],
    ...(m.template
      ? {
          operation: {
            title: TEMPLATE_TEXT.missionHeading(m.template.name),
            steps: m.template.steps.map((s) => ({ status: s.status, chip: TEMPLATE_TEXT.status[s.status], text: operationStepText(s) })),
          },
        }
      : {}),
    ...(p ? { pickup: pickupView(p.pickup.code, m.destination.code, p.status) } : {}),
  };
}

/** A Pickup Run's two steps, the desktop checklist's wording (PICKUP_TEXT.steps). */
export function pickupView(pickupCode: string, destinationCode: string, status: Parameters<typeof pickupStepStatuses>[0]): EfbOperation {
  const t = PICKUP_TEXT;
  const s = pickupStepStatuses(status);
  return {
    title: t.missionHeading,
    steps: [
      { status: s.load, chip: t.status[s.load], text: t.steps.load(pickupCode) },
      { status: s.deliver, chip: t.status[s.deliver], text: t.steps.deliver(destinationCode) },
    ],
  };
}

/** Terrain heights to the nearest TERRAIN_TEXT.displayStepFt (the desktop's fmtTerrainFt): "12,300 ft". */
function terrainFt(ft: number): string {
  return `${whole(TERRAIN_TEXT.displayFt(ft))} ${T.units.ft}`;
}

/** The route row for the highest ground (M3 item 3c), the desktop's wording. */
export function terrainRow(t: MissionTerrain): EfbRow {
  return { label: TERRAIN_TEXT.label, value: TERRAIN_TEXT.value(terrainFt(t.maxElevationFt), TERRAIN_TEXT.source[t.source]) };
}

/** The terrain requirement rows (M3 item 3c): high ground as a rule, peaks above the ceiling as a risk; only when they apply. */
export function terrainRequirementRows(t: MissionTerrain, aircraftName: string | null): EfbRequirementRow[] {
  const r = TERRAIN_TEXT.requirement;
  const d = MISSION_DETAILS_TEXT;
  const maxFt = terrainFt(t.maxElevationFt);
  const who = aircraftName ?? MISSIONS_TEXT.aircraftClass(t.ceilingClass);
  return [
    ...(t.highTerrain ? [{ status: 'info' as const, chip: d.status.info, text: r.highTerrain(maxFt) }] : []),
    ...(t.overCeiling ? [{ status: 'risk' as const, chip: d.status.risk, text: r.overCeiling(maxFt, `${whole(t.safeCeilingFt)} ${T.units.ft}`, who) }] : []),
  ];
}
