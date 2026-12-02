/**
 * The message template renderer (M2 handler pager; reused by the Journey and
 * achievements in M2 task 7). A template is plain text with `{name}`
 * placeholders; names are letters and digits. Rendering replaces every
 * placeholder with its value and fails loudly on a placeholder with no value,
 * so a content typo never reaches the player as "{dset}".
 *
 * There is no escaping: content never needs a literal brace.
 */

/** A placeholder: `{` + a name of letters/digits + `}`. */
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

/** Any brace left after rendering (an unclosed or malformed placeholder). */
const STRAY_BRACE = /[{}]/;

export class TemplateError extends Error {
  override name = 'TemplateError';
  /** The placeholders that had no value (empty for a stray brace). */
  readonly missing: readonly string[];
  constructor(message: string, missing: readonly string[]) {
    super(message);
    this.missing = missing;
  }
}

/** The placeholder names a template uses, in order of first use, without duplicates. */
export function templatePlaceholders(template: string): string[] {
  const names: string[] = [];
  for (const m of template.matchAll(PLACEHOLDER)) {
    const name = m[1] ?? '';
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Fills every `{name}` with `vars[name]`. Throws TemplateError when a
 * placeholder has no value, or when a brace is left over (a malformed
 * placeholder such as "{ dest}" or "{dest"). Extra vars are ignored.
 */
export function renderTemplate(template: string, vars: Readonly<Record<string, string>>): string {
  const missing = templatePlaceholders(template).filter((name) => !Object.hasOwn(vars, name));
  if (missing.length > 0) {
    throw new TemplateError(`template has no value for ${missing.map((n) => `{${n}}`).join(', ')}: "${template}"`, missing);
  }
  const text = template.replace(PLACEHOLDER, (_m, name: string) => vars[name] ?? '');
  // Check the template, not the output: a value may legitimately hold a brace (a pilot's name).
  if (STRAY_BRACE.test(template.replace(PLACEHOLDER, ''))) {
    throw new TemplateError(`template has a malformed placeholder: "${template}"`, []);
  }
  return text;
}
