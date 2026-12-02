import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance, FACTIONS } from '@smuggler/content';
import { DEFAULT_RUN_CONFIG, initialRunState, priceJob, type DestinationCandidate } from '@smuggler/engine';
import { haversineNm, type BoardAirport, type BoardJob, type CareerIdentity, type JobRadar, type LatLon, type RunState, type TelemetrySample } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, loadCareer } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { efbMissionOf } from '../../src/main/efb/efb-cards';
import { memoryPagerStore } from '../../src/main/db/pager-store';
import { PagerService } from '../../src/main/pager/pager-service';
import { RunService } from '../../src/main/run/run-service';

// M3 task 4d: the heat call in the host, end to end. The flight replays the SYNTHETIC fixture
// tools/telemetry-fixtures/synthetic/heat-call-accepted.json (generated, not recorded in MSFS)
// through the real FlightTracker: east at ~2,000 ft AGL, a turn north at P with a fast descent,
// then low north to a landing. The 12 nm destination ring is centred 10 nm east of P (its west
// edge 2 nm before P), over a destination 2 nm further east; the alternate field is the landing spot.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const FLIGHT: TelemetryFixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'heat-call-accepted.json'), 'utf8')));
const first = FLIGHT.samples[0]!;
const last = FLIGHT.samples[FLIGHT.samples.length - 1]!;
/** The last eastbound airborne sample: the turn point P. */
const turn = FLIGHT.samples[FLIGHT.samples.findIndex((s) => !s.onGround && s.headingTrueDeg === 0) - 1]!;

const posOf = (s: TelemetrySample): LatLon => ({ latDeg: s.latDeg!, lonDeg: s.lonDeg! });
const eastOf = (p: LatLon, nm: number): LatLon => ({ latDeg: p.latDeg, lonDeg: p.lonDeg + nm / (60 * Math.cos((p.latDeg * Math.PI) / 180)) });
const CENTRE = eastOf(posOf(turn), 10);

const ORIGIN: BoardAirport = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', ...posOf(first) };
const DEST: BoardAirport = { ident: 'ZZDS', code: 'ZZDS', name: 'Example Buyer', ...eastOf(CENTRE, 2) };
const RING: JobRadar = { siteCode: 'ZZBG', siteName: 'Example Hub', centre: CENTRE, radiusNm: balance.radar.ringRadiusNm, type: 'destination' };
const runway = [{ lengthFt: 3000, surface: 'paved' as const, lighted: true }];
/** An unlit strip (the job's destination is lit), so the moved job's lighting must change (M3 3b carry-over). */
const ALT: DestinationCandidate = { ident: 'ZZAL', code: 'ZZAL', name: 'Example Strip', ...posOf(last), kind: 'airport', runways: [{ ...runway[0]!, lighted: false }] };
/** Inside the ring: never offered. */
const INSIDE: DestinationCandidate = { ident: 'ZZIN', code: 'ZZIN', name: 'Example Inside', ...eastOf(CENTRE, -1), kind: 'airport', runways: runway };
const IDENTITY: CareerIdentity = { careerId: 'career-heat-test', factionId: FACTIONS[0]!.id, mode: 'challenging', pilotName: 'Test Pilot', callsign: 'GULL', portraitId: 'p1', createdAtMs: 1 };

function jobFor(): BoardJob {
  const distanceNm = haversineNm(ORIGIN, DEST);
  return {
    id: 'heat-call-job',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm,
    payVariance: 1,
    validation: 'msfs',
    ...priceJob({ distanceNm, tier: 1, cargoKg: 60, payVariance: 1, level: 10 }),
    destinationLighting: 'lit',
    radar: RING,
  };
}

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

function setup() {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  const job = jobFor();
  const pushes: RunState[] = [];
  const pager = new PagerService({ store: memoryPagerStore(), getIdentity: () => IDENTITY, getLevel: () => 10, onUpdate: () => {} });
  const divertCandidates = vi.fn((_around: LatLon, _radiusNm: number) => [INSIDE, ALT]);
  const s0 = initialRunState();
  const run = new RunService({
    board: { findJob: (id) => (id === job.id ? job : null), regenerate: vi.fn(), divertCandidates },
    onUpdate: (s) => pushes.push(s),
    commit: (c) => commitRun(db, c, 7),
    initialState: { ...s0, career: { ...s0.career, level: 10 } },
    getCareerId: () => IDENTITY.careerId,
    getCareerMode: () => 'challenging',
    heatCallLine: (offer, siteCode) => pager.heatCallLine(offer, siteCode),
    now: () => 5_000,
    // No divert call on this run, so only the heat call rings.
    cfg: { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 0 } },
  });
  run.noteTracker(first, []);
  expect(run.accept(job.id)).toMatchObject({ ok: true });
  return { db, run, pushes, job, pager, divertCandidates };
}

/** Replays samples [from, to) through a tracker that saw every sample before them; `onSample` after each fed one. */
function fly(run: RunService, from = 1, to = FLIGHT.samples.length, onSample: (i: number) => boolean | void = () => {}): number {
  const tracker = new FlightTracker();
  for (let i = 0; i < FLIGHT.samples.length; i++) {
    const s = FLIGHT.samples[i]!;
    const events = tracker.update(s);
    if (i < from || i >= to) continue;
    run.noteTracker(s, events);
    if (onSample(i) === true) return i + 1;
  }
  return to;
}

describe('the synthetic heat call fixture', () => {
  it('flies east at ~2,000 ft past the ring edge, then turns north low; it lands well outside ring + margin', () => {
    expect(turn.altAglFt!).toBeGreaterThan(1900);
    expect(haversineNm(posOf(turn), CENTRE)).toBeCloseTo(10, 1);
    expect(haversineNm(DEST, CENTRE)).toBeLessThan(balance.radar.ringRadiusNm);
    expect(haversineNm(ALT, CENTRE)).toBeGreaterThan(balance.radar.ringRadiusNm + balance.radar.heatCallRingMarginNm);
  });
});

describe('the heat call through the RunService (fixture replay)', () => {
  it('rings at 50% heat with the faction line; ACCEPT moves the destination and resets heat; the run completes at the alternate at the same pay', () => {
    const { db, run, pushes, job, divertCandidates } = setup();
    expect(run.getState().active?.heatCall?.status).toBe('planned');
    expect(run.getState().mission?.destinationLighting).toBe('lit');
    let rangAt = -1;
    const cut = fly(run, 1, FLIGHT.samples.length, (i) => {
      if (run.getState().divertCall) {
        rangAt = i;
        return true;
      }
    });
    expect(rangAt).toBeGreaterThan(0);
    const s = run.getState();
    expect(s.active?.radarWatch?.heat).toBeGreaterThanOrEqual(0.5 - 1e-9);
    expect(s.active?.radarWatch?.heat).toBeLessThan(0.6);
    // Asked for airports around the aircraft, within the heat call's reach.
    expect(divertCandidates).toHaveBeenCalledTimes(1);
    expect(divertCandidates.mock.calls[0]![1]).toBe(balance.radar.heatCallMaxNm);
    const call = s.divertCall!;
    expect(call).toMatchObject({ kind: 'heatCall', status: 'ringing', destination: { code: 'ZZAL' }, originalDestination: { code: 'ZZDS' }, cashMultiplier: 1, payoutUsd: job.payoutUsd });
    expect(call.line).toContain('ZZAL');
    expect(call.line).toContain('ZZDS');
    expect(call.line).toContain('ZZBG');
    expect(pushes.at(-1)?.divertCall?.kind).toBe('heatCall');
    // The ring was committed with the run; a restart in flight reads the watch as not tracked, so the call lapses.
    const saved = db.prepare('SELECT run_json FROM active_run WHERE id = 1').get() as { run_json: string };
    expect((JSON.parse(saved.run_json) as { active: { heatCall: { status: string } } }).active.heatCall.status).toBe('ringing');
    expect(loadCareer(db).state.active?.heatCall?.status).toBe('expired');

    expect(run.answerDivert(call.offerId)).toMatchObject({ ok: true });
    const accepted = run.acceptDivert(call.offerId);
    expect(accepted.ok).toBe(true);
    expect(accepted.state.divertCall).toBeNull();
    expect(accepted.state.active?.job.destination.code).toBe('ZZAL');
    expect(accepted.state.active?.radarWatch?.heat).toBe(0);
    expect(accepted.state.mission?.destination.code).toBe('ZZAL');
    expect(run.getState().mission?.destinationLighting).toBe('unlit');
    expect(accepted.state.mission?.heatCall).toEqual({ originalDestination: { code: 'ZZDS', name: 'Example Buyer' } });
    // M8 EFB cards: the tablet's route block (route status, map) follows the move to the alternate.
    const efbRoute = efbMissionOf(accepted.state)?.route;
    expect(efbRoute?.destination.latDeg).toBeCloseTo(ALT.latDeg, 9);
    expect(efbRoute?.destination.lonDeg).toBeCloseTo(ALT.lonDeg, 9);
    expect(loadCareer(db).state.active).toMatchObject({ heatCall: { status: 'accepted' }, job: { destination: { code: 'ZZAL' } } });

    fly(run, cut);
    const done = run.getState();
    expect(done.active).toBeNull();
    expect(done.lastDebrief).toMatchObject({ destinationCode: 'ZZAL', cashUsd: job.payoutUsd, heatCall: { originalDestinationCode: 'ZZDS', destinationCode: 'ZZAL' } });
    expect(done.lastDebrief?.radar).toMatchObject({ result: 'clean', multiplier: 1 });
    // Never offered a second time (heat rose again during the descent inside the ring).
    expect(pushes.filter((p) => p.divertCall?.kind === 'heatCall').every((p) => p.divertCall?.offerId === call.offerId)).toBe(true);
    expect(db.prepare("SELECT amount_cents AS cents FROM ledger WHERE category = 'runPayout'").all()).toEqual([{ cents: job.payoutUsd * 100 }]);
    expect(listLogbook(db, 5)[0]).toMatchObject({ outcome: 'completed', destinationCode: 'ZZAL', heatCallFrom: 'ZZDS', radarSite: 'ZZBG', radarResult: 'clean' });
  });

  it('DECLINE: nothing changes, no second offer; the run completes only at the original destination', () => {
    const { db, run } = setup();
    let offerId = '';
    const cut = fly(run, 1, FLIGHT.samples.length, () => {
      const c = run.getState().divertCall;
      if (c) {
        offerId = c.offerId;
        return true;
      }
    });
    expect(run.declineDivert(offerId)).toMatchObject({ ok: true });
    expect(run.getState().active?.heatCall?.status).toBe('declined');
    expect(run.getState().active?.job.destination.code).toBe('ZZDS');
    fly(run, cut, FLIGHT.samples.length, () => {
      expect(run.getState().divertCall).toBeNull();
    });
    // The fixture lands at ZZAL, not ZZDS: a stop short of the destination.
    expect(run.getState().active?.stopsEnRoute).toBe(1);
    expect(listLogbook(db, 5)).toEqual([]);
  });
});
