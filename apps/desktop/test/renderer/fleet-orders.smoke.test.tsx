import { balance, MISSIONS_TEXT, TRAVEL_TEXT } from '@smuggler/content';
import { DEFAULT_BOARD_CONFIG, fleetOrderOptions } from '@smuggler/engine';
import type { BoardState, HomeTurfRescueView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fleetOrderLabel, MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';

// M2 task 2e-2: the Fleet Orders control, the "search widened" note and the
// "orders are the reason" message (render smoke tests, synthetic states).

const ORIGIN = { ident: 'ZORG', code: 'ZORG', name: 'Synthetic Origin', latDeg: 0, lonDeg: 0 };

function state(level: number, over: Partial<NonNullable<BoardState['board']>> = {}, selected: BoardState['fleetOrders']['selected'] = 'any'): BoardState {
  return {
    board: {
      origin: ORIGIN,
      level,
      unlockedTiers: level >= 8 ? [1, 2] : [1],
      refreshCounter: 0,
      band: { minNm: 15, maxNm: 100 },
      targetSize: 12,
      jobs: [],
      shortfallReason: 'noDestinations',
      fleetOrder: selected,
      widenedToNm: null,
      shortBecause: null,
      ...over,
    },
    originSource: 'lastStop',
    validating: false,
    error: null,
    fleetOrders: { selected, options: fleetOrderOptions(level) },
  };
}

/** The <option> tags of the rendered select. */
function optionsOf(html: string): { value: string; disabled: boolean; selected: boolean; label: string }[] {
  return [...html.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map((m) => ({
    value: /value="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? '',
    disabled: /\sdisabled=""/.test(m[1] ?? ''),
    selected: /\sselected=""/.test(m[1] ?? ''),
    label: (m[2] ?? '').replace(/&#x27;/g, "'"),
  }));
}

const RESCUE: HomeTurfRescueView = { eligible: true, cause: 'emptyBoard', homeCode: 'ZHOM', homeName: 'Home Field', aircraftId: null, aircraftName: null };

describe('Fleet Orders control (render smoke test)', () => {
  it('at L1: ANY and class 1 can be picked; classes 2–6 are disabled with their unlock level', () => {
    const html = renderToString(<MissionBoardView state={state(1)} onSetFleetOrders={() => {}} />);
    expect(html).toContain(MISSIONS_TEXT.fleetOrders.label);
    const opts = optionsOf(html);
    expect(opts.map((o) => o.value)).toEqual(['any', '1', '2', '3', '4', '5', '6']);
    expect(opts.filter((o) => !o.disabled).map((o) => o.value)).toEqual(['any', '1']);
    expect(opts[0]?.label).toBe(MISSIONS_TEXT.fleetOrders.any);
    expect(opts[2]?.label).toBe(MISSIONS_TEXT.fleetOrders.disabled(MISSIONS_TEXT.aircraftClass(2), MISSIONS_TEXT.fleetOrders.locked(8)));
    expect(opts[6]?.label).toContain(MISSIONS_TEXT.fleetOrders.locked(40));
  });

  it('at L16: classes 1–3 can be picked (M8 item 4b); class 4 is locked', () => {
    const html = renderToString(<MissionBoardView state={state(16, {}, 2)} onSetFleetOrders={() => {}} />);
    const opts = optionsOf(html);
    expect(opts.filter((o) => !o.disabled).map((o) => o.value)).toEqual(['any', '1', '2', '3']);
    expect(opts.find((o) => o.value === '4')?.label).toBe(MISSIONS_TEXT.fleetOrders.disabled(MISSIONS_TEXT.aircraftClass(4), MISSIONS_TEXT.fleetOrders.locked(22)));
    expect(opts.find((o) => o.selected)?.value).toBe('2');
  });

  it('a class without board data reads "not on the board yet"', () => {
    const noClass3 = { ...DEFAULT_BOARD_CONFIG, classes: { ...balance.classes, 3: { ...balance.classes[3], placeholderCargoKg: 0 } } };
    const base = state(16, {}, 2);
    const html = renderToString(<MissionBoardView state={{ ...base, fleetOrders: { ...base.fleetOrders, options: fleetOrderOptions(16, noClass3) } }} onSetFleetOrders={() => {}} />);
    expect(optionsOf(html).find((o) => o.value === '3')?.label).toBe(
      MISSIONS_TEXT.fleetOrders.disabled(MISSIONS_TEXT.aircraftClass(3), MISSIONS_TEXT.fleetOrders.notOnBoard),
    );
  });

  it('labels come from content', () => {
    const [any, c1, c2] = fleetOrderOptions(1);
    expect(fleetOrderLabel(any!)).toBe('ANY');
    expect(fleetOrderLabel(c1!)).toBe(MISSIONS_TEXT.aircraftClass(1));
    expect(fleetOrderLabel(c2!)).toContain(MISSIONS_TEXT.fleetOrders.locked(8));
  });
});

describe('board notes: widened search and orders as the reason', () => {
  it('shows "search widened to X nm" only when the board was widened', () => {
    expect(renderToString(<MissionBoardView state={state(1, { widenedToNm: 150 })} />)).toContain(MISSIONS_TEXT.widened(150));
    expect(renderToString(<MissionBoardView state={state(1)} />)).not.toContain(MISSIONS_TEXT.widened(150).slice(0, 20));
  });

  it("orders as the reason: the message and SWITCH TO ANY, and no rescue card (main doesn't offer it then)", () => {
    const s = state(8, { shortBecause: 'fleetOrders', fleetOrder: 2 }, 2);
    const html = renderToString(
      <MissionBoardView state={s} onSetFleetOrders={() => {}} rescue={{ ...RESCUE, eligible: false, cause: null }} onRescue={() => {}} />,
    );
    expect(html).toContain(MISSIONS_TEXT.ordersReason);
    expect(html).toContain(MISSIONS_TEXT.switchToAny);
    expect(html).not.toContain(TRAVEL_TEXT.rescue.button);
  });

  it('no orders message on a board that is not short because of the orders', () => {
    const html = renderToString(<MissionBoardView state={state(1)} onSetFleetOrders={() => {}} rescue={RESCUE} onRescue={() => {}} />);
    expect(html).not.toContain(MISSIONS_TEXT.ordersReason);
    expect(html).toContain(TRAVEL_TEXT.rescue.button);
  });
});
