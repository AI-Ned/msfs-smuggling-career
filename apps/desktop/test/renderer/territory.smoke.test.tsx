import { FACTIONS, TERRITORY_TEXT } from '@smuggler/content';
import { PLAYER_INFLUENCE_ID, type AirportInfluenceView, type Debrief, type TerritoryState, type TurfWarView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { fmtDecay, influenceFactionName, TerritoryView } from '../../src/renderer/src/territory/TerritoryView';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for the M5 Territory view (Rivals tab) and
// the debrief's territory row. All airports SYNTHETIC; the factions are the content's placeholders.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const PATRON = FACTIONS[0]!;
const OTHER = FACTIONS[1]!;

const HELD: AirportInfluenceView = {
  code: 'ZZHD',
  name: 'Held Field',
  latDeg: 1,
  lonDeg: 2,
  factions: [{ factionId: PLAYER_INFLUENCE_ID, influence: 52, decayPerDay: 0.5, inGrace: false, pinned: false }],
  controllerId: PLAYER_INFLUENCE_ID,
  holdTier: 'strong',
  perks: { buyDiscount: 0.03, sellBonus: 0.05, labBatchExtraUnits: 0 },
  yours: true,
  challenged: false,
  contested: false,
};
const PRESSED: AirportInfluenceView = {
  code: 'ZZCT',
  name: null,
  latDeg: null,
  lonDeg: null,
  factions: [
    { factionId: PATRON.id, influence: 20, decayPerDay: 0, inGrace: true, pinned: false },
    { factionId: PLAYER_INFLUENCE_ID, influence: 15, decayPerDay: 0, inGrace: true, pinned: false },
  ],
  controllerId: PATRON.id,
  holdTier: 'controlled',
  perks: null,
  yours: false,
  challenged: true,
  contested: false,
};
const OTHERS: AirportInfluenceView = { ...PRESSED, code: 'ZZOT', factions: [{ factionId: OTHER.id, influence: 30, decayPerDay: 0.5, inGrace: false, pinned: false }], controllerId: OTHER.id, challenged: false };

const INDEPENDENT: TerritoryState = {
  sideId: PLAYER_INFLUENCE_ID,
  patronId: PATRON.id,
  independent: true,
  breakAwayLevel: 12,
  bonus: { controlled: 6, payBonus: 0.1, xpBonus: 0.05, labBonus: 0 },
  airports: [HELD, PRESSED, OTHERS],
  wars: [],
  regions: [],
};

describe('the Territory view', () => {
  it('without a career: the hint only', () => {
    const html = renderToString(<TerritoryView state={null} />);
    expect(html).toContain(TERRITORY_TEXT.noCareer);
    expect(renderToString(<TerritoryView state={{ ...INDEPENDENT, patronId: null, sideId: null, airports: [] }} />)).toContain(TERRITORY_TEXT.noCareer);
  });

  it('independent: the break-away line, the bonus, held and under-pressure airports with every faction influence', () => {
    const html = renderToString(<TerritoryView state={INDEPENDENT} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`aria-label="${TERRITORY_TEXT.label}"`);
    expect(html).toContain(esc(TERRITORY_TEXT.independent(PATRON.name)));
    expect(html).toContain(esc(TERRITORY_TEXT.bonusLine(6, '+10%', '+5%')));
    expect(html).toContain(TERRITORY_TEXT.controlledHeading);
    expect(html).toContain(TERRITORY_TEXT.challengedHeading);
    expect(html).toContain('ZZHD');
    expect(html).toContain('Held Field');
    expect(html).toContain(TERRITORY_TEXT.holdTier.strong);
    expect(html).toContain(esc(TERRITORY_TEXT.perks('−3%', '+5%')));
    expect(html).toContain('ZZCT');
    expect(html).toContain(`${esc(PATRON.name)} 20`);
    expect(html).toContain(`${TERRITORY_TEXT.you} 15`);
    // An airport only someone else holds is in neither list.
    expect(html).not.toContain('ZZOT');
  });

  it('before the break-away: whose influence the runs build, and the level; no bonus line', () => {
    const pre: TerritoryState = { ...INDEPENDENT, sideId: PATRON.id, independent: false, bonus: { controlled: 0, payBonus: 0, xpBonus: 0, labBonus: 0 }, airports: [] };
    const html = renderToString(<TerritoryView state={pre} />);
    expect(html).toContain(esc(TERRITORY_TEXT.workingFor(PATRON.name, 12)));
    expect(html).toContain(TERRITORY_TEXT.noBonus);
    expect(html).toContain(TERRITORY_TEXT.noneControlled);
    expect(html).toContain(TERRITORY_TEXT.noneChallenged);
  });

  it('M5 3b Contested: each turf war with its rival, deadline and the lead still needed; the TURF WAR tag; none without wars', () => {
    expect(renderToString(<TerritoryView state={INDEPENDENT} />)).toContain(TERRITORY_TEXT.noneContested);
    const war: TurfWarView = {
      code: 'ZZHD',
      name: 'Held Field',
      latDeg: 1,
      lonDeg: 2,
      rivalId: 'rival.x',
      rivalName: 'Example Outfit',
      rivalColour: '#123456',
      startedAtMs: Date.UTC(2026, 11, 1, 12, 0),
      deadlineMs: Date.UTC(2026, 11, 8, 12, 0),
      lead: -5,
      winLead: 30,
      leadNeeded: 35,
    };
    const state: TerritoryState = { ...INDEPENDENT, airports: [{ ...HELD, contested: true }, PRESSED], wars: [war, { ...war, code: 'ZZW2', name: null, lead: 31, leadNeeded: 0 }] };
    const html = renderToString(<TerritoryView state={state} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(TERRITORY_TEXT.contestedHeading);
    expect(html).toContain('territory-contested');
    expect(html).toContain('Example Outfit');
    expect(html).toContain('background-color:#123456');
    expect(html).toContain('2026-12-08 12:00:00Z');
    expect(html).toContain(esc(TERRITORY_TEXT.contestedLead('−5', 35)));
    expect(html).toContain(esc(TERRITORY_TEXT.contestedLead('+31', 0)));
    expect(html).toContain(esc(TERRITORY_TEXT.contestedNote(20, 30)));
    expect(html).toContain(TERRITORY_TEXT.contestedTag);
    expect(html.match(/territory-turf-war/g)).toHaveLength(1);
    expect(html).not.toContain(TERRITORY_TEXT.noneContested);
  });

  it('names and decay labels', () => {
    expect(influenceFactionName(PLAYER_INFLUENCE_ID)).toBe(TERRITORY_TEXT.you);
    expect(influenceFactionName(PATRON.id)).toBe(PATRON.name);
    expect(influenceFactionName('unknown-faction')).toBe('unknown-faction');
    expect(fmtDecay({ factionId: 'x', influence: 1, decayPerDay: 0.5, inGrace: false, pinned: false })).toBe(TERRITORY_TEXT.decayPerDay('0.5'));
    expect(fmtDecay({ factionId: 'x', influence: 1, decayPerDay: 0, inGrace: true, pinned: false })).toBe(TERRITORY_TEXT.inGrace);
    expect(fmtDecay({ factionId: 'x', influence: 1, decayPerDay: 0, inGrace: false, pinned: true })).toBe(TERRITORY_TEXT.pinned);
    expect(fmtDecay({ factionId: 'x', influence: 80, decayPerDay: 0, inGrace: false, pinned: false })).toBe(TERRITORY_TEXT.noDecay);
  });

  it('the Rivals tab renders the Territory view (no bridge: the no-career hint)', () => {
    const html = renderToString(<App api={undefined} initialTab="rivals" />);
    expect(html).toContain(`aria-label="${TERRITORY_TEXT.label}"`);
  });
  // Rule zero for these strings: packages/content/test/territory.test.ts.
});

describe('the debrief territory row', () => {
  const DEBRIEF: Debrief = {
    jobId: 'j',
    originCode: 'ZZOR',
    destinationCode: 'ZZDS',
    completedAtMs: 1,
    baseXp: 30,
    rows: [{ kind: 'base', xp: 30 }],
    totalXp: 32,
    cashUsd: 704,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 704,
    levelUp: null,
    aircraftWear: null,
  };

  it('shows the airports held, the pay bonus and what it added; absent without one', () => {
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, territory: { controlled: 6, payBonus: 0.1, xpBonus: 0.05, cashUsd: 64, xp: 2 } }} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain('debrief-territory');
    expect(html).toContain(TERRITORY_TEXT.debriefRow);
    expect(html).toContain(TERRITORY_TEXT.debriefDetail(6));
    expect(html).toContain('+$64');
    expect(html).toContain('+2 XP');
    expect(renderToString(<DebriefPanel debrief={DEBRIEF} />)).not.toContain('debrief-territory');
  });
});
