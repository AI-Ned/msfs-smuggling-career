import { DIVERT_TEXT, FACTIONS, PAGER_TEXT, RUN_TEXT } from '@smuggler/content';
import type { AppInfo, CareerIdentity, Debrief, DivertCallView, PublicDivertResult, PublicRunState, SmugglerApi } from '@smuggler/shared';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { IncomingCall, IncomingCallDock } from '../../src/renderer/src/pager/IncomingCall';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M3 INCOMING CALL pager item (divert calls). Clicks are checked by
// calling the rendered buttons' onClick handlers from the element tree. The
// stacking (call above every modal) is checked in test/main/pager-styles.test.ts.
// All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const SALTWATER = FACTIONS[0];

const RINGING: DivertCallView = {
  offerId: 'job-1@1000#divert',
  status: 'ringing',
  destination: { code: 'ZZNW', name: 'Synthetic New Field' },
  originalDestination: { code: 'ZZDS', name: 'Synthetic Destination' },
  fromOriginalNm: 23.4,
  cashMultiplier: 1.15,
  basePayoutUsd: 640,
  payoutUsd: 736,
  line: 'Synthetic call line: take it to ZZNW.',
  expiresInSec: 180,
};
const ANSWERED: DivertCallView = { ...RINGING, status: 'answered' };

/** Every <button> in a rendered element tree (function components are called; this one uses no hooks). */
function buttons(node: ReactNode): ReactElement<{ className?: string; onClick?: () => void; disabled?: boolean }>[] {
  if (Array.isArray(node)) return node.flatMap((n: ReactNode) => buttons(n));
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<{ children?: ReactNode; className?: string; onClick?: () => void; disabled?: boolean }>;
  if (el.type === 'button') return [el];
  return buttons(el.props.children);
}
const button = (node: ReactNode, cls: string) => {
  const found = buttons(node).find((b) => b.props.className === cls);
  if (!found) throw new Error(`no button .${cls}`);
  return found;
};

describe('IncomingCall: rings, sticky until answered, then ACCEPT / DECLINE', () => {
  it('ringing: the ringing layer, INCOMING CALL, who is calling and ANSWER only (no offer details yet)', () => {
    const html = renderToString(<IncomingCall call={RINGING} factionId={SALTWATER.id} onAnswer={() => {}} />);
    expect(html).toMatch(/class="incoming-call ringing"/);
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain(`aria-label="${DIVERT_TEXT.label}"`);
    expect(html).toContain(DIVERT_TEXT.ringing);
    expect(html).toContain(esc(DIVERT_TEXT.caller(SALTWATER.handlerName)));
    expect(html).toContain(DIVERT_TEXT.answer);
    expect(html).not.toContain(DIVERT_TEXT.accept);
    expect(html).not.toContain(DIVERT_TEXT.decline);
    expect(html).not.toContain('Synthetic call line');
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });

  it('sticky: it has no close or dismiss control; while ringing, ANSWER is the only button', () => {
    const tree = IncomingCall({ call: RINGING, factionId: SALTWATER.id, onAnswer: () => {} });
    expect(buttons(tree).map((b) => b.props.className)).toEqual(['incoming-call-answer']);
  });

  it('no faction: the generic contact is calling', () => {
    expect(renderToString(<IncomingCall call={RINGING} factionId={null} />)).toContain(esc(DIVERT_TEXT.caller(PAGER_TEXT.genericHandler)));
  });

  it('answered: the line, the new destination, the pay (×1.15, XP unchanged), the expiry and ACCEPT / DECLINE', () => {
    const html = renderToString(<IncomingCall call={ANSWERED} factionId={SALTWATER.id} onAccept={() => {}} onDecline={() => {}} />);
    expect(html).toMatch(/class="incoming-call answered"/);
    expect(html).toContain('Synthetic call line: take it to ZZNW.');
    expect(html).toContain(esc(DIVERT_TEXT.offer('ZZNW', 'ZZDS')));
    expect(html).toContain('Synthetic New Field');
    expect(html).toContain(esc(DIVERT_TEXT.offerPay('$640', '$736', `${RUN_TEXT.units.multiplier}1.15`)));
    expect(html).toContain(esc(DIVERT_TEXT.expiry(`3 ${RUN_TEXT.units.min}`)));
    expect(html).toContain(DIVERT_TEXT.accept);
    expect(html).toContain(DIVERT_TEXT.decline);
    expect(html).not.toContain(DIVERT_TEXT.answer);
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });

  it('the buttons call their handlers: ANSWER, then ACCEPT or DECLINE', () => {
    const onAnswer = vi.fn();
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    button(IncomingCall({ call: RINGING, factionId: null, onAnswer }), 'incoming-call-answer').props.onClick?.();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    const answered = IncomingCall({ call: ANSWERED, factionId: null, onAccept, onDecline });
    button(answered, 'incoming-call-accept').props.onClick?.();
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDecline).not.toHaveBeenCalled();
    button(answered, 'incoming-call-decline').props.onClick?.();
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it('buttons are disabled without a handler or while a request is in flight; a refusal shows its reason', () => {
    expect(renderToString(<IncomingCall call={RINGING} factionId={null} />)).toMatch(/<button[^>]*disabled=""/);
    expect(renderToString(<IncomingCall call={ANSWERED} factionId={null} onAccept={() => {}} onDecline={() => {}} busy />)).toMatch(/<button[^>]*disabled=""/);
    expect(renderToString(<IncomingCall call={ANSWERED} factionId={null} failure="notOpen" />)).toContain(DIVERT_TEXT.failure.notOpen);
  });

  it('a line that could not be rendered is simply left out', () => {
    expect(renderToString(<IncomingCall call={{ ...ANSWERED, line: null }} factionId={null} />)).not.toContain('incoming-call-line');
  });
});

describe('IncomingCallDock: the buttons go to main over the typed IPC', () => {
  it('without the bridge the buttons are disabled; with it they are live', () => {
    expect(renderToString(<IncomingCallDock api={undefined} call={RINGING} factionId={null} onRunState={() => {}} />)).toMatch(/<button[^>]*disabled=""/);
    const api = {
      answerDivert: vi.fn<(id: string) => Promise<PublicDivertResult>>(),
      acceptDivert: vi.fn<(id: string) => Promise<PublicDivertResult>>(),
      declineDivert: vi.fn<(id: string) => Promise<PublicDivertResult>>(),
    } as unknown as SmugglerApi; // only the divert calls are used here
    expect(renderToString(<IncomingCallDock api={api} call={RINGING} factionId={null} onRunState={() => {}} />)).not.toMatch(/<button[^>]*disabled=""/);
  });
});

describe('the App shows the call in its own layer, even over the debrief', () => {
  const info: AppInfo = {
    version: '0.0.0',
    userDataPath: 'C:/synthetic',
    db: { ok: true, schemaVersion: 15, path: 'C:/synthetic/player.db' },
    airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
  };
  const identity: CareerIdentity = { careerId: 'c', factionId: SALTWATER.id, mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 };
  const run = (over: Partial<PublicRunState> = {}): PublicRunState => ({
    active: null,
    status: null,
    liveDistanceNm: null,
    lastDebrief: null,
    lastCrash: null,
    career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 5, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 1 },
    tutorial: null,
    mission: null,
    modifierStatus: null,
    modifierExplainer: null,
    divertCall: null,
    templateCall: null,
    templateChecklist: null,
    radarStatus: null,
    ...over,
  });
  const debrief: Debrief = {
    jobId: 'job-0',
    originCode: 'ZZOR',
    destinationCode: 'ZZDS',
    completedAtMs: 2_000,
    baseXp: 30,
    rows: [{ kind: 'base', xp: 30 }],
    totalXp: 30,
    cashUsd: 100,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 100,
    levelUp: null,
    aircraftWear: null,
  };

  it('no call: nothing rendered', () => {
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run()} />);
    expect(html).not.toContain('incoming-call');
  });

  it('a ringing call renders with the career faction\'s handler, alongside an open debrief', () => {
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run({ divertCall: RINGING, lastDebrief: debrief })} />);
    expect(html).toContain(`aria-label="${RUN_TEXT.debrief.label}"`);
    expect(html).toMatch(/class="incoming-call ringing"/);
    expect(html).toContain(esc(DIVERT_TEXT.caller(SALTWATER.handlerName)));
  });

  it('an answered call shows ACCEPT / DECLINE', () => {
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run({ divertCall: ANSWERED })} />);
    expect(html).toMatch(/class="incoming-call answered"/);
    expect(html).toContain(DIVERT_TEXT.accept);
  });
});

describe('the debrief divert row (cash side; XP rows unchanged)', () => {
  it('shows the original destination, ×1.15 and the cash it added; no row without a divert', () => {
    const base: Debrief = {
      jobId: 'job-1',
      originCode: 'ZZOR',
      destinationCode: 'ZZNW',
      completedAtMs: 2_000,
      baseXp: 30,
      rows: [{ kind: 'base', xp: 30 }],
      totalXp: 30,
      cashUsd: 736,
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 736,
      levelUp: null,
      aircraftWear: null,
    };
    const html = renderToString(<DebriefPanel debrief={{ ...base, divert: { originalDestinationCode: 'ZZDS', cashMultiplier: 1.15, basePayoutUsd: 640, cashUsd: 96 } }} />);
    expect(html).toContain('debrief-divert');
    expect(html).toContain(DIVERT_TEXT.debriefRow);
    expect(html).toContain(esc(DIVERT_TEXT.debriefDetail('ZZDS', `${RUN_TEXT.units.multiplier}1.15`)));
    expect(html).toContain('+$96');
    expect(renderToString(<DebriefPanel debrief={base} />)).not.toContain('debrief-divert');
  });
});
