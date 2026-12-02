import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Parallel tracks append style blocks at the end of styles.css, and git merges
// have dropped a block's shared closing brace three times (2026-12-02). The
// renderer build then fails with "Unclosed block", but the unit tests passed.
// This guard catches it in `pnpm test`: braces must balance and never go
// negative once comments and string literals are removed.
const CSS_PATH = join(__dirname, '../../src/renderer/src/styles.css');

function stripCommentsAndStrings(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

describe('styles.css', () => {
  it('has balanced braces (no block left open by a merge)', () => {
    const lines = stripCommentsAndStrings(readFileSync(CSS_PATH, 'utf8')).split('\n');
    let depth = 0;
    let firstNegative: number | null = null;
    // Top-level rules sit at depth 0 and @media/@keyframes bodies at depth 1, so a
    // plain selector rule opening at depth 1 means the previous block never closed.
    let openedInsideRule: number | null = null;
    let atRuleDepth = 0;
    lines.forEach((line, i) => {
      for (const ch of line) {
        if (ch === '{') {
          const isAtRule = /^\s*@/.test(line);
          if (depth > atRuleDepth && !isAtRule && openedInsideRule === null && atRuleDepth === 0) {
            openedInsideRule = i + 1;
          }
          if (isAtRule && depth === 0) atRuleDepth = 1;
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) atRuleDepth = 0;
          if (depth < 0 && firstNegative === null) firstNegative = i + 1;
        }
      }
    });
    expect(firstNegative, 'a closing brace with no block open').toBeNull();
    expect(openedInsideRule, 'a rule opened inside another rule (missing "}" above this line)').toBeNull();
    expect(depth, 'unclosed blocks at the end of the file').toBe(0);
  });

  // Onboarding Mode step (live QA 2026-12-02): the cards had no rules, so "Normal" ran into its description.
  it('lays the onboarding mode cards out as cards: stacked lines, a visible selected state and keyboard focus', () => {
    const css = readFileSync(CSS_PATH, 'utf8');
    /** The declarations of the rule whose selector is exactly `selector`. */
    const rule = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    };
    expect(rule('.mode-grid')).toMatch(/display:\s*grid/);
    expect(rule('.mode-card')).toMatch(/display:\s*flex/);
    expect(rule('.mode-card')).toMatch(/flex-direction:\s*column/);
    expect(rule('.mode-card.selected')).toMatch(/border-color:/);
    expect(rule('.mode-card:focus-visible')).toMatch(/outline:/);
    expect(rule('.mode-name')).toMatch(/font-weight:/);
    expect(rule('.mode-blurb')).not.toBe('');
  });
});
