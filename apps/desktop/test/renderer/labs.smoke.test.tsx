import { LAB_TEXT, TAB_PLACEHOLDER_TEXT } from '@smuggler/content';
import { labsViewOf, NO_YIELD_MODS } from '@smuggler/engine';
import type { CargoState, Lab, LabsState, LabsView, MapAirportPanel, Safehouse } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { fmtUsd } from '../../src/renderer/src/format';
import { LabPanel } from '../../src/renderer/src/labs/LabTab';
import { SafehousesApp } from '../../src/renderer/src/labs/SafehousesApp';
import { AirportPanel } from '../../src/renderer/src/map/AirportPanel';
import { TabletTab } from '../../src/renderer/src/tablet/TabletTab';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M7 Lab tab, the Safehouses Tablet app and the Map panel's lab block.
// All data SYNTHETIC (ZZOR / ZZDS are invented codes); the views come from the
// engine's labsViewOf, as in main.

const H = 3_600_000;
const T0 = 1_800_000_000_000;
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const EMPTY_CARGO: CargoState = { holds: [], stashes: [], purchases: [] };

function lab(id: string, line: Lab['line'], over: Partial<Lab> = {}): Lab {
  return { id, line, tier: 1, code: 'ZZOR', status: 'running', periodStartMs: T0 - H, carryUnits: 0, investedUsd: 5_000, builtAtMs: T0 - 5 * H, ...over };
}

function view(level: number, state: LabsState, o: { hasCareer?: boolean; controls?: boolean; cashUsd?: number; cargo?: CargoState } = {}): LabsView {
  return labsViewOf({
    state,
    cargo: o.cargo ?? EMPTY_CARGO,
    nowMs: T0,
    level,
    hasCareer: o.hasCareer ?? true,
    runActive: false,
    location: { code: 'ZZOR', name: 'Synthetic Origin', country: 'DE' },
    controlsLocation: o.controls ?? true,
    cashUsd: o.cashUsd ?? 500_000,
    factionId: 'faction.hartwald',
    modsOf: () => NO_YIELD_MODS,
    nameOf: (code) => (code === 'ZZOR' ? 'Synthetic Origin' : code === 'ZZDS' ? 'Synthetic Destination' : null),
    discovered: [
      { code: 'ZZOR', name: 'Synthetic Origin' },
      { code: 'ZZDS', name: 'Synthetic Destination' },
    ],
  });
}

describe('Lab tab (render smoke test)', () => {
  it('locked below L16 and without a career: the lock line only', () => {
    const locked = renderToString(<LabPanel view={view(15, { labs: [], safehouses: [] })} />);
    expect(locked).toContain(LAB_TEXT.locked(16));
    expect(locked).not.toContain(LAB_TEXT.buildHeading);
    const none = renderToString(<LabPanel view={view(15, { labs: [], safehouses: [] }, { hasCareer: false })} />);
    expect(none).toContain(LAB_TEXT.noCareer);
  });

  it('L16 with no lab: the four lines, line 1 buildable, the others locked with their level; no workshops yet', () => {
    const html = renderToString(<LabPanel view={view(16, { labs: [], safehouses: [] })} onBuild={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(esc(LAB_TEXT.intro));
    expect(html).toContain(LAB_TEXT.buildButton(fmtUsd(5_000)));
    expect(html).toContain(LAB_TEXT.lineLocked(25));
    expect(html).toContain(LAB_TEXT.lineLocked(34));
    expect(html).toContain(LAB_TEXT.lineLocked(36));
    expect(html).toContain(LAB_TEXT.none);
    const build = html.match(/<button[^>]*>BUILD[^<]*<\/button>/g) ?? [];
    expect(build).toHaveLength(1);
    expect(build[0]).not.toContain('disabled');
  });

  it('not controlled: BUILD greyed with the reason', () => {
    const html = renderToString(<LabPanel view={view(16, { labs: [], safehouses: [] }, { controls: false })} onBuild={() => {}} />);
    expect(html).toContain(esc(LAB_TEXT.blocks.notControlled));
    expect(html.match(/<button[^>]*>BUILD[^<]*<\/button>/)?.[0]).toContain('disabled');
  });

  it('a running and a paused lab: progress, yield, upkeep, stash, the actions; a failure line', () => {
    const cargo: CargoState = { holds: [], stashes: [{ code: 'ZZOR', lines: [{ commodityId: 't1-herb-bales', units: 9, costUsd: 720 }] }], purchases: [] };
    const v = view(25, { labs: [lab('lab-a', 1), lab('lab-b', 2, { status: 'paused', code: 'ZZDS', investedUsd: 60_000 })], safehouses: [] }, { cargo });
    const html = renderToString(<LabPanel view={v} failure="cannotAfford" onUpgrade={() => {}} onPause={() => {}} onResume={() => {}} onRelocate={() => {}} onDemolish={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(LAB_TEXT.status.running);
    expect(html).toContain(LAB_TEXT.status.paused);
    // One hour into a 3 h batch.
    expect(html).toContain(LAB_TEXT.progress('33%'));
    expect(html).toContain(LAB_TEXT.pausedProgress);
    expect(html).toContain(LAB_TEXT.upkeep(fmtUsd(240)));
    expect(html).toContain(esc(LAB_TEXT.inStash(9, 'Herb Bales')));
    expect(html).toContain(LAB_TEXT.upgradeButton(fmtUsd(35_000)));
    expect(html).toContain(LAB_TEXT.pauseButton);
    expect(html).toContain(LAB_TEXT.resumeButton);
    expect(html).toContain(LAB_TEXT.relocateButton);
    expect(html).toContain(LAB_TEXT.demolishButton);
    expect(html).toContain(esc(LAB_TEXT.failure.cannotAfford));
  });

  it('the confirmations: pause, relocate (destinations other than here), tear down (refund)', () => {
    const v = view(16, { labs: [lab('lab-a', 1)], safehouses: [] });
    const pause = renderToString(<LabPanel view={v} onPause={() => {}} initialConfirm={{ kind: 'pause', labId: 'lab-a' }} />);
    expect(pause).toContain(LAB_TEXT.pauseConfirm.heading);
    const relocate = renderToString(<LabPanel view={v} onRelocate={() => {}} initialConfirm={{ kind: 'relocate', labId: 'lab-a' }} />);
    expect(relocate).toContain(LAB_TEXT.relocate.heading);
    expect(relocate).toContain('ZZDS Synthetic Destination');
    expect(relocate).not.toContain('<option value="ZZOR"');
    expect(relocate).toContain(esc(LAB_TEXT.relocate.body(fmtUsd(2_500))));
    const demolish = renderToString(<LabPanel view={v} onDemolish={() => {}} initialConfirm={{ kind: 'demolish', labId: 'lab-a' }} />);
    expect(demolish).toContain(esc(LAB_TEXT.demolishConfirm.body(fmtUsd(2_500))));
  });

  it('the smelter (line 4) has no relocate or tear-down button', () => {
    const house: Safehouse = { id: 'safehouse-1', code: 'ZZOR', country: 'DE', priceUsd: 150_000, boughtAtMs: 1 };
    const html = renderToString(<LabPanel view={view(36, { labs: [lab('lab-s', 4, { investedUsd: 80_000 })], safehouses: [house] })} onRelocate={() => {}} onDemolish={() => {}} />);
    expect(html).not.toContain(LAB_TEXT.relocateButton);
    expect(html).not.toContain(`>${LAB_TEXT.demolishButton}<`);
  });

  it('the App routes the Lab tab (no placeholder)', () => {
    const html = renderToString(<App api={undefined} initialTab="lab" />);
    expect(html).toContain(`<h1>${LAB_TEXT.heading}</h1>`);
    expect(html).not.toContain(TAB_PLACEHOLDER_TEXT);
  });
});

describe('Safehouses app (render smoke test)', () => {
  it('locked below L25', () => {
    const html = renderToString(<SafehousesApp view={view(24, { labs: [], safehouses: [] })} />);
    expect(html).toContain(LAB_TEXT.safehouses.locked(25));
  });

  it('L25: none owned, BUY HERE in DE, the offers table', () => {
    const html = renderToString(<SafehousesApp view={view(25, { labs: [], safehouses: [] })} onBuy={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(LAB_TEXT.safehouses.none);
    const buy = html.match(/<button[^>]*>BUY HERE[^<]*<\/button>/)?.[0];
    expect(buy).toContain(LAB_TEXT.safehouses.buyButton(fmtUsd(150_000)));
    expect(buy).not.toContain('disabled');
    expect(html).toContain(LAB_TEXT.safehouses.offersHeading);
  });

  it('owned with a smelter: resale, the smelter note; SELL confirmation names the smelter refund', () => {
    const house: Safehouse = { id: 'safehouse-1', code: 'ZZOR', country: 'DE', priceUsd: 150_000, boughtAtMs: 1 };
    const v = view(36, { labs: [lab('lab-s', 4, { investedUsd: 80_000 })], safehouses: [house] });
    const html = renderToString(<SafehousesApp view={v} onSell={() => {}} initialConfirmSell="safehouse-1" />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(LAB_TEXT.safehouses.sellConfirm.heading);
    expect(html).toContain(LAB_TEXT.safehouses.sellConfirm.body(fmtUsd(75_000)));
    expect(html).toContain(LAB_TEXT.safehouses.sellConfirm.smelter(fmtUsd(40_000)));
    expect(html).toContain(esc(LAB_TEXT.safehouses.withSmelter));
    expect(html).toContain(esc(LAB_TEXT.safehouses.blocks.alreadyOwned));
  });

  it('the Tablet switcher lists Safehouses and opens it', () => {
    const html = renderToString(<TabletTab api={undefined} factionId="faction.hartwald" initialApp="safehouses" initialLabs={view(25, { labs: [], safehouses: [] })} />);
    expect(html).toContain(LAB_TEXT.safehouses.appLabel);
    expect(html).toContain(LAB_TEXT.safehouses.offersHeading);
  });
});

describe('Map airport panel lab block (render smoke test)', () => {
  const base: MapAirportPanel = {
    ident: 'ZZOR',
    code: 'ZZOR',
    name: 'Synthetic Origin',
    town: null,
    isoCountry: 'DE',
    type: 'small',
    elevationFt: 100,
    distanceNm: 0,
    discovered: true,
    here: true,
    market: null,
    intel: { sell: false, buy: false, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 },
    aircraftHere: [],
    travel: { kind: 'here' },
    turfWar: null,
  };

  it('lists your workshops and safehouse here; nothing when there are none', () => {
    const panel: MapAirportPanel = { ...base, labs: { labs: [{ id: 'lab-a', line: 1, name: 'Grow Room', tier: 2, status: 'paused' }], safehouse: true } };
    const html = renderToString(<AirportPanel panel={panel} loading={false} onClose={() => {}} />);
    expect(html).toContain(LAB_TEXT.map.heading);
    expect(html).toContain(LAB_TEXT.map.safehouse);
    expect(html).toContain(LAB_TEXT.map.line('Grow Room', 2, true));
    const empty = renderToString(<AirportPanel panel={{ ...base, labs: { labs: [], safehouse: false } }} loading={false} onClose={() => {}} />);
    expect(empty).not.toContain(LAB_TEXT.map.heading);
  });
});
