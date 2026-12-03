import { describe, expect, it } from 'vitest';
import {
  decodeClientMessage,
  decodeServerMessage,
  decodeSnapshot,
  efbDropZoneNm,
  efbMissionModifierStatus,
  efbMissionRequirements,
  missionCrashRadiusNm,
  EFB_DEFAULT_PORT,
  EFB_FEATURES,
  EFB_MAP_MODES,
  EFB_PROTOCOL_VERSION,
  isEfbMapMode,
  encodeClientMessage,
  MISSION_REQUIREMENT_KINDS,
  missionArrivalRadiusNm,
  missionDropZoneNm,
  encodeServerMessage,
  encodeSnapshot,
  resolveEfbPort,
  type EfbCargoCard,
  type EfbHello,
  type EfbMapModeMessage,
  type EfbTradeRun,
  type EfbMission,
  type EfbMissionDetails,
  type EfbPosition,
  type EfbServerMessage,
  type EfbSimStatus,
  type EfbSnapshot,
} from '../src/index.js';

const hello: EfbHello = { type: 'hello', protocol: 3, appVersion: '0.0.1' };
const status: EfbSimStatus = {
  type: 'simStatus',
  protocol: 3,
  state: 'connected',
  inFlight: true,
  simName: 'SunRise',
};
const position: EfbPosition = {
  type: 'position',
  protocol: 3,
  latDeg: 51.4706,
  lonDeg: -0.461941,
  headingTrueDeg: 271.5,
  altFt: 3500,
  gsKt: 142,
  simTime: 1_700_000_000_000,
};
const positionNulls: EfbPosition = {
  ...position,
  headingTrueDeg: null,
  altFt: null,
  gsKt: null,
  simTime: null,
};

/** A mission carrying every requirement kind (and the nullable fields both ways across the list). */
const mission: EfbMissionDetails = {
  jobId: 'ZORG-0-1-ZDST',
  tier: 1,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 55,
  cargoKg: 60,
  payoutUsd: 640,
  xp: 30,
  aircraft: { catalogId: 'cessna-152', name: 'Cessna 152', class: 1, cargoKg: 100, rangeNm: 400, rented: false },
  fuel: { expectedBurnKg: 10.9, recommendedKg: 24, flowKgPerHour: 16, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: 2468, slowAboveSec: 3208.4 },
  requirements: [
    { kind: 'aircraftClass', requiredClass: 1, met: true },
    { kind: 'cargoCapacity', cargoKg: 60, capacityKg: null, met: null },
    { kind: 'range', distanceNm: 55, rangeNm: 400, fuelStopNeeded: false },
    { kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 },
    { kind: 'fuelStopsAllowed' },
    { kind: 'crashRule', penaltyRadiusNm: 3 },
    { kind: 'notAtOrigin' },
    { kind: 'failureRisk', worstPart: 'gear' },
    { kind: 'tutorialCeiling', maxAglFt: 1200 },
    { kind: 'modifier', modifierId: 'roughLow', xpBonus: 0.4, allOrNothing: true },
    { kind: 'altitudeCeiling', maxAglFt: 1500, graceSec: 3 },
    { kind: 'roughShare', minShare: 0.8, windKtAtLeast: 20, visibilityBelowM: 4828.032 },
    { kind: 'night' },
    { kind: 'propsOnly' },
    { kind: 'offFieldDrop', radiusNm: 5 },
  ],
};
const missionNulls: EfbMissionDetails = {
  ...mission,
  aircraft: null,
  fuel: { ...mission.fuel, expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null },
  timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
  requirements: [],
};
const missionMessage: EfbMission = { type: 'mission', protocol: 3, mission };

function withoutKey(o: object, key: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...o };
  delete copy[key];
  return copy;
}

describe('server message codec', () => {
  it('the test mission carries every requirement kind (M3 modifier kinds included)', () => {
    expect(mission.requirements.map((r) => r.kind)).toEqual([...MISSION_REQUIREMENT_KINDS]);
  });

  const all: [string, EfbServerMessage][] = [
    ['hello', hello],
    ['simStatus', status],
    ['simStatus (disconnected, nulls)', { ...status, state: 'disconnected', inFlight: null, simName: null }],
    ['position', position],
    ['position (nullable fields null)', positionNulls],
    ['mission', missionMessage],
    ['mission (nullable fields null)', { ...missionMessage, mission: missionNulls }],
    ['mission: null (no active job)', { type: 'mission', protocol: 3, mission: null }],
  ];

  it.each(all)('round-trips %s', (_name, message) => {
    expect(decodeServerMessage(encodeServerMessage(message))).toEqual({ ok: true, value: message });
  });

  it('accepts the latitude/longitude edge values', () => {
    for (const [latDeg, lonDeg] of [
      [90, 180],
      [-90, -180],
    ] as const) {
      const r = decodeServerMessage(JSON.stringify({ ...position, latDeg, lonDeg }));
      expect(r.ok).toBe(true);
    }
  });

  it('drops unknown extra fields', () => {
    const r = decodeServerMessage(JSON.stringify({ ...hello, extra: 'x' }));
    expect(r).toEqual({ ok: true, value: hello });
  });

  it.each([0, 1, 2, '3', null])('rejects protocol %j', (protocol) => {
    const r = decodeServerMessage(JSON.stringify({ ...hello, protocol }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/protocol/);
  });

  it('rejects a message without a protocol', () => {
    const r = decodeServerMessage(JSON.stringify(withoutKey(hello, 'protocol')));
    expect(r).toEqual({ ok: false, error: 'protocol: missing' });
  });

  it.each([
    ['hello', hello, 'appVersion'],
    ['simStatus', status, 'state'],
    ['simStatus', status, 'inFlight'],
    ['simStatus', status, 'simName'],
    ['position', position, 'latDeg'],
    ['position', position, 'lonDeg'],
    ['position', position, 'headingTrueDeg'],
    ['position', position, 'altFt'],
    ['position', position, 'gsKt'],
    ['position', position, 'simTime'],
    ['position', position, 'type'],
  ] as const)('rejects %s without %s', (_name, message, key) => {
    const r = decodeServerMessage(JSON.stringify(withoutKey(message, key)));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(new RegExp(`^${key}:`));
  });

  it.each([
    ['latDeg out of range', { ...position, latDeg: 90.0001 }],
    ['lonDeg out of range', { ...position, lonDeg: -180.0001 }],
    ['latDeg as string', { ...position, latDeg: '51.4' }],
    ['altFt as string', { ...position, altFt: '3500' }],
    ['unknown sim state', { ...status, state: 'paused' }],
    ['inFlight as string', { ...status, inFlight: 'yes' }],
    ['appVersion as number', { ...hello, appVersion: 1 }],
    ['unknown type', { ...hello, type: 'command' }],
    ['array', [hello]],
    ['string', 'hello'],
    ['null', null],
  ])('rejects %s', (_name, value) => {
    expect(decodeServerMessage(JSON.stringify(value)).ok).toBe(false);
  });

  it.each([
    ['NaN distance (null on the wire)', { ...mission, distanceNm: Number.NaN }],
    ['a string number', { ...mission, cargoKg: '60' }],
    ['a requirement missing a field', { ...mission, requirements: [{ kind: 'range', distanceNm: 55, rangeNm: 400 }] }],
    ['an unknown aircraft part', { ...mission, requirements: [{ kind: 'failureRisk', worstPart: 'wing' }] }],
    ['a requirement without a kind', { ...mission, requirements: [{ maxFt: 500 }] }],
    ['a modifier line with a malformed bonus', { ...mission, requirements: [{ kind: 'modifier', modifierId: 'warp', xpBonus: '20%', allOrNothing: false }] }],
    ['a modifier without allOrNothing', { ...mission, requirements: [{ kind: 'modifier', modifierId: 'rough', xpBonus: 0.2 }] }],
    ['a ceiling without its grace', { ...mission, requirements: [{ kind: 'altitudeCeiling', maxAglFt: 1500 }] }],
    ['an off-field drop without its radius', { ...mission, requirements: [{ kind: 'offFieldDrop' }] }],
    ['an unknown aircraft class', { ...mission, aircraft: { ...mission.aircraft, class: 7 } }],
    ['a deadline', { ...mission, timing: { ...mission.timing, deadlineAtMs: 1 } }],
    ['no fuel block', withoutKey(mission, 'fuel')],
    ['no aircraft field', withoutKey(mission, 'aircraft')],
    ['no jobId', withoutKey(mission, 'jobId')],
    ['requirements not an array', { ...mission, requirements: {} }],
  ])('rejects a mission with %s', (_name, value) => {
    expect(decodeServerMessage(JSON.stringify({ type: 'mission', protocol: 3, mission: value })).ok).toBe(false);
  });

  describe('the optional modifierStatus (M3 task 1b, additive within v3)', () => {
    const live = {
      modifierId: 'roughLow',
      status: 'atRisk',
      reason: null,
      roughShare: 0.5,
      roughShareTarget: 0.8,
      ceilingFtAgl: 1500,
      aboveSec: 2,
      graceSec: 3,
    } as const;

    it('is accepted absent (unchanged mission), null, and present (round-trips)', () => {
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      expect(absent).toEqual({ ok: true, value: missionMessage });
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('modifierStatus');
      const withNull = { ...missionMessage, mission: { ...mission, modifierStatus: null } };
      expect(decodeServerMessage(JSON.stringify(withNull))).toEqual({ ok: true, value: withNull });
      const present = { ...missionMessage, mission: { ...mission, modifierStatus: live } };
      expect(decodeServerMessage(encodeServerMessage(present))).toEqual({ ok: true, value: present });
      const snap: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position: null, mission: { ...mission, modifierStatus: live } };
      expect(decodeSnapshot(encodeSnapshot(snap))).toEqual({ ok: true, value: snap });
    });

    it.each([
      ['a missing field', withoutKey(live, 'graceSec')],
      ['a string share', { ...live, roughShare: '50%' }],
      ['a missing modifier id', withoutKey(live, 'modifierId')],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, modifierStatus: bad } })).ok).toBe(false);
    });

    it.each([
      ['an unknown status', { ...live, status: 'fine' }],
      ['an unknown modifier', { ...live, modifierId: 'warp' }],
      ['an unknown reason', { ...live, status: 'failed', reason: 'bored' }],
    ])('with %s (a newer desktop) it is dropped with a warning; the mission still decodes', (_name, bad) => {
      const r = decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, modifierStatus: bad } }));
      expect(r.ok).toBe(true);
      if (!r.ok || r.value.type !== 'mission') return;
      expect(r.value.mission).toEqual(mission);
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings![0]).toMatch(/^modifierStatus: dropped/);
    });
  });

  describe('the optional divert block (M3 task 2a, additive within v3)', () => {
    const divert = { originalDestination: { code: 'ZDST', name: 'Destination Field' }, cashMultiplier: 1.15, divertedPayoutUsd: 736 };

    it('is accepted absent (unchanged mission) and present (round-trips); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('divert');
      const present = { ...missionMessage, mission: { ...mission, divert } };
      expect(decodeServerMessage(encodeServerMessage(present))).toEqual({ ok: true, value: present });
      const snap: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position: null, mission: { ...mission, divert } };
      expect(decodeSnapshot(encodeSnapshot(snap))).toEqual({ ok: true, value: snap });
    });

    it.each([
      ['null', null],
      ['a missing original destination', withoutKey(divert, 'originalDestination')],
      ['a string multiplier', { ...divert, cashMultiplier: '1.15' }],
      ['a missing payout', withoutKey(divert, 'divertedPayoutUsd')],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, divert: bad } })).ok).toBe(false);
    });
  });

  describe('the optional heat call block (M3 task 4d, additive within v3)', () => {
    const heatCall = { originalDestination: { code: 'ZDST', name: 'Destination Field' } };

    it('is accepted absent (unchanged mission) and present (round-trips); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      expect(absent.ok).toBe(true);
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('heatCall');
      const present = { ...missionMessage, mission: { ...mission, heatCall } };
      expect(decodeServerMessage(encodeServerMessage(present))).toEqual({ ok: true, value: present });
      const snap: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position: null, mission: { ...mission, heatCall } };
      expect(decodeSnapshot(encodeSnapshot(snap))).toEqual({ ok: true, value: snap });
    });

    it.each([
      ['null', null],
      ['a string', 'ZDST'],
      ['a missing original destination', {}],
      ['an original destination without a name', { originalDestination: { code: 'ZDST' } }],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, heatCall: bad } })).ok).toBe(false);
    });
  });

  describe('the optional operation steps block (M3 task 2b, additive within v3)', () => {
    const step = { kind: 'overfly', status: 'current', place: 'ZZWP', radiusNm: 2, minAglFt: null, maxAglFt: 3000, holdSec: null, distanceNm: null, heldSec: null };
    const template = { name: 'Operation Test Pattern', steps: [{ ...step, kind: 'depart', status: 'done', place: 'ZZOR', radiusNm: null, maxAglFt: null }, step] };

    it('is accepted absent and present (round-trips); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('template');
      const present = { ...missionMessage, mission: { ...mission, template } };
      expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
    });

    it.each([
      ['null', null],
      ['steps not an array', { ...template, steps: 'x' }],
      ['an unknown step kind', { ...template, steps: [{ ...step, kind: 'teleport' }] }],
      ['an unknown status', { ...template, steps: [{ ...step, status: 'maybe' }] }],
      ['a missing live field', { ...template, steps: [withoutKey(step, 'heldSec')] }],
      ['a missing name', withoutKey(template, 'name')],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, template: bad } })).ok).toBe(false);
    });

    describe("a step's optional point (M8 item 1, the map's overfly and hold points)", () => {
      const withPoint = { ...template, steps: [template.steps[0], { ...step, point: { latDeg: 41.78, lonDeg: -93.2 } }] };

      it('round-trips present; absent stays absent; an older payload (no point anywhere) still parses', () => {
        const present = { ...missionMessage, mission: { ...mission, template: withPoint } };
        expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
        const older = decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, template } }));
        expect(older.ok).toBe(true);
        if (older.ok && older.value.type === 'mission') for (const s of older.value.mission!.template!.steps) expect(s).not.toHaveProperty('point');
        // An explicit undefined (dropped by JSON) reads as absent too.
        const undef = decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, template: { ...template, steps: [{ ...step, point: undefined }] } } }));
        expect(undef.ok && undef.value.type === 'mission' && 'point' in undef.value.mission!.template!.steps[0]!).toBe(false);
      });

      it.each([
        ['null', null],
        ['a string', '41.78,-93.2'],
        ['a latitude out of range', { latDeg: 91, lonDeg: 0 }],
        ['a longitude out of range', { latDeg: 0, lonDeg: -180.5 }],
        ['a non-finite latitude', { latDeg: 'x', lonDeg: 0 }],
        ['a missing longitude', { latDeg: 10 }],
      ])('is rejected with %s, as a malformed route is', (_name, bad) => {
        const steps = [{ ...step, point: bad }];
        expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, template: { ...template, steps } } })).ok).toBe(false);
      });
    });
  });

  describe('the optional lighting and pickup blocks (M3 tasks 3a/3b, additive within v3)', () => {
    const pickup = { pickup: { code: 'ZZPK', name: 'Pickup Field' }, lighting: 'unknown', firstLegNm: 120, secondLegNm: 80.5, multiplier: 1.15, status: 'loaded' };

    it('are accepted absent and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      if (absent.ok && absent.value.type === 'mission') {
        expect(absent.value.mission).not.toHaveProperty('pickup');
        expect(absent.value.mission).not.toHaveProperty('destinationLighting');
      }
      for (const destinationLighting of ['lit', 'unlit', 'unknown']) {
        const present = { ...missionMessage, mission: { ...mission, destinationLighting, pickup } };
        expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
      }
    });

    it.each([
      ['an unknown destination lighting', { destinationLighting: 'dim' }],
      ['a null pickup', { pickup: null }],
      ['an unknown load status', { pickup: { ...pickup, status: 'teleported' } }],
      ['an unknown pickup lighting', { pickup: { ...pickup, lighting: 'maybe' } }],
      ['a string leg', { pickup: { ...pickup, firstLegNm: '120' } }],
      ['a missing multiplier', { pickup: withoutKey(pickup, 'multiplier') }],
    ])('are rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, ...bad } })).ok).toBe(false);
    });
  });

  describe('the optional career mode (M3 task 4a, additive within v3)', () => {
    it('is accepted absent and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      expect(absent.ok).toBe(true);
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('mode');
      for (const mode of ['normal', 'challenging']) {
        const present = { ...missionMessage, mission: { ...mission, mode } };
        expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
      }
    });

    it.each([
      ['an unknown mode', 'hardcore'],
      ['a null mode', null],
      ['a numeric mode', 1],
    ])('is rejected with %s', (_name, mode) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, mode } })).ok).toBe(false);
    });
  });

  describe('the optional radar block (M3 task 4b, additive within v3)', () => {
    const radar = { siteCode: 'ZBIG', siteName: 'Big Field', centre: { latDeg: 1.5, lonDeg: -2.25 }, radiusNm: 12, type: 'across' };

    it('is accepted absent and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      expect(absent.ok).toBe(true);
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('radar');
      for (const type of ['across', 'destination']) {
        const present = { ...missionMessage, mission: { ...mission, radar: { ...radar, type } } };
        expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
      }
    });

    it.each([
      ['a null block', null],
      ['an unknown ring type', { ...radar, type: 'overhead' }],
      ['a string radius', { ...radar, radiusNm: '12' }],
      ['a missing centre', withoutKey(radar, 'centre')],
      ['a centre without longitude', { ...radar, centre: { latDeg: 1 } }],
      ['a numeric site code', { ...radar, siteCode: 7 }],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, radar: bad } })).ok).toBe(false);
    });
  });

  describe('the optional radar pill (M3 task 4c, additive within v3)', () => {
    const radarStatus = { status: 'seen', siteCode: 'ZBIG', heat: 0.4, spottedMultiplier: 0.75 };

    it('is accepted absent, null and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('radarStatus');
      for (const v of [null, ...['waiting', 'seen', 'heat', 'clear', 'spotted', 'notTracked'].map((status) => ({ ...radarStatus, status }))]) {
        const present = { ...missionMessage, mission: { ...mission, radarStatus: v } };
        expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
      }
    });

    it.each([
      ['an unknown status', { ...radarStatus, status: 'warm' }],
      ['a string heat', { ...radarStatus, heat: '40%' }],
      ['a missing site', withoutKey(radarStatus, 'siteCode')],
      ['a missing multiplier', withoutKey(radarStatus, 'spottedMultiplier')],
      ['a string block', 'seen'],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, radarStatus: bad } })).ok).toBe(false);
    });
  });

  describe('the optional terrain block (M3 item 3c, additive within v3)', () => {
    const terrain = { maxElevationFt: 13100, source: 'dem', highTerrain: true, overCeiling: true, safeCeilingFt: 12000, ceilingClass: 1 };

    it('is accepted absent and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      expect(absent.ok).toBe(true);
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('terrain');
      for (const source of ['dem', 'airports']) {
        const present = { ...missionMessage, mission: { ...mission, terrain: { ...terrain, source } } };
        expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
      }
    });

    it.each([
      ['a null block', null],
      ['an unknown source', { ...terrain, source: 'guess' }],
      ['a string height', { ...terrain, maxElevationFt: '13100' }],
      ['a numeric flag', { ...terrain, highTerrain: 1 }],
      ['a missing ceiling', withoutKey(terrain, 'safeCeilingFt')],
      ['a missing ceiling class', withoutKey(terrain, 'ceilingClass')],
      ['a ceiling class that is not an aircraft class', { ...terrain, ceilingClass: 7 }],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, terrain: bad } })).ok).toBe(false);
    });
  });

  describe('the optional waived flag on the class and cargo lines (the first flight, additive within v3)', () => {
    const waivedReqs = [
      { kind: 'aircraftClass', requiredClass: 1, met: false, waived: true },
      { kind: 'cargoCapacity', cargoKg: 50, capacityKg: 45, met: false, waived: true },
    ];

    it('is accepted absent and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const present = { ...missionMessage, mission: { ...mission, requirements: waivedReqs } };
      expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission?.requirements[0]).not.toHaveProperty('waived');
    });

    it.each([false, 'true', 1, null])('is rejected when it is %j', (waived) => {
      const reqs = [{ ...waivedReqs[0], waived }];
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, requirements: reqs } })).ok).toBe(false);
    });
  });

  describe('the optional recommended flag on the class line (M8 sandbox Fly Any Class, additive within v3)', () => {
    const recommendedReq = { kind: 'aircraftClass', requiredClass: 2, met: false, recommended: true };

    it('is accepted absent and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const present = { ...missionMessage, mission: { ...mission, requirements: [recommendedReq] } };
      expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission?.requirements[0]).not.toHaveProperty('recommended');
    });

    it.each([false, 'true', 1, null])('is rejected when it is %j', (recommended) => {
      const reqs = [{ ...recommendedReq, recommended }];
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, requirements: reqs } })).ok).toBe(false);
    });
  });

  it('tolerates enum additions (review 2026-12-02): an unknown requirement kind or modifier id drops that line with a warning', () => {
    const extra = [{ kind: 'altitudeLimit', maxFt: 500 }, { kind: 'modifier', modifierId: 'warp', xpBonus: 0.2, allOrNothing: false }];
    const r = decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, requirements: [...mission.requirements, ...extra] } }));
    expect(r).toEqual({
      ok: true,
      value: missionMessage,
      warnings: ['requirements: dropped a line of unknown kind "altitudeLimit"', 'requirements: dropped a modifier line (unknown modifier "warp")'],
    });
    // A clean message carries no warnings, and a later decode starts afresh.
    expect(decodeServerMessage(JSON.stringify(missionMessage))).toEqual({ ok: true, value: missionMessage });
    const snap: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position: null, mission: { ...mission, requirements: [...mission.requirements, ...extra] } as unknown as EfbMissionDetails };
    const s = decodeSnapshot(JSON.stringify(snap));
    expect(s.ok && s.value.mission).toEqual(mission);
    expect(s.ok && s.warnings).toHaveLength(2);
  });

  it('rejects a mission message without the mission field', () => {
    expect(decodeServerMessage(JSON.stringify(withoutKey(missionMessage, 'mission')))).toEqual({ ok: false, error: 'mission: missing' });
  });

  it('rejects a v1 message (a stale EFB package or desktop app)', () => {
    const r = decodeServerMessage(JSON.stringify({ ...hello, protocol: 1 }));
    expect(r).toEqual({ ok: false, error: 'protocol: unsupported version 1 (expected 3)' });
  });

  it('rejects a v2 message: v3 (M3) added the modifier requirement kinds a v2 decoder cannot read', () => {
    expect(EFB_PROTOCOL_VERSION).toBe(3);
    const r = decodeServerMessage(JSON.stringify({ ...hello, protocol: 2 }));
    expect(r).toEqual({ ok: false, error: 'protocol: unsupported version 2 (expected 3)' });
  });

  it('rejects non-finite numbers that JSON cannot carry', () => {
    // JSON.stringify turns NaN into null, which is only allowed for nullable fields.
    expect(decodeServerMessage(JSON.stringify({ ...position, latDeg: Number.NaN })).ok).toBe(false);
  });

  it('rejects invalid JSON', () => {
    expect(decodeServerMessage('{"type":')).toEqual({ ok: false, error: 'not valid JSON' });
  });

  it('does not accept a client ping as a server message', () => {
    expect(decodeServerMessage(JSON.stringify({ type: 'ping', protocol: 3 })).ok).toBe(false);
  });
});

describe('client message codec', () => {
  it('round-trips ping', () => {
    const ping = { type: 'ping', protocol: EFB_PROTOCOL_VERSION } as const;
    expect(decodeClientMessage(encodeClientMessage(ping))).toEqual({ ok: true, value: ping });
  });

  it('rejects anything that is not a ping (the EFB channel is read-only)', () => {
    for (const message of [hello, status, position, { type: 'acceptJob', protocol: 3 }]) {
      expect(decodeClientMessage(JSON.stringify(message)).ok).toBe(false);
    }
  });

  it('rejects a ping with a bad version', () => {
    expect(decodeClientMessage(JSON.stringify({ type: 'ping', protocol: 1 })).ok).toBe(false);
  });
});

describe('snapshot codec', () => {
  const snapshot: EfbSnapshot = {
    type: 'snapshot',
    protocol: 3,
    appVersion: '0.0.1',
    simStatus: status,
    position,
    mission,
  };

  it('round-trips with and without a position and a mission', () => {
    expect(decodeSnapshot(encodeSnapshot(snapshot))).toEqual({ ok: true, value: snapshot });
    const empty = { ...snapshot, position: null, mission: null };
    expect(decodeSnapshot(encodeSnapshot(empty))).toEqual({ ok: true, value: empty });
  });

  it('rejects a snapshot without the mission field or with a malformed mission', () => {
    expect(decodeSnapshot(JSON.stringify(withoutKey(snapshot, 'mission')))).toEqual({ ok: false, error: 'mission: missing' });
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, mission: { ...mission, xp: null } })).ok).toBe(false);
  });

  it('rejects a v1 snapshot', () => {
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, protocol: 1, simStatus: { ...status, protocol: 1 } })).ok).toBe(false);
  });

  it('rejects a bad version, missing fields and bad nested messages', () => {
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, protocol: 1 })).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify(withoutKey(snapshot, 'position'))).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify(withoutKey(snapshot, 'appVersion'))).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify(withoutKey(snapshot, 'simStatus'))).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, simStatus: position })).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, position: status })).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, simStatus: { ...status, protocol: 1 } })).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify(hello)).ok).toBe(false);
  });
});

describe('resolveEfbPort', () => {
  it('uses the default when unset or invalid', () => {
    for (const raw of [undefined, '', '  ', 'abc', '0', '65536', '-1', '80.5']) {
      expect(resolveEfbPort(raw)).toBe(EFB_DEFAULT_PORT);
    }
  });

  it('accepts valid ports including the edges', () => {
    expect(resolveEfbPort('1')).toBe(1);
    expect(resolveEfbPort('65535')).toBe(65535);
    expect(resolveEfbPort('50123')).toBe(50123);
  });
});

describe('M8 EFB cards: optional additions within v3', () => {
  describe('the live performance fields on position', () => {
    const perf = { aglFt: 1200, vsFpm: -450, gForce: 1.02, fuelKg: 88.5, onGround: false };

    it('are accepted absent (unchanged position), null and present (round-trip); the protocol stays v3', () => {
      expect(EFB_PROTOCOL_VERSION).toBe(3);
      const absent = decodeServerMessage(JSON.stringify(position));
      expect(absent).toEqual({ ok: true, value: position });
      if (absent.ok) expect(absent.value).not.toHaveProperty('aglFt');
      const present: EfbPosition = { ...position, ...perf };
      expect(decodeServerMessage(encodeServerMessage(present))).toEqual({ ok: true, value: present });
      const nulls: EfbPosition = { ...position, aglFt: null, vsFpm: null, gForce: null, fuelKg: null, onGround: null };
      expect(decodeServerMessage(encodeServerMessage(nulls))).toEqual({ ok: true, value: nulls });
      // Edge values: on the ground with zero height, an exact 0 fpm and an empty tank.
      const edge: EfbPosition = { ...position, aglFt: 0, vsFpm: 0, gForce: 0, fuelKg: 0, onGround: true };
      expect(decodeServerMessage(encodeServerMessage(edge))).toEqual({ ok: true, value: edge });
    });

    it.each([
      ['a string height', { aglFt: '1200' }],
      ['a boolean vertical speed', { vsFpm: true }],
      ['a string G', { gForce: '1g' }],
      ['an object fuel', { fuelKg: {} }],
      ['a numeric on-ground flag', { onGround: 1 }],
    ])('rejects %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...position, ...bad })).ok).toBe(false);
    });
  });

  describe('the optional route block on the mission', () => {
    const route = {
      origin: { latDeg: 10, lonDeg: 20 },
      destination: { latDeg: 10.5, lonDeg: 20.75 },
      pickup: null,
      status: 'accepted',
      departed: false,
    };

    it('is accepted absent and present, with and without a pickup and in every run step (round-trip)', () => {
      const absent = decodeServerMessage(JSON.stringify(missionMessage));
      if (absent.ok && absent.value.type === 'mission') expect(absent.value.mission).not.toHaveProperty('route');
      for (const status of ['accepted', 'airborne', 'landed', 'complete']) {
        for (const pickup of [null, { latDeg: -90, lonDeg: 180 }]) {
          const present = { ...missionMessage, mission: { ...mission, route: { ...route, status, pickup, departed: status !== 'accepted' } } };
          expect(decodeServerMessage(encodeServerMessage(present as typeof missionMessage))).toEqual({ ok: true, value: present });
        }
      }
    });

    it.each([
      ['a null block', null],
      ['an unknown run status', { ...route, status: 'taxi' }],
      ['a missing pickup', withoutKey(route, 'pickup')],
      ['a missing departed flag', withoutKey(route, 'departed')],
      ['a latitude out of range', { ...route, origin: { latDeg: 90.5, lonDeg: 0 } }],
      ['a longitude out of range', { ...route, destination: { latDeg: 0, lonDeg: -180.5 } }],
      ['a string coordinate', { ...route, destination: { latDeg: '10', lonDeg: 0 } }],
    ])('is rejected with %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...missionMessage, mission: { ...mission, route: bad } })).ok).toBe(false);
    });
  });

  describe('the career message', () => {
    const career = { callsign: 'NIGHTJAR', level: 7, title: 'Runner', cashUsd: 12_345, crashDebtUsd: 0, loanUsd: 2_300, totalXp: 4_100, xpIntoLevel: 250, xpToNext: 900 };

    it('round-trips a card, a max-level card (no next level) and null (no career)', () => {
      for (const c of [career, { ...career, xpToNext: null }, null]) {
        const message = { type: 'career', protocol: 3, career: c } as const;
        expect(decodeServerMessage(encodeServerMessage(message))).toEqual({ ok: true, value: message });
      }
    });

    it.each([
      ['a missing career field', { type: 'career', protocol: 3 }],
      ['a string level', { type: 'career', protocol: 3, career: { ...career, level: '7' } }],
      ['a missing loan', { type: 'career', protocol: 3, career: withoutKey(career, 'loanUsd') }],
      ['a missing xpToNext', { type: 'career', protocol: 3, career: withoutKey(career, 'xpToNext') }],
      ['a v2 envelope', { type: 'career', protocol: 2, career }],
    ])('rejects %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify(bad)).ok).toBe(false);
    });

    it('the snapshot carries it optionally: absent (an older desktop), null and present', () => {
      const snap: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position, mission: null };
      const absent = decodeSnapshot(encodeSnapshot(snap));
      expect(absent).toEqual({ ok: true, value: snap });
      if (absent.ok) expect(absent.value).not.toHaveProperty('career');
      for (const c of [null, career]) {
        const withCareer: EfbSnapshot = { ...snap, career: c };
        expect(decodeSnapshot(encodeSnapshot(withCareer))).toEqual({ ok: true, value: withCareer });
      }
      expect(decodeSnapshot(JSON.stringify({ ...snap, career: { ...career, cashUsd: 'lots' } })).ok).toBe(false);
    });
  });

  describe('the cargo message (the cargo card)', () => {
    const line = { commodityId: 't1-herb-bales', units: 12, kg: 120, costUsd: 4_100 };
    const hold = { name: 'Placeholder Hauler', capacityKg: 450, loadKg: 120, lines: [line] };
    const stash = { code: 'ZORG', name: 'Origin Field', lines: [{ ...line, units: 3, kg: 30, costUsd: 1_000 }] };
    const trade: EfbTradeRun = {
      buyer: { code: 'ZDST', name: 'Destination Field' },
      sale: { revenueUsd: 9_000, costUsd: 4_100, profitUsd: 4_900, partial: false },
      flags: ['short', 'stripUnverified', 'unpaved'],
      hot: true,
    };
    const cargo: EfbCargoCard = { hold, stash, trade };

    it('round-trips a full card, each block null, a trade run without a sale or flags, a negative profit, and null (nothing to show)', () => {
      const cards: (EfbCargoCard | null)[] = [
        cargo,
        { hold: null, stash, trade: null },
        { hold: { ...hold, lines: [] }, stash: null, trade: null },
        { hold, stash: null, trade: { ...trade, sale: null, flags: [], hot: null } },
        { hold, stash: null, trade: { ...trade, sale: { revenueUsd: 500, costUsd: 4_100, profitUsd: -3_600, partial: true }, hot: false } },
        null,
      ];
      for (const c of cards) {
        const message = { type: 'cargo', protocol: 3, cargo: c } as const;
        expect(decodeServerMessage(encodeServerMessage(message))).toEqual({ ok: true, value: message });
      }
    });

    it('drops unknown extra keys in the card (a newer desktop)', () => {
      const r = decodeServerMessage(JSON.stringify({ type: 'cargo', protocol: 3, cargo: { ...cargo, extra: 1, hold: { ...hold, extra: 'x' } } }));
      expect(r).toEqual({ ok: true, value: { type: 'cargo', protocol: 3, cargo } });
    });

    it.each([
      ['a missing cargo field', { type: 'cargo', protocol: 3 }],
      ['a card that is an array', { type: 'cargo', protocol: 3, cargo: [hold] }],
      ['a missing hold key', { type: 'cargo', protocol: 3, cargo: withoutKey(cargo, 'hold') }],
      ['a missing stash key', { type: 'cargo', protocol: 3, cargo: withoutKey(cargo, 'stash') }],
      ['a missing trade key', { type: 'cargo', protocol: 3, cargo: withoutKey(cargo, 'trade') }],
      ['a hold without lines', { type: 'cargo', protocol: 3, cargo: { ...cargo, hold: withoutKey(hold, 'lines') } }],
      ['a string capacity', { type: 'cargo', protocol: 3, cargo: { ...cargo, hold: { ...hold, capacityKg: '450' } } }],
      ['a line with string units', { type: 'cargo', protocol: 3, cargo: { ...cargo, hold: { ...hold, lines: [{ ...line, units: '12' }] } } }],
      ['a line without a cost', { type: 'cargo', protocol: 3, cargo: { ...cargo, stash: { ...stash, lines: [withoutKey(line, 'costUsd')] } } }],
      ['a stash without a code', { type: 'cargo', protocol: 3, cargo: { ...cargo, stash: withoutKey(stash, 'code') } }],
      ['an unknown runway flag', { type: 'cargo', protocol: 3, cargo: { ...cargo, trade: { ...trade, flags: ['tiny'] } } }],
      ['flags that are not an array', { type: 'cargo', protocol: 3, cargo: { ...cargo, trade: { ...trade, flags: 'short' } } }],
      ['a missing sale key', { type: 'cargo', protocol: 3, cargo: { ...cargo, trade: withoutKey(trade, 'sale') } }],
      ['a sale without a partial flag', { type: 'cargo', protocol: 3, cargo: { ...cargo, trade: { ...trade, sale: withoutKey(trade.sale!, 'partial') } } }],
      ['a buyer without a name', { type: 'cargo', protocol: 3, cargo: { ...cargo, trade: { ...trade, buyer: { code: 'ZDST' } } } }],
      ['a missing hot key', { type: 'cargo', protocol: 3, cargo: { ...cargo, trade: withoutKey(trade, 'hot') } }],
      ['a v2 envelope', { type: 'cargo', protocol: 2, cargo }],
    ])('rejects %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify(bad)).ok).toBe(false);
    });

    it('rejects non-finite numbers that JSON cannot carry', () => {
      const raw = JSON.stringify({ type: 'cargo', protocol: 3, cargo }).replace('"loadKg":120', '"loadKg":1e999');
      expect(decodeServerMessage(raw).ok).toBe(false);
    });

    it('the snapshot carries it optionally: absent (an older desktop), null and present; a malformed card is rejected', () => {
      const snap: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position, mission: null, career: null };
      const absent = decodeSnapshot(encodeSnapshot(snap));
      expect(absent).toEqual({ ok: true, value: snap });
      if (absent.ok) expect(absent.value).not.toHaveProperty('cargo');
      for (const c of [null, cargo]) {
        const withCargo: EfbSnapshot = { ...snap, cargo: c };
        expect(decodeSnapshot(encodeSnapshot(withCargo))).toEqual({ ok: true, value: withCargo });
      }
      expect(decodeSnapshot(JSON.stringify({ ...snap, cargo: { ...cargo, hold: { ...hold, loadKg: null } } })).ok).toBe(false);
    });
  });

  describe('the hello feature list', () => {
    it('is accepted absent (an older desktop) and present (round-trip)', () => {
      expect(decodeServerMessage(encodeServerMessage(hello))).toEqual({ ok: true, value: hello });
      const withFeatures: EfbHello = { ...hello, features: ['career', 'cargo'] };
      expect(decodeServerMessage(encodeServerMessage(withFeatures))).toEqual({ ok: true, value: withFeatures });
      expect(decodeServerMessage(encodeServerMessage({ ...hello, features: [] }))).toEqual({ ok: true, value: { ...hello, features: [] } });
    });

    it('drops unknown and repeated names (a newer desktop may advertise more)', () => {
      const r = decodeServerMessage(JSON.stringify({ ...hello, features: ['cargo', 'futureCard', 'cargo', 'career'] }));
      expect(r).toEqual({ ok: true, value: { ...hello, features: ['cargo', 'career'] } });
    });

    it.each([
      ['a string', 'cargo'],
      ['an object', { cargo: true }],
      ['a number in the list', ['cargo', 3]],
      ['null', null],
    ])('rejects a list that is %s', (_name, bad) => {
      expect(decodeServerMessage(JSON.stringify({ ...hello, features: bad })).ok).toBe(false);
    });
  });
});

describe('off-field drops (2026-12-02): the mission radius helpers', () => {
  it('read the arrival and drop-zone lines; null without them', () => {
    expect(missionArrivalRadiusNm(mission)).toBe(3);
    expect(missionDropZoneNm(mission)).toBe(5);
    expect(missionArrivalRadiusNm({ requirements: [] })).toBeNull();
    expect(missionDropZoneNm({ requirements: [{ kind: 'night' }] })).toBeNull();
  });

  it('the onAirport reason and the offField id decode in the live status', () => {
    const live = {
      modifierId: 'offField',
      status: 'failed',
      reason: 'onAirport',
      roughShare: null,
      roughShareTarget: null,
      ceilingFtAgl: null,
      aboveSec: null,
      graceSec: null,
    };
    const r = decodeServerMessage(JSON.stringify({ type: 'mission', protocol: 3, mission: { ...mission, modifierStatus: live } }));
    expect(r.ok).toBe(true);
  });
});

describe('off-field drops on the EFB (review 2026-12-02): the optional offFieldDrop block keeps v3 readable by an older tablet', () => {
  /** What an EFB built before off-field drops accepts (its enum lists, frozen here as that decoder had them). */
  const OLD_KINDS = ['aircraftClass', 'cargoCapacity', 'range', 'arrival', 'fuelStopsAllowed', 'crashRule', 'notAtOrigin', 'failureRisk', 'tutorialCeiling', 'modifier', 'altitudeCeiling', 'roughShare', 'night', 'propsOnly'];
  const OLD_MODIFIERS = ['rough', 'lowLevel', 'night', 'nightLow', 'roughLow'];
  const OLD_REASONS = ['aboveCeiling', 'roughShare', 'daylightTakeoff', 'daylightLanding', 'jet', 'notTracked', 'noData'];
  /** The old decoder's checks on the parts that grew: it fails on any value outside its lists and ignores unknown keys. */
  function oldDecoderAccepts(wire: string): boolean {
    const m = (JSON.parse(wire) as { mission: Record<string, unknown> }).mission;
    const reqs = m['requirements'] as { kind: string; modifierId?: string }[];
    if (!reqs.every((r) => OLD_KINDS.includes(r.kind) && (r.kind !== 'modifier' || OLD_MODIFIERS.includes(r.modifierId!)))) return false;
    const s = m['modifierStatus'] as { modifierId: string; reason: string | null } | null | undefined;
    return !s || (OLD_MODIFIERS.includes(s.modifierId) && (s.reason === null || OLD_REASONS.includes(s.reason)));
  }

  const plainReqs = mission.requirements.filter((r) => r.kind !== 'offFieldDrop' && r.kind !== 'modifier');
  const live = { modifierId: 'offField', status: 'failed', reason: 'onAirport', roughShare: null, roughShareTarget: null, ceilingFtAgl: null, aboveSec: null, graceSec: null } as const;
  /** The desktop's EFB copy of an off-field job: no new enum values in the lines, the drop in its block. */
  const dropMission: EfbMissionDetails = {
    ...mission,
    requirements: plainReqs.map((r) => (r.kind === 'arrival' ? { ...r, radiusNm: 5 } : r)),
    offFieldDrop: { radiusNm: 5, xpBonus: 0.3, status: live },
  };
  const dropMessage: EfbMission = { type: 'mission', protocol: 3, mission: dropMission };

  it('both an old-shape decoder and this one accept the off-field mission; this one without warnings', () => {
    const wire = encodeServerMessage(dropMessage);
    expect(oldDecoderAccepts(wire)).toBe(true);
    expect(decodeServerMessage(wire)).toEqual({ ok: true, value: dropMessage });
    // The shape the review flagged (the new enum values in the lines) is what an old decoder rejected.
    expect(oldDecoderAccepts(encodeServerMessage(missionMessage))).toBe(false);
  });

  it('the block round-trips in the snapshot; without a status; a malformed block fails the message', () => {
    const snap: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position: null, mission: dropMission };
    expect(decodeSnapshot(encodeSnapshot(snap))).toEqual({ ok: true, value: snap });
    const bare = { ...dropMessage, mission: { ...dropMission, offFieldDrop: { radiusNm: 5, xpBonus: 0.3 } } };
    expect(decodeServerMessage(JSON.stringify(bare))).toEqual({ ok: true, value: bare });
    expect(decodeServerMessage(JSON.stringify({ ...bare, mission: { ...dropMission, offFieldDrop: { ...bare.mission.offFieldDrop, status: null } } }))).toEqual({ ok: true, value: bare });
    for (const bad of [{ radiusNm: '5', xpBonus: 0.3 }, { xpBonus: 0.3 }, 5, null]) {
      expect(decodeServerMessage(JSON.stringify({ ...dropMessage, mission: { ...dropMission, offFieldDrop: bad } })).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('an unknown status inside the block is dropped with a warning; the block stays', () => {
    const r = decodeServerMessage(JSON.stringify({ ...dropMessage, mission: { ...dropMission, offFieldDrop: { radiusNm: 5, xpBonus: 0.3, status: { ...live, reason: 'future' } } } }));
    expect(r.ok && r.value.type === 'mission' && r.value.mission?.offFieldDrop).toEqual({ radiusNm: 5, xpBonus: 0.3 });
    expect(r.ok && r.warnings?.[0]).toMatch(/^offFieldDrop\.status: dropped/);
  });

  it('the tablet rebuilds the lines and the live status from the block; other jobs are as sent', () => {
    expect(efbMissionRequirements(dropMission)).toEqual([
      ...dropMission.requirements,
      { kind: 'modifier', modifierId: 'offField', xpBonus: 0.3, allOrNothing: false },
      { kind: 'offFieldDrop', radiusNm: 5 },
    ]);
    expect(efbMissionModifierStatus(dropMission)).toEqual(live);
    expect(efbDropZoneNm(dropMission)).toBe(5);
    const plain: EfbMissionDetails = { ...mission, requirements: plainReqs };
    expect(efbMissionRequirements(plain)).toBe(plain.requirements);
    expect(efbMissionModifierStatus(plain)).toBeNull();
    expect(efbDropZoneNm(plain)).toBeNull();
    // A mission with the line itself (the desktop's own Mission Details) still reads.
    expect(efbDropZoneNm(mission)).toBe(5);
  });

  it('missionCrashRadiusNm reads the crashRule line', () => {
    expect(missionCrashRadiusNm(mission)).toBe(3);
    expect(missionCrashRadiusNm({ requirements: [{ kind: 'crashRule', penaltyRadiusNm: 5 }] })).toBe(5);
    expect(missionCrashRadiusNm({ requirements: [] })).toBeNull();
  });
});

describe('EFB map modes (deep dive §13, 2026-12-02): the mapMode message and snapshot field, optional within v3', () => {
  const snapshot: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '0.0.1', simStatus: status, position: null, mission: null };

  it('knows the three modes, and advertises the feature', () => {
    expect([...EFB_MAP_MODES]).toEqual(['simTerrain', 'plain', 'off']);
    expect(EFB_FEATURES).toContain('mapMode');
    for (const m of EFB_MAP_MODES) expect(isEfbMapMode(m)).toBe(true);
    for (const bad of ['satellite', '', 'Plain', 3, null, undefined, {}]) expect(isEfbMapMode(bad)).toBe(false);
  });

  it('the hello feature list carries mapMode', () => {
    const h: EfbHello = { ...hello, features: ['career', 'cargo', 'mapMode'] };
    expect(decodeServerMessage(encodeServerMessage(h))).toEqual({ ok: true, value: h });
  });

  it.each(EFB_MAP_MODES)('round-trips the %s message without warnings', (mapMode) => {
    const m: EfbMapModeMessage = { type: 'mapMode', protocol: 3, mapMode };
    expect(decodeServerMessage(encodeServerMessage(m))).toEqual({ ok: true, value: m });
  });

  it('decodes an unknown mode (a newer desktop) as absent with a warning, not a failure', () => {
    const r = decodeServerMessage(JSON.stringify({ type: 'mapMode', protocol: 3, mapMode: 'satellite' }));
    expect(r).toEqual({ ok: true, value: { type: 'mapMode', protocol: 3 }, warnings: ['mapMode: dropped (unknown map mode "satellite")'] });
  });

  it.each([
    ['missing', undefined],
    ['a number', 3],
    ['null', null],
    ['an object', { mode: 'plain' }],
  ])('rejects a message whose mode is %s (malformed)', (_name, bad) => {
    const raw = bad === undefined ? { type: 'mapMode', protocol: 3 } : { type: 'mapMode', protocol: 3, mapMode: bad };
    expect(decodeServerMessage(JSON.stringify(raw)).ok).toBe(false);
  });

  it('rejects a map mode message of another protocol version', () => {
    expect(decodeServerMessage(JSON.stringify({ type: 'mapMode', protocol: 2, mapMode: 'plain' })).ok).toBe(false);
  });

  it('the snapshot: absent stays absent (an older desktop; the tablet applies the default); present round-trips', () => {
    expect(decodeSnapshot(encodeSnapshot(snapshot))).toEqual({ ok: true, value: snapshot });
    for (const mapMode of EFB_MAP_MODES) {
      const s: EfbSnapshot = { ...snapshot, mapMode };
      expect(decodeSnapshot(encodeSnapshot(s))).toEqual({ ok: true, value: s });
    }
  });

  it('the snapshot: an unknown mode is dropped with a warning; a malformed one fails', () => {
    const r = decodeSnapshot(JSON.stringify({ ...snapshot, mapMode: 'satellite' }));
    expect(r).toEqual({ ok: true, value: snapshot, warnings: ['mapMode: dropped (unknown map mode "satellite")'] });
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, mapMode: 3 })).ok).toBe(false);
    expect(decodeSnapshot(JSON.stringify({ ...snapshot, mapMode: null })).ok).toBe(false);
  });
});
