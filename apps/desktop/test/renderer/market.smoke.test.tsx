import { MARKET_TEXT } from '@smuggler/content';
import type { MarketAirportView, MarketState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EconomyTab, MarketAirportPanel, MarketView } from '../../src/renderer/src/economy/EconomyTab';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for M4 items 1–2. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const here = (over: Partial<MarketAirportView> = {}): MarketAirportView => ({
  code: 'ZHOM',
  name: 'Field ZHOM',
  zoneId: 'caribbean',
  zoneMultiplier: 1.2,
  access: 'buySell',
  hot: null,
  goods: [
    { commodityId: 't1-herb-bales', tier: 1, sellUsd: 441, buyUsd: 518 },
    { commodityId: 't2-laundry-cash', tier: 2, sellUsd: 2208, buyUsd: 2592 },
  ],
  caps: [
    { tier: 1, capUnits: 80, boughtUnits: 0, remainingUnits: 80 },
    { tier: 2, capUnits: 60, boughtUnits: 0, remainingUnits: 60 },
  ],
  ...over,
});

const state = (over: Partial<MarketState> = {}): MarketState => ({
  dateUtc: '2026-12-02',
  nextRolloverMs: Date.UTC(2026, 11, 3),
  level: 12,
  intel: { sell: true, buy: true, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 },
  current: here(),
  known: [{ code: 'ZVIS', name: 'Field ZVIS', zoneId: 'usBorder', distanceNm: 99.6, hot: null }],
  ...over,
});

describe('Market view (Economy tab)', () => {
  it('locked below L6: says when Market Intel opens, shows no prices', () => {
    const html = renderToString(<MarketView state={state({ level: 5, intel: { sell: false, buy: false, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 }, current: here({ access: 'locked', goods: [], caps: [] }) })} />);
    expect(html).toContain(esc(MARKET_TEXT.locked(6)));
    expect(html).not.toContain('Herb Bales');
    expect(html).not.toContain('ZVIS');
  });

  it('L10+: the current field’s goods with buy and sell prices, the zone and the daily buy limits', () => {
    const html = renderToString(<MarketView state={state()} />);
    expect(html).toContain(esc(MARKET_TEXT.day('2026-12-02')));
    expect(html).toContain('ZHOM');
    expect(html).toContain('Herb Bales');
    expect(html).toContain('Laundry Cash Bags');
    expect(html).toContain('$518');
    expect(html).toContain('$441');
    expect(html).toContain('$2,592');
    expect(html).toContain(esc(MARKET_TEXT.zone('Caribbean', 1.2)));
    expect(html).toContain(esc(MARKET_TEXT.cap(1, 80, 80)));
    expect(html).toContain(esc(MARKET_TEXT.cap(2, 60, 60)));
    expect(html).toContain(esc(MARKET_TEXT.readOnly));
    // The known field, its zone and distance.
    expect(html).toContain('ZVIS');
    expect(html).toContain('Border Country');
    expect(html).toContain('100 nm');
    // Read-only: no buy or sell controls.
    const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b).toContain(`>${MARKET_TEXT.view}<`);
  });

  it('L6–9: sell prices only (buy hidden), no limits', () => {
    const view = here({ access: 'sell', goods: [{ commodityId: 't1-herb-bales', tier: 1, sellUsd: 441, buyUsd: null }], caps: [] });
    const html = renderToString(<MarketView state={state({ level: 7, intel: { sell: true, buy: false, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 }, current: view })} />);
    expect(html).toContain('$441');
    expect(html).toContain(MARKET_TEXT.priceHidden);
    expect(html).not.toContain(esc(MARKET_TEXT.capsHeading));
  });

  it('L15+: HOT tag and note on a hot field, HOT on a hot known field', () => {
    const html = renderToString(
      <MarketView
        state={state({ level: 15, intel: { sell: true, buy: true, hot: true, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 }, current: here({ hot: true }), known: [{ code: 'ZVIS', name: 'Field ZVIS', zoneId: 'usBorder', distanceNm: 10, hot: true }] })}
      />,
    );
    expect(html.split(MARKET_TEXT.hot).length - 1).toBeGreaterThanOrEqual(2);
    expect(html).toContain(esc(MARKET_TEXT.hotNote(1.5)));
  });

  it('an undiscovered field says how to learn its market; an opened known field shows below the list', () => {
    expect(renderToString(<MarketAirportPanel view={here({ code: 'ZFAR', access: 'undiscovered', goods: [], caps: [] })} />)).toContain(esc(MARKET_TEXT.undiscovered));
    const html = renderToString(<MarketView state={state()} selected={here({ code: 'ZVIS', name: 'Field ZVIS', zoneId: 'usBorder', zoneMultiplier: 1.8 })} />);
    expect(html).toContain('data-market-code="ZVIS"');
    expect(html).toContain(esc(MARKET_TEXT.back));
  });

  it('no state (no bridge): the unavailable line; the tab renders without the bridge', () => {
    expect(renderToString(<MarketView state={null} />)).toContain(esc(MARKET_TEXT.unavailable));
    expect(renderToString(<EconomyTab api={undefined} initialState={state()} />)).toContain('Herb Bales');
  });
});
