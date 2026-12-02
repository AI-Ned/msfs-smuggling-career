import { AIRCRAFT_TEXT, CUSTOM_AIRCRAFT_TEXT, FAILURES_TEXT, HANGAR_TEXT, MISSIONS_TEXT, SHOWROOM_TEXT } from '@smuggler/content';
import { AIRCRAFT_CLASSES, classUnlockLevel, customAircraftPriceUsd, customLimitsOf, DEFAULT_CATALOGUE } from '@smuggler/engine';
import type { AircraftState, AppInfo, CareerIdentity, OwnedAircraftView, ShowroomEntry, ShowroomState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CustomAircraftForm } from '../../src/renderer/src/aircraft/CustomAircraftForm';
import { HangarView, SellConfirmModal } from '../../src/renderer/src/aircraft/HangarTab';
import { ShowroomView } from '../../src/renderer/src/aircraft/ShowroomTab';
import { App } from '../../src/renderer/src/App';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for the M2 task 2c screens.

const esc = (text: string) => text.replace(/'/g, '&#x27;');

const VIEW: OwnedAircraftView = {
  id: 'owned-1',
  catalogId: 'cessna-152',
  locationCode: 'ZHOM',
  acquiredAtMs: 1,
  source: 'purchase',
  condition: { engine: 80, gear: 45, airframe: 100 },
  name: 'Cessna 152',
  label: 'needsWork',
  repairQuote: { engine: 132, gear: 363, airframe: 0, all: 495 },
  resaleUsd: 4_455,
  sale: { proceedsUsd: 4_455, debtRepaidUsd: 1_000, toCashUsd: 3_455 },
  saleBlocked: null,
  onActiveRun: false,
};

const AIRCRAFT: AircraftState = { recognition: { state: 'notConnected' }, mapping: null, assignableIds: [], owned: [VIEW], canRemap: false, customAircraft: [] };

/** A Showroom state built from the real catalogue at `level`, plus one custom entry in class 1. */
function showroom(level: number, cashUsd = 20_000): ShowroomState {
  const custom: ShowroomEntry = {
    catalogId: 'custom-1',
    name: 'Acme Bushhawk',
    class: 1,
    cargoKg: 200,
    cruiseKt: 120,
    rangeNm: 600,
    rentUsd: 228,
    priceUsd: customAircraftPriceUsd(1),
    minRunwayFt: 800,
    custom: true,
    msfsTitle: 'Acme Bushhawk 300',
    ownedCount: 1,
  };
  return {
    classes: AIRCRAFT_CLASSES.map((cls) => ({
      class: cls,
      unlockLevel: classUnlockLevel(cls),
      unlocked: classUnlockLevel(cls) <= level,
      customPriceUsd: customAircraftPriceUsd(cls),
      customLimits: customLimitsOf(cls),
      entries: [
        ...DEFAULT_CATALOGUE.filter((e) => e.class === cls).map(
          (e): ShowroomEntry => ({
            catalogId: e.id,
            name: e.name,
            class: e.class,
            cargoKg: e.cargoKg,
            cruiseKt: e.cruiseKt,
            rangeNm: e.rangeNm,
            rentUsd: e.rentUsd,
            priceUsd: e.priceUsd,
            minRunwayFt: e.minRunwayFt ?? null,
            custom: false,
            msfsTitle: null,
            ownedCount: 0,
          }),
        ),
        ...(cls === 1 ? [custom] : []),
      ],
    })),
    locationCode: 'ZHOM',
    cashUsd,
    level,
    runActive: false,
  };
}

/** The HTML of the list item for `catalogId`. */
function entryHtml(html: string, catalogId: string): string {
  const start = html.indexOf(`data-catalog-id="${catalogId}"`);
  return html.slice(start, html.indexOf('</li>', start));
}

describe('Hangar tab (render smoke test)', () => {
  it('lists each owned aircraft: name, location, a bar per part, label, REPAIR per worn part, REPAIR ALL and SELL', () => {
    const html = renderToString(<HangarView state={AIRCRAFT} onRepair={() => {}} onSell={() => {}} />);
    expect(html).toContain(`aria-label="${HANGAR_TEXT.label}"`);
    expect(html).toContain('Cessna 152');
    expect(html).toContain(HANGAR_TEXT.location('ZHOM'));
    expect(html).toContain(AIRCRAFT_TEXT.labels.needsWork);
    expect(html.match(/role="meter"/g)).toHaveLength(3);
    expect(html).toContain(`aria-label="${HANGAR_TEXT.conditionBar(AIRCRAFT_TEXT.parts.gear, '45%')}"`);
    expect(html).toContain('aria-valuenow="45"');
    expect(html).toContain(`>${AIRCRAFT_TEXT.repair(AIRCRAFT_TEXT.parts.gear, '$363')}</button>`);
    expect(html).toContain(`>${AIRCRAFT_TEXT.repairAll('$495')}</button>`);
    expect(html).toContain(`>${AIRCRAFT_TEXT.sell('$4,455')}</button>`);
  });

  it('SELL needs confirmation: the button only opens the modal; the modal shows the resale value, the debt paydown and the rest to cash', () => {
    const closed = renderToString(<HangarView state={AIRCRAFT} onSell={() => {}} />);
    expect(closed).not.toContain(`aria-label="${HANGAR_TEXT.sell.label}"`);
    expect(closed).not.toContain(HANGAR_TEXT.sell.confirm('$4,455'));
    const open = renderToString(<HangarView state={AIRCRAFT} onSell={() => {}} initialSellId="owned-1" />);
    expect(open).toContain(`aria-label="${HANGAR_TEXT.sell.label}"`);
    expect(open).toContain(esc(HANGAR_TEXT.sell.body('Cessna 152', 'ZHOM')));
    expect(open).toContain(HANGAR_TEXT.sell.resale);
    expect(open).toContain(HANGAR_TEXT.sell.debtRepaid);
    expect(open).toContain('$1,000');
    expect(open).toContain(HANGAR_TEXT.sell.toCash);
    expect(open).toContain('$3,455');
    expect(open).toContain(`>${HANGAR_TEXT.sell.confirm('$4,455')}</button>`);
    expect(open).toContain(`>${HANGAR_TEXT.sell.cancel}</button>`);
    // No crash debt: no paydown row.
    const noDebt = renderToString(<SellConfirmModal aircraft={{ ...VIEW, sale: { proceedsUsd: 4_455, debtRepaidUsd: 0, toCashUsd: 4_455 } }} onConfirm={() => {}} />);
    expect(noDebt).not.toContain(HANGAR_TEXT.sell.debtRepaid);
  });

  it('a refused sale (unknown price) disables SELL, says why, and never opens the modal', () => {
    const blocked: OwnedAircraftView = { ...VIEW, resaleUsd: 0, sale: null, saleBlocked: 'unknownPrice' };
    const html = renderToString(<HangarView state={{ ...AIRCRAFT, owned: [blocked] }} onSell={() => {}} initialSellId="owned-1" />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>SELL \$0<\/button>/);
    expect(html).toContain(esc(AIRCRAFT_TEXT.hangarFailure.unknownPrice));
    expect(html).not.toContain(`aria-label="${HANGAR_TEXT.sell.label}"`);
  });

  it('the in-sim failures setting and CLEAR FAILURES are in the Hangar', () => {
    const failures = { settings: { realisticFailures: false }, enabledEvents: [], pending: [], simConnected: true, lastClear: null, possiblyActive: [] };
    const html = renderToString(<HangarView state={AIRCRAFT} failures={failures} onToggleFailures={() => {}} onClearFailures={() => {}} />);
    expect(html).toContain(HANGAR_TEXT.failuresHeading);
    expect(html).toContain(FAILURES_TEXT.settingLabel);
    expect(html).toContain(FAILURES_TEXT.clear);
  });

  it('the App renders the Hangar and Showroom tabs (loading without the preload bridge)', () => {
    const info: AppInfo = {
      version: '0.0.0',
      userDataPath: 'C:/synthetic',
      db: { ok: true, schemaVersion: 8, path: 'C:/synthetic/player.db' },
      airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
    };
    const identity: CareerIdentity = { careerId: 'c', factionId: 'faction.x', mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 };
    const hangar = renderToString(<App api={undefined} initialTab="hangar" initialInfo={info} initialIdentity={identity} />);
    expect(hangar).toContain(`aria-label="${HANGAR_TEXT.label}"`);
    expect(hangar).toContain(HANGAR_TEXT.empty);
    const show = renderToString(<App api={undefined} initialTab="showroom" initialInfo={info} initialIdentity={identity} />);
    expect(show).toContain(`aria-label="${SHOWROOM_TEXT.label}"`);
    expect(show).toContain(MISSIONS_TEXT.loading);
  });
});

describe('Showroom tab (render smoke test)', () => {
  it('the catalogue by class: a locked class shows its unlock level and can be browsed but not bought', () => {
    const html = renderToString(<ShowroomView state={showroom(1)} onBuy={() => {}} onAddCustom={() => {}} onDelete={() => {}} />);
    expect(html).toContain(SHOWROOM_TEXT.location('ZHOM'));
    for (const cls of AIRCRAFT_CLASSES) expect(html).toContain(MISSIONS_TEXT.aircraftClass(cls));
    expect(html).toContain(`${SHOWROOM_TEXT.locked(8)}<`);
    expect(html).toContain(SHOWROOM_TEXT.locked(40));
    expect(html).not.toContain(`${SHOWROOM_TEXT.locked(1)}<`); // ("level 16" starts the same way)
    // Class 2 is listed (browsable) with its BUY disabled.
    const da62 = entryHtml(html, 'diamond-da62');
    expect(da62).toContain('Diamond DA62');
    expect(da62).toMatch(/<button[^>]*disabled=""[^>]*>BUY \$76,000<\/button>/);
    // Class 1 is buyable when the cash covers it.
    expect(entryHtml(html, 'cessna-152')).toMatch(/<button type="button" class="accept">BUY \$11,000<\/button>/);
    // One "+ CUSTOM AIRCRAFT" card, for the one unlocked class.
    expect(html.split(SHOWROOM_TEXT.addCustom).length - 1).toBe(1);
  });

  it('BUY is disabled when the cash does not cover the price', () => {
    const html = renderToString(<ShowroomView state={showroom(1, 500)} onBuy={() => {}} />);
    expect(entryHtml(html, 'cessna-152')).toMatch(/<button[^>]*disabled=""[^>]*>BUY \$11,000<\/button>/);
  });

  it('a custom entry shows its badge, MSFS title and the class-average price; DELETE is disabled while owned', () => {
    const html = renderToString(<ShowroomView state={showroom(1)} onBuy={() => {}} onDelete={() => {}} />);
    const custom = entryHtml(html, 'custom-1');
    expect(custom).toContain(SHOWROOM_TEXT.customBadge);
    expect(custom).toContain(SHOWROOM_TEXT.customTitle('Acme Bushhawk 300'));
    expect(custom).toContain(SHOWROOM_TEXT.owned(1));
    expect(custom).toMatch(/<button[^>]*disabled=""[^>]*>DELETE<\/button>/);
    expect(custom).toContain('$19,000');
  });

  it('a refused purchase says why', () => {
    const html = renderToString(<ShowroomView state={showroom(1)} buyFailure={{ reason: 'cannotAfford', message: null }} />);
    expect(html).toContain(esc(SHOWROOM_TEXT.buyFailure.cannotAfford));
  });
});

describe('Custom aircraft form (render smoke test)', () => {
  it('name, MSFS title (prefilled, DETECT FROM MSFS), unlocked classes only, number fields with the class limits, the class-average price', () => {
    const html = renderToString(
      <CustomAircraftForm classes={showroom(8).classes} initialTitle="Acme Bushhawk 300" onDetect={async () => ({ title: null, livery: null })} onSubmit={() => {}} />,
    );
    expect(html).toContain(`aria-label="${CUSTOM_AIRCRAFT_TEXT.label}"`);
    expect(html).toContain('name="name"');
    expect(html).toContain('value="Acme Bushhawk 300"');
    expect(html).toContain(`>${CUSTOM_AIRCRAFT_TEXT.detect}</button>`);
    expect(html).toContain(`<option value="1" selected="">${MISSIONS_TEXT.aircraftClass(1)}</option>`);
    expect(html).toContain(`<option value="2">${MISSIONS_TEXT.aircraftClass(2)}</option>`);
    expect(html).not.toContain(`<option value="3">`);
    const lim = customLimitsOf(1);
    expect(html).toContain(`max="${lim.maxCargoKg}"`);
    expect(html).toContain(`max="${lim.maxCruiseKt}"`);
    expect(html).toContain(`max="${lim.maxRangeNm}"`);
    expect(html).toContain(`max="${lim.maxRunwayFt}"`);
    expect(html).toContain(CUSTOM_AIRCRAFT_TEXT.price('$19,000'));
    expect(html).toContain(`>${CUSTOM_AIRCRAFT_TEXT.create}</button>`);
    expect(html).not.toContain('type="file"');
  });

  it('a refusal lists the bad fields', () => {
    const html = renderToString(
      <CustomAircraftForm classes={showroom(1).classes} failure={{ reason: 'invalid', fields: ['cargoKg', 'name'], message: null }} />,
    );
    expect(html).toContain(CUSTOM_AIRCRAFT_TEXT.failure.invalid);
    expect(html).toContain(CUSTOM_AIRCRAFT_TEXT.fields.cargoKg);
    expect(html).toContain(CUSTOM_AIRCRAFT_TEXT.fields.name(2, 40));
    expect(html).toContain('custom-field invalid');
  });
});
