/**
 * Career creation rules (deep dive §1 steps 1–3 [C]: pick a faction, which
 * is permanent, a mode (M3), then a pilot with name, callsign and built-in portrait). Pure:
 * the desktop main process validates the renderer's input with this before it
 * writes the career identity; the onboarding form uses it for its messages.
 */
import { factionById, PILOT_RULES, portraitById } from '@smuggler/content';
import { isCareerMode, type CareerCreateInput, type CareerInputField } from '@smuggler/shared';

export type CareerInputCheck = { ok: true; input: CareerCreateInput } | { ok: false; fields: CareerInputField[] };

/** Control characters (C0, DEL, C1) are never allowed in names. */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
/** Callsigns: letters (any script), digits, spaces and dashes. */
const CALLSIGN_RE = /^[\p{L}\p{N} -]+$/u;

/** Trims and collapses runs of whitespace to one space. */
export function normaliseName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

function lengthIn(s: string, min: number, max: number): boolean {
  const n = [...s].length; // code points, so one emoji or accented letter is one character
  return n >= min && n <= max;
}

/**
 * Checks untrusted onboarding input (it comes over IPC from the renderer).
 * Returns the normalised input (trimmed names, upper-case callsign) or every
 * field that failed.
 */
export function validateNewCareer(raw: unknown): CareerInputCheck {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const fields: CareerInputField[] = [];

  const factionId = typeof r['factionId'] === 'string' ? r['factionId'] : '';
  if (!factionById(factionId)) fields.push('factionId');

  // Deep dive §1 step 2 (M3 task 4a): the mode is a choice, never defaulted here (onboarding pre-selects it).
  const mode = r['mode'];
  if (!isCareerMode(mode)) fields.push('mode');

  const pilotName = typeof r['pilotName'] === 'string' ? normaliseName(r['pilotName']) : '';
  if (CONTROL_RE.test(pilotName) || !lengthIn(pilotName, PILOT_RULES.nameMinLength, PILOT_RULES.nameMaxLength)) fields.push('pilotName');

  const callsign = typeof r['callsign'] === 'string' ? normaliseName(r['callsign']).toUpperCase() : '';
  if (!CALLSIGN_RE.test(callsign) || !lengthIn(callsign, PILOT_RULES.callsignMinLength, PILOT_RULES.callsignMaxLength)) {
    fields.push('callsign');
  }

  const portraitId = typeof r['portraitId'] === 'string' ? r['portraitId'] : '';
  if (!portraitById(portraitId)) fields.push('portraitId');

  if (fields.length > 0 || !isCareerMode(mode)) return { ok: false, fields };
  return { ok: true, input: { factionId, mode, pilotName, callsign, portraitId } };
}
