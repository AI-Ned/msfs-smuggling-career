import { CREW_TRADE_TEXT, TRAVEL_TEXT } from '@smuggler/content';
import type { CrewTradeMemberView, CrewTradeQuote, CrewTradeState, TravelDestinationView, TravelState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CrewTradeMemberPanel, CrewTradeQuoteBox, CrewTradingSection, crewTradeFailureText, ferryOptionsTo, MovePlaneControl } from '../../src/renderer/src/economy/CrewTrading';
import { EconomyTab } from '../../src/renderer/src/economy/EconomyTab';
import { fmtKg, fmtPercent } from '../../src/renderer/src/format';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for M6 item 4, the Economy tab's crew
// trading section. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const HERB = 't1-herb-bales';

const member = (over: Partial<CrewTradeMemberView> = {}): CrewTradeMemberView => ({
  memberId: 'crew-1',
  name: 'Test Trader',
  rank: 1,
  role: 'broker',
  stationCode: 'ZFAR',
  stationName: 'Field ZFAR',
  carryCapUnits: 15,
  block: null,
  aircraft: [
    {
      ownedAircraftId: 'own-1',
      name: 'Cessna 152',
      capacityKg: 100,
      loadKg: 40,
      lines: [{ commodityId: HERB, tier: 1, units: 4, kg: 40, costUsd: 400 }],
      sell: [{ commodityId: HERB, unitPriceUsd: 150, maxUnits: 4 }],
    },
  ],
  buy: [{ commodityId: HERB, tier: 1, unitKg: 10, unitPriceUsd: 100, remainingCapUnits: 80, maxUnits: { 'own-1': 6 } }],
  ...over,
});

const state = (over: Partial<CrewTradeState> = {}): CrewTradeState => ({ unlocked: true, unlockLevel: 20, commission: 0.1, cashUsd: 10_000, members: [member()], ...over });

const dest = (code: string): TravelDestinationView => ({ code, name: `Field ${code}`, distanceNm: 120, costUsd: 1_200, cashAfterUsd: 8_800, regionName: null, outsideRegions: false, refusal: null });
const TRAVEL = {
  ferries: [
    { ownedId: 'own-1', blocked: null, destinations: [dest('ZHOM')] },
    { ownedId: 'own-2', blocked: null, destinations: [dest('ZFAR')] },
    { ownedId: 'own-3', blocked: 'grounded', destinations: [dest('ZFAR')] },
  ],
} as unknown as TravelState; // only the ferries are read
const OWNED = [
  { id: 'own-1', name: 'Cessna 152', locationCode: 'ZFAR' },
  { id: 'own-2', name: 'Cessna 172', locationCode: 'ZHOM' },
  { id: 'own-3', name: 'Cessna 182', locationCode: 'ZHOM' },
];

const QUOTE: CrewTradeQuote = { side: 'buy', code: 'ZFAR', commodityId: HERB, units: 5, unitPriceUsd: 100, goodsUsd: 500, commissionUsd: 50, netUsd: 550, debtRepaidUsd: 0 };

describe('crew trading (Economy tab)', () => {
  it('locked below L20: says when it opens and lists nobody', () => {
    const html = renderToString(<CrewTradingSection state={state({ unlocked: false, members: [] })} />);
    expect(html).toContain(esc(CREW_TRADE_TEXT.heading));
    expect(html).toContain(esc(CREW_TRADE_TEXT.locked(20)));
    expect(html).not.toContain('Test Trader');
  });

  it('open: the commission, the member at their field with their carry cap, the plane, the hold, buy and sell rows', () => {
    const html = renderToString(<CrewTradingSection state={state()} />);
    expect(html).toContain(esc(CREW_TRADE_TEXT.intro(fmtPercent(0.1))));
    expect(html).toContain(esc(CREW_TRADE_TEXT.member('Test Trader', 'ZFAR Field ZFAR', 15)));
    expect(html).toContain(esc(CREW_TRADE_TEXT.aircraftLoad('Cessna 152', fmtKg(40), fmtKg(100))));
    expect(html).toContain('Herb Bales');
    expect(html).toContain('data-buy-good="t1-herb-bales"');
    expect(html).toContain('data-sell-good="t1-herb-bales"');
    expect(html).toContain('$100');
    expect(html).toContain('$150');
    expect(html).toContain(esc(CREW_TRADE_TEXT.maxUnits(6)));
    expect(html).toContain(esc(CREW_TRADE_TEXT.maxUnits(4)));
    expect(html).toContain(CREW_TRADE_TEXT.buyButton);
    expect(html).toContain(CREW_TRADE_TEXT.sellButton);
  });

  it('no roster, a blocked member, an empty hold and nothing to sell', () => {
    expect(renderToString(<CrewTradingSection state={state({ members: [] })} />)).toContain(esc(CREW_TRADE_TEXT.noMembers));
    const blocked = renderToString(<CrewTradeMemberPanel member={member({ block: 'memberOnRun', aircraft: [], buy: [] })} />);
    expect(blocked).toContain(esc(crewTradeFailureText('memberOnRun')));
    expect(blocked).toContain('data-block="memberOnRun"');
    expect(blocked).not.toContain(CREW_TRADE_TEXT.buyButton);
    const empty = renderToString(<CrewTradeMemberPanel member={member({ aircraft: [{ ownedAircraftId: 'own-1', name: 'Cessna 152', capacityKg: 100, loadKg: 0, lines: [], sell: [] }] })} />);
    expect(empty).toContain(esc(CREW_TRADE_TEXT.holdEmpty));
    expect(empty).toContain(esc(CREW_TRADE_TEXT.sellNone));
  });

  it('the quote: price, goods, commission and what you pay or get, with CONFIRM and CANCEL', () => {
    const html = renderToString(<CrewTradeMemberPanel member={member()} initialQuote={QUOTE} />);
    expect(html).toContain(esc(CREW_TRADE_TEXT.quote.buy(5, 'Herb Bales', 'ZFAR')));
    expect(html).toContain(esc(CREW_TRADE_TEXT.quote.price('$100')));
    expect(html).toContain(esc(CREW_TRADE_TEXT.quote.goods('$500')));
    expect(html).toContain(esc(CREW_TRADE_TEXT.quote.commission('$50')));
    expect(html).toContain(esc(CREW_TRADE_TEXT.quote.netBuy('$550')));
    expect(html).toContain(CREW_TRADE_TEXT.confirmButton);
    expect(html).toContain(CREW_TRADE_TEXT.cancelButton);
    const sell = renderToString(<CrewTradeQuoteBox quote={{ ...QUOTE, side: 'sell', goodsUsd: 600, commissionUsd: 60, netUsd: 540, debtRepaidUsd: 500 }} />);
    expect(sell).toContain(esc(CREW_TRADE_TEXT.quote.netSell('$540')));
    expect(sell).toContain(esc(CREW_TRADE_TEXT.quote.debt('$500')));
  });

  it('every refusal has text', () => {
    for (const [reason, text] of Object.entries(CREW_TRADE_TEXT.failure)) expect(crewTradeFailureText(reason as keyof typeof CREW_TRADE_TEXT.failure)).toBe(text);
  });

  it('a stale quote has its own text', () => {
    expect(crewTradeFailureText('quoteChanged')).toBe(CREW_TRADE_TEXT.failure.quoteChanged);
  });

  it('“move a plane to them”: the Hangar’s ferry options to the member’s field, then its ferry confirmation', () => {
    const options = ferryOptionsTo('ZFAR', TRAVEL, OWNED);
    // own-2 at ZHOM can go; own-3 is blocked; own-1 is already there.
    expect(options).toEqual([{ ownedId: 'own-2', aircraftName: 'Cessna 172', fromCode: 'ZHOM', destination: TRAVEL.ferries[1]!.destinations[0]! }]);
    expect(ferryOptionsTo('ZFAR', null, OWNED)).toEqual([]);
    const blocked = renderToString(<CrewTradeMemberPanel member={member({ block: 'notOwned', aircraft: [], buy: [] })} ferryOptions={options} />);
    expect(blocked).toContain(esc(crewTradeFailureText('notOwned')));
    expect(blocked).toContain(CREW_TRADE_TEXT.movePlane.button);
    expect(blocked).toContain(esc(CREW_TRADE_TEXT.movePlane.option('Cessna 172', 'ZHOM', '$1,200')));
    // A member on a run: another plane wouldn't help, so no offer.
    expect(renderToString(<CrewTradeMemberPanel member={member({ block: 'memberOnRun', aircraft: [], buy: [] })} ferryOptions={options} />)).not.toContain(CREW_TRADE_TEXT.movePlane.button);
    expect(renderToString(<MovePlaneControl options={[]} />)).toContain(esc(CREW_TRADE_TEXT.movePlane.none));
    // The confirmation is the Hangar's (fee and cash after).
    const confirm = renderToString(<MovePlaneControl options={options} initialPendingId="own-2" />);
    expect(confirm).toContain(esc(TRAVEL_TEXT.confirm.ferryHeading));
    expect(confirm).toContain('$1,200');
    expect(confirm).toContain('$8,800');
  });

  it('the Economy tab renders the market and the crew trading section', () => {
    const html = renderToString(<EconomyTab api={undefined} initialCrewTrade={state()} />);
    expect(html).toContain(esc(CREW_TRADE_TEXT.heading));
    expect(html).toContain('Test Trader');
  });
});
