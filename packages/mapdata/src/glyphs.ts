/**
 * The map's bundled label glyphs (SDF glyph PBFs, the format MapLibre loads
 * through the style's `glyphs` URL).
 *
 * Source: the Noto Sans glyph sets in protomaps/basemaps-assets
 * (https://github.com/protomaps/basemaps-assets, fonts/ under the SIL Open Font
 * License 1.1), pinned to one commit so the bundle is reproducible. Every one
 * of the 256 Unicode ranges (U+0000–U+FFFF) is bundled for each font stack, so
 * MapLibre never asks for a range we lack; CJK ideographs and Hangul are drawn
 * by MapLibre from a local system font (`localIdeographFontFamily`) instead.
 *
 * Pure: shared by the generator script and the desktop main process, which
 * only serves a request whose font stack and range pass these checks.
 */

/** Commit of protomaps/basemaps-assets the glyphs are downloaded from. */
export const GLYPHS_SOURCE_COMMIT = '028c18f713baecad011301ff7a69acc39bcc2ae7';
export const GLYPHS_SOURCE_BASE_URL = `https://raw.githubusercontent.com/protomaps/basemaps-assets/${GLYPHS_SOURCE_COMMIT}/fonts/`;

/** Font stacks the chart style uses (each is a directory of range PBFs). */
export const GLYPH_FONTSTACKS = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'] as const;
export type GlyphFontstack = (typeof GLYPH_FONTSTACKS)[number];

/** Number of 256-codepoint ranges covering the Basic Multilingual Plane. */
export const GLYPH_RANGE_COUNT = 256;

/** File name of range i: "0-255", "256-511", …, "65280-65535". */
export function glyphRangeName(index: number): string {
  const start = index * 256;
  return `${start}-${start + 255}`;
}

export function allGlyphRangeNames(): string[] {
  return Array.from({ length: GLYPH_RANGE_COUNT }, (_, i) => glyphRangeName(i));
}

export function isGlyphFontstack(value: unknown): value is GlyphFontstack {
  return typeof value === 'string' && (GLYPH_FONTSTACKS as readonly string[]).includes(value);
}

/** True for exactly the range names `glyphRangeName` produces ("0-255" … "65280-65535"). */
export function isGlyphRangeName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = /^(\d{1,5})-(\d{1,5})$/.exec(value);
  if (!m) return false;
  const start = Number(m[1]);
  const end = Number(m[2]);
  return start % 256 === 0 && end === start + 255 && start < GLYPH_RANGE_COUNT * 256 && String(start) === m[1];
}
