import { FACTIONS, GENERIC_HANDLER_SCRIPT, HANDLER_EVENTS, HANDLER_SCRIPTS, type HandlerEvent } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import { handlerVarNames, renderHandlerMessage, renderTemplate, TemplateError, templatePlaceholders } from '../src/index.js';

// The handler pager's renderer (M2): arcs, seeded variants, fallbacks and the
// template renderer the Journey (task 7) reuses.

/** A value for every placeholder an event may use (marked so leftovers are easy to spot). */
function varsFor(event: HandlerEvent): Record<string, string> {
  return Object.fromEntries(handlerVarNames(event).map((n) => [n, `<${n}>`]));
}

/** Representative levels of each arc, including both sides of each boundary. */
const LEVELS = [1, 5, 6, 15, 16, 50];

describe('renderTemplate', () => {
  it('fills every placeholder; extra vars are ignored; a value may contain braces', () => {
    expect(renderTemplate('{a} to {b}, {a}!', { a: 'X', b: 'Y', c: 'unused' })).toBe('X to Y, X!');
    expect(renderTemplate('Hi {pilot}', { pilot: '{weird}' })).toBe('Hi {weird}');
    expect(renderTemplate('no placeholders', {})).toBe('no placeholders');
  });

  it('throws TemplateError naming each placeholder without a value', () => {
    try {
      renderTemplate('{dest} for {amount} by {dest}', { dest: 'X' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TemplateError);
      expect((err as TemplateError).missing).toEqual(['amount']);
      expect((err as Error).message).toContain('{amount}');
    }
  });

  it('throws on a malformed placeholder (a stray brace)', () => {
    expect(() => renderTemplate('to { dest}', { dest: 'X' })).toThrow(TemplateError);
    expect(() => renderTemplate('to {dest', { dest: 'X' })).toThrow(TemplateError);
    expect(() => renderTemplate('to dest}', {})).toThrow(TemplateError);
  });

  it('templatePlaceholders lists names in first-use order without duplicates', () => {
    expect(templatePlaceholders('{b} {a} {b}')).toEqual(['b', 'a']);
  });
});

describe('renderHandlerMessage: every faction × event × arc resolves', () => {
  it.each(FACTIONS.map((f) => f.id))('%s: every event at every arc renders with no leftover placeholder', (factionId) => {
    for (const event of HANDLER_EVENTS) {
      for (const level of LEVELS) {
        // Several seeds, so more than one variant is exercised.
        for (let n = 0; n < 6; n++) {
          const m = renderHandlerMessage(event, { factionId, level, vars: varsFor(event) }, ['career-x', 'pager', event, n]);
          expect(m.text, `${event} L${level}`).not.toMatch(/[{}]/);
          expect(m.voice).toBe('faction');
        }
      }
    }
  });

  it('every line of every script renders with its event\'s vars (all variants, not just the seeded ones)', () => {
    const scripts = [...FACTIONS.map((f) => HANDLER_SCRIPTS[f.id]), GENERIC_HANDLER_SCRIPT];
    for (const script of scripts) {
      for (const event of HANDLER_EVENTS) {
        for (const lines of Object.values(script[event] ?? {})) {
          for (const line of lines ?? []) expect(renderTemplate(line, varsFor(event))).not.toMatch(/[{}]/);
        }
      }
    }
  });

  it('a missing var is an error, not a "{dest}" in the text', () => {
    const vars = varsFor('runAccepted');
    delete vars['dest'];
    expect(() => renderHandlerMessage('runAccepted', { factionId: FACTIONS[0].id, level: 1, vars }, ['c', 'pager', 'runAccepted', 1])).toThrow(TemplateError);
  });
});

describe('renderHandlerMessage: arcs, seeds and fallbacks', () => {
  const f = FACTIONS[0];
  const ctx = (level: number) => ({ factionId: f.id, level, vars: varsFor('jobCompleted') });

  it('arc boundaries: L5 hook / L6 rise, L15 rise / L16 empire (and L1, L50)', () => {
    const arc = (level: number) => renderHandlerMessage('jobCompleted', ctx(level), ['c', 1]).arcId;
    expect(arc(1)).toBe('arc.hook');
    expect(arc(5)).toBe('arc.hook');
    expect(arc(6)).toBe('arc.rise');
    expect(arc(15)).toBe('arc.rise');
    expect(arc(16)).toBe('arc.empire');
    expect(arc(50)).toBe('arc.empire');
  });

  it('the text comes from the arc\'s own lines', () => {
    const lines = (arc: 'arc.hook' | 'arc.rise' | 'arc.empire') => HANDLER_SCRIPTS[f.id].jobCompleted?.[arc]?.map((l) => renderTemplate(l, varsFor('jobCompleted')));
    expect(lines('arc.hook')).toContain(renderHandlerMessage('jobCompleted', ctx(5), ['c', 2]).text);
    expect(lines('arc.rise')).toContain(renderHandlerMessage('jobCompleted', ctx(6), ['c', 2]).text);
    expect(lines('arc.empire')).toContain(renderHandlerMessage('jobCompleted', ctx(16), ['c', 2]).text);
  });

  it('same seed → same variant; the seed parts choose among the variants', () => {
    const seed = ['career-1', 'pager', 'jobCompleted', 7];
    const a = renderHandlerMessage('jobCompleted', ctx(3), seed);
    const b = renderHandlerMessage('jobCompleted', ctx(3), [...seed]);
    expect(b).toEqual(a);
    const variants = new Set(Array.from({ length: 40 }, (_, n) => renderHandlerMessage('jobCompleted', ctx(3), ['career-1', 'pager', 'jobCompleted', n]).variant));
    expect(variants).toEqual(new Set([0, 1]));
  });

  it('an unknown faction (or none) falls back to the generic voice', () => {
    for (const factionId of ['faction.nope', null]) {
      const m = renderHandlerMessage('crash', { factionId, level: 9, vars: varsFor('crash') }, ['c', 'pager', 'crash', 1]);
      expect(m.voice).toBe('generic');
      expect(GENERIC_HANDLER_SCRIPT.crash?.any?.map((l) => renderTemplate(l, varsFor('crash')))).toContain(m.text);
    }
  });

  it('the welcome is the faction\'s post-tutorial line at any arc', () => {
    for (const level of LEVELS) expect(renderHandlerMessage('welcome', { factionId: f.id, level, vars: varsFor('welcome') }, ['c', level]).text).toBe(f.story.welcome);
  });
});
