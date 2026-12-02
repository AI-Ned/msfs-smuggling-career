/**
 * Handler pager messages (deep dive §1 "Handler / patron" [C]: messages react
 * to real progress, per-faction copy, the tone shifts across the arcs; §11
 * "Pager"; BUILD_PLAN §6 M2). Pure: the lines come from
 * @smuggler/content handler.ts, the arc from the level (levels/levels.ts
 * arcFor), the variant from the seeded RNG.
 *
 * Lookup order for an event's lines: the faction's lines for the arc, the
 * faction's `any` lines, then the same two in GENERIC_HANDLER_SCRIPT (an
 * unknown faction, or an event the faction doesn't cover). No lines at all is
 * an error, as is a placeholder without a value (text/template.ts).
 */
import {
  GENERIC_HANDLER_SCRIPT,
  HANDLER_COMMON_VARS,
  HANDLER_EVENT_VARS,
  handlerScriptOf,
  type HandlerArcId,
  type HandlerEvent,
  type HandlerScript,
} from '@smuggler/content';
import { createRng, hashSeed } from '@smuggler/shared';
import { arcFor } from '../levels/levels.js';
import { renderTemplate } from '../text/template.js';

/** The values for an event's placeholders: HANDLER_COMMON_VARS plus HANDLER_EVENT_VARS[event]. */
export type HandlerVars = Readonly<Record<string, string>>;

export interface HandlerMessageContext {
  /** The career's faction; null or unknown falls back to the generic voice. */
  factionId: string | null;
  /** The career level the message is written for (picks the arc). */
  level: number;
  vars: HandlerVars;
}

export interface RenderedHandlerMessage {
  text: string;
  arcId: HandlerArcId;
  /** Whose lines were used: the faction's, or 'generic' (the fallback voice). */
  voice: 'faction' | 'generic';
  /** Index of the chosen line among the candidates. */
  variant: number;
}

/** The placeholder names an event's lines may use. */
export function handlerVarNames(event: HandlerEvent): readonly string[] {
  return [...HANDLER_COMMON_VARS, ...HANDLER_EVENT_VARS[event]];
}

/** The candidate lines for an event and arc in one script (arc lines first, then `any`), or null. */
function linesIn(script: HandlerScript | undefined, event: HandlerEvent, arcId: HandlerArcId): readonly string[] | null {
  const lines = script?.[event];
  if (!lines) return null;
  const arcLines = lines[arcId];
  if (arcLines && arcLines.length > 0) return arcLines;
  const any = lines.any;
  return any && any.length > 0 ? any : null;
}

/**
 * Renders the handler's message for a career event. `seedParts` seeds the
 * variant pick (hashSeed(...seedParts)); the host passes
 * (careerId, 'pager', event, a per-message counter) so the same message
 * always gets the same line.
 */
export function renderHandlerMessage(
  event: HandlerEvent,
  ctx: HandlerMessageContext,
  seedParts: ReadonlyArray<string | number>,
): RenderedHandlerMessage {
  const arcId = arcFor(ctx.level).id as HandlerArcId;
  const own = linesIn(handlerScriptOf(ctx.factionId), event, arcId);
  const lines = own ?? linesIn(GENERIC_HANDLER_SCRIPT, event, arcId);
  if (!lines) throw new Error(`no handler lines for ${event} (${arcId})`);
  const variant = createRng(hashSeed(...seedParts)).nextInt(0, lines.length);
  const template = lines[variant] ?? lines[0] ?? '';
  return { text: renderTemplate(template, ctx.vars), arcId, voice: own ? 'faction' : 'generic', variant };
}
