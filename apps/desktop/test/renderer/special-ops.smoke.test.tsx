import { SPECIAL_OPS_TEXT, TEMPLATE_TEXT } from '@smuggler/content';
import type { PublicActiveRun, PublicRunState, SpecialOpOfferView, SpecialOpsState, TemplateChecklistView } from '@smuggler/shared';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SpecialOpsPanel, specialOpFailureText } from '../../src/renderer/src/missions/SpecialOpsPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for the M3 task 2c patron special
// operations: the offer panel (ACCEPT NOW / NOT NOW) and the failed-operation banner hint. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const OFFER: SpecialOpOfferView = {
  templateId: 'synthetic-op1',
  name: 'Operation Synthetic Kite',
  opNumber: 1,
  level: 3,
  pitch: 'Synthetic pitch for KITE. Fly over the marker, then land.',
  origin: { code: 'ZZOR', name: 'Example Origin' },
  destinationCode: 'ZZDS',
  tier: 1,
  requiredClass: 1,
  cargoKg: 60,
  commodityId: 't1-herb-bales',
  payoutUsd: 4800,
  xp: 200,
  stepCount: 3,
  offeredAtMs: 1,
};
const OFFER2: SpecialOpOfferView = { ...OFFER, templateId: 'synthetic-op2', name: 'Operation Synthetic Vigil', pitch: 'Second synthetic pitch. Hold over the lake.', opNumber: 2, level: 6, payoutUsd: 9500, xp: 500, stepCount: 5 };
const STATE: SpecialOpsState = { offers: [OFFER, OFFER2] };

type Clickable = ReactElement<{ className?: string; onClick?: () => void; disabled?: boolean; children?: ReactNode }>;

/** Every <button> in an element tree; function components (none use hooks) are called with their props. */
function buttons(node: ReactNode): Clickable[] {
  if (Array.isArray(node)) return node.flatMap((n: ReactNode) => buttons(n));
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (el.type === 'button') return [el as Clickable];
  if (typeof el.type === 'function') return buttons((el.type as (p: unknown) => ReactNode)(el.props));
  return buttons(el.props.children);
}
const labelled = (bs: Clickable[], text: string) => bs.filter((b) => b.props.children === text);

describe('the offer panel above the board', () => {
  it('each offer: its number, name, pitch, facts, reward, ACCEPT NOW and NOT NOW', () => {
    const html = renderToString(<SpecialOpsPanel state={STATE} onAccept={() => {}} onNotNow={() => {}} />);
    expect(html).toContain(`aria-label="${SPECIAL_OPS_TEXT.label}"`);
    expect(html).toContain(SPECIAL_OPS_TEXT.heading);
    expect(html).toContain(SPECIAL_OPS_TEXT.opNumber(1));
    expect(html).toContain(SPECIAL_OPS_TEXT.opNumber(2));
    expect(html).toContain(esc(OFFER.name));
    expect(html).toContain(esc(OFFER.pitch));
    expect(html).toContain(SPECIAL_OPS_TEXT.destination('ZZDS'));
    expect(html).toContain(SPECIAL_OPS_TEXT.reward('$4,800', '200 XP'));
    expect(html.match(new RegExp(SPECIAL_OPS_TEXT.acceptNow, 'g'))).toHaveLength(2);
    expect(html.match(new RegExp(SPECIAL_OPS_TEXT.notNow, 'g'))).toHaveLength(2);
    expect(html).not.toMatch(/undefined|NaN/);
  });

  it('ACCEPT NOW and NOT NOW call their handlers with the offer id', () => {
    const onAccept = vi.fn();
    const onNotNow = vi.fn();
    const bs = buttons(SpecialOpsPanel({ state: { offers: [OFFER] }, onAccept, onNotNow }));
    labelled(bs, SPECIAL_OPS_TEXT.acceptNow)[0]!.props.onClick!();
    labelled(bs, SPECIAL_OPS_TEXT.notNow)[0]!.props.onClick!();
    expect(onAccept).toHaveBeenCalledWith('synthetic-op1');
    expect(onNotNow).toHaveBeenCalledWith('synthetic-op1');
  });

  it('after NOT NOW the offer stays, folded to one line with DETAILS and ACCEPT NOW', () => {
    const onShow = vi.fn();
    const html = renderToString(<SpecialOpsPanel state={STATE} deferred={new Set(['synthetic-op1'])} onAccept={() => {}} onNotNow={() => {}} onShow={onShow} />);
    expect(html).toContain(esc(OFFER.name));
    expect(html).not.toContain(esc(OFFER.pitch));
    expect(html).toContain(esc(OFFER2.pitch));
    expect(html.match(/special-op-compact/g)).toHaveLength(1);
    expect(html).toContain(SPECIAL_OPS_TEXT.show);
    const bs = buttons(SpecialOpsPanel({ state: STATE, deferred: new Set(['synthetic-op1']), onAccept: () => {}, onShow }));
    labelled(bs, SPECIAL_OPS_TEXT.show)[0]!.props.onClick!();
    expect(onShow).toHaveBeenCalledWith('synthetic-op1');
    // Both offers can still be accepted.
    expect(labelled(bs, SPECIAL_OPS_TEXT.acceptNow)).toHaveLength(2);
  });

  it('while a run is active ACCEPT NOW is disabled and says why', () => {
    const bs = buttons(SpecialOpsPanel({ state: { offers: [OFFER] }, runActive: true, onAccept: () => {}, onNotNow: () => {} }));
    expect(labelled(bs, SPECIAL_OPS_TEXT.acceptNow)[0]!.props.disabled).toBe(true);
    expect(renderToString(<SpecialOpsPanel state={{ offers: [OFFER] }} runActive onAccept={() => {}} />)).toContain(esc(SPECIAL_OPS_TEXT.runActive));
  });

  it('a WRONG LOCATION answer shows the distance with ACCEPT ANYWAY and CANCEL', () => {
    const onAcceptAnyway = vi.fn();
    const html = renderToString(<SpecialOpsPanel state={{ offers: [OFFER] }} pending={{ templateId: 'synthetic-op1', distanceNm: 42.4 }} onAcceptAnyway={onAcceptAnyway} onCancelPending={() => {}} />);
    expect(html).toContain(esc(SPECIAL_OPS_TEXT.wrongLocation('ZZOR', '42 nm')));
    const bs = buttons(SpecialOpsPanel({ state: { offers: [OFFER] }, pending: { templateId: 'synthetic-op1', distanceNm: 42.4 }, onAcceptAnyway, onCancelPending: () => {} }));
    labelled(bs, SPECIAL_OPS_TEXT.acceptAnyway)[0]!.props.onClick!();
    expect(onAcceptAnyway).toHaveBeenCalledWith('synthetic-op1');
  });

  it('nothing on offer: nothing rendered; a refusal reads as "not on offer"', () => {
    expect(renderToString(<SpecialOpsPanel state={{ offers: [] }} />)).toBe('');
    expect(renderToString(<SpecialOpsPanel state={null} />)).toBe('');
    expect(specialOpFailureText('jobNotFound')).toBe(SPECIAL_OPS_TEXT.notOffered);
  });
});

describe('the failed-operation hint on the banner (nit 4)', () => {
  const ACTIVE = {
    job: {
      id: 'op-synthetic',
      slot: 0,
      starter: false,
      tier: 1,
      commodityId: 't1-herb-bales',
      cargoKg: 60,
      requiredClass: 1,
      origin: { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 },
      destination: { ident: 'ZZDS', code: 'ZZDS', name: 'Example Dest', latDeg: 35.5, lonDeg: -100 },
      distanceNm: 40,
      payoutUsd: 4800,
      xp: 200,
      payVariance: 1,
      validation: 'notValidated',
    },
    acceptedAtMs: 0,
    forced: false,
    status: 'airborne',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: 1,
  } satisfies PublicActiveRun;
  const CHECKLIST: TemplateChecklistView = {
    templateId: 'synthetic-op1',
    name: 'Operation Synthetic Kite',
    failed: null,
    steps: [
      { kind: 'depart', status: 'done', place: 'ZZOR', radiusNm: null, minAglFt: null, maxAglFt: null, holdSec: null, distanceNm: null, heldSec: null },
      { kind: 'land', status: 'current', place: 'ZZDS', radiusNm: null, minAglFt: null, maxAglFt: null, holdSec: null, distanceNm: null, heldSec: null },
    ],
  };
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

  it('a failed operation shows "Operation failed: land or abandon" on the banner', () => {
    const html = renderToString(<RunBanner state={{ ...RUN, templateChecklist: { ...CHECKLIST, failed: 'callDeclined' } }} onAbandon={() => {}} />);
    expect(html).toContain('run-op-failed');
    expect(html).toContain(TEMPLATE_TEXT.bannerFailed);
    expect(TEMPLATE_TEXT.bannerFailed).toBe('Operation failed: land or abandon');
  });

  it('a running operation shows no such hint', () => {
    expect(renderToString(<RunBanner state={RUN} onAbandon={() => {}} />)).not.toContain(TEMPLATE_TEXT.bannerFailed);
  });
});
