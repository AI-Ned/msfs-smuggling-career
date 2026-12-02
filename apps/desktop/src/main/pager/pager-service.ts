/**
 * The handler pager (deep dive §1 "Handler / patron", §11 "Pager" [C];
 * BUILD_PLAN §6 M2). Turns each career event (career-events.ts) into one
 * message in the career faction's voice (engine renderHandlerMessage), stores
 * it in player.db (db/pager-store.ts, capped at balance.pager.historyCap) and
 * pushes the new PagerState.
 *
 * The welcome and the loan-taken message repeat a line the player is reading
 * on screen right then (the handler card after the first flight, the Loan
 * app), so they are stored already read (STORED_READ): kept in the history,
 * but no badge and no auto-open.
 *
 * The variant is seeded with (careerId, 'pager', event, the message's id), so
 * a message's line is fixed by its place in the career. Without a career
 * identity no message is written. A failure to render or store is logged and
 * never thrown back into the run that caused the event.
 *
 * Divert calls (M3 task 2a): callLine renders the handler's line for an
 * INCOMING CALL with the same template system (event `divertCall`), seeded
 * with (careerId, 'divertCall', the offer id). The line travels on the call's
 * offer (saved with the run); it is not stored as a pager message ([D] the call
 * item is the message; the history keeps career events only).
 *
 * Scripted operations (M3 task 2b): templateLine renders a template call's
 * line (content TEMPLATE_CALL_LINES; {dest}, {handler}) the same way, also
 * not stored in the history.
 *
 * Patron special operations (M3 task 2c): specialOpOffer stores the handler's
 * pitch (the template's `patron.pitch`, {callsign} and {pilot} filled) as an
 * unread message with event SPECIAL_OP_OFFER_EVENT, once per offer (the ops
 * service calls it only when it stores a new offer). It is not a career event.
 *
 * Labs (M7 item 1): labNotice stores a lab line (content LAB_TEXT.pager,
 * rendered by the LabService; not faction-voiced) with event LAB_NOTICE_EVENT.
 * [D] Fresh batches are stored already read (history only: a batch every 3 h
 * per lab would keep the pager sliding out); the launch catch-up summary is
 * unread.
 *
 * Crew dispatch runs (M6 item 3): crewRunNote stores a landed or recalled
 * run's report (content CREW_RUN_TEXT.pager, rendered by the CrewRunService)
 * as an unread message with event CREW_RUN_EVENT. Not a career event either.
 *
 * Turf wars (M5 item 3b): turfWar pages a war that started, was won or was
 * lost (RivalService reports them after its save), unread.
 */
import { balance, DIVERT_TEXT, TEMPLATE_CALL_LINES, MISSIONS_TEXT, PAGER_TEXT, RUN_TEXT, factionById, unlockLabelFor, type HandlerEvent } from '@smuggler/content';
import { influenceOwnerName, isTemplateCallLineKey, renderHandlerMessage, renderTemplate, titleFor } from '@smuggler/engine';
import type { CareerIdentity, DivertOffer, PagerMessage, PagerReadTarget, PagerState, TurfWarEvent } from '@smuggler/shared';
import type { PagerStore } from '../db/pager-store';
import type { CareerEvent } from './career-events';

export interface PagerServiceOptions {
  store: PagerStore;
  getIdentity: () => CareerIdentity | null;
  /** The career level now (after the commit that caused the event). */
  getLevel: () => number;
  onUpdate: (state: PagerState) => void;
  now?: () => number;
  log?: (message: string) => void;
  /** Messages kept; balance.pager.historyCap when absent. */
  historyCap?: number;
}

/** The pager_message event of a special op's offer (not one of HANDLER_EVENTS: the pitch is the template's own). */
export const SPECIAL_OP_OFFER_EVENT = 'specialOpOffer';

/** The pager_message event of a lab notice (M7; not one of HANDLER_EVENTS). */
export const LAB_NOTICE_EVENT = 'labNotice';
/** The pager_message event of a crew run's report (M6 item 3). */
export const CREW_RUN_EVENT = 'crewRun';

/** Events whose message is stored already read (see the class notes). */
export const STORED_READ: ReadonlySet<CareerEvent['kind']> = new Set(['welcome', 'loanTaken']);

/** "$4,800" (whole USD; the message text is stored as rendered). */
function usd(amount: number): string {
  return `${MISSIONS_TEXT.units.usd}${Math.round(amount).toLocaleString('en-US')}`;
}

export class PagerService {
  private readonly store: PagerStore;
  private readonly getIdentity: () => CareerIdentity | null;
  private readonly getLevel: () => number;
  private readonly onUpdate: (state: PagerState) => void;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly cap: number;

  constructor(opts: PagerServiceOptions) {
    this.store = opts.store;
    this.getIdentity = opts.getIdentity;
    this.getLevel = opts.getLevel;
    this.onUpdate = opts.onUpdate;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
    this.cap = opts.historyCap ?? balance.pager.historyCap;
  }

  getState(): PagerState {
    const messages = this.store.list(this.cap);
    return { messages, unreadCount: messages.filter((m) => !m.read).length };
  }

  /** Marks messages read (unknown ids are ignored) and pushes the new state. */
  markRead(target: PagerReadTarget): PagerState {
    try {
      this.store.markRead(target);
    } catch (err) {
      this.log(`[pager] could not mark messages read: ${err instanceof Error ? err.message : String(err)}`);
    }
    const state = this.getState();
    this.onUpdate(state);
    return state;
  }

  /** One career event → one stored message (none without a career). Returns the message, or null. */
  notify(event: CareerEvent): PagerMessage | null {
    const identity = this.getIdentity();
    if (!identity) return null;
    try {
      const faction = factionById(identity.factionId);
      const level = event.kind === 'levelUp' ? event.level : this.getLevel();
      const vars: Record<string, string> = {
        pilot: identity.pilotName,
        callsign: identity.callsign,
        handler: faction?.handlerName ?? PAGER_TEXT.genericHandler,
        level: String(level),
        title: event.kind === 'levelUp' ? event.title : titleFor(level),
        ...this.eventVars(event),
      };
      const id = this.store.nextId();
      const rendered = renderHandlerMessage(event.kind satisfies HandlerEvent, { factionId: identity.factionId, level, vars }, [identity.careerId, 'pager', event.kind, id]);
      let text = rendered.text;
      if (event.kind === 'levelUp' && event.unlockIds.length > 0) {
        text = `${text} ${PAGER_TEXT.unlocks(event.unlockIds.map((u) => unlockLabelFor(u, identity.factionId)).join(', '))}`;
      }
      const stored = this.store.insert(
        { atMs: this.now(), event: event.kind, factionId: rendered.voice === 'faction' ? identity.factionId : null, text, read: STORED_READ.has(event.kind) },
        this.cap,
      );
      this.log(`[pager] ${event.kind} (${rendered.arcId}, line ${rendered.variant + 1}): ${text}`);
      this.onUpdate(this.getState());
      return stored;
    } catch (err) {
      this.log(`[pager] could not write the ${event.kind} message: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The handler's line for a divert call (see the class notes); null without a career or when it can't be rendered. */
  callLine(offer: Pick<DivertOffer, 'id' | 'destination' | 'originalDestination' | 'cashMultiplier'>): string | null {
    const identity = this.getIdentity();
    if (!identity) return null;
    try {
      const faction = factionById(identity.factionId);
      const level = this.getLevel();
      const percent = `${Math.round((offer.cashMultiplier - 1) * 100)}${RUN_TEXT.units.percent}`;
      const vars: Record<string, string> = {
        pilot: identity.pilotName,
        callsign: identity.callsign,
        handler: faction?.handlerName ?? PAGER_TEXT.genericHandler,
        level: String(level),
        title: titleFor(level),
        dest: offer.destination.code,
        from: offer.originalDestination.code,
        bonus: DIVERT_TEXT.bonus(percent),
      };
      return renderHandlerMessage('divertCall', { factionId: identity.factionId, level, vars }, [identity.careerId, 'divertCall', offer.id]).text;
    } catch (err) {
      this.log(`[pager] could not render the divert call line: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * The handler's line for the heat call (M3 task 4d; event `heatCall`),
   * seeded like a divert's with (careerId, 'heatCall', the offer id). Like the
   * divert's line it travels on the call and is not kept in pager history.
   * Null without a career or when it can't be rendered.
   */
  heatCallLine(offer: Pick<DivertOffer, 'id' | 'destination' | 'originalDestination'>, siteCode: string): string | null {
    const identity = this.getIdentity();
    if (!identity) return null;
    try {
      const faction = factionById(identity.factionId);
      const level = this.getLevel();
      const vars: Record<string, string> = {
        pilot: identity.pilotName,
        callsign: identity.callsign,
        handler: faction?.handlerName ?? PAGER_TEXT.genericHandler,
        level: String(level),
        title: titleFor(level),
        dest: offer.destination.code,
        from: offer.originalDestination.code,
        site: siteCode,
      };
      return renderHandlerMessage('heatCall', { factionId: identity.factionId, level, vars }, [identity.careerId, 'heatCall', offer.id]).text;
    } catch (err) {
      this.log(`[pager] could not render the heat call line: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** A scripted operation's call line (see the class notes); null for an unknown key or when it can't be rendered. */
  templateLine(lineKey: string, vars: { dest: string }): string | null {
    if (!isTemplateCallLineKey(lineKey)) {
      this.log(`[pager] unknown operation call line ${lineKey}`);
      return null;
    }
    try {
      const identity = this.getIdentity();
      const faction = identity ? factionById(identity.factionId) : undefined;
      return renderTemplate(TEMPLATE_CALL_LINES[lineKey], { dest: vars.dest, handler: faction?.handlerName ?? PAGER_TEXT.genericHandler });
    } catch (err) {
      this.log(`[pager] could not render the operation call line ${lineKey}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Renders a special op's pitch for this career ({callsign}, {pilot}); null without a career or when it can't be rendered. */
  renderPitch(pitch: string): string | null {
    const identity = this.getIdentity();
    if (!identity) return null;
    try {
      return renderTemplate(pitch, { callsign: identity.callsign, pilot: identity.pilotName });
    } catch (err) {
      this.log(`[pager] could not render a special op pitch: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** A special op was offered (see the class notes): its pitch as one unread message. Returns the message, or null. */
  specialOpOffer(pitch: string): PagerMessage | null {
    const identity = this.getIdentity();
    const text = this.renderPitch(pitch);
    if (!identity || text === null) return null;
    try {
      const stored = this.store.insert({ atMs: this.now(), event: SPECIAL_OP_OFFER_EVENT, factionId: identity.factionId, text, read: false }, this.cap);
      this.log(`[pager] ${SPECIAL_OP_OFFER_EVENT}: ${text}`);
      this.onUpdate(this.getState());
      return stored;
    } catch (err) {
      this.log(`[pager] could not write the special op offer: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** A lab notice (see the class notes): stored as given, read or unread. Returns the message, or null. */
  labNotice(text: string, options: { read: boolean }): PagerMessage | null {
    const identity = this.getIdentity();
    if (!identity || text.length === 0) return null;
    try {
      const stored = this.store.insert({ atMs: this.now(), event: LAB_NOTICE_EVENT, factionId: null, text, read: options.read }, this.cap);
      this.log(`[pager] ${LAB_NOTICE_EVENT}: ${text}`);
      this.onUpdate(this.getState());
      return stored;
    } catch (err) {
      this.log(`[pager] could not write the lab notice: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** A crew run's report (see the class notes): one unread message. Returns the message, or null. */
  crewRunNote(text: string): PagerMessage | null {
    const identity = this.getIdentity();
    if (!identity || text.trim().length === 0) return null;
    try {
      const stored = this.store.insert({ atMs: this.now(), event: CREW_RUN_EVENT, factionId: identity.factionId, text, read: false }, this.cap);
      this.log(`[pager] ${CREW_RUN_EVENT}: ${text}`);
      this.onUpdate(this.getState());
      return stored;
    } catch (err) {
      this.log(`[pager] could not write the crew run report: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * A turf war started, was won or was lost (M5 item 3b): one unread message
   * in the faction's voice (events turfWarStarted / turfWarWon / turfWarLost),
   * seeded like a career event's with the message id. A repelled attack is
   * not paged. Not a career event (the Journey doesn't list wars yet).
   * Returns the message, or null.
   */
  turfWar(event: TurfWarEvent): PagerMessage | null {
    const identity = this.getIdentity();
    if (!identity || event.kind === 'repelled') return null;
    const kind = event.kind === 'started' ? 'turfWarStarted' : event.kind === 'won' ? 'turfWarWon' : 'turfWarLost';
    try {
      const faction = factionById(identity.factionId);
      const level = this.getLevel();
      const war = event.war;
      const vars: Record<string, string> = {
        pilot: identity.pilotName,
        callsign: identity.callsign,
        handler: faction?.handlerName ?? PAGER_TEXT.genericHandler,
        level: String(level),
        title: titleFor(level),
        dest: war.code,
        rival: influenceOwnerName(war.rivalId) ?? war.rivalId,
        ...(event.kind === 'started' ? { days: String(balance.rivals.attacks.durationDays) } : {}),
        ...(event.kind === 'won' ? { amount: usd(event.reward.cashUsd) } : {}),
      };
      const id = this.store.nextId();
      const rendered = renderHandlerMessage(kind, { factionId: identity.factionId, level, vars }, [identity.careerId, 'pager', kind, id]);
      const stored = this.store.insert(
        { atMs: this.now(), event: kind, factionId: rendered.voice === 'faction' ? identity.factionId : null, text: rendered.text, read: false },
        this.cap,
      );
      this.log(`[pager] ${kind} (${rendered.arcId}, line ${rendered.variant + 1}): ${rendered.text}`);
      this.onUpdate(this.getState());
      return stored;
    } catch (err) {
      this.log(`[pager] could not write the ${kind} message: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The event's own placeholder values (content HANDLER_EVENT_VARS). */
  private eventVars(event: CareerEvent): Record<string, string> {
    switch (event.kind) {
      case 'runAccepted':
        return { dest: event.destCode, cargo: event.cargo ?? PAGER_TEXT.unknownCargo, aircraft: event.aircraft ?? PAGER_TEXT.unknownAircraft };
      case 'jobCompleted':
        return { dest: event.destCode, amount: usd(event.amountUsd) };
      case 'crash':
      case 'crashJobOn':
        return { dest: event.destCode };
      case 'debtIncurred':
      case 'loanTaken':
        return { amount: usd(event.amountUsd) };
      case 'welcome':
      case 'levelUp':
      case 'debtCleared':
      case 'loanRepaid':
        return {};
    }
  }
}
