import { DIVERT_TEXT, TEMPLATE_TEXT } from '@smuggler/content';
import type { PublicActiveRun, BoardJob, Debrief, PublicRunState, TemplateCallView, TemplateChecklistView, TemplateStepView } from '@smuggler/shared';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { IncomingCall } from '../../src/renderer/src/pager/IncomingCall';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel } from '../../src/renderer/src/run/MissionDetailsPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';
import { templateStepLabel, templateStepProgress } from '../../src/renderer/src/run/TemplateChecklist';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, missionDetailsOf } from '@smuggler/engine';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for the M3 task 2b scripted
// operations: the banner's step checklist, Mission Details' step list, the template call and the
// debrief's operation line. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const step = (over: Partial<TemplateStepView> & Pick<TemplateStepView, 'kind' | 'status'>): TemplateStepView => ({
  place: null,
  radiusNm: null,
  minAglFt: null,
  maxAglFt: null,
  holdSec: null,
  distanceNm: null,
  heldSec: null,
  ...over,
});

const CHECKLIST: TemplateChecklistView = {
  templateId: 'example-sweep',
  name: 'Operation Test Pattern',
  failed: null,
  steps: [
    step({ kind: 'depart', status: 'done', place: 'ZZOR' }),
    step({ kind: 'overfly', status: 'done', place: 'ZZWP', radiusNm: 2, maxAglFt: 3000 }),
    step({ kind: 'hold', status: 'current', place: 'ZZWP', radiusNm: 3, holdSec: 120, heldSec: 65.4, distanceNm: 0.8 }),
    step({ kind: 'call', status: 'pending' }),
    step({ kind: 'reveal', status: 'pending' }),
    step({ kind: 'land', status: 'pending', place: 'ZZCV' }),
  ],
};

const JOB: BoardJob = {
  id: 'op-example-sweep',
  slot: 0,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 },
  destination: { ident: 'ZZCV', code: 'ZZCV', name: 'Example Cover', latDeg: 35.5, lonDeg: -100 },
  distanceNm: 40,
  payoutUsd: 2500,
  xp: 600,
  payVariance: 1,
  validation: 'notValidated',
};

const ACTIVE: PublicActiveRun = { job: JOB, acceptedAtMs: 0, forced: false, status: 'airborne', crashed: false, stopsEnRoute: 0, firstTakeoffAtMs: 1 };

const RUN: PublicRunState = {
  active: ACTIVE,
  status: 'airborne',
  liveDistanceNm: 30,
  lastDebrief: null,
  lastCrash: null,
  career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 3, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 60 },
  tutorial: null,
  mission: null,
  modifierStatus: null,
  modifierExplainer: null,
  divertCall: null,
  templateCall: null,
  templateChecklist: CHECKLIST,
  radarStatus: null,
};

describe('the banner step checklist', () => {
  it('lists every step with its status, the current step with its live hold progress; the reveal stays unnamed', () => {
    const html = renderToString(<RunBanner state={RUN} onAbandon={() => {}} />);
    expect(html).toContain(`aria-label="${TEMPLATE_TEXT.checklistLabel}"`);
    expect(html).toContain(esc(CHECKLIST.name));
    expect(html.match(/class="op-step op-done"/g)).toHaveLength(2);
    expect(html.match(/class="op-step op-current"/g)).toHaveLength(1);
    expect(html.match(/class="op-step op-pending"/g)).toHaveLength(3);
    expect(html).toContain(TEMPLATE_TEXT.steps.depart('ZZOR'));
    expect(html).toContain(TEMPLATE_TEXT.steps.overflyBand('ZZWP', '2 nm', TEMPLATE_TEXT.bandBelow('3,000 ft')));
    expect(html).toContain(TEMPLATE_TEXT.steps.hold('ZZWP', '3 nm', '2 min'));
    expect(html).toContain(TEMPLATE_TEXT.progressHold('1:05', '2:00'));
    expect(html).toContain(TEMPLATE_TEXT.steps.reveal);
    expect(html).toContain(TEMPLATE_TEXT.steps.land('ZZCV'));
    expect(html).not.toMatch(/undefined|NaN/);
  });

  it('before the hold starts counting, the current step shows its distance; a revealed step names its field', () => {
    expect(templateStepProgress(step({ kind: 'overfly', status: 'current', place: 'ZZWP', radiusNm: 2, distanceNm: 4.26 }))).toBe(TEMPLATE_TEXT.progressDistance('4.3 nm'));
    expect(templateStepProgress(step({ kind: 'hold', status: 'pending', heldSec: 10, holdSec: 60 }))).toBeNull();
    expect(templateStepLabel(step({ kind: 'reveal', status: 'done', place: 'ZZRV' }))).toBe(TEMPLATE_TEXT.steps.revealed('ZZRV'));
  });

  it('a failed operation marks the step and says why and what to do', () => {
    const failed: TemplateChecklistView = { ...CHECKLIST, failed: 'leftHoldArea', steps: CHECKLIST.steps.map((s) => (s.status === 'current' ? { ...s, status: 'failed' as const } : s)) };
    const html = renderToString(<RunBanner state={{ ...RUN, templateChecklist: failed }} />);
    expect(html).toMatch(/class="op-step op-failed"/);
    expect(html).toContain(TEMPLATE_TEXT.failed.leftHoldArea);
    expect(html).toContain(TEMPLATE_TEXT.failedHint);
  });

  it('no operation: no checklist', () => {
    expect(renderToString(<RunBanner state={{ ...RUN, templateChecklist: null }} />)).not.toContain('op-checklist');
  });
});

describe('Mission Details lists the operation steps', () => {
  it('a heading with the operation name and the steps, no live progress', () => {
    const base = missionDetailsOf(ACTIVE, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    const steps = CHECKLIST.steps.map((s) => ({ ...s, distanceNm: null, heldSec: null }));
    const html = renderToString(<MissionDetailsPanel mission={{ ...base, template: { name: CHECKLIST.name, steps } }} onClose={() => {}} />);
    expect(html).toContain(esc(TEMPLATE_TEXT.missionHeading(CHECKLIST.name)));
    expect(html).toContain(TEMPLATE_TEXT.steps.hold('ZZWP', '3 nm', '2 min'));
    expect(html).not.toContain('op-progress');
    expect(renderToString(<MissionDetailsPanel mission={base} onClose={() => {}} />)).not.toContain('op-checklist');
  });
});

/** Every <button> in a rendered element tree (function components are called; IncomingCall uses no hooks). */
function buttons(node: ReactNode): ReactElement<{ className?: string; onClick?: () => void }>[] {
  if (Array.isArray(node)) return node.flatMap((n: ReactNode) => buttons(n));
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<{ children?: ReactNode; className?: string; onClick?: () => void }>;
  if (el.type === 'button') return [el];
  return buttons(el.props.children);
}

describe('the template call (INCOMING CALL)', () => {
  const CALL: TemplateCallView = { source: 'template', offerId: 'op@0#step3', status: 'ringing', mode: 'acceptDecline', operation: CHECKLIST.name, line: 'Synthetic operation line.' };

  it('rings like a divert call: INCOMING CALL and ANSWER only', () => {
    const html = renderToString(<IncomingCall call={CALL} factionId={null} onAnswer={() => {}} />);
    expect(html).toMatch(/class="incoming-call ringing"/);
    expect(html).toContain(DIVERT_TEXT.answer);
    expect(html).not.toContain('Synthetic operation line.');
  });

  it('answered, accept/decline: the operation, the line, ACCEPT and DECLINE; the buttons call their handlers', () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    const answered = { ...CALL, status: 'answered' as const };
    const html = renderToString(<IncomingCall call={answered} factionId={null} onAccept={onAccept} onDecline={onDecline} />);
    expect(html).toMatch(/class="incoming-call answered op-call"/);
    expect(html).toContain(esc(CHECKLIST.name));
    expect(html).toContain('Synthetic operation line.');
    expect(html).toContain(esc(TEMPLATE_TEXT.callDeclineTitle));
    const tree = IncomingCall({ call: answered, factionId: null, onAccept, onDecline });
    const bs = buttons(tree);
    expect(bs.map((b) => b.props.className)).toEqual(['incoming-call-accept', 'incoming-call-decline']);
    bs[0]!.props.onClick?.();
    bs[1]!.props.onClick?.();
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it('answered, info: only OK', () => {
    const tree = IncomingCall({ call: { ...CALL, status: 'answered', mode: 'info' }, factionId: null, onAccept: () => {} });
    const bs = buttons(tree);
    expect(bs.map((b) => b.props.className)).toEqual(['incoming-call-accept']);
    expect(renderToString(<IncomingCall call={{ ...CALL, status: 'answered', mode: 'info' }} factionId={null} onAccept={() => {}} />)).toContain(`>${TEMPLATE_TEXT.callOk}<`);
  });
});

describe('the debrief operation line', () => {
  const base: Debrief = {
    jobId: 'op-example-sweep',
    originCode: 'ZZOR',
    destinationCode: 'ZZRV',
    completedAtMs: 1,
    baseXp: 600,
    rows: [],
    totalXp: 0,
    cashUsd: 0,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 0,
    levelUp: null,
    aircraftWear: null,
  };

  it('failed: the operation, the reason and "no payout, no XP"', () => {
    const html = renderToString(<DebriefPanel debrief={{ ...base, template: { templateId: 'x', name: CHECKLIST.name, completed: false, failReason: 'stepsMissing', stepsDone: 2, stepsTotal: 6 } }} />);
    expect(html).toContain(esc(TEMPLATE_TEXT.debriefFailed(CHECKLIST.name)));
    expect(html).toContain(TEMPLATE_TEXT.failed.stepsMissing);
    expect(html).toContain(TEMPLATE_TEXT.debriefFailedDetail);
  });

  it('completed: the operation name; no line on a plain run', () => {
    const html = renderToString(<DebriefPanel debrief={{ ...base, template: { templateId: 'x', name: CHECKLIST.name, completed: true, failReason: null, stepsDone: 6, stepsTotal: 6 } }} />);
    expect(html).toContain(esc(TEMPLATE_TEXT.debriefCompleted(CHECKLIST.name)));
    expect(renderToString(<DebriefPanel debrief={base} />)).not.toContain('debrief-op');
  });
});
