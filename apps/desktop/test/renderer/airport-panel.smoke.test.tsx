import { MAP_TEXT, MARKET_TEXT, TERRITORY_TEXT, TRAVEL_TEXT } from '@smuggler/content';
import type { MapAirportPanel, MarketAirportView, TravelDestinationView, TurfWarView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fmtZulu } from '../../src/renderer/src/format';
import { AirportPanel } from '../../src/renderer/src/map/AirportPanel';
import { MapView } from '../../src/renderer/src/map/MapView';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for the Map tab's airport panel (M4 Map 2).
// All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const market = (over: Partial<MarketAirportView> = {}): MarketAirportView => ({
  code: 'ZCOL',
  name: 'Field ZCOL',
  zoneId: 'colombia',
  zoneMultiplier: 1.1,
  access: 'buySell',
  hot: null,
  goods: [{ commodityId: 't1-herb-bales', tier: 1, sellUsd: 441, buyUsd: 518 }],
  caps: [{ tier: 1, capUnits: 80, boughtUnits: 0, remainingUnits: 80 }],
  ...over,
});

const charter = (over: Partial<TravelDestinationView> = {}): TravelDestinationView => ({
  code: 'ZCOL',
  name: 'Field ZCOL',
  distanceNm: 50,
  costUsd: 225,
  cashAfterUsd: 9_775,
  regionName: null,
  outsideRegions: false,
  refusal: null,
  ...over,
});

const panel = (over: Partial<MapAirportPanel> = {}): MapAirportPanel => ({
  ident: 'ZCOL',
  code: 'ZCOL',
  name: 'Field ZCOL',
  town: 'Easttown',
  isoCountry: 'CO',
  type: 'small',
  elevationFt: 1250,
  distanceNm: 50,
  discovered: true,
  here: false,
  market: market(),
  intel: { sell: true, buy: true, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 },
  aircraftHere: [],
  travel: { kind: 'charter', destination: charter() },
  turfWar: null,
  ...over,
});

const war = (over: Partial<TurfWarView> = {}): TurfWarView => ({
  code: 'ZCOL',
  name: 'Field ZCOL',
  latDeg: 4.6,
  lonDeg: -74.1,
  rivalId: 'rival-x',
  rivalName: 'Rival X',
  rivalColour: '#aa3355',
  startedAtMs: Date.UTC(2026, 11, 1, 9, 30),
  deadlineMs: Date.UTC(2026, 11, 8, 9, 30),
  lead: -5,
  winLead: 30,
  leadNeeded: 35,
  ...over,
});

const render = (p: MapAirportPanel | null, extra: Partial<Parameters<typeof AirportPanel>[0]> = {}) =>
  renderToString(<AirportPanel panel={p} loading={false} onClose={() => {}} onTravel={() => {}} {...extra} />);

describe('AirportPanel', () => {
  it('shows the facts: ICAO, name, town, type, elevation, distance, discovered', () => {
    const html = render(panel());
    for (const text of ['ZCOL', 'Field ZCOL', 'Easttown, CO', MAP_TEXT.panel.types.small, '1,250 ft', '50 nm', MAP_TEXT.panel.discovered]) {
      expect(html).toContain(esc(text));
    }
  });

  it('L5: Market Intel locked, no price shown', () => {
    const html = render(panel({ intel: { sell: false, buy: false, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 }, market: market({ access: 'locked', goods: [], caps: [] }) }));
    expect(html).toContain(esc(MARKET_TEXT.locked(6)));
    expect(html).not.toContain('$441');
  });

  it('L10: sell and buy prices and the caps (the Economy tab component)', () => {
    const html = render(panel());
    expect(html).toContain('$441');
    expect(html).toContain('$518');
    expect(html).toContain(esc(MARKET_TEXT.capsHeading));
  });

  it('undiscovered: no prices, the discovery hint, and no Travel here button', () => {
    const html = render(panel({ discovered: false, market: market({ access: 'undiscovered', goods: [], caps: [] }), travel: { kind: 'undiscovered' } }));
    expect(html).toContain(esc(MAP_TEXT.panel.undiscovered));
    expect(html).toContain(esc(MARKET_TEXT.undiscovered));
    expect(html).toContain(esc(MAP_TEXT.panel.travelUndiscovered));
    expect(html).not.toContain(MAP_TEXT.panel.travelHere);
    expect(html).not.toContain('$');
  });

  it('aircraft here, the one on the active job marked', () => {
    const html = render(panel({ aircraftHere: [{ ownedId: 'a1', name: 'Plane One', onActiveRun: false }, { ownedId: 'a2', name: 'Plane Two', onActiveRun: true }] }));
    expect(html).toContain('Plane One');
    expect(html).toContain('Plane Two');
    expect(html).toContain(esc(MAP_TEXT.panel.onActiveRun));
    expect(render(panel())).toContain(esc(MAP_TEXT.panel.aircraftNone));
  });

  it('Travel here: an enabled button with the fare; disabled with "Pay down debt to travel" when crash debt blocks it', () => {
    const ok = render(panel());
    expect(ok).toMatch(/<button type="button" class="accept"[^>]*>TRAVEL HERE<\/button>/);
    expect(ok).not.toMatch(/<button[^>]*disabled=""[^>]*>TRAVEL HERE/);
    expect(ok).toContain(esc(MAP_TEXT.panel.fare('$225')));
    const debt = render(panel({ travel: { kind: 'charter', destination: charter({ refusal: 'debtBlocked' }) } }));
    expect(debt).toMatch(/<button[^>]*disabled=""[^>]*>TRAVEL HERE/);
    expect(debt).toContain(esc(TRAVEL_TEXT.failure.debtBlocked));
    expect(debt).toContain('travel-debt-message');
  });

  it('here: no Travel here; the confirmation opens with the fare (the Hangar modal)', () => {
    const here = render(panel({ here: true, travel: { kind: 'here' } }));
    expect(here).toContain(esc(MAP_TEXT.panel.youAreHere));
    expect(here).toContain(esc(MAP_TEXT.panel.travelIsHere));
    const confirm = render(panel(), { initialConfirmOpen: true });
    expect(confirm).toContain('role="dialog"');
    expect(confirm).toContain(esc(TRAVEL_TEXT.confirm.travel('$225')));
  });

  it('a contested field: the TURF WAR chip, the rival, the deadline and the lead still needed (M5 item 3b)', () => {
    const html = render(panel({ turfWar: war() }));
    expect(html).toContain(esc(TERRITORY_TEXT.contestedTag));
    expect(html).toContain('data-turf-war-rival="rival-x"');
    expect(html).toContain('Rival X');
    expect(html).toContain(fmtZulu(Date.UTC(2026, 11, 8, 9, 30)));
    expect(html).toContain(esc(TERRITORY_TEXT.contestedLead('−5', 35)));
    expect(html).toContain(esc(TERRITORY_TEXT.contestedColumns.rival));
    const winning = render(panel({ turfWar: war({ lead: 31, leadNeeded: 0 }) }));
    expect(winning).toContain(esc(TERRITORY_TEXT.contestedLead('+31', 0)));
  });

  it('a field without a war: no TURF WAR chip and no war row', () => {
    const html = render(panel());
    expect(html).not.toContain(esc(TERRITORY_TEXT.contestedTag));
    expect(html).not.toContain('data-turf-war-rival');
  });

  it('loading and unknown', () => {
    expect(renderToString(<AirportPanel panel={null} loading onClose={() => {}} />)).toContain(esc(MAP_TEXT.panel.loading));
    expect(renderToString(<AirportPanel panel={null} loading={false} onClose={() => {}} />)).toContain(esc(MAP_TEXT.panel.unknown));
  });
});

describe('MapView', () => {
  it('renders the empty map container without a DOM or the preload bridge', () => {
    const html = renderToString(<MapView sample={null} />);
    expect(html).toContain(esc(MAP_TEXT.regionLabel));
    expect(html).toContain(MAP_TEXT.loading);
  });
});
