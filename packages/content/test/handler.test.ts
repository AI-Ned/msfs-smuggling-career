import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAREER_ARCS,
  FACTIONS,
  GENERIC_HANDLER_SCRIPT,
  HANDLER_COMMON_VARS,
  HANDLER_EVENT_VARS,
  HANDLER_EVENTS,
  HANDLER_SCRIPTS,
  handlerScriptOf,
  PAGER_TEXT,
  type HandlerEvent,
  type HandlerLines,
} from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// The handler pager's templates (M2): shape, placeholders and rule zero.

/** Events whose lines are reused from factions.ts (one line, any arc). */
const REUSED: readonly HandlerEvent[] = ['welcome', 'loanTaken', 'loanRepaid'];
/** Events written for the pager with one set of lines for any arc (≥ 2 lines). */
const ANY_ARC: readonly HandlerEvent[] = ['crashJobOn', 'turfWarStarted', 'turfWarWon', 'turfWarLost'];
/** Events written for the pager: per arc, at least 2 lines each. */
const WRITTEN = HANDLER_EVENTS.filter((e) => !REUSED.includes(e) && !ANY_ARC.includes(e));
const ARC_IDS = CAREER_ARCS.map((a) => a.id);

function allLines(lines: HandlerLines | undefined): string[] {
  return Object.values(lines ?? {}).flatMap((l) => [...(l ?? [])]);
}

/** Every template string: each faction's and the generic script's. */
const TEMPLATES: { where: string; event: HandlerEvent; line: string }[] = [
  ...FACTIONS.flatMap((f) => HANDLER_EVENTS.flatMap((event) => allLines(HANDLER_SCRIPTS[f.id][event]).map((line) => ({ where: f.id, event, line })))),
  ...HANDLER_EVENTS.flatMap((event) => allLines(GENERIC_HANDLER_SCRIPT[event]).map((line) => ({ where: 'generic', event, line }))),
];

describe('handler scripts: every faction covers every event, with the tone split by arc', () => {
  it.each(FACTIONS.map((f) => f.id))('%s: ≥ 2 lines per written event per arc, all distinct', (id) => {
    const script = HANDLER_SCRIPTS[id];
    for (const event of WRITTEN) {
      for (const arc of ARC_IDS) {
        const lines = script[event]?.[arc] ?? [];
        expect(lines.length, `${event} ${arc}`).toBeGreaterThanOrEqual(2);
        expect(new Set(lines).size, `${event} ${arc}`).toBe(lines.length);
      }
    }
    for (const event of ANY_ARC) {
      const lines = script[event]?.any ?? [];
      expect(lines.length, event).toBeGreaterThanOrEqual(2);
      expect(new Set(lines).size, event).toBe(lines.length);
    }
    const written = [...WRITTEN, ...ANY_ARC].flatMap((e) => allLines(script[e]));
    expect(new Set(written).size).toBe(written.length);
  });

  it('the welcome and the loan lines are the factions.ts strings themselves (reused, not copied)', () => {
    for (const f of FACTIONS) {
      const s = HANDLER_SCRIPTS[f.id];
      expect(s.welcome?.any).toEqual([f.story.welcome]);
      expect(s.loanTaken?.any).toEqual([f.loanText.taken]);
      expect(s.loanRepaid?.any).toEqual([f.loanText.repaid]);
    }
  });

  it('no written line repeats a factions.ts story or loan line', () => {
    const existing = new Set<string>(FACTIONS.flatMap((f): string[] => [f.story.welcome, f.story.flavour, ...Object.values(f.loanText)]));
    for (const f of FACTIONS) for (const e of WRITTEN) for (const line of allLines(HANDLER_SCRIPTS[f.id][e])) expect(existing.has(line), line).toBe(false);
  });

  it('crashJobOn (the job is still on, nothing charged) never talks of lost cargo, debt or a failed job', () => {
    const lines = [...FACTIONS.map((f) => HANDLER_SCRIPTS[f.id]), GENERIC_HANDLER_SCRIPT].flatMap((sc) => allLines(sc.crashJobOn));
    expect(lines.length).toBeGreaterThanOrEqual(10);
    for (const line of lines) expect(line.toLowerCase(), line).not.toMatch(/cargo|debt|owe|owing|lost|gone|penalty|failed|invoice|account|pay/);
  });

  it('divertCall (M3): every voice names both airports and the bonus, and never uses the spec example wording', () => {
    const lines = [...FACTIONS.map((f) => HANDLER_SCRIPTS[f.id]), GENERIC_HANDLER_SCRIPT].flatMap((sc) => allLines(sc.divertCall));
    // 4 factions × 3 arcs × 2 lines + the generic 2.
    expect(lines.length).toBe(26);
    for (const line of lines) {
      expect(line, line).toContain('{dest}');
      expect(line, line).toContain('{from}');
      expect(line, line).toContain('{bonus}');
      // Deep dive §18.6's example call ("your airport is hot, swing to …, same cargo, bonus on top") is not paraphrased.
      expect(line.toLowerCase(), line).not.toMatch(/\bhot\b|swing|same cargo|bonus on top/);
    }
  });

  it('heatCall (M3 task 4d): every voice names the alternate, the original and the radar site, promises no bonus, and avoids the spec example', () => {
    const lines = [...FACTIONS.map((f) => HANDLER_SCRIPTS[f.id]), GENERIC_HANDLER_SCRIPT].flatMap((sc) => allLines(sc.heatCall));
    // 4 factions × 3 arcs × 2 lines + the generic 2.
    expect(lines.length).toBe(26);
    for (const line of lines) {
      expect(line, line).toContain('{dest}');
      expect(line, line).toContain('{from}');
      expect(line, line).toContain('{site}');
      // Same pay [C]: no bonus talk, and no placeholder that could carry one.
      expect(line, line).not.toContain('{bonus}');
      expect(line.toLowerCase(), line).not.toMatch(/bonus|extra|\+|more money/);
      expect(line.toLowerCase(), line).not.toMatch(/hot|swing|same cargo|bonus on top/);
    }
  });

  it('lines name the handler through {handler}, never by a hard-coded name', () => {
    for (const f of FACTIONS) {
      const names = f.handlerName.split(' ');
      for (const e of [...WRITTEN, ...ANY_ARC]) for (const line of allLines(HANDLER_SCRIPTS[f.id][e])) for (const n of names) expect(line, line).not.toContain(n);
    }
  });

  it('the generic voice covers every event with ≥ 2 lines (the fallback never runs dry)', () => {
    for (const event of HANDLER_EVENTS) expect(GENERIC_HANDLER_SCRIPT[event]?.any?.length ?? 0, event).toBeGreaterThanOrEqual(2);
  });

  it('handlerScriptOf finds each faction and nothing else', () => {
    for (const f of FACTIONS) expect(handlerScriptOf(f.id)).toBe(HANDLER_SCRIPTS[f.id]);
    expect(handlerScriptOf('faction.nope')).toBeUndefined();
    expect(handlerScriptOf(null)).toBeUndefined();
  });

  it('every line is one non-empty line and uses only its event\'s placeholders', () => {
    for (const { where, event, line } of TEMPLATES) {
      expect(line.trim().length, `${where} ${event}`).toBeGreaterThan(5);
      expect(line).not.toMatch(/\n/);
      const allowed = new Set<string>([...HANDLER_COMMON_VARS, ...HANDLER_EVENT_VARS[event]]);
      for (const m of line.matchAll(/\{([^}]*)\}/g)) expect(allowed.has(m[1] ?? ''), `${where} ${event}: {${m[1]}} in "${line}"`).toBe(true);
    }
  });
});

/** Words of the spec's example handler line (deep dive §1), which we must not paraphrase. */
const SPEC_EXAMPLE_WORDS = ['boss noticed', 'useless', 'not as useless'] as const;

describe('rule zero: handler.ts and the pager labels', () => {
  const values = JSON.stringify([TEMPLATES.map((t) => t.line), PAGER_TEXT, PAGER_TEXT.unread(2), PAGER_TEXT.unlocks('x')]).toLowerCase();
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'handler.ts'), 'utf8').toLowerCase();

  it.each(BANNED_NAMES)('"%s" appears in no handler line, pager label or handler.ts', (name) => {
    expect(values).not.toContain(name);
    expect(source).not.toContain(name);
  });

  it.each(REFERENCE_PREMISE_WORDS)('the reference premise word "%s" is in no handler line', (word) => {
    expect(values).not.toContain(word);
  });

  it.each(SPEC_EXAMPLE_WORDS)('the spec example "%s" is not paraphrased', (word) => {
    expect(values).not.toContain(word);
  });
});
