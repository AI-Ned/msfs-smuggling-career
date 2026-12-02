import { CREWS_APP_TEXT, FACTIONS, LOAN_TEXT, REWARD_CARD_TEXT, RUN_TEXT, TABLET_TEXT } from '@smuggler/content';
import type { AppInfo, CareerIdentity, CrashReport, Debrief, HeldCardView, RewardCardOffer, RewardCardsState, PublicRunState } from '@smuggler/shared';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { pickPanelOffer, RewardCardPanel } from '../../src/renderer/src/cards/RewardCardPanel';
import { RewardCardsApp, UseConfirm } from '../../src/renderer/src/cards/RewardCardsApp';
import { TabletTab } from '../../src/renderer/src/tablet/TabletTab';
import { CrashPanel } from '../../src/renderer/src/run/CrashPanel';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M2 reward cards: the pick-1-of-3 panel and the held cards on the
// Tablet. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const OFFER: RewardCardOffer = {
  id: 'job-1@1000',
  jobId: 'job-1',
  level: 4,
  offeredAtMs: 2_000,
  cards: [
    { cardId: 'pocket-money', rarity: 'common', kind: 'immediate', effect: 'smallCash', cashUsd: 98 },
    { cardId: 'pink-slip', rarity: 'legendary', kind: 'saved', effect: 'freeAircraft', maxClass: 1 },
    { cardId: 'double-down', rarity: 'rare', kind: 'waiting', effect: 'payoutMultiplier' },
  ],
};

describe('RewardCardPanel (pick 1 of 3)', () => {
  it('shows the three cards with name, rarity, kind, rules line and a pick button each', () => {
    const html = renderToString(<RewardCardPanel offer={OFFER} onPick={() => {}} />);
    expect(html).toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
    expect(html).toContain(REWARD_CARD_TEXT.heading);
    for (const name of ['Pocket Money', 'Pink Slip', 'Double Down']) expect(html).toContain(name);
    expect(html).toContain(REWARD_CARD_TEXT.rarity.legendary);
    expect(html).toContain(REWARD_CARD_TEXT.kind.waiting);
    expect(html).toContain(esc(REWARD_CARD_TEXT.effects.smallCash('$98')));
    expect(html).toContain(REWARD_CARD_TEXT.effects.freeAircraft('Class 1 · Light Single'));
    expect(html).toContain(REWARD_CARD_TEXT.effects.payoutMultiplier('×2'));
    expect(html.split(REWARD_CARD_TEXT.pick).length - 1).toBe(3);
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });

  it('buttons are disabled without a handler or while a pick is on its way; a refusal shows its reason', () => {
    expect(renderToString(<RewardCardPanel offer={OFFER} />)).toMatch(/<button[^>]*disabled=""/);
    expect(renderToString(<RewardCardPanel offer={OFFER} onPick={() => {}} busy />)).toMatch(/<button[^>]*disabled=""/);
    expect(renderToString(<RewardCardPanel offer={OFFER} onPick={() => {}} failure="noOffer" />)).toContain(REWARD_CARD_TEXT.failure.noOffer);
  });
});

describe('the App shows the pick panel after the debrief is closed (and after a restart)', () => {
  const info: AppInfo = {
    version: '0.0.0',
    userDataPath: 'C:/synthetic',
    db: { ok: true, schemaVersion: 10, path: 'C:/synthetic/player.db' },
    airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
  };
  const identity: CareerIdentity = { careerId: 'c', factionId: FACTIONS[0].id, mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 };
  const run = (over: Partial<PublicRunState> = {}): PublicRunState => ({
    active: null,
    status: null,
    liveDistanceNm: null,
    lastDebrief: null,
    lastCrash: null,
    career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 4, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 1 },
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

  it('no debrief showing (a restart drops it): the open offer is shown', () => {
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run()} initialCards={{ offers: [OFFER], held: [] }} />);
    expect(html).toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
  });

  it('while the debrief is showing, the debrief comes first (the cards wait for CONTINUE)', () => {
    const debrief = {
      jobId: 'job-1',
      originCode: 'ZZOR',
      destinationCode: 'ZZDS',
      completedAtMs: 2_000,
      baseXp: 30,
      rows: [{ kind: 'base' as const, xp: 30 }],
      totalXp: 30,
      cashUsd: 100,
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 100,
      levelUp: null,
      aircraftWear: null,
    };
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run({ lastDebrief: debrief })} initialCards={{ offers: [OFFER], held: [] }} />);
    expect(html).toContain(`aria-label="${RUN_TEXT.debrief.label}"`);
    expect(html).not.toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
  });

  it('no offer: no panel', () => {
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run()} initialCards={{ offers: [], held: [] }} />);
    expect(html).not.toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
  });
});

describe('M2 5c: the Tablet Reward Cards app', () => {
  const base = { useBlocked: null, trigger: null, actsFromNextRun: false } as const;
  const grease: HeldCardView = {
    ...base,
    id: 'o#grease-monkey',
    cardId: 'grease-monkey',
    kind: 'saved',
    effect: 'repairFleet',
    pickedAtMs: 1,
    repairs: [{ ownedAircraftId: 'a1', name: 'Cessna 152', locationCode: 'ZZOR', condition: { engine: 40, gear: 75, airframe: 100 } }],
  };
  const slip: HeldCardView = {
    ...base,
    id: 'o#pink-slip',
    cardId: 'pink-slip',
    kind: 'saved',
    effect: 'freeAircraft',
    pickedAtMs: 1,
    maxClass: 1,
    parkAtCode: 'ZZOR',
    choices: [{ catalogId: 'cessna-172', name: 'Cessna 172', class: 1, priceUsd: 1 }],
  };
  const ledger: HeldCardView = {
    ...base,
    id: 'o#burned-ledger',
    cardId: 'burned-ledger',
    kind: 'saved',
    effect: 'wipeDebts',
    pickedAtMs: 1,
    debtUsd: 800,
    loanId: 'loan-x',
    wipe: { debtUsd: 500, loan: { id: 'loan-x', remainingUsd: 1_150 } },
  };
  const blockedLedger: HeldCardView = { ...ledger, id: 'o2#burned-ledger', useBlocked: 'nothingToWipe', wipe: { debtUsd: 0, loan: null } };
  const doubleDown: HeldCardView = { ...base, id: 'o#double-down', cardId: 'double-down', kind: 'waiting', effect: 'payoutMultiplier', pickedAtMs: 1, trigger: 'nextCompletedJob' };
  const angel: HeldCardView = { ...base, id: 'o#guardian-angel', cardId: 'guardian-angel', kind: 'waiting', effect: 'noCrashCargoPenalty', pickedAtMs: 1, trigger: 'nextCrashCargoPenalty', actsFromNextRun: true };
  const fixer: HeldCardView = { ...base, id: 'o#fixers-favour', cardId: 'fixers-favour', kind: 'waiting', effect: 'noRentalDamageFee', pickedAtMs: 1, trigger: 'nextRentalDamageFee' };
  const phone: HeldCardView = { ...base, id: 'o#busy-phone', cardId: 'busy-phone', kind: 'waiting', effect: 'boardSize', pickedAtMs: 1, trigger: 'nextBoard' };
  const benefactor: HeldCardView = { ...base, id: 'o#the-benefactor', cardId: 'the-benefactor', kind: 'permanent', effect: 'cashBonus', pickedAtMs: 1 };
  const full: RewardCardsState = { offers: [], held: [grease, slip, ledger, doubleDown, angel, fixer, phone, benefactor] };
  const t = REWARD_CARD_TEXT.tablet;

  it('the Tablet switcher shows Loan, Reward Cards, (M7) Finances and Safehouses and (M9) Ranks, Network and Crews; the Loan app is first; the Reward Cards app can be shown', () => {
    const loan = renderToString(<TabletTab api={undefined} factionId={FACTIONS[0].id} />);
    expect(loan).toContain(`aria-label="${TABLET_TEXT.switcherLabel}"`);
    expect(loan).toContain(`>${TABLET_TEXT.apps.loan}<`);
    expect(loan).toContain(`>${TABLET_TEXT.apps.rewardCards}<`);
    expect(loan).toContain('>Finances<');
    expect(loan).toContain('>Safehouses<');
    expect(loan).toContain(`>${TABLET_TEXT.apps.ranks}<`);
    expect(loan).toContain(`>${TABLET_TEXT.apps.network}<`);
    expect(loan).toContain(`>${CREWS_APP_TEXT.appLabel}<`);
    expect(loan.match(/<nav[^>]*>.*?<\/nav>/)![0].split('<button').length - 1).toBe(7);
    expect(loan).toContain(`aria-label="${LOAN_TEXT.appLabel}"`);
    expect(loan).not.toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
    const cards = renderToString(<TabletTab api={undefined} factionId={FACTIONS[0].id} initialApp="rewardCards" />);
    expect(cards).toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
    expect(cards).not.toContain(`aria-label="${LOAN_TEXT.appLabel}"`);
  });

  it('saved, waiting and permanent groups render with name, rarity, rules line, bound values and triggers', () => {
    const html = renderToString(<RewardCardsApp state={full} onUse={() => {}} />);
    for (const heading of [t.saved, t.waiting, t.permanent]) expect(html).toContain(heading);
    for (const name of ['Grease Monkey', 'Pink Slip', 'Burned Ledger', 'Double Down', 'Guardian Angel', 'Busy Phone', 'The Benefactor']) expect(html).toContain(esc(name));
    expect(html).toContain(REWARD_CARD_TEXT.rarity.legendary);
    expect(html).toContain(REWARD_CARD_TEXT.effects.repairFleet());
    expect(html).toContain(REWARD_CARD_TEXT.effects.payoutMultiplier('×2'));
    expect(html).toContain(REWARD_CARD_TEXT.effects.boardSize(8));
    expect(html).toContain(t.bound.maxClass('Class 1 · Light Single'));
    expect(html).toContain(t.bound.debt('$800'));
    expect(html).toContain(t.bound.loan('loan-x'));
    for (const k of ['nextCompletedJob', 'nextCrashCargoPenalty', 'nextRentalDamageFee', 'nextBoard'] as const) expect(html).toContain(t.trigger[k]);
    expect(html).toContain(t.permanentNote(1));
    expect(html.split(`>${t.use}<`).length - 1).toBe(3);
  });

  it('the picked-after-accept flag renders only on the flagged card', () => {
    const html = renderToString(<RewardCardsApp state={full} />);
    expect(html.split(esc(t.fromNextJob)).length - 1).toBe(1);
    expect(renderToString(<RewardCardsApp state={{ offers: [], held: [doubleDown] }} />)).not.toContain(esc(t.fromNextJob));
  });

  it('USE needs a confirmation: no dialog until asked; the dialog states exactly what will happen', () => {
    expect(renderToString(<RewardCardsApp state={full} onUse={() => {}} />)).not.toContain(`aria-label="${t.confirm.label}"`);
    const repair = renderToString(<RewardCardsApp state={full} onUse={() => {}} initialConfirm={{ heldId: grease.id }} />);
    expect(repair).toContain(`aria-label="${t.confirm.label}"`);
    expect(repair).toContain(esc(t.confirm.repairRow('Cessna 152', 'ZZOR', '40%', '75%', '100%')));
    const free = renderToString(<RewardCardsApp state={full} onUse={() => {}} initialConfirm={{ heldId: slip.id, catalogId: 'cessna-172' }} />);
    expect(free).toContain(esc(t.confirm.freeAircraft('Cessna 172', 'Class 1 · Light Single', 'ZZOR')));
    const wipe = renderToString(<RewardCardsApp state={full} onUse={() => {}} initialConfirm={{ heldId: ledger.id }} />);
    expect(wipe).toContain(t.confirm.wipeDebt('$500'));
    expect(wipe).toContain(t.confirm.wipeLoan('loan-x', '$1,150'));
    // Pink Slip without a chosen aircraft: no dialog (nothing to state).
    expect(renderToString(<RewardCardsApp state={full} onUse={() => {}} initialConfirm={{ heldId: slip.id }} />)).not.toContain(`aria-label="${t.confirm.label}"`);
  });

  it('in the confirmation, CANCEL does nothing (onUse never called); USE IT calls onUse once with the card and aircraft', () => {
    const onUse = vi.fn();
    const onCancel = vi.fn();
    const tree = UseConfirm({ card: slip, choice: slip.choices![0]!, onConfirm: () => onUse(slip.id, 'cessna-172'), onCancel });
    buttonByText(tree, t.confirm.cancel).props.onClick();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onUse).not.toHaveBeenCalled();
    buttonByText(tree, t.confirm.confirm).props.onClick();
    expect(onUse).toHaveBeenCalledWith(slip.id, 'cessna-172');
    expect(onUse).toHaveBeenCalledTimes(1);
  });

  it('a blocked USE is disabled with its reason; no confirmation opens for it', () => {
    const html = renderToString(<RewardCardsApp state={{ offers: [], held: [blockedLedger] }} onUse={() => {}} initialConfirm={{ heldId: blockedLedger.id }} />);
    expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${t.use}<`));
    expect(html).toContain(REWARD_CARD_TEXT.failure.nothingToWipe);
    expect(html).not.toContain(`aria-label="${t.confirm.label}"`);
    // A refusal from main shows the content failure text.
    expect(renderToString(<RewardCardsApp state={full} failure="runActive" />)).toContain(REWARD_CARD_TEXT.failure.runActive);
  });

  it('open offers: the count and PICK NOW (which calls onPickNow); none held: the empty line', () => {
    const second: RewardCardOffer = { ...OFFER, id: 'job-2@3000' };
    const html = renderToString(<RewardCardsApp state={{ offers: [OFFER, second], held: [] }} onPickNow={() => {}} />);
    expect(html).toContain(t.offers(2));
    expect(html).toContain(`>${t.pickNow}<`);
    expect(html).toContain(t.none);
    const onPickNow = vi.fn();
    buttonByText(RewardCardsApp({ state: { offers: [OFFER], held: [] }, onPickNow }), t.pickNow).props.onClick();
    expect(onPickNow).toHaveBeenCalledTimes(1);
    expect(renderToString(<RewardCardsApp state={{ offers: [], held: [] }} />)).not.toContain(t.pickNow);
  });

  it('PICK NOW reopens the OLDEST offer: LATER hides the panel until PICK NOW or a newer offer', () => {
    const second: RewardCardOffer = { ...OFFER, id: 'job-2@3000' };
    const state: RewardCardsState = { offers: [OFFER, second], held: [] };
    expect(pickPanelOffer(state, null)).toEqual({ offer: OFFER, queued: 1 });
    // LATER while job-2 was the newest: hidden.
    expect(pickPanelOffer(state, second.id)).toBeNull();
    // PICK NOW clears the deferral: the oldest offer again.
    expect(pickPanelOffer(state, null)?.offer.id).toBe(OFFER.id);
    // A newer offer after LATER: shown again (still the oldest first).
    const third: RewardCardOffer = { ...OFFER, id: 'job-3@5000' };
    expect(pickPanelOffer({ offers: [OFFER, second, third], held: [] }, second.id)?.offer.id).toBe(OFFER.id);
    expect(pickPanelOffer({ offers: [], held: [] }, null)).toBeNull();
    expect(renderToString(<RewardCardPanel offer={OFFER} onPick={() => {}} onLater={() => {}} />)).toContain(`>${REWARD_CARD_TEXT.later}<`);
    expect(renderToString(<RewardCardPanel offer={OFFER} onPick={() => {}} />)).not.toContain(`>${REWARD_CARD_TEXT.later}<`);
  });

  it('board boost: a line names the board card active on the current board', () => {
    const b = t.boardBoost;
    const size = renderToString(<RewardCardsApp state={full} boardBoost={{ extraJobs: 8, reach: false, reachRegion: null, reachJobs: 0 }} />);
    expect(size).toContain(b.extraJobs('Busy Phone', 8));
    const reach = renderToString(<RewardCardsApp state={full} boardBoost={{ extraJobs: 0, reach: true, reachRegion: { id: 'r', name: 'Gulf Coast' }, reachJobs: 2 }} />);
    expect(reach).toContain(b.reach('Long Reach', 'Gulf Coast', 2));
    expect(reach).toContain('jobs may also go to Gulf Coast');
    // No job went to the opened region: the board note's "opened, but no job" wording, not "may also go".
    const none = renderToString(<RewardCardsApp state={full} boardBoost={{ extraJobs: 0, reach: true, reachRegion: { id: 'r', name: 'Gulf Coast' }, reachJobs: 0 }} />);
    expect(none).toContain(b.reach('Long Reach', 'Gulf Coast', 0));
    expect(none).toContain('no job there fell inside range');
    expect(none).not.toContain('may also go');
    const noRegion = renderToString(<RewardCardsApp state={full} boardBoost={{ extraJobs: 0, reach: true, reachRegion: null, reachJobs: 0 }} />);
    expect(noRegion).toContain('no further region to open');
    expect(renderToString(<RewardCardsApp state={full} />)).not.toContain('active on the current board');
  });

  it('the Tablet heading renders once, above the switcher, for either app', () => {
    for (const initialApp of ['loan', 'rewardCards', 'finances', 'ranks', 'network'] as const) {
      const html = renderToString(<TabletTab api={undefined} factionId={FACTIONS[0].id} initialApp={initialApp} />);
      expect(html.split(`>${TABLET_TEXT.heading}<`).length - 1, initialApp).toBe(1);
      expect(html.indexOf(`>${TABLET_TEXT.heading}<`)).toBeLessThan(html.indexOf(TABLET_TEXT.switcherLabel));
    }
  });
});

describe('M2 5c reviewer nit: the board note for Long Reach', () => {
  const r = REWARD_CARD_TEXT.board.reach;
  it('"may also go to" only when a job went there; otherwise "opened but no job"; null region: no further region', () => {
    expect(r('Long Reach', 'Two', 3)).toContain('may also go to Two');
    expect(r('Long Reach', 'Two', 0)).not.toContain('may also go to');
    expect(r('Long Reach', 'Two', 0)).toContain('no job there fell inside range');
    expect(r('Long Reach', null, 0)).toContain('no further region');
  });
});

/** The first <button> in a React element tree whose text is `text` (SSR can't click; this calls its handler directly). */
function buttonByText(node: unknown, text: string): ReactElement<{ onClick: () => void; children?: ReactNode }> {
  const found = findButton(node, text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

function findButton(node: unknown, text: string): ReactElement<{ onClick: () => void; children?: ReactNode }> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const f = findButton(n, text);
      if (f) return f;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<{ onClick: () => void; children?: ReactNode }>;
  if (el.type === 'button' && el.props.children === text) return el;
  return findButton(el.props.children, text);
}

describe('M2 5b: the queued offers, the debrief card rows and the crash waivers', () => {
  const second: RewardCardOffer = { ...OFFER, id: 'job-2@3000', jobId: 'job-2', offeredAtMs: 3_000 };

  it('the panel shows the OLDEST offer and how many wait behind it', () => {
    const html = renderToString(<RewardCardPanel offer={OFFER} queued={2} onPick={() => {}} />);
    expect(html).toContain(REWARD_CARD_TEXT.queued(2));
    expect(renderToString(<RewardCardPanel offer={OFFER} queued={1} onPick={() => {}} />)).toContain(REWARD_CARD_TEXT.queued(1));
    expect(renderToString(<RewardCardPanel offer={OFFER} onPick={() => {}} />)).not.toContain('more card');
  });

  it('the App with two queued offers shows the first one and the "one more" line', () => {
    const info: AppInfo = {
      version: '0.0.0',
      userDataPath: 'C:/synthetic',
      db: { ok: true, schemaVersion: 10, path: 'C:/synthetic/player.db' },
      airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
    };
    const identity: CareerIdentity = { careerId: 'c', factionId: FACTIONS[0].id, mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 };
    const runState: PublicRunState = {
      active: null,
      status: null,
      liveDistanceNm: null,
      lastDebrief: null,
      lastCrash: null,
      career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 4, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 1 },
      tutorial: null,
      mission: null,
      modifierStatus: null,
      modifierExplainer: null,
      divertCall: null,
      templateCall: null,
      templateChecklist: null,
      radarStatus: null,
    };
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={runState} initialCards={{ offers: [OFFER, second], held: [] }} />);
    expect(html).toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
    expect(html).toContain(REWARD_CARD_TEXT.queued(1));
  });

  it('the debrief lists one row per card effect, and marks a forgiven grade', () => {
    const debrief: Debrief = {
      jobId: 'job-1',
      originCode: 'ZZOR',
      destinationCode: 'ZZDS',
      completedAtMs: 2_000,
      baseXp: 30,
      rows: [
        { kind: 'base', xp: 30 },
        { kind: 'landing', grade: 'butter', vsFpm: 40, bonus: 0.25, xp: 8 },
        { kind: 'fuel', grade: 'efficient', burnKg: 10, expectedKg: 15, ratio: 10 / 15, bonus: 0.05, xp: 1 },
        { kind: 'time', grade: 'slow', airborneSec: 9_000, benchmarkSec: 3_000, bonus: 0, forgivenBonus: -0.1, xp: 0 },
      ],
      totalXp: 49,
      cashUsd: 1_376,
      cardRows: [
        { effect: 'payoutMultiplier', heldId: 'a#double-down', cardId: 'double-down', multiplier: 2, cashUsd: 640 },
        { effect: 'cashBonus', heldId: 'b#the-benefactor', cardId: 'the-benefactor', share: 0.075, cashUsd: 96 },
        { effect: 'forgiveGrades', heldId: 'c#blind-eye', cardId: 'blind-eye', forgiven: [{ kind: 'time', grade: 'slow' }], xp: 3 },
        { effect: 'xpMultiplier', heldId: 'd#night-school', cardId: 'night-school', multiplier: 1.25, xp: 10 },
      ],
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 1_376,
      levelUp: null,
      aircraftWear: null,
    };
    const html = renderToString(<DebriefPanel debrief={debrief} />);
    const t = REWARD_CARD_TEXT.debrief;
    expect(html).toContain(esc(t.payoutMultiplier('Double Down', '×2')));
    expect(html).toContain(esc(t.cashBonus('The Benefactor', '7.5%')));
    expect(html).toContain(esc(t.forgiveGrades('Blind Eye', 'SLOW')));
    expect(html).toContain(esc(t.xpMultiplier('Night School', '×1.25')));
    expect(html).toContain('+$640');
    expect(html).toContain('+$96');
    expect(html).toContain(t.forgivenTag);
    expect(html.split('debrief-card').length - 1).toBe(4);
    // Without card rows: none shown.
    const { cardRows: _rows, ...plain } = debrief;
    expect(renderToString(<DebriefPanel debrief={plain} />)).not.toContain('debrief-card');
  });

  it('the crash report shows a row when Guardian Angel or Fixer\'s Favour zeroed a charge', () => {
    const crash: CrashReport = {
      jobId: 'job-1',
      originCode: 'ZZOR',
      destinationCode: 'ZZDS',
      cause: 'hardLanding',
      crashedAtMs: 1,
      distanceToDestinationNm: 0.4,
      jobFailed: true,
      tier: 1,
      payoutUsd: 640,
      crashMultiplier: 1,
      penaltyUsd: 0,
      fromCashUsd: 0,
      debtAddedUsd: 0,
      rentalDamage: { catalogId: 'cessna-152', feeUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 },
      aircraftWear: null,
      cardWaivers: [
        { effect: 'noCrashCargoPenalty', heldId: 'a#guardian-angel', cardId: 'guardian-angel', waivedUsd: 640 },
        { effect: 'noRentalDamageFee', heldId: 'b#fixers-favour', cardId: 'fixers-favour', waivedUsd: 9_000 },
      ],
    };
    const html = renderToString(<CrashPanel crash={crash} />);
    expect(html).toContain(esc(REWARD_CARD_TEXT.crash.noCrashCargoPenalty('Guardian Angel')));
    expect(html).toContain(esc(REWARD_CARD_TEXT.crash.noRentalDamageFee("Fixer's Favour")));
    expect(html).toContain('$9,000');
    const { cardWaivers: _waivers, ...plain } = crash;
    expect(renderToString(<CrashPanel crash={plain} />)).not.toContain('debrief-card');
  });
});

describe('the lab card (Graveyard Shift, M7) on the Tablet', () => {
  const shift: HeldCardView = {
    id: 'job-9@9#graveyard-shift',
    cardId: 'graveyard-shift',
    kind: 'saved',
    effect: 'finishLabBatches',
    pickedAtMs: 9_000,
    useBlocked: null,
    trigger: null,
    actsFromNextRun: false,
    labBatches: [
      { labId: 'lab-1', code: 'ZLAB', labName: 'Grow Room', productId: 't1-herb-bales', productName: 'Herb Bales', units: 4, upkeepUsd: 240 },
      { labId: 'lab-2', code: 'ZLB2', labName: 'Powder Kitchen', productId: 't3-bulk-bricks', productName: 'Bulk Powder Bricks', units: 1, upkeepUsd: 1_600 },
    ],
  };

  it('shows its name and rules line; the USE preview lists each running lab’s units and upkeep', () => {
    const t = REWARD_CARD_TEXT.tablet;
    const html = renderToString(<RewardCardsApp state={{ offers: [], held: [shift] }} onUse={() => {}} initialConfirm={{ heldId: shift.id }} />);
    expect(html).toContain('Graveyard Shift');
    expect(html).toContain(esc(REWARD_CARD_TEXT.effects.finishLabBatches()));
    expect(html).toContain(`aria-label="${t.confirm.label}"`);
    expect(html).toContain(esc(t.confirm.labIntro));
    expect(html).toContain(esc(t.confirm.labRow('Grow Room', 'ZLAB', 4, 'Herb Bales', '$240')));
    expect(html).toContain(esc(t.confirm.labRow('Powder Kitchen', 'ZLB2', 1, 'Bulk Powder Bricks', '$1,600')));
    expect(html).toContain(esc(t.confirm.labFresh));
  });

  it('with no running lab, USE is disabled with the reason and no preview opens', () => {
    const blocked: HeldCardView = { ...shift, useBlocked: 'noRunningLabs', labBatches: [] };
    const html = renderToString(<RewardCardsApp state={{ offers: [], held: [blocked] }} onUse={() => {}} initialConfirm={{ heldId: blocked.id }} />);
    expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${REWARD_CARD_TEXT.tablet.use}<`));
    expect(html).toContain(esc(REWARD_CARD_TEXT.failure.noRunningLabs));
    expect(html).not.toContain(`aria-label="${REWARD_CARD_TEXT.tablet.confirm.label}"`);
  });
});
