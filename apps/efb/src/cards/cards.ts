/**
 * The EFB cards view (M8; deep dive §13 "Cards"): career, active job, route
 * status, live performance and cargo, as plain rows the DOM layer renders.
 * Pure, so it is unit-tested; the wording lives in packages/content
 * (EFB_TEXT.cards).
 */
import { balance, CARGO_TEXT, commodityById, EFB_TEXT, jobCargoName, LEVEL_TEXT, MISSION_DETAILS_TEXT, MISSIONS_TEXT, PICKUP_TEXT } from '@smuggler/content';
import {
  haversineNm,
  missionArrivalRadiusNm,
  type EfbCareerCard,
  type EfbCargoCard,
  type EfbCargoLine,
  type EfbFeature,
  type EfbMissionDetails,
  type EfbPosition,
  type EfbRoute,
  type LatLon,
  type PickupStatus,
} from '@smuggler/shared';
import { kgWithLb, nm, whole } from '../format';
import type { EfbLinkState } from '../link/efb-link';

const T = EFB_TEXT;
const C = EFB_TEXT.cards;

export type CardTone = 'good' | 'warn' | 'bad' | 'muted';
export type CardId = 'career' | 'job' | 'route' | 'performance' | 'cargo';

export interface CardRow {
  label: string;
  value: string;
  tone?: CardTone;
  /** A sub-heading row inside the card (the label only; the value is empty). */
  section?: true;
}

export interface CardView {
  id: CardId;
  heading: string;
  /** A prominent status line (the route state). */
  status?: { text: string; tone: CardTone; hint: string };
  rows: CardRow[];
  /** The XP bar on the career card. */
  progress?: { fraction: number; label: string };
  /** Shown instead of rows when the card has no data. */
  empty?: string;
}

/** "$1,234"; a loss reads "-$1,234" (a trade run's expected profit can be negative). */
function usd(n: number): string {
  return n < 0 ? `-${T.units.usd}${whole(-n)}` : `${T.units.usd}${whole(n)}`;
}

function ft(n: number): string {
  return `${whole(n)} ${T.units.ft}`;
}

// ---------------------------------------------------------------------------
// Career

/**
 * Career: callsign, level and title, cash, crash debt and loan (when owed), and the XP bar.
 * Without a card: "no career yet" from a desktop app that sends it, else "update the desktop app".
 */
export function careerCard(career: EfbCareerCard | null, features: readonly EfbFeature[] = ['career']): CardView {
  if (!career) return { id: 'career', heading: C.career.heading, rows: [], empty: features.includes('career') ? C.career.none : C.needsNewerDesktop };
  const rows: CardRow[] = [
    { label: C.career.callsign, value: career.callsign },
    { label: C.career.level, value: C.career.levelValue(career.level, career.title) },
    { label: C.career.cash, value: usd(career.cashUsd) },
  ];
  if (career.crashDebtUsd > 0) rows.push({ label: C.career.crashDebt, value: usd(career.crashDebtUsd), tone: 'bad' });
  if (career.loanUsd > 0) rows.push({ label: C.career.loan, value: usd(career.loanUsd), tone: 'warn' });
  const toNext = career.xpToNext;
  const fraction = toNext === null || toNext <= 0 ? 1 : Math.min(1, Math.max(0, career.xpIntoLevel / toNext));
  const label = toNext === null ? LEVEL_TEXT.maxed(whole(career.xpIntoLevel)) : LEVEL_TEXT.progress(whole(career.xpIntoLevel), whole(toNext));
  return { id: 'career', heading: C.career.heading, rows, progress: { fraction, label } };
}

// ---------------------------------------------------------------------------
// Active job

/** "ZORG → ZZPK → ZDST": the route including a Pickup Run's pickup. */
export function routeTitle(m: EfbMissionDetails): string {
  return m.pickup ? `${m.origin.code} → ${m.pickup.pickup.code} → ${m.destination.code}` : `${m.origin.code} → ${m.destination.code}`;
}

/** Active job: route (with the pickup), tier, distance, pay and cargo (deep dive §13). */
export function jobCard(m: EfbMissionDetails | null): CardView {
  if (!m) return { id: 'job', heading: C.job.heading, rows: [], empty: C.job.none };
  const d = MISSION_DETAILS_TEXT;
  const l = d.labels;
  // A hit (M5 item 4) carries one passenger (jobCargoName), not a good.
  const commodity = jobCargoName(m.commodityId) ?? MISSIONS_TEXT.unknownCommodity;
  return {
    id: 'job',
    heading: C.job.heading,
    rows: [
      { label: l.from, value: d.airport(m.origin.code, m.origin.name) },
      ...(m.pickup ? [{ label: PICKUP_TEXT.missionPickup, value: d.airport(m.pickup.pickup.code, m.pickup.pickup.name) }] : []),
      { label: l.to, value: d.airport(m.destination.code, m.destination.name) },
      { label: l.tier, value: d.tier(m.tier) },
      { label: l.distance, value: nm(m.distanceNm) },
      { label: l.payout, value: usd(m.payoutUsd) },
      { label: l.cargo, value: d.cargo(commodity, kgWithLb(m.cargoKg)) },
    ],
  };
}

// ---------------------------------------------------------------------------
// Route status

/** Deep dive §13: ready / wrong airport / en route / pickup leg / at destination (unknown: no position yet). */
export type RouteState = 'ready' | 'wrongAirport' | 'enRoute' | 'pickupLeg' | 'atDestination' | 'unknown';

export interface RouteStateConfig {
  /** Arrival radius around the destination (and the pickup), nm. */
  arrivalNm: number;
  /** The aircraft counts as at the origin within this radius, nm. */
  originNm: number;
}

export const DEFAULT_ROUTE_STATE_CONFIG: RouteStateConfig = {
  arrivalNm: balance.arrival.radiusNm,
  originNm: balance.board.originMaxNm,
};

/**
 * The route state from the run's step (desktop), the load's status and the
 * live position. Display only; the desktop engine decides completion.
 * - Airborne or rolling out: the pickup leg while a Pickup Run's load is
 *   still pending, else en route; rolling out within the arrival radius of the
 *   destination is "at destination".
 * - On the ground within the arrival radius of the destination (load on board): at destination.
 * - On the ground before the first takeoff: ready at the origin, or the wrong airport.
 * - On the ground after a takeoff (a fuel stop, or the pickup once loaded): pickup leg or en route.
 */
export function routeStateOf(
  route: EfbRoute,
  pickupStatus: PickupStatus | null,
  pos: LatLon | null,
  cfg: RouteStateConfig = DEFAULT_ROUTE_STATE_CONFIG,
): RouteState {
  if (!pos) return 'unknown';
  const pickupPending = route.pickup !== null && pickupStatus === 'pending';
  const atDestination = !pickupPending && haversineNm(pos, route.destination) <= cfg.arrivalNm;
  if (route.status === 'airborne') return pickupPending ? 'pickupLeg' : 'enRoute';
  if (atDestination) return 'atDestination';
  if (route.status !== 'landed' && !route.departed) return haversineNm(pos, route.origin) <= cfg.originNm ? 'ready' : 'wrongAirport';
  return pickupPending ? 'pickupLeg' : 'enRoute';
}

const ROUTE_TONE: Record<RouteState, CardTone> = {
  ready: 'good',
  wrongAirport: 'bad',
  enRoute: 'good',
  pickupLeg: 'warn',
  atDestination: 'good',
  unknown: 'muted',
};

/** "14:32Z" from a sim UTC time in ms. */
export function zuluClock(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${T.units.zulu}`;
}

/** Route status: the state, the next stop, distance to go and ETA (deep dive §13). */
export function routeCard(m: EfbMissionDetails | null, position: EfbPosition | null): CardView {
  const t = C.route;
  if (!m) return { id: 'route', heading: t.heading, rows: [], empty: C.job.none };
  const route = m.route;
  if (!route) return { id: 'route', heading: t.heading, rows: [], empty: C.needsNewerDesktop };
  const pickupStatus = m.pickup?.status ?? null;
  const pos = position ? { latDeg: position.latDeg, lonDeg: position.lonDeg } : null;
  // The job's own arrival radius (an off-field drop's ring is wider), as its Mission Details state it.
  const arrivalNm = missionArrivalRadiusNm(m) ?? DEFAULT_ROUTE_STATE_CONFIG.arrivalNm;
  const state = routeStateOf(route, pickupStatus, pos, { ...DEFAULT_ROUTE_STATE_CONFIG, arrivalNm });
  const toPickup = route.pickup !== null && pickupStatus === 'pending';
  const target = toPickup && route.pickup ? route.pickup : route.destination;
  const targetCode = toPickup && m.pickup ? m.pickup.pickup.code : m.destination.code;
  const hint =
    state === 'ready'
      ? t.hint.ready(m.origin.code)
      : state === 'wrongAirport'
        ? t.hint.wrongAirport(m.origin.code)
        : state === 'pickupLeg'
          ? t.hint.pickupLeg(targetCode)
          : state === 'enRoute'
            ? t.hint.enRoute(targetCode)
            : state === 'atDestination'
              ? t.hint.atDestination(nm(arrivalNm))
              : t.hint.unknown;
  const rows: CardRow[] = [{ label: t.next, value: targetCode }];
  if (pos) {
    const distNm = haversineNm(pos, target);
    rows.push({ label: t.toGo, value: `${(Math.round(distNm * 10) / 10).toFixed(1)} ${T.units.nm}` });
    const gs = position?.gsKt ?? null;
    if (gs !== null && gs >= balance.tracker.takeoffGsKtAbove) {
      const etaSec = (distNm / gs) * 3600;
      const clock = position?.simTime !== null && position?.simTime !== undefined ? zuluClock(position.simTime + etaSec * 1000) : null;
      rows.push({ label: t.eta, value: t.etaValue(`${whole(etaSec / 60)} ${T.units.min}`, clock) });
    } else {
      rows.push({ label: t.eta, value: t.notMoving, tone: 'muted' });
    }
  }
  return { id: 'route', heading: t.heading, status: { text: t.state[state], tone: ROUTE_TONE[state], hint }, rows };
}

// ---------------------------------------------------------------------------
// Live performance

function signedFpm(v: number): string {
  const r = Math.round(v);
  return `${r > 0 ? '+' : ''}${whole(r)} ${T.units.fpm}`;
}

function value<V>(v: V | null | undefined, format: (x: V) => string): string {
  return v === null || v === undefined ? T.noValue : format(v);
}

/** Live performance: vertical speed, G, altitude and height, fuel, ground speed (deep dive §13). */
export function performanceCard(p: EfbPosition | null): CardView {
  const t = C.performance;
  if (!p) return { id: 'performance', heading: t.heading, rows: [], empty: t.noAircraft };
  const rows: CardRow[] = [
    { label: t.verticalSpeed, value: value(p.vsFpm, signedFpm) },
    { label: t.gForce, value: value(p.gForce, (g) => `${g.toFixed(2)} ${T.units.g}`) },
    { label: t.altitude, value: value(p.altFt, (a) => `${ft(a)} ${T.units.msl}`) },
    { label: t.height, value: value(p.aglFt, (a) => `${ft(a)} ${T.units.agl}`) },
    { label: t.fuel, value: value(p.fuelKg, kgWithLb) },
    { label: t.groundSpeed, value: value(p.gsKt, (g) => `${whole(g)} ${T.units.kt}`) },
    { label: t.phase, value: value(p.onGround, (g) => (g ? t.onGround : t.airborne)) },
  ];
  // A desktop app older than the M8 cards sends none of the performance fields.
  const older = p.vsFpm === undefined && p.gForce === undefined && p.aglFt === undefined && p.fuelKg === undefined && p.onGround === undefined;
  return older ? { id: 'performance', heading: t.heading, rows, empty: C.needsNewerDesktop } : { id: 'performance', heading: t.heading, rows };
}

// ---------------------------------------------------------------------------
// Cargo

function goodName(id: string): string {
  return commodityById(id)?.name ?? MISSIONS_TEXT.unknownCommodity;
}

function goodRows(lines: readonly EfbCargoLine[]): CardRow[] {
  return lines.map((l) => ({ label: goodName(l.commodityId), value: C.cargo.line(whole(l.units), kgWithLb(l.kg), usd(l.costUsd)) }));
}

function paidRow(lines: readonly EfbCargoLine[]): CardRow {
  return { label: C.cargo.paid, value: usd(lines.reduce((sum, l) => sum + l.costUsd, 0)) };
}

/**
 * The cargo hold card (deep dive §13 "Cargo hold", §6): read-only.
 * - On a trade run: the buyer, the expected revenue and profit at today's
 *   prices, a partial-take note and the SHORT / STRIP UNVERIFIED / UNPAVED
 *   flags there.
 * - The current aircraft's hold: its goods (units, weight, what you paid),
 *   load against capacity and the cost basis.
 * - The stash at your field.
 * Without a card: "nothing here" from a desktop app that sends it, else
 * "update the desktop app".
 */
export function cargoCard(cargo: EfbCargoCard | null, features: readonly EfbFeature[] = ['cargo']): CardView {
  const t = C.cargo;
  if (!cargo) return { id: 'cargo', heading: t.heading, rows: [], empty: features.includes('cargo') ? t.none : C.needsNewerDesktop };
  const rows: CardRow[] = [];
  let status: CardView['status'];
  const trade = cargo.trade;
  if (trade) {
    const flagged = trade.flags.length > 0 || trade.sale === null || trade.sale.partial;
    status = { text: t.tradeState(trade.buyer.code), tone: flagged ? 'warn' : 'good', hint: t.tradeHint };
    rows.push({ label: t.sections.trade, value: '', section: true });
    rows.push({ label: t.buyer, value: t.buyerValue(trade.buyer.code, trade.buyer.name, trade.hot === true ? CARGO_TEXT.hot : null) });
    if (trade.sale) {
      rows.push({ label: t.revenue, value: usd(trade.sale.revenueUsd) });
      rows.push({ label: t.profit, value: usd(trade.sale.profitUsd), tone: trade.sale.profitUsd >= 0 ? 'good' : 'bad' });
      if (trade.sale.partial) rows.push({ label: t.partial, value: t.partialValue, tone: 'warn' });
    } else {
      rows.push({ label: t.revenue, value: t.noSale, tone: 'warn' });
    }
    if (trade.flags.length > 0) rows.push({ label: t.runway, value: trade.flags.map((f) => CARGO_TEXT.flags[f]).join(' · '), tone: 'warn' });
  }
  rows.push({ label: t.sections.hold, value: '', section: true });
  const hold = cargo.hold;
  if (!hold) {
    rows.push({ label: t.aircraft, value: t.noCurrentAircraft, tone: 'muted' });
  } else {
    rows.push({ label: t.aircraft, value: hold.name });
    const load: CardRow = { label: t.load, value: CARGO_TEXT.load(kgWithLb(hold.loadKg), kgWithLb(hold.capacityKg)) };
    rows.push(hold.loadKg > hold.capacityKg ? { ...load, tone: 'bad' } : load);
    if (hold.lines.length === 0) rows.push({ label: t.goods, value: CARGO_TEXT.holdEmpty, tone: 'muted' });
    else rows.push(...goodRows(hold.lines), paidRow(hold.lines));
  }
  if (cargo.stash) {
    rows.push({ label: t.sections.stash(cargo.stash.code), value: '', section: true });
    rows.push(...goodRows(cargo.stash.lines), paidRow(cargo.stash.lines));
  }
  return status ? { id: 'cargo', heading: t.heading, status, rows } : { id: 'cargo', heading: t.heading, rows };
}

/** Every card in display order; a card without data shows its empty line. */
export function cardsView(state: EfbLinkState): CardView[] {
  return [
    careerCard(state.career, state.features),
    jobCard(state.mission),
    routeCard(state.mission, state.position),
    performanceCard(state.position),
    cargoCard(state.cargo, state.features),
  ];
}

// ---------------------------------------------------------------------------
// Radar ceiling (the map's warning line on a watched job)

/** `above`: above the ceiling inside the ring once the watch no longer counts (spotted already, or not tracked this job). */
export type RadarCeilingStatus = 'exposed' | 'above' | 'low' | 'outside' | 'unknown';

/**
 * The radar ceiling line on a watched job (deep dive §13 "altitude-vs-ceiling
 * warning"), by the same visibility rule the engine uses (engine
 * radar/heat.ts isVisible: inside the ring, distance ≤ radius, AND strictly
 * above balance.radar.minAglFt). Display only; the desktop keeps the heat.
 * Null when the job isn't watched. Once the radar pill says SPOTTED (the cut
 * is latched) or NOT TRACKED (nothing is taken this job), being above the
 * ceiling no longer reads SEEN.
 */
export function radarCeilingLine(m: EfbMissionDetails | null, p: EfbPosition | null): { status: RadarCeilingStatus; text: string } | null {
  const radar = m?.radar;
  if (!radar) return null;
  const t = EFB_TEXT.map.ceiling;
  const ceiling = ft(balance.radar.minAglFt);
  const agl = p?.aglFt;
  if (!p || agl === null || agl === undefined) return { status: 'unknown', text: t.unknown(ceiling) };
  const inside = haversineNm({ latDeg: p.latDeg, lonDeg: p.lonDeg }, radar.centre) <= radar.radiusNm;
  if (!inside) return { status: 'outside', text: t.outside(ft(agl), ceiling) };
  if (agl <= balance.radar.minAglFt) return { status: 'low', text: t.low(ft(agl), ceiling) };
  const watch = m.radarStatus?.status;
  if (watch === 'spotted') return { status: 'above', text: t.aboveSpotted(ft(agl), ceiling) };
  if (watch === 'notTracked') return { status: 'above', text: t.aboveNotTracked(ft(agl), ceiling) };
  return { status: 'exposed', text: t.exposed(ft(agl), ceiling) };
}
