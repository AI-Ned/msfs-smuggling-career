import { MISSIONS_TEXT } from '@smuggler/content';
import { fleetOrderOptions, NO_BOARD_FILTERS, type BoardFilters, type BoardSort } from '@smuggler/engine';
import type { BoardAirport, BoardJob, BoardState, RegionTag } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';

// M2 task 2e-3: board filters and sorts, and the AIRCRAFT FOCUS rename
// (render smoke tests, synthetic states).

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Synthetic Origin', latDeg: 0, lonDeg: 0 };
const NORTH: RegionTag = { id: 'test.north', name: 'North Reach' };

function job(slot: number, over: Partial<BoardJob> = {}): BoardJob {
  const code = `ZD${slot}`;
  return {
    id: `job-${slot}`,
    slot,
    starter: slot === 0,
    tier: 1,
    commodityId: 'none',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: { ident: code, code, name: `Dest ${slot}`, latDeg: 1, lonDeg: 0 },
    distanceNm: 50 + slot * 10,
    payoutUsd: 1000 + slot * 100,
    xp: 40 + slot,
    payVariance: 1,
    validation: 'notValidated',
    ...over,
  };
}

function state(level: number, jobs: BoardJob[], over: Partial<NonNullable<BoardState['board']>> = {}): BoardState {
  return {
    board: {
      origin: ORIGIN,
      level,
      unlockedTiers: level >= 8 ? [1, 2] : [1],
      refreshCounter: 0,
      band: { minNm: 15, maxNm: 100 },
      targetSize: 12,
      jobs,
      shortfallReason: null,
      fleetOrder: 'any',
      widenedToNm: null,
      shortBecause: null,
      ...over,
    },
    originSource: 'lastStop',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: fleetOrderOptions(level) },
  };
}

/** The <option> tags inside the <label> whose class contains `cls`. */
function optionsIn(html: string, cls: string): { value: string; disabled: boolean; label: string }[] {
  const start = html.indexOf(`class="board-filter ${cls}"`);
  if (start < 0) return [];
  const end = html.indexOf('</label>', start);
  return [...html.slice(start, end).matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map((m) => ({
    value: /value="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? '',
    disabled: /\sdisabled=""/.test(m[1] ?? ''),
    label: (m[2] ?? '').replace(/&lt;/g, '<'),
  }));
}

/** Destination codes of the rendered job cards, in order. */
function cardCodes(html: string): string[] {
  return [...html.matchAll(/<strong>(ZD\d+)<\/strong>/g)].map((m) => m[1] ?? '');
}

const JOBS = [job(0), job(1, { destinationRegion: NORTH }), job(2), job(3, { distanceNm: 250 })];

function render(level: number, jobs: BoardJob[], filters: BoardFilters = NO_BOARD_FILTERS, sort: BoardSort | null = null): string {
  return renderToString(
    <MissionBoardView state={state(level, jobs)} filters={filters} onFiltersChange={() => {}} sort={sort} onSortChange={() => {}} onSetFleetOrders={() => {}} />,
  );
}

describe('Distance filter (render smoke test)', () => {
  it('at L1: ANY and Short can be picked; Medium/Long/Extreme are disabled with their unlock level', () => {
    const opts = optionsIn(render(1, JOBS), 'distance-filter');
    expect(opts.map((o) => o.value)).toEqual(['any', 'short', 'medium', 'long', 'extreme']);
    expect(opts.filter((o) => !o.disabled).map((o) => o.value)).toEqual(['any', 'short']);
    expect(opts[1]?.label).toBe('Short <200 nm');
    expect(opts[2]?.label).toBe('Medium 200–500 nm (unlocks at L4)');
    expect(opts[3]?.label).toContain('unlocks at L11');
    expect(opts[4]?.label).toBe('Extreme 1,000+ nm (unlocks at L24)');
  });

  it('at L24 every option is open', () => {
    expect(optionsIn(render(24, JOBS), 'distance-filter').every((o) => !o.disabled)).toBe(true);
  });

  it('a locked bucket passed in is treated as ANY (every job still shows)', () => {
    expect(cardCodes(render(1, JOBS, { ...NO_BOARD_FILTERS, distance: 'medium' }))).toEqual(['ZD0', 'ZD1', 'ZD2', 'ZD3']);
  });
});

describe('Tier and Region filters (render smoke test)', () => {
  it('Tier lists ANY and the open tiers', () => {
    expect(optionsIn(render(1, JOBS), 'tier-filter').map((o) => o.label)).toEqual(['ANY', 'T1']);
    expect(optionsIn(render(8, JOBS), 'tier-filter').map((o) => o.label)).toEqual(['ANY', 'T1', 'T2']);
  });

  it('Region lists the tags on the board; the control is hidden when no job is tagged', () => {
    expect(optionsIn(render(1, JOBS), 'region-filter').map((o) => o.label)).toEqual(['ANY', 'North Reach']);
    const untagged = render(1, [job(0), job(1)]);
    expect(untagged).not.toContain('region-filter');
    expect(untagged).not.toContain(`>${MISSIONS_TEXT.filters.region}<`);
  });

  it('a region filter narrows the cards and shows the count', () => {
    const html = render(1, JOBS, { ...NO_BOARD_FILTERS, region: NORTH.id });
    expect(cardCodes(html)).toEqual(['ZD1']);
    expect(html).toContain(MISSIONS_TEXT.filters.shown(1, 4));
  });
});

describe('empty after filtering', () => {
  it('shows "No jobs match the filters" and CLEAR FILTERS, not the empty-board text', () => {
    // Short is open at L1; every job here is 200 nm or more.
    const html = render(1, [job(0, { distanceNm: 200 }), job(1, { distanceNm: 300 })], { ...NO_BOARD_FILTERS, distance: 'short' });
    expect(html).toContain(MISSIONS_TEXT.filters.noMatch);
    expect(html).toContain(MISSIONS_TEXT.filters.clear);
    expect(html).not.toContain(MISSIONS_TEXT.empty);
    expect(cardCodes(html)).toEqual([]);
  });

  it('keeps the shortfall and orders-reason notes above it', () => {
    const s = state(1, [job(0, { distanceNm: 300 })], { shortfallReason: 'fewDestinations', shortBecause: 'fleetOrders' });
    const html = renderToString(<MissionBoardView state={s} filters={{ ...NO_BOARD_FILTERS, distance: 'short' }} onSetFleetOrders={() => {}} />);
    expect(html).toContain(MISSIONS_TEXT.filters.noMatch);
    expect(html).toContain(MISSIONS_TEXT.ordersReason);
    expect(html).toContain(MISSIONS_TEXT.shortfall.fewDestinations(1, 12));
  });
});

describe('sorts (render smoke test)', () => {
  const keyButton = (html: string, label: string) => new RegExp(`<button[^>]*class="sort-key[^"]*"[^>]*>${label.replace(/[$/]/g, '\\$&')}( [▲▼])?</button>`).exec(html)?.[0] ?? '';

  it('no sort: generated order (starter first) and no arrow on any key', () => {
    const html = render(1, JOBS);
    expect(cardCodes(html)).toEqual(['ZD0', 'ZD1', 'ZD2', 'ZD3']);
    expect(html).not.toMatch(/[▲▼]/);
    for (const label of Object.values(MISSIONS_TEXT.sort.keys)) expect(keyButton(html, label)).not.toBe('');
  });

  it('the active key shows its direction arrow and orders the cards', () => {
    const desc = render(1, JOBS, NO_BOARD_FILTERS, { key: 'payout', direction: 'desc' });
    expect(keyButton(desc, '$')).toContain('$ ▼');
    expect(keyButton(desc, '$')).toContain('aria-pressed="true"');
    expect(cardCodes(desc)).toEqual(['ZD3', 'ZD2', 'ZD1', 'ZD0']);
    const asc = render(1, JOBS, NO_BOARD_FILTERS, { key: 'payout', direction: 'asc' });
    expect(keyButton(asc, '$')).toContain('$ ▲');
    expect(cardCodes(asc)).toEqual(['ZD0', 'ZD1', 'ZD2', 'ZD3']);
    expect(keyButton(asc, 'NM')).not.toMatch(/[▲▼]/);
  });

  it('job cards show the XP rate', () => {
    // job 0: 40 XP over 50 nm = 0.8 XP/nm
    expect(render(1, [job(0)])).toContain(MISSIONS_TEXT.xpPerNm('0.8'));
  });
});

describe('AIRCRAFT FOCUS rename (rule zero)', () => {
  it('the control is labelled AIRCRAFT FOCUS', () => {
    const html = render(1, JOBS);
    expect(MISSIONS_TEXT.fleetOrders.label).toBe('AIRCRAFT FOCUS');
    expect(html).toContain('AIRCRAFT FOCUS');
    expect(html).not.toMatch(/fleet orders/i);
  });

  it('the orders-reason message and the control title no longer say "Fleet Orders"', () => {
    const s = state(8, [job(0, { requiredClass: 2, tier: 2 })], { shortBecause: 'fleetOrders', fleetOrder: 2 });
    const html = renderToString(<MissionBoardView state={s} onSetFleetOrders={() => {}} />);
    expect(html).toContain(MISSIONS_TEXT.ordersReason);
    expect(MISSIONS_TEXT.ordersReason).not.toMatch(/fleet orders/i);
    expect(MISSIONS_TEXT.fleetOrders.title).not.toMatch(/fleet orders/i);
    expect(html).not.toMatch(/fleet orders/i);
  });
});
