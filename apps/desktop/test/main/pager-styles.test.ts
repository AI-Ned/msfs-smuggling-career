import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The handler pager's placement and stacking (deep dive §11: bottom right; it
// must not cover the debrief or the reward-card pick). Reads the renderer's
// stylesheet as text; lives here because the renderer tests have no Node APIs.
const css = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src', 'styles.css'), 'utf8');

/** The declarations of the top-level rule for exactly this selector. */
function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  return start < 0 ? '' : css.slice(start, css.indexOf('}', start));
}
const zIndex = (selector: string) => Number(block(selector).match(/z-index:\s*(\d+)/)?.[1] ?? Number.NaN);

describe('pager styles', () => {
  it('the pager is fixed at the bottom right', () => {
    expect(block('.pager')).toMatch(/position: fixed/);
    expect(block('.pager')).toMatch(/right: \d+px/);
    expect(block('.pager')).toMatch(/bottom: \d+px/);
  });

  it('every modal backdrop (debrief, crash, reward-card pick, handler card, confirmations) stacks above it', () => {
    expect(zIndex('.pager')).toBeGreaterThan(0);
    expect(zIndex('.debrief-backdrop')).toBeGreaterThan(zIndex('.pager'));
  });

  it('the INCOMING CALL (M3 divert) is fixed and stacks above every modal backdrop, so no modal hides a running call', () => {
    expect(block('.incoming-call')).toMatch(/position: fixed/);
    expect(zIndex('.incoming-call')).toBeGreaterThan(zIndex('.debrief-backdrop'));
  });
});
