import { FACTIONS, PAGER_TEXT, REWARD_CARD_TEXT, RUN_TEXT } from '@smuggler/content';
import type { AppInfo, CareerIdentity, PagerState, RewardCardOffer, PublicRunState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { Pager, pagerAutoOpen } from '../../src/renderer/src/pager/Pager';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M2 handler pager. All data SYNTHETIC. The stacking (z-index) check
// reads styles.css under Node: test/main/pager-styles.test.ts.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const SALTWATER = FACTIONS[0];

const STATE: PagerState = {
  messages: [
    { id: 3, atMs: 3_000, event: 'jobCompleted', factionId: SALTWATER.id, text: 'Synthetic newest line.', read: false },
    { id: 2, atMs: 2_000, event: 'runAccepted', factionId: null, text: 'Synthetic generic line.', read: false },
    { id: 1, atMs: 1_000, event: 'welcome', factionId: SALTWATER.id, text: 'Synthetic oldest line.', read: true },
  ],
  unreadCount: 2,
};

describe('Pager (bottom right, collapsible, unread badge)', () => {
  it('collapsed: the PAGER button with the unread badge, no message list', () => {
    const html = renderToString(<Pager state={STATE} open={false} underModal={false} onToggle={() => {}} />);
    expect(html).toContain(`aria-label="${PAGER_TEXT.label}"`);
    expect(html).toMatch(/class="pager collapsed"/);
    expect(html).toContain(PAGER_TEXT.button);
    expect(html).toContain(`aria-label="${PAGER_TEXT.unread(2)}"`);
    expect(html).toMatch(/class="pager-badge"[^>]*>2</);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('pager-panel');
    expect(html).not.toContain('Synthetic newest line.');
  });

  it('expanded: every message newest first with the sender (the faction handler, or the generic contact), unread marked', () => {
    const html = renderToString(<Pager state={STATE} open underModal={false} onToggle={() => {}} />);
    expect(html).toMatch(/class="pager open"/);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain(PAGER_TEXT.hide);
    const a = html.indexOf('Synthetic newest line.');
    const b = html.indexOf('Synthetic generic line.');
    const c = html.indexOf('Synthetic oldest line.');
    expect(a).toBeGreaterThan(-1);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(html).toContain(esc(SALTWATER.handlerName));
    expect(html).toContain(PAGER_TEXT.genericHandler);
    expect(html.match(/class="pager-message unread"/g)).toHaveLength(2);
  });

  it('no unread: no badge; no messages: the empty line', () => {
    const read: PagerState = { messages: STATE.messages.map((m) => ({ ...m, read: true })), unreadCount: 0 };
    expect(renderToString(<Pager state={read} open={false} underModal={false} onToggle={() => {}} />)).not.toContain('pager-badge');
    expect(renderToString(<Pager state={{ messages: [], unreadCount: 0 }} open underModal={false} onToggle={() => {}} />)).toContain(PAGER_TEXT.empty);
  });

  it('under a modal: stays collapsed even when open, the button is disabled, the badge still shows', () => {
    const html = renderToString(<Pager state={STATE} open underModal onToggle={() => {}} />);
    expect(html).toMatch(/class="pager collapsed under-modal"/);
    expect(html).not.toContain('pager-panel');
    expect(html).toMatch(/<button[^>]*disabled=""/);
    expect(html).toContain('pager-badge');
  });
});

describe('pagerAutoOpen: new unread messages open the dock; welcome and loanTaken (stored read) do not', () => {
  const msg = (id: number, event: string, read: boolean) => ({ id, atMs: id, event, factionId: SALTWATER.id, text: `line ${id}`, read });
  const state = (...messages: ReturnType<typeof msg>[]): PagerState => ({ messages: [...messages].reverse(), unreadCount: messages.filter((m) => !m.read).length });

  it('the first state only records the newest id (messages from before launch never open it)', () => {
    expect(pagerAutoOpen(undefined, null)).toEqual({ seen: undefined, open: false });
    expect(pagerAutoOpen(undefined, state(msg(1, 'jobCompleted', false)))).toEqual({ seen: 1, open: false });
    expect(pagerAutoOpen(undefined, state())).toEqual({ seen: 0, open: false });
  });

  it('a new unread message opens it; the same state again does not', () => {
    expect(pagerAutoOpen(1, state(msg(1, 'runAccepted', true), msg(2, 'jobCompleted', false)))).toEqual({ seen: 2, open: true });
    expect(pagerAutoOpen(2, state(msg(1, 'runAccepted', true), msg(2, 'jobCompleted', false)))).toEqual({ seen: 2, open: false });
  });

  it('welcome and loanTaken arrive already read: no open, and the unread count (badge) stays 0', () => {
    for (const event of ['welcome', 'loanTaken']) {
      const s = state(msg(1, 'runAccepted', true), msg(2, event, true));
      expect(pagerAutoOpen(1, s), event).toEqual({ seen: 2, open: false });
      expect(s.unreadCount).toBe(0);
      expect(renderToString(<Pager state={s} open={false} underModal={false} onToggle={() => {}} />)).not.toContain('pager-badge');
    }
  });

  it('a read message newest but an unread one among the new ones (welcome after a level-up push): opens', () => {
    expect(pagerAutoOpen(1, state(msg(1, 'runAccepted', true), msg(2, 'levelUp', false), msg(3, 'welcome', true)))).toEqual({ seen: 3, open: true });
  });
});

describe('the App: the pager never covers the debrief or the reward-card pick', () => {
  const info: AppInfo = {
    version: '0.0.0',
    userDataPath: 'C:/synthetic',
    db: { ok: true, schemaVersion: 11, path: 'C:/synthetic/player.db' },
    airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
  };
  const identity: CareerIdentity = { careerId: 'c', factionId: SALTWATER.id, mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 };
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
  const offer: RewardCardOffer = {
    id: 'job-1@1000',
    jobId: 'job-1',
    level: 4,
    offeredAtMs: 2_000,
    cards: [{ cardId: 'pocket-money', rarity: 'common', kind: 'immediate', effect: 'smallCash', cashUsd: 98 }],
  };

  it('no modal: the open pager shows its messages', () => {
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run()} initialPager={STATE} initialPagerOpen />);
    expect(html).toMatch(/class="pager open"/);
    expect(html).toContain('Synthetic newest line.');
  });

  it('the debrief is showing: the pager is collapsed under it (badge only)', () => {
    const html = renderToString(<App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run({ lastDebrief: debrief })} initialPager={STATE} initialPagerOpen />);
    expect(html).toContain(`aria-label="${RUN_TEXT.debrief.label}"`);
    expect(html).toMatch(/class="pager collapsed under-modal"/);
    expect(html).not.toContain('Synthetic newest line.');
  });

  it('the reward-card pick is showing: the pager is collapsed under it', () => {
    const html = renderToString(
      <App api={undefined} initialInfo={info} initialIdentity={identity} initialRun={run()} initialCards={{ offers: [offer], held: [] }} initialPager={STATE} initialPagerOpen />,
    );
    expect(html).toContain(`aria-label="${REWARD_CARD_TEXT.panelLabel}"`);
    expect(html).toMatch(/class="pager collapsed under-modal"/);
    expect(html).not.toContain('Synthetic newest line.');
  });
});
