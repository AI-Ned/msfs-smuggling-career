import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { sassPlugin } from 'esbuild-sass-plugin';
import postcss, { type Declaration, type Rule } from 'postcss';
import postcssPrefixSelector from 'postcss-prefix-selector';
import { beforeAll, describe, expect, it } from 'vitest';

// The tablet's frame: the tab row (CARDS / MAP / MISSION / LINK) on top and the
// open view under it (user report 2026-12-03: on CARDS and MISSION the view was
// drawn over the lower half of the tab buttons; MAP and LINK were fine).
//
// The EFB's browser (Coherent) has no "min-height: auto" floor for flex items,
// so the frame must not rely on it: the tab row may not shrink, and a view's
// size may not depend on its content (flex-basis 0). There is no layout engine
// in the tests (and a browser one would not reproduce Coherent's flexbox), so
// this checks the CSS the tablet gets: the stylesheet compiled the way
// build.mjs compiles it (Sass, then every selector prefixed with the EFB's
// `.efb-view.SmugglerEfbApp` wrapper).

const efbRoot = fileURLToPath(new URL('..', import.meta.url));
const PREFIX = '.efb-view.SmugglerEfbApp';

let rules: Rule[] = [];

beforeAll(async () => {
  const result = await esbuild.build({
    absWorkingDir: efbRoot,
    entryPoints: ['src/SmugglerEfbApp.scss'],
    bundle: true,
    write: false,
    outdir: 'unused',
    logLevel: 'silent',
    plugins: [
      sassPlugin({
        async transform(source) {
          const { css } = await postcss([postcssPrefixSelector({ prefix: PREFIX })]).process(source, { from: undefined });
          return css;
        },
      }),
    ],
  });
  const css = result.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
  const root = postcss.parse(css);
  const found: Rule[] = [];
  root.walkRules((rule) => {
    found.push(rule);
  });
  rules = found;
});

/** The selectors of a rule, whitespace-normalised. */
const selectorsOf = (rule: Rule): string[] => rule.selectors.map((s) => s.replace(/\s+/g, ' ').trim());

/** Every declaration, in source order, of the rules that list exactly this selector. */
function declarations(selector: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rule of rules) {
    if (!selectorsOf(rule).includes(selector)) continue;
    rule.walkDecls((d: Declaration) => {
      out.set(d.prop, d.value);
    });
  }
  return out;
}

/** Rules whose selectors name this class on their last compound (the element they style). */
function rulesStyling(className: string): Rule[] {
  const re = new RegExp(`\\.${className}(?![\\w-])[^ >+~]*$`);
  return rules.filter((rule) => selectorsOf(rule).some((s) => re.test(s)));
}

const frame = `${PREFIX} .smuggler-efb`;

describe('EFB frame layout (tabs above the open view)', () => {
  it('compiles the stylesheet with the EFB prefix', () => {
    expect(rules.length).toBeGreaterThan(10);
    expect(declarations(frame).get('display')).toBe('flex');
    expect(declarations(frame).get('flex-direction')).toBe('column');
  });

  it('the tab row never shrinks (flex: 0 0 auto)', () => {
    expect(declarations(`${frame} .view-tabs`).get('flex')).toBe('0 0 auto');
  });

  it('no rule clips or sizes the tab row or its buttons', () => {
    for (const rule of [...rulesStyling('view-tabs'), ...rulesStyling('tab')]) {
      rule.walkDecls((d: Declaration) => {
        expect(['height', 'max-height', 'overflow', 'overflow-y', 'flex-shrink'], `${rule.selector} ${d.prop}`).not.toContain(d.prop);
      });
    }
  });

  it('a view takes the space left under the tabs, not its content height (flex-basis 0, scrolls)', () => {
    const view = declarations(`${frame} .view`);
    expect(view.get('flex')).toBe('1 1 0px');
    expect(view.get('min-height')).toBe('0');
    expect(view.get('overflow-y')).toBe('auto');
  });

  it('no other rule gives a view a content-sized flex basis (the map view included)', () => {
    for (const rule of [...rulesStyling('view'), ...rulesStyling('view-map')]) {
      rule.walkDecls((d: Declaration) => {
        if (d.prop === 'flex') expect(d.value, rule.selector).toBe('1 1 0px');
        expect(['flex-basis', 'flex-grow', 'flex-shrink', 'height'], `${rule.selector} ${d.prop}`).not.toContain(d.prop);
      });
    }
  });
});
