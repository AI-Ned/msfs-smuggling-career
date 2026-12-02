/**
 * Masks personal data and secrets before a line reaches the log file
 * (BUILD_PLAN §6 M8 "crash/error logging to file": never log secrets or
 * personal data). Applied to every line, whatever wrote it.
 *
 * Masked:
 * - the home folder (it holds the Windows user name, e.g. C:\Users\<name>) → `~`;
 * - the user name and the computer name as whole words → `[user]` / `[host]`;
 * - values registered at runtime (the pilot name and callsign, from 2 characters) → their label;
 * - values of secret-looking environment variables (TOKEN, SECRET, PASSWORD, API KEY, AUTH) → `[secret]`;
 * - e-mail addresses, `Bearer …`, `token=…`-style pairs and GitHub tokens → `[email]` / `[secret]`.
 *
 * The home folder and the names are matched raw, percent-encoded or
 * JSON-escaped, in any mix, with either path separator: Chromium writes
 * file:// URLs percent-encoded (renderer stacks, ErrorEvent.filename, the
 * console-message sourceId), e.g. file:///C:/Users/John%20Smith/… or
 * …/J%C3%B6rg/…; a JSON-encoded value (an IPC payload, a stringified object
 * or error) doubles every backslash, e.g. "C:\\Users\\John Smith", and an
 * ASCII-only encoder writes "J\u00f6rg" or "C:\u005cUsers".
 */

/** Shorter values are not masked as words: they would hit ordinary text too often. */
const MIN_WORD_LENGTH = 3;
/**
 * Identity values (pilot name, callsign; callsigns are 2–12 characters) are
 * masked from 2 characters. A 2-character value is matched in its exact case
 * only (callsigns are stored upper-case), so a callsign "AT" never eats the
 * "at" of a stack trace.
 */
export const MIN_IDENTITY_LENGTH = 2;
/** Shorter environment values are not secrets worth masking (and would hit ordinary text). */
const MIN_SECRET_LENGTH = 6;
const SECRET_ENV_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|AUTH/i;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface Rule {
  pattern: RegExp;
  replacement: string;
}

export interface RedactorInput {
  homeDir?: string | null;
  userName?: string | null;
  hostName?: string | null;
  /** process.env (or a test's stand-in). */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface Redactor {
  /**
   * Mask this value from now on, as a whole word: case-insensitive from 3
   * characters, exact case below that. Values shorter than `minLength`
   * (default 3, never below 2) or empty are ignored.
   */
  addWord(value: string | null | undefined, label: string, minLength?: number): void;
  apply(text: string): string;
}

/** A hex digit in either case, as a regex source ("c" → "[cC]"). */
function hexDigit(d: string): string {
  return /[a-f]/i.test(d) ? `[${d.toLowerCase()}${d.toUpperCase()}]` : d;
}

/** "%XX" for each UTF-8 byte of a character, hex in either case. */
function percentEncoded(ch: string): string {
  return [...new TextEncoder().encode(ch)]
    .map((b) => {
      const hex = b.toString(16).toUpperCase().padStart(2, '0');
      return `%${hexDigit(hex.charAt(0))}${hexDigit(hex.charAt(1))}`;
    })
    .join('');
}

/** "\uXXXX" for each UTF-16 unit of a character (a pair for one outside the BMP), hex in either case. */
function jsonEscaped(ch: string): string {
  let out = '';
  for (let i = 0; i < ch.length; i++) {
    const hex = ch.charCodeAt(i).toString(16).padStart(4, '0');
    out += `\\\\u${[...hex].map(hexDigit).join('')}`;
  }
  return out;
}

/**
 * One path separator, `\` or `/`, in any form: raw; JSON-escaped (`\\`,
 * `\/`, `\u005c`, `\u002f`); percent-encoded (`%5C`, `%2F`). Hex in either case.
 * The two-character forms come first, so a doubled backslash is one separator.
 */
const SEPARATOR = '(?:\\\\[\\\\/]|\\\\u00(?:5[cC]|2[fF])|[\\\\/]|%5[cC]|%2[fF])';

/**
 * A regex source matching `value` with each character as itself or
 * percent-encoded, a non-ASCII character also as its JSON `\uXXXX` escape,
 * and each path separator in any of its forms (SEPARATOR): raw paths,
 * file:// URLs, encoded URLs and JSON-escaped strings all match, in any mix.
 */
export function flexiblePattern(value: string): string {
  let out = '';
  for (const ch of value) {
    if (ch === '\\' || ch === '/') out += SEPARATOR;
    else if (ch.charCodeAt(0) > 0x7f) out += `(?:${escapeRegExp(ch)}|${percentEncoded(ch)}|${jsonEscaped(ch)})`;
    else out += `(?:${escapeRegExp(ch)}|${percentEncoded(ch)})`;
  }
  return out;
}

/** Literal anywhere (secrets), case-insensitive. */
function literalRule(value: string, label: string): Rule {
  return { pattern: new RegExp(escapeRegExp(value), 'gi'), replacement: label };
}

/** Anywhere (the home folder), raw or encoded, case-insensitive. */
function pathRule(value: string, label: string): Rule {
  return { pattern: new RegExp(flexiblePattern(value), 'giu'), replacement: label };
}

/**
 * Before a whole word: no letter, digit or underscore; or a JSON escape
 * (`\n`, `\t`, `\uXXXX`, …), which stands for one character and so is not
 * part of the word (a name on a new line of a stringified stack, `\nJohn`).
 */
const WORD_START = '(?:(?<![\\p{L}\\p{N}_])|(?<=\\\\(?:[nrtbf]|u[0-9a-fA-F]{4})))';

/** A whole word (not part of a longer word: letters, digits, underscore), raw or encoded. */
function wordRule(value: string, label: string, caseInsensitive: boolean): Rule {
  return {
    pattern: new RegExp(`${WORD_START}${flexiblePattern(value)}(?![\\p{L}\\p{N}_])`, caseInsensitive ? 'giu' : 'gu'),
    replacement: label,
  };
}

const PATTERN_RULES: readonly Rule[] = [
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[secret]' },
  // An Authorization header's whole value (scheme and credentials), up to a quote or the line end.
  { pattern: /\b(authorization)(["']?\s*[:=]\s*["']?)[^"'\r\n]+/gi, replacement: '$1$2[secret]' },
  { pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, replacement: '$1 [secret]' },
  { pattern: /\b(token|password|passwd|secret|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi, replacement: '$1$2[secret]' },
  { pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, replacement: '[email]' },
];

export function createRedactor(input: RedactorInput = {}): Redactor {
  const literal: Rule[] = [];
  const words: Rule[] = [];
  const seen = new Set<string>();

  const home = input.homeDir?.replace(/[\\/]+$/, '') ?? '';
  if (home.length >= MIN_WORD_LENGTH) literal.push(pathRule(home, '~'));
  for (const [name, value] of Object.entries(input.env ?? {})) {
    if (value && value.length >= MIN_SECRET_LENGTH && SECRET_ENV_NAME.test(name)) literal.push(literalRule(value, '[secret]'));
  }
  // Longest first, so a value containing another is masked whole.
  literal.sort((a, b) => b.pattern.source.length - a.pattern.source.length);

  const addWord = (value: string | null | undefined, label: string, minLength = MIN_WORD_LENGTH): void => {
    const v = value?.trim() ?? '';
    if (v.length < Math.max(MIN_IDENTITY_LENGTH, minLength)) return;
    const caseInsensitive = v.length >= MIN_WORD_LENGTH;
    const key = caseInsensitive ? v.toLowerCase() : v;
    if (seen.has(key)) return;
    seen.add(key);
    words.push(wordRule(v, label, caseInsensitive));
    words.sort((a, b) => b.pattern.source.length - a.pattern.source.length);
  };
  addWord(input.userName, '[user]');
  addWord(input.hostName, '[host]');

  return {
    addWord,
    apply: (text) => {
      let out = text;
      for (const r of literal) out = out.replace(r.pattern, r.replacement);
      for (const r of PATTERN_RULES) out = out.replace(r.pattern, r.replacement);
      for (const r of words) out = out.replace(r.pattern, r.replacement);
      return out;
    },
  };
}
