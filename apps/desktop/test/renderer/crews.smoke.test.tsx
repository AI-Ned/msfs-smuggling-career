import { CREWS_APP_TEXT, MP_CREWS, MP_CREWS_TEXT, REPORT_TEXT } from '@smuggler/content';
import { mpLoadMaxCrates, type MpDropOptionsState, type MpHaulView, type MpState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CrewsApp, CrewsGate, CrewsPanel, DropPicker, HaulCard } from '../../src/renderer/src/online/CrewsApp';
import { ReportButton } from '../../src/renderer/src/online/ReportButton';
import { TabletTab } from '../../src/renderer/src/tablet/TabletTab';

// Render smoke tests (server-side rendering, no DOM) for the Tablet's Crews app (M9 3b).

const ME = 'a1a1a1a1a1a1a1a1';
const OTHER = 'b2b2b2b2b2b2b2b2';
const T = CREWS_APP_TEXT;

function haul(over: Partial<MpHaulView> = {}): MpHaulView {
  return {
    id: 1,
    lane: 'hop',
    seq: 1,
    seed: 7,
    status: 'fresh',
    crateKg: 20,
    totalCrates: 12,
    maxLoadCrates: 6,
    availableCrates: 12,
    inFlightCrates: 0,
    deliveredCrates: 0,
    drop: { code: 'ZQDP', latDeg: 26, lonDeg: -80, distanceNm: 72 },
    payPerCrateCents: 1500,
    createdAtMs: 0,
    swappableAtMs: 30_000,
    loads: [],
    ...over,
  };
}

const OK: MpState = {
  status: 'ok',
  profile: { playerId: ME, displayName: 'Night Owl', walletCents: 123_400, xp: 0, rank: 1, maxClass: 1, flagged: false, stats: { earnedCents: 0, distanceNm: 0, deliveredKg: 0, runs: 0 }, crewId: 'c3c3c3c3c3c3c3c3' },
  hangar: [{ id: 1, aircraftId: 'cessna-152', aircraftClass: 1, source: 'starter', sellable: false, resaleCents: null }],
  crew: {
    crewId: 'c3c3c3c3c3c3c3c3',
    name: 'Night Shift',
    tag: 'NS',
    colour: '#112233',
    homeBaseCode: 'KMIA',
    homeBase: { code: 'KMIA', name: 'Miami International', latDeg: 25.7959, lonDeg: -80.287 },
    bossId: ME,
    stashCents: 0,
    createdAtMs: 0,
    members: [
      { playerId: ME, displayName: 'Night Owl', rank: 1, joinedAtMs: 0, isBoss: true, flying: null, flagged: false, stats: { earnedCents: 0, distanceNm: 0, deliveredKg: 0, runs: 0 } },
      { playerId: OTHER, displayName: 'Wingman', rank: 1, joinedAtMs: 1, isBoss: false, flying: null, flagged: false, stats: { earnedCents: 0, distanceNm: 0, deliveredKg: 0, runs: 0 } },
    ],
    garage: [],
  },
  lanes: [{ lane: 'hop', fresh: haul(), finishing: [haul({ id: 2, status: 'finishing', availableCrates: 3, deliveredCrates: 9 })] }],
  activeLoad: null,
  notice: null,
  fetchedAtMs: 0,
};

describe('the Crews app (render smoke test)', () => {
  it('opens on the 18+ online-beta gate (OPEN CREWS disabled until ticked) and asks main for nothing', () => {
    const html = renderToString(<CrewsApp api={undefined} />);
    expect(html).toContain(T.gate.checkbox);
    // Final wording (M9 3c): an online beta for players aged 18 or over; names are not moderated and can be reported.
    for (const line of T.gate.body) expect(html).toContain(line);
    expect(T.gate.body.join(' ')).toMatch(/online beta for players aged 18 or over/);
    expect(T.gate.body.join(' ')).toMatch(/not moderated/);
    expect(T.gate.body.join(' ')).toMatch(/REPORT/);
    expect(T.gate.checkbox).toBe('I am 18 or older.');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>OPEN CREWS<\/button>/);
    expect(html).not.toContain(T.profile.heading);
    expect(renderToString(<CrewsGate onEnter={() => {}} initialChecked />)).not.toMatch(/<button[^>]*disabled[^>]*>OPEN CREWS/);
  });

  it('is on the Tablet switcher', () => {
    expect(renderToString(<TabletTab api={undefined} factionId={null} initialApp="crews" />)).toContain(T.gate.heading);
  });

  it('off, sandbox, tutorial and error states', () => {
    expect(renderToString(<CrewsPanel state={{ status: 'off' }} nowMs={0} />)).toContain(T.off);
    expect(renderToString(<CrewsPanel state={{ status: 'sandbox' }} nowMs={0} />)).toContain(T.sandbox);
    // The plain offline line (user decision 2026-12-02: a sandbox career is offline).
    expect(T.sandbox).toBe('This sandbox career is offline.');
    // Deep dive §14 [C]: Crews opens after the first flight.
    expect(renderToString(<CrewsPanel state={{ status: 'tutorial' }} nowMs={0} />)).toContain(T.tutorial);
    expect(renderToString(<CrewsPanel state={{ status: 'error', message: 'down' }} nowMs={0} />)).toContain(T.error('down'));
  });

  it('shows profile, crew and the board with our lane and view names; no invite code before REVEAL', () => {
    const html = renderToString(<CrewsPanel state={OK} nowMs={0} />);
    expect(html).toContain(T.profile.heading);
    expect(html).toContain('[NS] Night Shift');
    expect(html).toContain(MP_CREWS_TEXT.lanes.hop);
    expect(html).toContain(MP_CREWS_TEXT.haulViews.fresh);
    expect(html).toContain(MP_CREWS_TEXT.haulViews.finishing);
    expect(html).toContain(T.crew.inviteHidden);
    expect(html).toContain(T.crew.reveal);
    expect(html).not.toContain('ABCDEFGH');
    // The base is whatever airport the crew chose (M9 3c).
    expect(html).toContain(T.crew.homeBase('KMIA', 'Miami International'));
    const revealed = renderToString(<CrewsPanel state={OK} nowMs={0} initialInvite="ABCDEFGH" />);
    expect(revealed).toContain('ABCDEFGH');
    expect(revealed).toContain(T.crew.copy);
  });

  it('the load slider runs 1 to min(per-load cap, crates left, what the plane lifts)', () => {
    // Cessna 152: 100 kg → 5 crates of 20 kg; cap 6; 12 left → 5.
    expect(mpLoadMaxCrates(haul(), 100)).toBe(5);
    expect(mpLoadMaxCrates(haul({ availableCrates: 2 }), 100)).toBe(2);
    expect(mpLoadMaxCrates(haul(), 10_000)).toBe(6);
    expect(mpLoadMaxCrates(haul({ crateKg: 120 }), 100)).toBe(0);
    const html = renderToString(<HaulCard haul={haul()} fresh hangar={OK.status === 'ok' ? OK.hangar : []} isBoss hasLoad={false} nowMs={0} busy={false} actions={undefined} />);
    expect(html).toMatch(/type="range" min="1" max="5"/);
    // Too heavy a crate: no slider, the "nothing fits" line.
    const heavy = renderToString(<HaulCard haul={haul({ crateKg: 120 })} fresh hangar={OK.status === 'ok' ? OK.hangar : []} isBoss hasLoad={false} nowMs={0} busy={false} actions={undefined} />);
    expect(heavy).not.toContain('type="range"');
    expect(heavy).toContain(T.board.noneFits);
  });

  it('the swap countdown, CHANGE DROP for the boss on an unstarted haul (no mismatch warning), and the active load', () => {
    const card = renderToString(<HaulCard haul={haul()} fresh hangar={[]} isBoss hasLoad nowMs={12_000} busy={false} actions={undefined} />);
    expect(card).toContain(T.board.swapIn(18));
    expect(card).toContain(T.board.changeDrop);
    expect(card).not.toMatch(/airports database picks/);
    // A member can't change a set drop; anyone chooses a missing one.
    expect(renderToString(<HaulCard haul={haul()} fresh hangar={[]} isBoss={false} hasLoad nowMs={0} busy={false} actions={undefined} />)).not.toContain(T.board.changeDrop);
    expect(renderToString(<HaulCard haul={haul({ drop: null, payPerCrateCents: null })} fresh hangar={[]} isBoss={false} hasLoad nowMs={0} busy={false} actions={undefined} />)).toContain(T.board.chooseDrop);
    // Started: the boss can't change it either.
    const started = haul({ availableCrates: 10, inFlightCrates: 2, loads: [{ id: 3, haulId: 1, playerId: OTHER, displayName: 'Wingman', aircraftId: 'cessna-152', crates: 2, state: 'claimed', claimedAtMs: 0 }] });
    expect(renderToString(<HaulCard haul={started} fresh hangar={[]} isBoss hasLoad nowMs={0} busy={false} actions={undefined} />)).not.toContain(T.board.changeDrop);
    const loaded: MpState = {
      ...(OK as Extract<MpState, { status: 'ok' }>),
      activeLoad: {
        loadId: 9,
        haulId: 1,
        lane: 'hop',
        crates: 2,
        crateKg: 20,
        aircraftId: 'cessna-152',
        state: 'loaded',
        baseCode: 'KTMB',
        baseLatDeg: 25.6479,
        baseLonDeg: -80.4328,
        drop: { code: 'ZQDP', latDeg: 26, lonDeg: -80, distanceNm: 72 },
        airTimeSec: 600,
      },
      notice: { kind: 'pickedUp', baseCode: 'KTMB' },
    };
    const html = renderToString(<CrewsPanel state={loaded} nowMs={0} />);
    expect(html).toContain(T.load.putBack);
    expect(html).toContain(T.notice.pickedUp('KTMB'));
    expect(html).not.toContain('type="range"');
  });

  it('REPORT next to other members (not me); the boss sees none on their own crew name', () => {
    const html = renderToString(<CrewsPanel state={OK} nowMs={0} />);
    expect(html).toContain(`aria-label="${REPORT_TEXT.heading('Wingman')}"`);
    expect(html).not.toContain(`aria-label="${REPORT_TEXT.heading('Night Owl')}"`);
    expect(html).not.toContain(`aria-label="${REPORT_TEXT.heading('[NS] Night Shift')}"`);
    // A member (not the boss) can report the crew name.
    const member = { ...(OK as Extract<MpState, { status: 'ok' }>), profile: { ...(OK as Extract<MpState, { status: 'ok' }>).profile, playerId: OTHER } };
    expect(renderToString(<CrewsPanel state={member} nowMs={0} />)).toContain(`aria-label="${REPORT_TEXT.heading('[NS] Night Shift')}"`);
  });

  it('the REPORT picker: the three reasons, an optional note and a second press to send', () => {
    const closed = renderToString(<ReportButton targetType="player" targetId={OTHER} name="Wingman" report={undefined} />);
    expect(closed).toContain(REPORT_TEXT.button);
    expect(closed).toMatch(/<button[^>]*disabled/);
    const open = renderToString(<ReportButton targetType="player" targetId={OTHER} name="Wingman" report={async () => ({ ok: true })} initialOpen />);
    for (const r of Object.values(REPORT_TEXT.reasons)) expect(open).toContain(r);
    expect(open).toContain(REPORT_TEXT.notePlaceholder);
    expect(open).toContain(REPORT_TEXT.cancel);
    expect(open).toMatch(/maxLength="200"/);
  });

  it('the base search on the no-crew screen: the rule, the suggestions, and the chosen base', () => {
    const none = { ...(OK as Extract<MpState, { status: 'ok' }>), crew: null, lanes: null };
    const html = renderToString(<CrewsPanel state={none} nowMs={0} />);
    expect(html).toContain(T.noCrew.baseSearch(MP_CREWS.baseRule.minRunwayFt));
    expect(html).toContain('4,500 ft');
    expect(html).toContain(T.noCrew.baseSuggestions);
    const first = MP_CREWS.homeBases[0]!;
    expect(html).toContain(T.noCrew.baseChosen(first.code, first.name));
  });

  it('the drop picker: options nearest first with runway and class, the suggestion preselected', () => {
    const state: MpDropOptionsState = {
      status: 'ok',
      haulId: 1,
      lane: 'hop',
      options: [
        { code: 'ZQ01', name: 'One', latDeg: 26, lonDeg: -80, distanceNm: 60, longestRunwayFt: 3200, surface: 'paved', maxClass: 3 },
        { code: 'ZQ02', name: 'Two', latDeg: 26.2, lonDeg: -80, distanceNm: 72.5, longestRunwayFt: 1800, surface: 'unpaved', maxClass: 1 },
      ],
      suggestedCode: 'ZQ02',
      currentCode: null,
      canChoose: true,
    };
    const html = renderToString(<DropPicker state={state} busy={false} onSet={() => {}} onCancel={() => {}} />);
    expect(html).toContain(T.board.dropPickerHeading(MP_CREWS.lanes.hop.minNm, MP_CREWS.lanes.hop.maxNm));
    expect(html.indexOf('ZQ01')).toBeLessThan(html.indexOf('ZQ02'));
    expect(html).toContain(T.board.dropRunway(1800, 'unpaved', 1));
    expect(html).toMatch(/<input(?=[^>]*value="ZQ02")(?=[^>]*checked)[^>]*>/);
    expect(html).not.toMatch(/<input(?=[^>]*value="ZQ01")(?=[^>]*checked)[^>]*>/);
    expect(html).toContain(T.board.dropSuggested);
    expect(renderToString(<DropPicker state={{ ...state, options: [] }} busy={false} onSet={() => {}} onCancel={() => {}} />)).toContain(T.board.dropNone);
  });
});
