import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT_CATALOGUE,
  balance,
  EXAMPLE_MISSION_TEMPLATES,
  FACTIONS,
  MISSION_TEMPLATES,
  missionTemplateById,
  patronOpsOf,
  regionLadderOf,
  SPECIAL_OP_UNLOCK_IDS,
  SPECIAL_OPS_TEXT,
  TEMPLATE_CALL_LINES,
  TEMPLATE_STEP_KINDS,
  TEMPLATE_TEXT,
  templateProblems,
  tierUnlockId,
  unlockById,
  type MissionTemplate,
  type TemplatePlace,
} from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// The mission template DSL (M3 task 2b) and the patron special operations written with it (task 2c):
// templates are data, well formed, resolvable, original, and never mix up the examples with the real ops.
const ALL: readonly MissionTemplate[] = [...MISSION_TEMPLATES, ...EXAMPLE_MISSION_TEMPLATES];

/**
 * Every airport the patron ops name, as airports.db (OurAirports, generated 2026) has it: ISO region, longest
 * runway and its surface, position. Pinned here so the content test runs without airports.db; the desktop test
 * (apps/desktop/test/main/special-ops-airports.test.ts) checks the same codes against the generated airports.db.
 */
interface PinnedAirport {
  isoRegion: string;
  runwayFt: number;
  surface: 'paved' | 'unpaved';
  latDeg: number;
  lonDeg: number;
}
const OP_AIRPORTS: Record<string, PinnedAirport> = {
  // Saltwater (Florida)
  KTMB: { isoRegion: 'US-FL', runwayFt: 6000, surface: 'paved', latDeg: 25.6479, lonDeg: -80.4328 },
  KTNT: { isoRegion: 'US-FL', runwayFt: 10499, surface: 'paved', latDeg: 25.861788, lonDeg: -80.89701 },
  KIMM: { isoRegion: 'US-FL', runwayFt: 5000, surface: 'paved', latDeg: 26.427933, lonDeg: -81.403531 },
  KPHK: { isoRegion: 'US-FL', runwayFt: 4116, surface: 'paved', latDeg: 26.785, lonDeg: -80.6934 },
  KOBE: { isoRegion: 'US-FL', runwayFt: 5000, surface: 'paved', latDeg: 27.2628, lonDeg: -80.8498 },
  KSEF: { isoRegion: 'US-FL', runwayFt: 5190, surface: 'paved', latDeg: 27.4564, lonDeg: -81.3424 },
  KMTH: { isoRegion: 'US-FL', runwayFt: 5008, surface: 'paved', latDeg: 24.726006, lonDeg: -81.05138 },
  KEYW: { isoRegion: 'US-FL', runwayFt: 5076, surface: 'paved', latDeg: 24.556119, lonDeg: -81.759579 },
  KAPF: { isoRegion: 'US-FL', runwayFt: 6600, surface: 'paved', latDeg: 26.1526, lonDeg: -81.7753 },
  // Hartwald (Hesse and around)
  EDFE: { isoRegion: 'DE-HE', runwayFt: 4593, surface: 'paved', latDeg: 49.96, lonDeg: 8.643043 },
  EDFZ: { isoRegion: 'DE-RP', runwayFt: 3281, surface: 'paved', latDeg: 49.967499, lonDeg: 8.147222 },
  EDRY: { isoRegion: 'DE-RP', runwayFt: 5501, surface: 'paved', latDeg: 49.304722, lonDeg: 8.451389 },
  EDGS: { isoRegion: 'DE-NW', runwayFt: 5315, surface: 'paved', latDeg: 50.707699, lonDeg: 8.08297 },
  EDKZ: { isoRegion: 'DE-NW', runwayFt: 3839, surface: 'paved', latDeg: 51.099399, lonDeg: 7.596896 },
  EDKB: { isoRegion: 'DE-NW', runwayFt: 2625, surface: 'paved', latDeg: 50.76889, lonDeg: 7.163333 },
  EDQG: { isoRegion: 'DE-BY', runwayFt: 6502, surface: 'paved', latDeg: 49.648056, lonDeg: 9.966389 },
  EDFR: { isoRegion: 'DE-BY', runwayFt: 3117, surface: 'paved', latDeg: 49.388941, lonDeg: 10.218564 },
  EDQT: { isoRegion: 'DE-BY', runwayFt: 3609, surface: 'paved', latDeg: 50.0182, lonDeg: 10.529165 },
  EDTY: { isoRegion: 'DE-BW', runwayFt: 5053, surface: 'paved', latDeg: 49.118332, lonDeg: 9.783889 },
  // Corbeau (Paris basin)
  LFPN: { isoRegion: 'FR-IDF', runwayFt: 3609, surface: 'paved', latDeg: 48.7519, lonDeg: 2.10619 },
  LFOX: { isoRegion: 'FR-IDF', runwayFt: 4035, surface: 'paved', latDeg: 48.381901, lonDeg: 2.07528 },
  LFOZ: { isoRegion: 'FR-CVL', runwayFt: 5250, surface: 'paved', latDeg: 47.897758, lonDeg: 2.164478 },
  LFOR: { isoRegion: 'FR-CVL', runwayFt: 2953, surface: 'paved', latDeg: 48.457502, lonDeg: 1.519843 },
  LFFD: { isoRegion: 'FR-NOR', runwayFt: 3609, surface: 'unpaved', latDeg: 48.897669, lonDeg: 1.250839 },
  LFOP: { isoRegion: 'FR-NOR', runwayFt: 5577, surface: 'paved', latDeg: 49.384887, lonDeg: 1.179142 },
  LFPM: { isoRegion: 'FR-IDF', runwayFt: 6480, surface: 'paved', latDeg: 48.604698, lonDeg: 2.67112 },
  LFGK: { isoRegion: 'FR-BFC', runwayFt: 3458, surface: 'paved', latDeg: 47.994462, lonDeg: 3.392715 },
  LFEM: { isoRegion: 'FR-CVL', runwayFt: 3937, surface: 'unpaved', latDeg: 47.960602, lonDeg: 2.68583 },
  LFLA: { isoRegion: 'FR-BFC', runwayFt: 5413, surface: 'paved', latDeg: 47.850201, lonDeg: 3.49711 },
  // Red Gum (New South Wales and the ACT)
  YSBK: { isoRegion: 'AU-NSW', runwayFt: 4644, surface: 'paved', latDeg: -33.923618, lonDeg: 150.990792 },
  YKAT: { isoRegion: 'AU-NSW', runwayFt: 2952, surface: 'unpaved', latDeg: -33.667818, lonDeg: 150.322741 },
  YBTH: { isoRegion: 'AU-NSW', runwayFt: 5594, surface: 'paved', latDeg: -33.406817, lonDeg: 149.651161 },
  YMVM: { isoRegion: 'AU-NSW', runwayFt: 5249, surface: 'unpaved', latDeg: -33.285122, lonDeg: 151.212738 },
  YWVA: { isoRegion: 'AU-NSW', runwayFt: 3280, surface: 'paved', latDeg: -33.240278, lonDeg: 151.429722 },
  YMND: { isoRegion: 'AU-NSW', runwayFt: 4022, surface: 'paved', latDeg: -32.701265, lonDeg: 151.492912 },
  YSHL: { isoRegion: 'AU-NSW', runwayFt: 5967, surface: 'paved', latDeg: -34.5611, lonDeg: 150.789001 },
  YJBY: { isoRegion: 'AU-ACT', runwayFt: 5000, surface: 'paved', latDeg: -35.145811, lonDeg: 150.696285 },
  YGLB: { isoRegion: 'AU-NSW', runwayFt: 4209, surface: 'paved', latDeg: -34.810299, lonDeg: 149.725998 },
  YMRY: { isoRegion: 'AU-NSW', runwayFt: 4997, surface: 'paved', latDeg: -35.8978, lonDeg: 150.143997 },
};

/** Great circle, nm (mean Earth radius; close enough for range checks). */
function nm(a: { latDeg: number; lonDeg: number }, b: { latDeg: number; lonDeg: number }): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.latDeg - a.latDeg) * r) / 2) ** 2 + Math.cos(a.latDeg * r) * Math.cos(b.latDeg * r) * Math.sin(((b.lonDeg - a.lonDeg) * r) / 2) ** 2;
  return (2 * 6371008.8 * Math.asin(Math.sqrt(h))) / 1852;
}

function homeOf(t: MissionTemplate): string {
  if (t.origin.kind === 'fixed') return t.origin.airport;
  return FACTIONS.find((f) => f.id === t.patron?.factionId)!.homeCode;
}

function placeOf(at: TemplatePlace): { latDeg: number; lonDeg: number } {
  return 'airport' in at ? OP_AIRPORTS[at.airport]! : at;
}

/** Every airport code a template names (origin, destination, step points, reveal). */
function codesOf(t: MissionTemplate): string[] {
  const codes = [homeOf(t), t.destination];
  for (const s of t.steps) {
    if ((s.kind === 'overfly' || s.kind === 'hold') && 'airport' in s.at) codes.push(s.at.airport);
    if (s.kind === 'reveal') codes.push(s.destination);
  }
  return codes;
}

/** The longest route the op can be flown on: home → every step point → the farther of the paperwork and the revealed destination. */
function routeNm(t: MissionTemplate): number {
  let total = 0;
  let pivot: { latDeg: number; lonDeg: number } = OP_AIRPORTS[homeOf(t)]!;
  for (const s of t.steps) {
    if (s.kind === 'overfly' || s.kind === 'hold') {
      const p = placeOf(s.at);
      total += nm(pivot, p);
      pivot = p;
    }
  }
  const ends = [t.destination, ...t.steps.flatMap((s) => (s.kind === 'reveal' ? [s.destination] : []))];
  return total + Math.max(...ends.map((c) => nm(pivot, OP_AIRPORTS[c]!)));
}

const levelOf = (t: MissionTemplate): number => unlockById(t.patron!.unlockId)!.level;
const xpToNext = (L: number): number => {
  const { a, b, c } = balance.levels.xpCurve;
  return Math.round(a * L * L + b * L + c);
};

describe('mission templates are well formed data', () => {
  it('the examples cover every step kind', () => {
    const kinds = new Set(EXAMPLE_MISSION_TEMPLATES.flatMap((t) => t.steps.map((s) => s.kind)));
    expect([...kinds].sort()).toEqual([...TEMPLATE_STEP_KINDS].sort());
  });

  it.each(ALL.map((t) => [t.id, t] as const))('%s: no problems, specialOp', (_id, t) => {
    expect(templateProblems(t, balance.missionTemplates.rewards)).toEqual([]);
    expect(t.kind).toBe('specialOp');
  });

  it('missionTemplateById finds every real template and never an example (nit 1: examples are never offered or resolved)', () => {
    for (const t of MISSION_TEMPLATES) expect(missionTemplateById(t.id)).toBe(t);
    for (const t of EXAMPLE_MISSION_TEMPLATES) {
      expect(missionTemplateById(t.id)).toBeUndefined();
      expect(t.patron).toBeUndefined();
      expect(MISSION_TEMPLATES).not.toContain(t);
    }
  });

  it('ids are unique', () => {
    expect(new Set(ALL.map((t) => t.id)).size).toBe(ALL.length);
  });

  it('templateProblems catches the structural mistakes', () => {
    const base = EXAMPLE_MISSION_TEMPLATES[0]!;
    const problems = templateProblems(
      { ...base, reward: 'nope', steps: [{ kind: 'overfly', at: { airport: 'ZZWP' }, radiusNm: 0 }, { kind: 'depart' }, { kind: 'call', lineKey: 'missing' as 'exampleCheckIn', mode: 'info' }] },
      balance.missionTemplates.rewards,
    );
    expect(problems).toEqual([
      'the last step must be land',
      'exactly one land step',
      'depart must come first',
      'unknown reward nope',
      'overfly: radius must be > 0',
      'call: unknown line missing',
    ]);
  });

  it('the [D] defaults are positive and tagged in balance.ts', () => {
    const m = balance.missionTemplates;
    expect(m.overflyRadiusNm).toBeGreaterThan(0);
    expect(m.holdRadiusNm).toBeGreaterThan(0);
    expect(m.holdMinutes).toBeGreaterThan(0);
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    for (const key of ['overflyRadiusNm', 'holdRadiusNm', 'holdMinutes']) expect(src).toMatch(new RegExp(`${key}: [0-9.]+, // \\[D\\]`));
  });

  it('call lines use only the {dest} and {handler} placeholders; pitches only {callsign} and {pilot}', () => {
    for (const line of Object.values(TEMPLATE_CALL_LINES)) {
      for (const m of line.matchAll(/\{([A-Za-z0-9]+)\}/g)) expect(['dest', 'handler']).toContain(m[1]);
    }
    for (const t of MISSION_TEMPLATES) {
      for (const m of t.patron!.pitch.matchAll(/\{([A-Za-z0-9]+)\}/g)) expect(['callsign', 'pilot'], t.id).toContain(m[1]);
    }
  });
});

describe('the patron special operations (M3 task 2c; deep dive §3 "Special missions", §1 L3/L6/L11)', () => {
  it('12 operations: #1, #2 and #3 for each of the four factions, at L3, L6 and L11', () => {
    expect(MISSION_TEMPLATES).toHaveLength(12);
    expect(SPECIAL_OP_UNLOCK_IDS.map((id) => unlockById(id)?.level)).toEqual([3, 6, 11]);
    for (const f of FACTIONS) {
      const ops = patronOpsOf(f.id);
      expect(ops.map((t) => t.patron!.unlockId), f.id).toEqual([...SPECIAL_OP_UNLOCK_IDS]);
      expect(ops.map(levelOf)).toEqual([3, 6, 11]);
      for (const t of ops) expect(t.origin, t.id).toEqual({ kind: 'home' });
    }
    expect(patronOpsOf('faction.unknown')).toEqual([]);
  });

  it('they escalate: #1 depart → overfly → land; #2 adds an info call and a hold; #3 adds an accept/decline call and a reveal', () => {
    for (const f of FACTIONS) {
      const [op1, op2, op3] = patronOpsOf(f.id) as [MissionTemplate, MissionTemplate, MissionTemplate];
      expect(op1.steps.map((s) => s.kind), op1.id).toEqual(['depart', 'overfly', 'land']);
      expect(op2.steps.map((s) => (s.kind === 'call' ? `call:${s.mode}` : s.kind)), op2.id).toEqual(['depart', 'overfly', 'call:info', 'hold', 'land']);
      expect(op3.steps.map((s) => (s.kind === 'call' ? `call:${s.mode}` : s.kind)), op3.id).toEqual([
        'depart',
        'overfly',
        'call:info',
        'hold',
        'call:acceptDecline',
        'reveal',
        'land',
      ]);
    }
  });

  it.each(MISSION_TEMPLATES.map((t) => [t.id, t] as const))('%s: every code is pinned, in an open region, and suits the class; the route fits the class', (_id, t) => {
    const level = levelOf(t);
    const ladder = regionLadderOf(t.patron!.factionId)!;
    const open = ladder.rungs.filter((r) => unlockById(r.unlockId)!.level <= level);
    const inOpenRegion = (a: PinnedAirport): boolean =>
      open.some((r) => (r.area.isoRegions ?? []).includes(a.isoRegion) || (r.area.countries ?? []).includes(a.isoRegion.slice(0, 2)));
    const rule = balance.classes[t.requiredClass as 1 | 2];
    for (const code of codesOf(t)) {
      const a = OP_AIRPORTS[code];
      expect(a, `${t.id}: ${code} is not pinned`).toBeDefined();
      expect(inOpenRegion(a!), `${t.id}: ${code} (${a!.isoRegion}) is outside the regions open at L${level}`).toBe(true);
    }
    // Where it lands (paperwork and revealed) suits the class's runway rule.
    for (const code of [t.destination, ...t.steps.flatMap((s) => (s.kind === 'reveal' ? [s.destination] : []))]) {
      const a = OP_AIRPORTS[code]!;
      expect(a.runwayFt, `${t.id}: ${code}`).toBeGreaterThanOrEqual(rule.minRunwayFt);
      expect(rule.surfaces as readonly string[], `${t.id}: ${code}`).toContain(a.surface);
    }
    // Class 1 ops fit the starter Cessna 152 (100 kg, 400 nm); class 2 ops the smallest Light Twin, without a fuel stop.
    const fleet = AIRCRAFT_CATALOGUE.filter((c) => c.class === t.requiredClass);
    const minRange = Math.min(...fleet.map((c) => c.rangeNm));
    const minCargo = t.requiredClass === 1 ? AIRCRAFT_CATALOGUE.find((c) => c.id === 'cessna-152')!.cargoKg : Math.min(...fleet.map((c) => c.cargoKg));
    expect(routeNm(t), t.id).toBeLessThanOrEqual(0.6 * minRange);
    expect(routeNm(t), t.id).toBeGreaterThan(30);
    expect(t.cargoKg, t.id).toBeLessThanOrEqual(minCargo);
  });

  it.each(MISSION_TEMPLATES.map((t) => [t.id, t] as const))('%s: the class and the tier are unlocked at the op level; the commodity is of that tier', (_id, t) => {
    const level = levelOf(t);
    expect(unlockById(`class.${t.requiredClass}`)?.level ?? 1, t.id).toBeLessThanOrEqual(level);
    expect(unlockById(tierUnlockId(t.tier))?.level ?? 1, t.id).toBeLessThanOrEqual(level);
    expect(t.commodityId.startsWith(`t${t.tier}-`), t.id).toBe(true);
  });

  it('op #1 pays the [C] $4,800 + 200 XP; every op XP lump bumps a level when taken at its rung (xpToNext ≈ 12L² − 2.4L + 50)', () => {
    const r: Readonly<Record<string, { cashUsd: number; xp: number }>> = balance.missionTemplates.rewards;
    expect(r['specialOp1']).toEqual({ cashUsd: 4800, xp: 200 });
    expect([3, 6, 11].map(xpToNext)).toEqual([151, 468, 1476]);
    for (const t of MISSION_TEMPLATES) {
      const reward = r[t.reward]!;
      expect(reward.xp, t.id).toBeGreaterThanOrEqual(xpToNext(levelOf(t)));
    }
    // Escalating pay.
    expect(r['specialOp1']!.cashUsd).toBeLessThan(r['specialOp2']!.cashUsd);
    expect(r['specialOp2']!.cashUsd).toBeLessThan(r['specialOp3']!.cashUsd);
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    expect(src).toMatch(/specialOp1: \{ cashUsd: 4800, xp: 200 \}, \/\/ \[C\]/);
    expect(src).toMatch(/specialOp2: \{[^}]*\}, \/\/ \[D\]/);
    expect(src).toMatch(/specialOp3: \{[^}]*\}, \/\/ \[D\]/);
  });

  it('every call line a real op uses is in its faction handler voice (names its handler) and every real line is used', () => {
    const used = new Set(MISSION_TEMPLATES.flatMap((t) => t.steps.flatMap((s) => (s.kind === 'call' ? [s.lineKey] : []))));
    const real = Object.keys(TEMPLATE_CALL_LINES).filter((k) => !k.startsWith('example'));
    expect([...used].sort()).toEqual(real.sort());
    expect(new Set(MISSION_TEMPLATES.map((t) => t.name)).size).toBe(12);
    for (const t of MISSION_TEMPLATES) expect(t.name.startsWith('Operation '), t.id).toBe(true);
  });
});

describe('rule zero: template names, pitches, call lines and the operation UI text', () => {
  const values = JSON.stringify([
    ALL.map((t) => [t.name, t.id, JSON.stringify(t.steps), t.patron?.pitch ?? '']),
    TEMPLATE_CALL_LINES,
    TEMPLATE_TEXT,
    TEMPLATE_TEXT.steps.depart('X'),
    TEMPLATE_TEXT.debriefFailed('X'),
    SPECIAL_OPS_TEXT,
    SPECIAL_OPS_TEXT.facts(1, 1, 'X', 'Y'),
    SPECIAL_OPS_TEXT.wrongLocation('X', '1 nm'),
  ]).toLowerCase();
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'missionTemplates.ts'), 'utf8').toLowerCase();

  it.each(BANNED_NAMES)('"%s" appears in no template, pitch, call line or operation text', (name) => {
    expect(values).not.toContain(name);
    expect(source).not.toContain(name);
  });

  it.each(REFERENCE_PREMISE_WORDS)('the reference premise word "%s" is in no template text', (word) => {
    expect(values).not.toContain(word);
  });

  it("the reference product's example operations, places and lines are not used", () => {
    // Its spec-op places (SKBO / SKGT, Bogotá / Girardot), its op #1 patron line ("I need a favour, mule") and its cargo.
    for (const word of ['skbo', 'skgt', 'girardot', 'bogot', 'mule', 'i need a', 'prescription']) {
      expect(values, word).not.toContain(word);
      expect(source, word).not.toContain(word);
    }
  });
});
