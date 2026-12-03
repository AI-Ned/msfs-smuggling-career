import { CAREER_MODE_TEXT, EFB_TEXT, HEAT_CALL_TEXT, HIT_COMMODITY_ID, HIT_TEXT, LIGHTING_TEXT, MISSION_DETAILS_TEXT, MISSIONS_TEXT, MODIFIER_TEXT, PICKUP_TEXT, RADAR_TEXT, TERRAIN_TEXT } from '@smuggler/content';
import { MISSION_REQUIREMENT_KINDS, type EfbMissionDetails } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { kgWithLb, missionView, modifierStatusLine, radarStatusLine, requirementRow, statusRows } from '../src/format';
import type { EfbLinkState } from '../src/link/efb-link';

const EMPTY: EfbLinkState = {
  connection: 'connecting',
  appVersion: null,
  simStatus: null,
  position: null,
  mission: null,
  career: null,
  cargo: null,
  features: [],
  mapMode: 'simTerrain',
  lastError: null,
};

const MISSION: EfbMissionDetails = {
  jobId: 'ZORG-0-1-ZDST',
  tier: 1,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 55,
  cargoKg: 60,
  payoutUsd: 1640,
  xp: 30,
  aircraft: { catalogId: 'cessna-152', name: 'Cessna 152', class: 1, cargoKg: 100, rangeNm: 400, rented: true },
  fuel: { expectedBurnKg: 13.5, recommendedKg: 26.85, flowKgPerHour: 16, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: 2468, slowAboveSec: 3208.4 },
  requirements: [
    { kind: 'aircraftClass', requiredClass: 1, met: true },
    { kind: 'cargoCapacity', cargoKg: 60, capacityKg: 100, met: true },
    { kind: 'range', distanceNm: 55, rangeNm: 400, fuelStopNeeded: false },
    { kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 },
    { kind: 'fuelStopsAllowed' },
    { kind: 'crashRule', penaltyRadiusNm: 3 },
    { kind: 'notAtOrigin' },
    { kind: 'failureRisk', worstPart: 'gear' },
    { kind: 'tutorialCeiling', maxAglFt: 1200 },
    { kind: 'modifier', modifierId: 'nightLow', xpBonus: 0.35, allOrNothing: true },
    { kind: 'altitudeCeiling', maxAglFt: 1500, graceSec: 3 },
    { kind: 'roughShare', minShare: 0.8, windKtAtLeast: 20, visibilityBelowM: 4828.032 },
    { kind: 'night' },
    { kind: 'propsOnly' },
    { kind: 'offFieldDrop', radiusNm: 5 },
  ],
};

describe('runway lighting and Pickup Runs on the Mission view (M3 tasks 3a/3b)', () => {
  const routeValue = (m: EfbMissionDetails, label: string) => {
    const v = missionView(m);
    return v.kind === 'mission' ? v.route.find((r) => r.label === label)?.value : undefined;
  };

  it.each([
    ['lit', 'lit'],
    ['unlit', 'unlit'],
    ['unknown', 'unknown'],
    ['unknown', undefined],
  ] as const)('shows the destination lighting %s (absent reads as unknown, never unlit)', (expected, lighting) => {
    const m: EfbMissionDetails = lighting ? { ...MISSION, destinationLighting: lighting } : MISSION;
    expect(routeValue(m, LIGHTING_TEXT.label)).toBe(LIGHTING_TEXT.value[expected]);
  });

  it('after a divert and after a heat call the lighting row shows the new field (the desktop sends the moved job; M3 3b carry-over)', () => {
    const divert = { originalDestination: { code: 'ZOLD', name: 'Old Field' }, cashMultiplier: 1.15, divertedPayoutUsd: 736 };
    expect(routeValue({ ...MISSION, destinationLighting: 'unlit', divert }, LIGHTING_TEXT.label)).toBe(LIGHTING_TEXT.value.unlit);
    const heatCall = { originalDestination: { code: 'ZOLD', name: 'Old Field' } };
    expect(routeValue({ ...MISSION, destinationLighting: 'unknown', heatCall }, LIGHTING_TEXT.label)).toBe(LIGHTING_TEXT.value.unknown);
    expect(routeValue({ ...MISSION, destinationLighting: 'lit', heatCall }, LIGHTING_TEXT.label)).toBe(LIGHTING_TEXT.value.lit);
  });

  it('a pickup run: the title runs through the pickup, the pickup and its lighting, the legs, the note and the two steps', () => {
    const m: EfbMissionDetails = {
      ...MISSION,
      destinationLighting: 'lit',
      pickup: { pickup: { code: 'ZZPK', name: 'Pickup Field' }, lighting: 'unlit', firstLegNm: 30, secondLegNm: 25, multiplier: 1.15, status: 'pending' },
    };
    const v = missionView(m);
    if (v.kind !== 'mission') throw new Error('no mission');
    expect(v.title).toBe('ZORG → ZZPK → ZDST');
    expect(routeValue(m, PICKUP_TEXT.missionPickup)).toBe(MISSION_DETAILS_TEXT.airport('ZZPK', 'Pickup Field'));
    expect(routeValue(m, LIGHTING_TEXT.labelAt('ZZPK'))).toBe('unlit');
    expect(routeValue(m, PICKUP_TEXT.missionLegs)).toBe(PICKUP_TEXT.legs('30 nm', '25 nm'));
    expect(v.notes).toContain(`${PICKUP_TEXT.missionMultiplier('×1.15')} ${PICKUP_TEXT.missionRange}`);
    expect(v.pickup?.steps).toEqual([
      { status: 'current', chip: PICKUP_TEXT.status.current, text: PICKUP_TEXT.steps.load('ZZPK') },
      { status: 'pending', chip: PICKUP_TEXT.status.pending, text: PICKUP_TEXT.steps.deliver('ZDST') },
    ]);
    const lost = missionView({ ...m, pickup: { ...m.pickup!, status: 'lost' } });
    expect(lost.kind === 'mission' ? lost.pickup?.steps[0]?.chip : null).toBe(PICKUP_TEXT.status.failed);
    expect(missionView(MISSION)).not.toHaveProperty('pickup');
  });

  it('the 2c nit: an operation accepted away from its origin says the takeoff must still be from there', () => {
    const op: EfbMissionDetails = {
      ...MISSION,
      template: { name: 'Op', steps: [{ kind: 'depart', status: 'current', place: 'ZORG', radiusNm: null, minAglFt: null, maxAglFt: null, holdSec: null, distanceNm: null, heldSec: null }] },
    };
    const v = missionView(op);
    expect(v.kind === 'mission' ? v.requirements.map((r) => r.text) : []).toContain(MISSION_DETAILS_TEXT.requirement.notAtOriginOp('ZORG'));
    const plain = missionView(MISSION);
    expect(plain.kind === 'mission' ? plain.requirements.map((r) => r.text) : []).toContain(MISSION_DETAILS_TEXT.requirement.notAtOrigin);
  });
});

describe('career mode on the Mission view (M3 task 4a)', () => {
  const view = (m: EfbMissionDetails) => {
    const v = missionView(m);
    if (v.kind !== 'mission') throw new Error('no mission');
    return v;
  };
  const crashText = (m: EfbMissionDetails) => {
    const i = m.requirements.findIndex((r) => r.kind === 'crashRule');
    return view(m).requirements[i]?.text;
  };

  it('absent mode reads as Normal: the mode row and the radius crash rule', () => {
    expect(view(MISSION).route.find((r) => r.label === CAREER_MODE_TEXT.label)?.value).toBe(CAREER_MODE_TEXT.names.normal);
    expect(crashText(MISSION)).toBe(MISSION_DETAILS_TEXT.requirement.crashRule('3 nm'));
  });

  it('Normal and Challenging each show their own row and crash rule', () => {
    const normal: EfbMissionDetails = { ...MISSION, mode: 'normal' };
    const hard: EfbMissionDetails = { ...MISSION, mode: 'challenging' };
    expect(view(normal).route.find((r) => r.label === CAREER_MODE_TEXT.label)?.value).toBe(CAREER_MODE_TEXT.names.normal);
    expect(crashText(normal)).toBe(MISSION_DETAILS_TEXT.requirement.crashRule('3 nm'));
    expect(view(hard).route.find((r) => r.label === CAREER_MODE_TEXT.label)?.value).toBe(CAREER_MODE_TEXT.names.challenging);
    expect(crashText(hard)).toBe(MISSION_DETAILS_TEXT.requirement.crashRuleChallenging);
  });

  it('requirementRow defaults to Normal', () => {
    expect(requirementRow({ kind: 'crashRule', penaltyRadiusNm: 3 }).text).toBe(MISSION_DETAILS_TEXT.requirement.crashRule('3 nm'));
    expect(requirementRow({ kind: 'crashRule', penaltyRadiusNm: 3 }, null, 'challenging').text).toBe(MISSION_DETAILS_TEXT.requirement.crashRuleChallenging);
  });
});

describe('radar on the Mission view (M3 task 4b)', () => {
  const radar = { siteCode: 'ZBIG', siteName: 'Big Field', centre: { latDeg: 1, lonDeg: 2 }, radiusNm: 12, type: 'destination' } as const;

  it('a watched job: a Radar route row and a RULE row naming the site, the radius and the ring type', () => {
    const v = missionView({ ...MISSION, mode: 'challenging', radar });
    if (v.kind !== 'mission') throw new Error('no mission');
    expect(v.route.find((r) => r.label === RADAR_TEXT.label)?.value).toBe(RADAR_TEXT.value('ZBIG', RADAR_TEXT.ringType.destination));
    expect(v.requirements.at(-1)).toEqual({
      status: 'info',
      chip: MISSION_DETAILS_TEXT.status.info,
      text: RADAR_TEXT.requirement('ZBIG', 'Big Field', '12 nm', RADAR_TEXT.ringType.destination, '500 ft'),
    });
  });

  it('the radar heat line (M3 task 4c): the banner wording per state; absent without a pill', () => {
    const p = RADAR_TEXT.pill;
    const s = (status: 'waiting' | 'seen' | 'heat' | 'clear' | 'spotted' | 'notTracked', heat = 0.4) => radarStatusLine({ status, siteCode: 'ZBIG', heat, spottedMultiplier: 0.75 }).text;
    expect(s('waiting')).toBe(p.waiting);
    expect(s('seen', 0.409)).toBe(p.seen('ZBIG', '40%'));
    expect(s('heat', 0.999)).toBe(p.heat('99%'));
    expect(s('clear', 0)).toBe(p.clear);
    expect(s('spotted', 1)).toBe(p.spotted('25%'));
    expect(s('notTracked')).toBe(p.notTracked);
    const v = missionView({ ...MISSION, mode: 'challenging', radar, radarStatus: { status: 'heat', siteCode: 'ZBIG', heat: 0.25, spottedMultiplier: 0.75 } });
    expect(v.kind === 'mission' ? v.radar : null).toEqual({ label: RADAR_TEXT.label, status: 'heat', text: p.heat('25%') });
    expect(missionView(MISSION)).not.toHaveProperty('radar');
  });

  it('no radar block: no Radar rows', () => {
    const v = missionView(MISSION);
    if (v.kind !== 'mission') throw new Error('no mission');
    expect(v.route.some((r) => r.label === RADAR_TEXT.label)).toBe(false);
    expect(v.requirements).toHaveLength(MISSION.requirements.length);
  });
});

describe('the heat call on the Mission view (M3 task 4d)', () => {
  it('a taken heat call: a "Heat call" route row "ZOLD → <destination>, same pay" after the destination; none without it', () => {
    const v = missionView({ ...MISSION, mode: 'challenging', heatCall: { originalDestination: { code: 'ZOLD', name: 'Old Field' } } });
    if (v.kind !== 'mission') throw new Error('no mission');
    const i = v.route.findIndex((r) => r.label === HEAT_CALL_TEXT.efbLabel);
    expect(v.route[i]?.value).toBe(`ZOLD → ${MISSION.destination.code}, same pay`);
    expect(v.route[i - 1]?.label).toBe(MISSION_DETAILS_TEXT.labels.to);
    const plain = missionView(MISSION);
    expect(plain.kind === 'mission' && plain.route.some((r) => r.label === HEAT_CALL_TEXT.efbLabel)).toBe(false);
  });
});

describe('statusRows', () => {
  it('shows placeholders before any data', () => {
    const rows = statusRows(EMPTY);
    expect(rows.connection).toBe(EFB_TEXT.connection.connecting);
    for (const key of ['appVersion', 'sim', 'position', 'heading', 'altitude', 'groundSpeed'] as const) {
      expect(rows[key]).toBe(EFB_TEXT.noValue);
    }
  });

  it.each(['connecting', 'ws', 'polling', 'offline'] as const)('labels the %s connection', (connection) => {
    expect(statusRows({ ...EMPTY, connection }).connection).toBe(EFB_TEXT.connection[connection]);
  });

  it('formats a live state', () => {
    const rows = statusRows({
      connection: 'ws',
      appVersion: '0.0.1',
      simStatus: { type: 'simStatus', protocol: 3, state: 'connected', inFlight: true, simName: 'x' },
      position: {
        type: 'position',
        protocol: 3,
        latDeg: -33.94612,
        lonDeg: 151.17704,
        headingTrueDeg: 359.6,
        altFt: 3499.5,
        gsKt: 141.4,
        simTime: null,
      },
      mission: null,
      career: null,
      cargo: null,
      features: [],
      mapMode: 'simTerrain',
      lastError: null,
    });
    expect(rows).toEqual({
      connection: 'Connected via WebSocket',
      appVersion: '0.0.1',
      sim: 'Sim connected (in flight)',
      position: '33.9461° S  151.1770° E',
      heading: '0°',
      altitude: '3500 ft',
      groundSpeed: '141 kt',
    });
  });

  it('shows the sim state without the flight flag when not connected', () => {
    const rows = statusRows({
      ...EMPTY,
      simStatus: { type: 'simStatus', protocol: 3, state: 'disconnected', inFlight: null, simName: null },
    });
    expect(rows.sim).toBe('Sim not connected');
  });
});

describe('missionView', () => {
  const clean = (v: unknown) => expect(JSON.stringify(v)).not.toMatch(/undefined|NaN|null/);

  it('shows "No active job" without a mission', () => {
    expect(missionView(null)).toEqual({ kind: 'none', text: EFB_TEXT.mission.noActiveJob });
  });

  it('formats the three sections', () => {
    const v = missionView(MISSION);
    if (v.kind !== 'mission') throw new Error('expected a mission view');
    clean(v);
    expect(v.title).toBe('ZORG → ZDST');
    const route = Object.fromEntries(v.route.map((r) => [r.label, r.value]));
    expect(route[MISSION_DETAILS_TEXT.labels.from]).toBe('ZORG · Origin Field');
    expect(route[MISSION_DETAILS_TEXT.labels.distance]).toBe('55 nm');
    expect(route[MISSION_DETAILS_TEXT.labels.cargo]).toContain('60 kg (132 lb)');
    expect(route[MISSION_DETAILS_TEXT.labels.payout]).toBe('$1,640');
    expect(route[MISSION_DETAILS_TEXT.labels.aircraft]).toContain('(rented)');
    const fuel = Object.fromEntries(v.fuel.map((r) => [r.label, r.value]));
    expect(fuel[MISSION_DETAILS_TEXT.labels.recommended]).toBe('27 kg (59 lb)');
    expect(fuel[MISSION_DETAILS_TEXT.labels.expectedBurn]).toBe('14 kg (30 lb)');
    expect(fuel[MISSION_DETAILS_TEXT.labels.flow]).toBe('16 kg (35 lb)/h');
    expect(fuel[MISSION_DETAILS_TEXT.labels.deadline]).toBe(MISSION_DETAILS_TEXT.deadlineNone);
    expect(fuel[MISSION_DETAILS_TEXT.labels.timeTarget]).toBe(MISSION_DETAILS_TEXT.timeTarget('41 min', '53 min'));
    expect(v.notes).toEqual([MISSION_DETAILS_TEXT.fuelIncludes('10%', '45 min'), MISSION_DETAILS_TEXT.notTimed]);
    expect(v.requirements).toHaveLength(MISSION_REQUIREMENT_KINDS.length);
  });

  it('formats every requirement kind', () => {
    expect(MISSION.requirements.map((r) => r.kind)).toEqual([...MISSION_REQUIREMENT_KINDS]);
    for (const r of MISSION.requirements) {
      const row = requirementRow(r);
      clean(row);
      expect(row.chip).toBe(MISSION_DETAILS_TEXT.status[row.status]);
    }
    expect(requirementRow({ kind: 'cargoCapacity', cargoKg: 120, capacityKg: 100, met: false })).toMatchObject({ status: 'unmet' });
    expect(requirementRow({ kind: 'cargoCapacity', cargoKg: 120, capacityKg: 100, met: false }).text).toBe(MISSION_DETAILS_TEXT.requirement.tooHeavy('120 kg (265 lb)', '100 kg (220 lb)'));
    expect(requirementRow({ kind: 'range', distanceNm: 450, rangeNm: 400, fuelStopNeeded: true }).text).toBe(MISSION_DETAILS_TEXT.requirement.fuelStops('450 nm', '400 nm'));
    expect(requirementRow({ kind: 'failureRisk', worstPart: 'gear' })).toMatchObject({ status: 'risk', chip: MISSION_DETAILS_TEXT.status.risk });
    expect(requirementRow({ kind: 'tutorialCeiling', maxAglFt: 1200 }).text).toContain('1,200 ft');
    // The first flight: class and cargo are notes (RULE), never NOT MET.
    expect(requirementRow({ kind: 'aircraftClass', requiredClass: 1, met: false, waived: true })).toMatchObject({
      status: 'info',
      chip: MISSION_DETAILS_TEXT.status.info,
      text: MISSION_DETAILS_TEXT.requirement.aircraftClassAnyAircraft(MISSIONS_TEXT.aircraftClass(1)),
    });
    expect(requirementRow({ kind: 'cargoCapacity', cargoKg: 50, capacityKg: 45, met: false, waived: true })).toMatchObject({
      status: 'info',
      text: MISSION_DETAILS_TEXT.requirement.cargoAnyAircraft('50 kg (110 lb)'),
    });
    expect(requirementRow({ kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 }).text).toBe(MISSION_DETAILS_TEXT.requirement.arrival('3 nm', '5 kt'));
  });

  it('Fly Any Class (M8 sandbox): the class line is a recommendation, a note when the aircraft is smaller, never NOT MET', () => {
    const text = MISSION_DETAILS_TEXT.requirement.aircraftClassRecommended(MISSIONS_TEXT.aircraftClass(2));
    expect(requirementRow({ kind: 'aircraftClass', requiredClass: 2, met: false, recommended: true })).toMatchObject({ status: 'info', chip: MISSION_DETAILS_TEXT.status.info, text });
    expect(requirementRow({ kind: 'aircraftClass', requiredClass: 2, met: true, recommended: true })).toMatchObject({ status: 'met', text });
    expect(requirementRow({ kind: 'aircraftClass', requiredClass: 2, met: null, recommended: true })).toMatchObject({ status: 'info', text });
    // Without the flag: the normal rule.
    expect(requirementRow({ kind: 'aircraftClass', requiredClass: 2, met: false })).toMatchObject({ status: 'unmet', text: MISSION_DETAILS_TEXT.requirement.aircraftClass(MISSIONS_TEXT.aircraftClass(2)) });
  });

  it('formats the M3 modifier requirements (names from the catalogue, numbers from the message)', () => {
    const t = MISSION_DETAILS_TEXT.requirement;
    expect(requirementRow({ kind: 'modifier', modifierId: 'nightLow', xpBonus: 0.35, allOrNothing: true }).text).toBe(t.modifierCombo('Dark Approach', '+35%'));
    expect(requirementRow({ kind: 'modifier', modifierId: 'rough', xpBonus: 0.2, allOrNothing: false }).text).toBe(t.modifier('Rough Weather', '+20%'));
    expect(requirementRow({ kind: 'altitudeCeiling', maxAglFt: 2500, graceSec: 3 }).text).toBe(t.altitudeCeiling('2,500 ft', '3 s'));
    expect(requirementRow({ kind: 'roughShare', minShare: 0.8, windKtAtLeast: 20, visibilityBelowM: 4828.032 }).text).toBe(t.roughShare('80%', '20 kt', '3.0 sm'));
    expect(requirementRow({ kind: 'night' })).toMatchObject({ status: 'info', text: t.night });
    expect(requirementRow({ kind: 'propsOnly' })).toMatchObject({ status: 'info', text: t.propsOnly });
  });

  it('the null states: no fuel baseline, no time target, unknown aircraft', () => {
    const v = missionView({
      ...MISSION,
      aircraft: null,
      fuel: { ...MISSION.fuel, expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null },
      timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
      requirements: [
        { kind: 'aircraftClass', requiredClass: 4, met: null },
        { kind: 'cargoCapacity', cargoKg: 60, capacityKg: null, met: null },
        { kind: 'range', distanceNm: 55, rangeNm: null, fuelStopNeeded: null },
      ],
    });
    if (v.kind !== 'mission') throw new Error('expected a mission view');
    clean(v);
    expect(v.fuel.map((r) => r.value)).toEqual([MISSION_DETAILS_TEXT.noFuelBaseline, MISSION_DETAILS_TEXT.deadlineNone, MISSION_DETAILS_TEXT.noTimeTarget]);
    expect(v.route.find((r) => r.label === MISSION_DETAILS_TEXT.labels.aircraft)?.value).toBe(MISSION_DETAILS_TEXT.noAircraft);
    expect(v.requirements.map((r) => r.status)).toEqual(['unknown', 'unknown', 'unknown']);
    expect(v.requirements[2]?.text).toBe(MISSION_DETAILS_TEXT.requirement.rangeUnknown('55 nm'));
  });

  it('the modifier status line (M3 task 1b): the banner wording, absent without a status', () => {
    const t = MODIFIER_TEXT.live;
    const v = missionView({
      ...MISSION,
      modifierStatus: {
        modifierId: 'roughLow',
        status: 'atRisk',
        reason: null,
        roughShare: 0.834,
        roughShareTarget: 0.8,
        ceilingFtAgl: 1500,
        aboveSec: 2.6,
        graceSec: 3,
      },
    });
    if (v.kind !== 'mission') throw new Error('expected a mission view');
    clean(v);
    expect(v.modifier).toEqual({
      status: 'atRisk',
      label: t.efbLabel,
      text: `Squall Line · ${t.status.atRisk} · ${t.rough('83%', '80%')} · ${t.above('1,500 ft', '2 s', '3 s')}`,
    });
    expect(
      modifierStatusLine({ modifierId: 'night', status: 'onTrack', reason: null, roughShare: null, roughShareTarget: null, ceilingFtAgl: null, aboveSec: null, graceSec: null }).text,
    ).toBe(`After Dark · ${t.status.onTrack}`);
    expect(
      modifierStatusLine({ modifierId: 'lowLevel', status: 'failed', reason: 'aboveCeiling', roughShare: null, roughShareTarget: null, ceilingFtAgl: 5000, aboveSec: null, graceSec: 3 })
        .text,
    ).toBe(`Low Level · ${t.status.failed} · ${t.ceiling('5,000 ft')}`);
    const plain = missionView(MISSION);
    expect(plain.kind === 'mission' && plain.modifier).toBe(undefined);
  });

  it('kgWithLb rounds both units and groups thousands', () => {
    expect(kgWithLb(60)).toBe('60 kg (132 lb)');
    expect(kgWithLb(12_000)).toBe('12,000 kg (26,455 lb)');
  });
});

describe('missionView: a scripted operation (M3 task 2b)', () => {
  const step = { place: null, radiusNm: null, minAglFt: null, maxAglFt: null, holdSec: null, distanceNm: null, heldSec: null };
  const template = {
    name: 'Operation Test Pattern',
    steps: [
      { ...step, kind: 'depart' as const, status: 'done' as const, place: 'ZZOR' },
      { ...step, kind: 'overfly' as const, status: 'done' as const, place: 'ZZWP', radiusNm: 2, maxAglFt: 3000 },
      { ...step, kind: 'hold' as const, status: 'current' as const, place: 'ZZWP', radiusNm: 3, holdSec: 120 },
      { ...step, kind: 'call' as const, status: 'pending' as const },
      { ...step, kind: 'reveal' as const, status: 'pending' as const },
      { ...step, kind: 'land' as const, status: 'pending' as const, place: 'ZZCV' },
    ],
  };

  it('lists every step with its status chip, in the desktop wording; the reveal stays unnamed', () => {
    const v = missionView({ ...MISSION, template });
    if (v.kind !== 'mission' || !v.operation) throw new Error('no operation');
    expect(v.operation.title).toBe('Operation: Operation Test Pattern');
    expect(v.operation.steps.map((s) => s.status)).toEqual(['done', 'done', 'current', 'pending', 'pending', 'pending']);
    expect(v.operation.steps.map((s) => s.text)).toEqual([
      'Take off from ZZOR',
      'Overfly ZZWP (within 2 nm, at or below 3,000 ft AGL)',
      'Hold within 3 nm of ZZWP for 2 min',
      'Take the call',
      'New destination (revealed in flight)',
      'Land at ZZCV',
    ]);
    expect(v.operation.steps[2]?.chip).toBe('NOW');
  });

  it('a job without an operation has no block', () => {
    const v = missionView(MISSION);
    expect(v.kind === 'mission' && v.operation).toBeFalsy();
  });
});

describe('terrain on the Mission view (M3 item 3c)', () => {
  const terrain = { maxElevationFt: 13049, source: 'dem', highTerrain: true, overCeiling: true, safeCeilingFt: 12000, ceilingClass: 1 } as const;

  it('a Highest ground route row (nearest 100 ft, the data credit) and the HIGH / OVER CEILING requirement rows', () => {
    const v = missionView({ ...MISSION, terrain });
    if (v.kind !== 'mission') throw new Error('no mission');
    expect(v.route.find((r) => r.label === TERRAIN_TEXT.label)?.value).toBe(TERRAIN_TEXT.value('13,000 ft', TERRAIN_TEXT.source.dem));
    expect(v.requirements.slice(-2)).toEqual([
      { status: 'info', chip: MISSION_DETAILS_TEXT.status.info, text: TERRAIN_TEXT.requirement.highTerrain('13,000 ft') },
      { status: 'risk', chip: MISSION_DETAILS_TEXT.status.risk, text: TERRAIN_TEXT.requirement.overCeiling('13,000 ft', '12,000 ft', 'Cessna 152') },
    ]);
  });

  it('the airport-elevation estimate says so; no aircraft names the class; low ground adds no requirement rows', () => {
    const est = missionView({ ...MISSION, aircraft: null, terrain: { ...terrain, source: 'airports' } });
    if (est.kind !== 'mission') throw new Error('no mission');
    expect(est.route.find((r) => r.label === TERRAIN_TEXT.label)?.value).toBe(TERRAIN_TEXT.value('13,000 ft', TERRAIN_TEXT.source.airports));
    expect(est.requirements.at(-1)?.text).toBe(TERRAIN_TEXT.requirement.overCeiling('13,000 ft', '12,000 ft', MISSIONS_TEXT.aircraftClass(1)));
    const low = missionView({ ...MISSION, terrain: { ...terrain, maxElevationFt: 900, highTerrain: false, overCeiling: false } });
    if (low.kind !== 'mission') throw new Error('no mission');
    expect(low.route.find((r) => r.label === TERRAIN_TEXT.label)?.value).toBe(TERRAIN_TEXT.value('900 ft', TERRAIN_TEXT.source.dem));
    expect(low.requirements).toHaveLength(MISSION.requirements.length);
  });

  it('no terrain block: no Highest ground row', () => {
    const v = missionView(MISSION);
    if (v.kind !== 'mission') throw new Error('no mission');
    expect(v.route.some((r) => r.label === TERRAIN_TEXT.label)).toBe(false);
  });
});

describe('the Mission view of a hit (M5 item 4)', () => {
  it('shows one passenger as the cargo (protocol v3: the commodity id is the hit’s)', () => {
    const v = missionView({ ...MISSION, commodityId: HIT_COMMODITY_ID, cargoKg: 80 });
    const cargo = v.kind === 'mission' ? (v.route.find((r) => r.label === MISSION_DETAILS_TEXT.labels.cargo)?.value ?? '') : '';
    expect(cargo).toBe(MISSION_DETAILS_TEXT.cargo(HIT_TEXT.cargo, kgWithLb(80)));
    expect(cargo).not.toContain(MISSIONS_TEXT.unknownCommodity);
  });
});
